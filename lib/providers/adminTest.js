'use strict';
// Test before save (docs/provider-architecture.md, section 9).
//
// Runs one record on a known title (default RRR, TMDB 579974), proves it is
// the right film (the row's length against the TMDB runtime, the client's rule
// in lib/media/taggedHlsRow.runtimeCheck), then reads the master, one variant
// and one segment. Each step is reported with what it found. The answer says
// whether the link needs headers a browser cannot send: advice for needsProxy
// only, nothing is changed.
//
// The answer never holds a secret, a cookie or a full signed URL: an address
// is shown as host and path shape only (urlShape), error text is scrubbed.
//
// lib/ never imports providers/: the caller passes `run(title)`, which returns
// the provider's rows (the older array form) or throws.

const crypto = require('crypto');

const DEFAULT_TITLE = Object.freeze({ tmdbId: '579974', type: 'movie', season: null, episode: null });
const RESOLVE_MS = 30000;
const STEP_MS = 10000;
const SEGMENT_BYTES = 65536;
// Headers a browser page cannot set on a media request.
const BROWSER_CANNOT = ['referer', 'user-agent', 'origin', 'cookie', 'host'];
const REASON_FOR = { referer: 'referer_required', origin: 'cors_blocked', 'user-agent': 'user_agent_bound', cookie: 'referer_required', host: 'referer_required' };
// Fields that do not change what a provider fetches: no new test for them.
// `favourite` (owner 2026-12-26) only lifts its rows in the order.
const COSMETIC = ['label', 'group', 'order', 'state', 'favourite'];

const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);

/** The hash of what a record fetches and how: everything but label, group, order and state. */
function contentHash(record) {
    const rest = Object.fromEntries(Object.entries(record).filter(([k]) => !COSMETIC.includes(k)));
    return crypto.createHash('sha256').update(JSON.stringify(canonical(rest))).digest('hex').slice(0, 32);
}

/** Host and path shape of a URL: words kept, ids and tokens as *, no query. */
function urlShape(url) {
    let u;
    try { u = new URL(String(url)); } catch { return '?'; }
    const path = u.pathname.split('/').map((seg) => (seg === '' || /^[A-Za-z_-]{1,24}(\.[A-Za-z0-9]{2,4})?$/.test(seg) ? seg : '*')).join('/');
    return `${u.host}${path}${u.search ? '?…' : ''}`;
}
/** Error text without URLs, query strings or long tokens. */
function scrub(text) {
    return String(text || '').replace(/https?:\/\/[^\s"'<>)]+/g, (m) => urlShape(m))
        .replace(/[A-Za-z0-9+/=_-]{32,}/g, '…').slice(0, 300);
}

function withTimeout(p, ms, what) {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} took over ${ms} ms`)), ms); })])
        .finally(() => clearTimeout(t));
}

function attr(line, name) {
    const m = new RegExp(`${name}=("([^"]*)"|[^,]*)`, 'i').exec(line);
    return m ? (m[2] !== undefined ? m[2] : m[1]) : null;
}
/** What a master says: variants (url, height), audio languages; or a media playlist. */
function readMaster(text, base) {
    const lines = String(text || '').split(/\r?\n/);
    const variants = [];
    const languages = [];
    let media = false;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        if (l.startsWith('#EXTINF')) media = true;
        if (l.startsWith('#EXT-X-MEDIA') && /TYPE=AUDIO/i.test(l)) {
            const lang = attr(l, 'LANGUAGE') || attr(l, 'NAME');
            if (lang && !languages.includes(lang)) languages.push(lang);
        }
        if (l.startsWith('#EXT-X-STREAM-INF')) {
            const res = attr(l, 'RESOLUTION');
            const height = res && /x(\d+)/i.test(res) ? Number(/x(\d+)/i.exec(res)[1]) : null;
            const next = (lines.slice(i + 1).find((x) => x.trim() && !x.trim().startsWith('#')) || '').trim();
            if (next) { try { variants.push({ url: new URL(next, base).href, height }); } catch { /* bad line */ } }
        }
    }
    return { variants, languages, media };
}
/** A media playlist: first segment url, init map url, total seconds. */
function readMedia(text, base) {
    const lines = String(text || '').split(/\r?\n/);
    let seconds = 0; let first = null; let map = null;
    for (const raw of lines) {
        const l = raw.trim();
        if (l.startsWith('#EXTINF:')) seconds += parseFloat(l.slice(8)) || 0;
        else if (l.startsWith('#EXT-X-MAP')) { const u = attr(l, 'URI'); if (u && !map) { try { map = new URL(u, base).href; } catch { /* bad */ } } }
        else if (l && !l.startsWith('#') && !first) { try { first = new URL(l, base).href; } catch { /* bad */ } }
    }
    return { seconds: Math.round(seconds), first, map };
}
/** True when the bytes are video: MPEG-TS sync bytes, or an MP4 box. */
function isVideo(buf) {
    if (!buf || buf.length < 8) return false;
    const box = buf.subarray(4, 8).toString('latin1');
    if (['ftyp', 'styp', 'moof', 'sidx', 'moov', 'mdat'].includes(box)) return true;
    for (let i = 0; i < Math.min(buf.length - 376, 2048); i++) {
        if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) return true;
    }
    return false;
}
const quality = (h) => (h >= 2000 ? '2160p' : h >= 1400 ? '1440p' : h >= 1000 ? '1080p' : h >= 700 ? '720p' : h >= 460 ? '480p' : h > 0 ? '360p' : null);

/**
 * Run the test. deps:
 *   run(title)                 -> rows (older array form) or throw
 *   fetchText(url, headers, ms) -> { status, text, url }
 *   fetchBytes(url, headers, ms, max) -> { status, bytes, url }
 *   runtimeMinutes(tmdbId)     -> minutes or null
 *   runtimeCheck(masterText, masterUrl, minutes, get) -> { verdict, seconds }
 */
async function runTest(record, title = {}, deps, { now = Date.now } = {}) {
    const t = { ...DEFAULT_TITLE, ...Object.fromEntries(Object.entries(title || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')) };
    t.tmdbId = String(t.tmdbId);
    const steps = [];
    const step = (name, ok, extra = {}) => { const s = { step: name, ok, ...extra }; steps.push(s); return s; };
    const out = { provider: record.id, contentHash: contentHash(record), title: t, at: now(), passed: false, videoBytes: false,
        languages: [], qualities: [], advice: null, steps };

    let rows;
    const t0 = Date.now();
    try {
        rows = await withTimeout(Promise.resolve(deps.run(t)), RESOLVE_MS, 'resolve');
        rows = Array.isArray(rows) ? rows : [];
    } catch (e) {
        step('resolve', false, { ms: Date.now() - t0, error: scrub(e && e.message) });
        return out;
    }
    const playable = rows.filter((r) => r && typeof r.url === 'string');
    step('resolve', playable.length > 0, { ms: Date.now() - t0, rows: playable.length,
        ...(playable.length ? {} : { error: rows.notListed ? 'the provider says it does not list this title' : 'no rows' }) });
    if (!playable.length) return out;
    const row = playable[0];
    const headers = { ...(row.headers || {}) };
    out.languages = [...new Set(playable.flatMap((r) => r.languages || (r.audioLanguages || [])).filter(Boolean))];
    out.qualities = [...new Set(playable.map((r) => r.quality).filter(Boolean))];

    // Master.
    let master;
    try {
        master = await deps.fetchText(row.url, headers, STEP_MS);
    } catch (e) {
        step('master', false, { at: urlShape(row.url), error: scrub(e && e.message) });
        return out;
    }
    const isPlaylist = /^\s*#EXTM3U/.test(master.text || '');
    const okStatus = master.status >= 200 && master.status < 300;
    if (!okStatus) { step('master', false, { at: urlShape(master.url || row.url), status: master.status }); return out; }
    let segmentUrl = null;
    let variantText = null;
    let variantUrl = null;
    if (isPlaylist) {
        const m = readMaster(master.text, master.url || row.url);
        for (const l of m.languages) if (!out.languages.includes(l)) out.languages.push(l);
        for (const v of m.variants) { const q = quality(v.height); if (q && !out.qualities.includes(q)) out.qualities.push(q); }
        step('master', m.media || m.variants.length > 0, { at: urlShape(master.url || row.url), status: master.status,
            variants: m.variants.length, languages: m.languages });
        if (!m.media && !m.variants.length) return out;
        // Variant.
        if (m.media) { variantText = master.text; variantUrl = master.url || row.url; }
        else {
            const best = [...m.variants].sort((a, b) => (b.height || 0) - (a.height || 0))[0];
            try {
                const v = await deps.fetchText(best.url, headers, STEP_MS);
                variantText = v.status >= 200 && v.status < 300 ? v.text : null;
                variantUrl = v.url || best.url;
                if (!variantText) { step('variant', false, { at: urlShape(best.url), status: v.status }); return out; }
            } catch (e) { step('variant', false, { at: urlShape(best.url), error: scrub(e && e.message) }); return out; }
        }
        const media = readMedia(variantText, variantUrl);
        step('variant', Boolean(media.first), { at: urlShape(variantUrl), seconds: media.seconds, ...(media.first ? {} : { error: 'no segment listed' }) });
        if (!media.first) return out;
        segmentUrl = media.map || media.first;
    } else {
        step('master', true, { at: urlShape(master.url || row.url), status: master.status, note: 'not a playlist: read as a file' });
        step('variant', true, { note: 'single file' });
        segmentUrl = row.url;
    }

    // Right film: the row's length against the TMDB runtime (movies).
    if (t.type === 'movie' && isPlaylist) {
        try {
            const minutes = await deps.runtimeMinutes(t.tmdbId);
            const rc = await deps.runtimeCheck(master.text, master.url || row.url, minutes, (u) => deps.fetchText(u, headers, STEP_MS));
            step('title', rc.verdict !== 'mismatch', { verdict: rc.verdict, rowMinutes: rc.seconds ? Math.round(rc.seconds / 60) : null, tmdbMinutes: minutes || null });
            if (rc.verdict === 'mismatch') return out;
        } catch (e) {
            step('title', true, { verdict: 'unknown', error: scrub(e && e.message) });
        }
    } else {
        step('title', true, { verdict: 'unknown', note: t.type === 'movie' ? 'single file: no playlist length' : 'series: runtime not compared' });
    }

    // One segment: real video bytes?
    let seg;
    try {
        seg = await deps.fetchBytes(segmentUrl, headers, STEP_MS, SEGMENT_BYTES);
    } catch (e) {
        step('segment', false, { at: urlShape(segmentUrl), error: scrub(e && e.message) });
        return out;
    }
    const video = seg.status >= 200 && seg.status < 300 && isVideo(seg.bytes);
    step('segment', video, { at: urlShape(seg.url || segmentUrl), status: seg.status, bytes: seg.bytes ? seg.bytes.length : 0, video });
    out.videoBytes = video;

    // Advice: does the link need headers a browser cannot send?
    const needed = Object.keys(headers).filter((h) => BROWSER_CANNOT.includes(h.toLowerCase()));
    if (video && needed.length) {
        let bare = null;
        try { bare = await deps.fetchBytes(segmentUrl, {}, STEP_MS, SEGMENT_BYTES); } catch { bare = null; }
        const bareOk = Boolean(bare && bare.status >= 200 && bare.status < 300 && isVideo(bare.bytes));
        out.advice = bareOk
            ? { needsProxy: false, note: `plays without ${needed.join(', ')}` }
            : { needsProxy: true, reason: REASON_FOR[needed[0].toLowerCase()], headers: needed, note: `segment fails without ${needed.join(', ')}; a browser cannot send them` };
    } else if (video) {
        out.advice = { needsProxy: false, note: 'no headers needed' };
    }
    out.passed = steps.every((s) => s.ok) && video;
    return out;
}

/** True when `result` lets this content go on: passed, read real video, less than 24 h old. */
function freshPass(result, hash, at = Date.now()) {
    return Boolean(result && result.contentHash === hash && result.passed && result.videoBytes && at - result.at < 24 * 3600000);
}

module.exports = { runTest, contentHash, urlShape, scrub, freshPass, isVideo, readMaster, readMedia, DEFAULT_TITLE, COSMETIC };
