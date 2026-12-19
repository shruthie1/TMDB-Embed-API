'use strict';
// Seek-bar thumbnails. Contract: docs/api/thumbnails.md. Study and numbers:
// docs/diagnostics/2026-12-19-hubcloud-player-study.md section 2 and "Seek thumbnails: built".
//
// 1. The optional row field `thumbnails: { vtt, sprite?, headers }` (sanitize).
// 2. A WebVTT thumbnail parser: `start --> end` + `url#xywh=x,y,w,h` (parseVtt, cueAt).
// 3. GET /api/thumbs/vtt?u= and /api/thumbs/sprite?u=: a pass-through for the
//    browser, which cannot send the Referer the host gates on (302 to google.com
//    without it). It is NOT an open proxy: it serves only URLs a row we served
//    named (or a sprite that such a VTT names on the row's own hosts), with a
//    byte cap, a timeout and a content check. It is off the playback path: the
//    player asks for it after the first frame, and /api/streams never fetches it.
const https = require('node:https');
const dns = require('node:dns').promises;
const fetch = require('node-fetch');
const { publicBase, publicAddress } = require('../mmhub/publishedSources');

const LIMITS = Object.freeze({
    // O.M VTT: 34313 B, 0.64 s. Sprite: 1570180 B, 17.26 s from the laptop.
    vtt: Object.freeze({ maxBytes: 1024 * 1024, timeoutMs: 10000 }),
    sprite: Object.freeze({ maxBytes: 8 * 1024 * 1024, timeoutMs: 30000 }),
});
const HEADER_NAMES = ['Referer', 'Origin', 'User-Agent'];
const MAX_CUES = 20000;
const LONG_CACHE = 'public, max-age=31536000, immutable';
const ROUTE = '/api/thumbs';

/** A public https URL without credentials or fragment, or null. */
function publicHttpsUrl(value) {
    if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x20\x7f]/.test(value)) return null;
    try {
        const u = new URL(value);
        if (u.protocol !== 'https:' || u.username || u.password || !publicBase(u.origin)) return null;
        u.hash = '';
        return u.href;
    } catch { return null; }
}

/** The row field, or null. Only Referer, Origin and User-Agent survive as headers. */
function sanitize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const vtt = publicHttpsUrl(raw.vtt);
    if (!vtt) return null;
    const sprite = publicHttpsUrl(raw.sprite);
    const headers = {};
    const given = raw.headers && typeof raw.headers === 'object' ? raw.headers : {};
    for (const name of HEADER_NAMES) {
        const value = Object.entries(given).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
        if (typeof value === 'string' && value.length <= 1024 && !/[\r\n\0]/.test(value)) headers[name] = value;
    }
    return { vtt, ...(sprite ? { sprite } : {}), headers };
}

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})$/;
function seconds(text) {
    const m = TIME.exec(text.trim());
    if (!m) return null;
    return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

/**
 * WebVTT thumbnail cues, in file order: [{ start, end, url, xywh: {x,y,w,h} | null }].
 * `url` is absolute (resolved against baseUrl) and has no fragment. Not WebVTT: [].
 */
function parseVtt(text, baseUrl) {
    if (typeof text !== 'string') return [];
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (!/^WEBVTT(?:[ \t].*)?$/.test(lines[0] || '')) return [];
    const cues = [];
    for (let i = 1; i < lines.length && cues.length < MAX_CUES; i++) {
        const arrow = lines[i].indexOf('-->');
        if (arrow < 0) continue;
        const start = seconds(lines[i].slice(0, arrow));
        const end = seconds(lines[i].slice(arrow + 3).trim().split(/\s+/)[0] || '');
        const payload = (lines[i + 1] || '').trim();
        if (start == null || end == null || !payload) continue;
        i++;
        let abs;
        try { abs = new URL(payload, baseUrl); } catch { continue; }
        const frag = /^#xywh=(\d+),(\d+),(\d+),(\d+)$/.exec(abs.hash);
        abs.hash = '';
        cues.push({ start, end, url: abs.href, xywh: frag ? { x: +frag[1], y: +frag[2], w: +frag[3], h: +frag[4] } : null });
    }
    return cues;
}

/** The cue to show at `t` seconds: the last one that started by then. Null before the first. */
function cueAt(cues, t) {
    if (!Array.isArray(cues) || !cues.length || !(t >= cues[0].start)) return null;
    let lo = 0, hi = cues.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (cues[mid].start <= t) lo = mid; else hi = mid - 1;
    }
    return cues[lo];
}

const two = n => String(n).padStart(2, '0');
function stamp(s) {
    const ms = Math.round(s * 1000);
    return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
}

function imageType(body) {
    if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
    if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (body.length >= 12 && body.toString('latin1', 0, 4) === 'RIFF' && body.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}

const fail = (code, message) => Object.assign(new Error(message || code), { code });

/**
 * GET with a byte cap and a timeout, to public https hosts only (DNS checked
 * and pinned, as lib/mmhub/publishedSources fetchPublic). Redirects come back
 * as data. Returns { status, body: Buffer, location }.
 */
async function fetchBinary(url, { headers = {}, maxBytes, timeoutMs }) {
    const u = new URL(url);
    if (!publicHttpsUrl(u.href)) throw fail('THUMBS_HOST', 'Untrusted thumbnails URL');
    const addresses = await dns.lookup(u.hostname, { all: true });
    if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw fail('THUMBS_HOST', 'Non-public thumbnails address');
    const agent = new https.Agent({ keepAlive: false, lookup: (_h, o, cb) => o.all ? cb(null, addresses) : cb(null, addresses[0].address, addresses[0].family) });
    try {
        const res = await fetch(u.href, { agent, redirect: 'manual', headers, signal: AbortSignal.timeout(timeoutMs), size: maxBytes });
        if (Number(res.headers.get('content-length')) > maxBytes) throw fail('THUMBS_TOO_LARGE');
        return { status: res.status, body: await res.buffer(), location: res.headers.get('location') };
    } catch (error) {
        if (error.code && String(error.code).startsWith('THUMBS_')) throw error;
        if (error.type === 'max-size') throw fail('THUMBS_TOO_LARGE');
        if (error.name === 'AbortError' || error.name === 'TimeoutError' || error.type === 'aborted') throw fail('THUMBS_TIMEOUT');
        throw fail('THUMBS_UPSTREAM', error.message);
    } finally { agent.destroy(); }
}

/**
 * The allowlist, the body cache and the two routes.
 * remember(rows) runs on every /api/streams answer (apiServer routeStreamsForBrowser).
 */
function createSeekThumbs({ fetchImpl = fetchBinary, now = Date.now, ttlMs = 12 * 3600 * 1000, maxEntries = 1024,
    cacheBytes = 48 * 1024 * 1024, cacheMs = 24 * 3600 * 1000 } = {}) {
    const allowed = new Map();   // url -> { kind, headers, hosts, until }
    const cache = new Map();     // `${kind} ${url}` -> { type, body, at }
    const inflight = new Map();
    let cached = 0;

    function allow(url, kind, headers, hosts) {
        allowed.delete(url);
        allowed.set(url, { kind, headers, hosts, until: now() + ttlMs });
        while (allowed.size > maxEntries) allowed.delete(allowed.keys().next().value);
    }
    function remember(rows) {
        for (const row of Array.isArray(rows) ? rows : []) {
            const t = sanitize(row?.thumbnails);
            if (!t) continue;
            const hosts = [new URL(t.vtt).host, ...(t.sprite ? [new URL(t.sprite).host] : [])];
            allow(t.vtt, 'vtt', t.headers, hosts);
            if (t.sprite) allow(t.sprite, 'sprite', t.headers, hosts);
        }
    }
    function entryFor(url, kind) {
        const e = url && allowed.get(url);
        if (!e || e.kind !== kind) return null;
        if (e.until <= now()) { allowed.delete(url); return null; }
        return e;
    }
    function keep(key, value) {
        if (value.body.length > cacheBytes / 4) return;
        cache.set(key, value); cached += value.body.length;
        for (const [k, v] of cache) { if (cached <= cacheBytes) break; cache.delete(k); cached -= v.body.length; }
    }

    async function load(kind, url, entry) {
        const reply = await fetchImpl(url, { headers: { ...entry.headers }, ...LIMITS[kind] });
        if (reply.status >= 300 && reply.status < 400) throw fail('THUMBS_REDIRECT', `upstream ${reply.status}`);
        if (reply.status !== 200) throw Object.assign(fail('THUMBS_UPSTREAM', `upstream ${reply.status}`), { upstream: reply.status });
        const body = Buffer.isBuffer(reply.body) ? reply.body : Buffer.from(reply.body || '');
        if (body.length > LIMITS[kind].maxBytes) throw fail('THUMBS_TOO_LARGE');
        if (kind === 'sprite') {
            const type = imageType(body);
            if (!type) throw fail('THUMBS_BAD_CONTENT', 'sprite is not an image');
            return { type, body };
        }
        const cues = parseVtt(body.toString('utf8'), url);
        if (!cues.length) throw fail('THUMBS_BAD_CONTENT', 'not a WebVTT thumbnail track');
        // Each image the VTT names: allowed only on the hosts the row named,
        // then pointed at this route. Any other cue is dropped.
        const out = ['WEBVTT', ''];
        for (const cue of cues) {
            if (!entry.hosts.includes(new URL(cue.url).host) || !publicHttpsUrl(cue.url)) continue;
            if (!entryFor(cue.url, 'sprite')) allow(cue.url, 'sprite', entry.headers, entry.hosts);
            const frag = cue.xywh ? `#xywh=${cue.xywh.x},${cue.xywh.y},${cue.xywh.w},${cue.xywh.h}` : '';
            out.push(`${stamp(cue.start)} --> ${stamp(cue.end)}`, `${ROUTE}/sprite?u=${encodeURIComponent(cue.url)}${frag}`, '');
        }
        return { type: 'text/vtt; charset=utf-8', body: Buffer.from(out.join('\n'), 'utf8') };
    }

    const handler = kind => async (req, res) => {
        const url = publicHttpsUrl(String(req.query.u || ''));
        const entry = entryFor(url, kind);
        if (!entry) return res.set('Cache-Control', 'no-store').status(403).json({ error: 'THUMBS_NOT_ALLOWED' });
        const key = `${kind} ${url}`;
        let hit = cache.get(key);
        if (hit && now() - hit.at > cacheMs) { cache.delete(key); cached -= hit.body.length; hit = null; }
        try {
            if (!hit) {
                let job = inflight.get(key);
                if (!job) {
                    job = load(kind, url, entry).finally(() => inflight.delete(key));
                    inflight.set(key, job);
                }
                hit = { ...(await job), at: now() };
                if (!cache.has(key)) keep(key, hit);
            }
            res.set({ 'Content-Type': hit.type, 'Cache-Control': LONG_CACHE, 'X-Content-Type-Options': 'nosniff' });
            return res.status(200).send(hit.body);
        } catch (error) {
            const code = String(error.code || '').startsWith('THUMBS_') ? error.code : 'THUMBS_UPSTREAM';
            console.warn(`[thumbs] ${kind} ${new URL(url).host} ${code}${error.upstream ? ` ${error.upstream}` : ''}`);
            return res.set('Cache-Control', 'no-store').status(code === 'THUMBS_TIMEOUT' ? 504 : 502)
                .json({ error: code, ...(error.upstream ? { upstream: error.upstream } : {}) });
        }
    };

    return {
        remember,
        register(app) {
            app.get(`${ROUTE}/vtt`, handler('vtt'));
            app.get(`${ROUTE}/sprite`, handler('sprite'));
        },
        _size: () => allowed.size,
    };
}

module.exports = { LIMITS, ROUTE, sanitize, parseVtt, cueAt, publicHttpsUrl, fetchBinary, createSeekThumbs };
