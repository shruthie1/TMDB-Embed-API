'use strict';

// Byte-level check of the top-ranked streams.
//
// lib/media/probe.js reads a manifest, and only with ?capabilities=1. Nothing
// confirmed that real media bytes sit behind a URL, so a rate-limit HTML page
// or an empty playlist served as 200 could rank first. This module reads the
// first few KB of the first and middle segments (or of a progressive file)
// and says whether they look like media.
//
// It NEVER removes a stream. A failed check only lowers the stream inside its
// language group (apiServer.js sortStreamsCanonically reads `byteCheck`).
// CLAUDE.md rule 1: never lose a stream to save latency.

const hls = require('./hlsManifest');
const { fetchWithFallback } = require('../../utils/dnsFallback');
const { segmentVerdict } = require('../selfheal/classify');

const ATTEMPT_MS = Number(process.env.SEGMENT_VERIFY_ATTEMPT_MS) || 2500;
const BUDGET_MS = Number(process.env.SEGMENT_VERIFY_BUDGET_MS) || 6000;
const CACHE_MS = 2 * 60 * 1000;
// How long a passing first segment waits for the middle read. Past it the
// first verdict is the answer and the middle one lands later (`later`, and the
// cache). Keeps the ranked answer from paying for a slow middle segment.
const MIDDLE_GRACE_MS = Number(process.env.SEGMENT_VERIFY_MIDDLE_GRACE_MS) || 750;
const TOP_N = 3;
const RANGE_BYTES = 4096;
const MIN_SEGMENT_BYTES = 1024;
const MAX_MANIFEST_BYTES = 512 * 1024;

const cache = new Map(); // url -> { verdict, expiresAt }
const inflight = new Map(); // url -> Promise<verdict>

function cacheGet(url) {
    const e = cache.get(url);
    if (!e) return null;
    if (Date.now() > e.expiresAt) { cache.delete(url); return null; }
    return e.verdict;
}

function cacheSet(url, verdict) {
    cache.set(url, { verdict, expiresAt: Date.now() + CACHE_MS });
}

setInterval(() => {
    const now = Date.now();
    for (const [k, e] of cache) if (e.expiresAt < now) cache.delete(k);
}, 60 * 1000).unref();

class TimeoutError extends Error {
    constructor() { super('timeout'); this.name = 'TimeoutError'; }
}

// Read at most `max` bytes, then stop the transfer. An origin that ignores
// Range sends the whole segment; we must not pull megabytes for a 4KB check.
async function readCapped(resp, max) {
    if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (total < max) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(Buffer.from(value));
                total += value.length;
            }
        } finally {
            reader.cancel().catch(() => {});
        }
        return Buffer.concat(chunks).subarray(0, max);
    }
    // node-fetch (utils/dnsFallback fetchWithFallback): a Node stream body.
    if (resp.body && typeof resp.body[Symbol.asyncIterator] === 'function' && typeof resp.body.destroy === 'function') {
        const chunks = [];
        let total = 0;
        try {
            for await (const value of resp.body) {
                chunks.push(Buffer.from(value));
                total += value.length;
                if (total >= max) break;
            }
        } finally {
            resp.body.destroy();
        }
        return Buffer.concat(chunks).subarray(0, max);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    return buf.subarray(0, max);
}

// One GET with its own deadline. `deadline` is an absolute ms timestamp.
async function get(fetchImpl, url, headers, { range, max, deadline }) {
    const left = deadline - Date.now();
    if (left <= 0) throw new TimeoutError();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), left);
    try {
        const h = { ...(headers || {}) };
        if (range) h.Range = `bytes=0-${range - 1}`;
        const resp = await fetchImpl(url, { headers: h, signal: controller.signal, redirect: 'follow' });
        const ct = (resp.headers && typeof resp.headers.get === 'function' && resp.headers.get('content-type')) || '';
        const bytes = resp.ok ? await readCapped(resp, max) : Buffer.alloc(0);
        return { status: resp.status, ok: resp.ok, bytes, contentType: String(ct).toLowerCase() };
    } catch (err) {
        if (controller.signal.aborted || (err && err.name === 'AbortError')) throw new TimeoutError();
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

function looksLikeHtml(buf) {
    const head = buf.subarray(0, 512).toString('latin1').trimStart().toLowerCase();
    return head.startsWith('<!doctype') || head.startsWith('<html') || head.includes('<html')
        || head.startsWith('<?xml') || head.startsWith('<head') || head.startsWith('<body');
}

// Mostly printable ASCII: a JSON error body or a text page, not media.
function looksLikeText(buf) {
    const n = Math.min(buf.length, 512);
    if (!n) return false;
    let printable = 0;
    for (let i = 0; i < n; i++) {
        const c = buf[i];
        if (c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127)) printable++;
    }
    return printable / n > 0.97;
}

function hasBox(buf, type) {
    return buf.subarray(0, RANGE_BYTES).includes(Buffer.from(type, 'latin1'));
}

// MPEG-TS: sync byte 0x47 every 188 bytes. Some CDNs prefix segments with a
// fake image header, so search for the pattern instead of reading offset 0.
function hasTsSync(buf) {
    for (let i = 0; i + 188 * 2 < buf.length && i < 2048; i++) {
        if (buf[i] === 0x47 && buf[i + 188] === 0x47 && buf[i + 376] === 0x47) return true;
    }
    return false;
}

function containerOf(buf) {
    if (hasTsSync(buf)) return 'ts';
    if (['ftyp', 'styp', 'moof', 'moov', 'sidx'].some((t) => hasBox(buf, t))) return 'mp4';
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'mkv';
    if (buf.subarray(0, 3).toString('latin1') === 'ID3') return 'id3';
    if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return 'adts';
    return null;
}

// An fMP4 init segment is a whole file of a few hundred bytes: ftyp at 0,
// then moov. Live 2026-12-19, Cineverse/vsembed Pushpa 2:
// init-s1080p-v1.woff content-range bytes 0-722/723. Not a short segment.
function isWholeInit(buf) {
    if (buf.length < 16 || buf.subarray(4, 8).toString('latin1') !== 'ftyp') return false;
    const size = buf.readUInt32BE(0);
    return size >= 8 && size + 8 <= buf.length && buf.subarray(size + 4, size + 8).toString('latin1') === 'moov';
}

// Media bytes checks shared by segments and progressive files.
function judgeBytes(res, { wantFtyp, init = false }) {
    if (!res.ok) return { ok: false, reason: `http ${res.status}` };
    if (looksLikeHtml(res.bytes)) return { ok: false, reason: 'html' };
    if (res.bytes.length < MIN_SEGMENT_BYTES && !(init && isWholeInit(res.bytes))) {
        return { ok: false, reason: `short ${res.bytes.length}b` };
    }
    const container = containerOf(res.bytes);
    // A wrong Content-Type alone is not proof: trust recognised media bytes.
    if (!container && res.contentType.includes('text/html')) return { ok: false, reason: 'html' };
    if (!container && looksLikeText(res.bytes)) return { ok: false, reason: 'text' };
    if (wantFtyp && !hasBox(res.bytes, 'ftyp')) return { ok: false, reason: 'no ftyp' };
    // An unknown binary container is not proof of death: some CDNs wrap
    // segments in odd envelopes. Pass it, and say so.
    return { ok: true, reason: container ? null : 'container-unknown', container };
}

function segmentLines(text) {
    return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

// The middle segment, read beside the first. Some hosts serve a real first
// segment and a placeholder for the rest: Vidrock Nova, RRR 579974
// (2026-12-23), 1080p seg 0 = PNG-wrapped TS, 30 of 30 sampled later segments
// = a 72 B 1x1 WebP. Playlists under 3 segments have no middle that is not
// the first or the (possibly short) last.
function middleSegmentLine(lines) {
    return lines.length >= 3 ? lines[Math.floor(lines.length / 2)] : null;
}

// The middle read only adds evidence of bad bytes. Its timeout, network error
// or HTTP status proves nothing the first segment did not (cold-segment 404s
// on vidout hls3 hosts turn 200 a minute later), so those leave the first
// verdict standing.
function judgeMiddle(m) {
    if (!m || m.error || !m.ok) return null;
    const j = judgeBytes(m, { wantFtyp: false });
    return j.ok ? null : { ...j, reason: `middle segment ${j.reason}` };
}

async function attempt(fetchImpl, stream, deadline, middleGraceMs = MIDDLE_GRACE_MS) {
    const url = stream.url;
    const headers = stream.headers || {};
    const isMp4 = /\.mp4(\?|$)/i.test(url) || stream.container === 'mp4';
    const looksHls = /\.m3u8(\?|$)/i.test(url) || stream.container === 'hls' || stream.type === 'hls';

    const first = await get(fetchImpl, url, headers, looksHls
        ? { max: MAX_MANIFEST_BYTES, deadline }
        : { range: RANGE_BYTES, max: RANGE_BYTES, deadline });
    if (!first.ok) return { ok: false, reason: `http ${first.status}` };
    let text = first.bytes.toString('utf8');

    if (!text.trimStart().startsWith('#EXTM3U')) {
        if (looksHls) {
            const j = judgeBytes(first, { wantFtyp: false });
            return j.ok ? { ok: false, reason: 'not-m3u8' } : j;
        }
        return judgeBytes(first, { wantFtyp: isMp4 && containerOf(first.bytes) !== 'mkv' });
    }

    // A ranged read may have cut the manifest short; fetch it whole.
    if (!looksHls) {
        const full = await get(fetchImpl, url, headers, { max: MAX_MANIFEST_BYTES, deadline });
        if (!full.ok) return { ok: false, reason: `http ${full.status}` };
        text = full.bytes.toString('utf8');
    }

    let mediaText = text;
    let mediaUrl = url;
    if (hls.isMaster(text)) {
        const levels = hls.parseLevels(text, url);
        if (!levels.length || !levels[levels.length - 1].url) return { ok: false, reason: 'empty-master' };
        // Lowest rung: smallest segment, fastest answer, same origin.
        mediaUrl = levels[levels.length - 1].url;
        const v = await get(fetchImpl, mediaUrl, headers, { max: MAX_MANIFEST_BYTES, deadline });
        if (!v.ok) return { ok: false, reason: `variant http ${v.status}` };
        mediaText = v.bytes.toString('utf8');
        if (!mediaText.trimStart().startsWith('#EXTM3U')) {
            return looksLikeHtml(v.bytes) ? { ok: false, reason: 'variant html' } : { ok: false, reason: 'variant not-m3u8' };
        }
    }

    const lines = segmentLines(mediaText);
    if (!lines.length) return { ok: false, reason: 'empty-playlist' };
    const seg = hls.resolveUri(lines[0], mediaUrl);
    // fMP4: the init segment carries ftyp; a moof fragment does not.
    const init = hls.mapUri(mediaText, mediaUrl);
    const target = init || seg;
    // Started together: the middle read costs no extra round trip, and its
    // errors are caught here so they never become this check's verdict.
    const midLine = middleSegmentLine(lines);
    const mid = midLine
        ? get(fetchImpl, hls.resolveUri(midLine, mediaUrl), headers, { range: RANGE_BYTES, max: RANGE_BYTES, deadline })
            .catch((error) => ({ error }))
        : null;
    // What the middle read said, once it is back (no waiting on it here).
    let midBack = null;
    if (mid) mid.then((x) => { midBack = { x }; });
    let s;
    try {
        s = await get(fetchImpl, target, headers, { range: RANGE_BYTES, max: RANGE_BYTES, deadline });
    } catch (err) {
        // The first read failed. A middle read back with placeholder bytes is
        // still proof: keep it, do not answer "timeout" or "network".
        // VidRock Nova, RRR 579974 (VM 2026-12-26 14:33Z): middle 72 B WebP
        // in 0.87 s, first segment 1.07 s after a 1.69 s master + playlist.
        // On a timeout the middle read has the same deadline, so waiting for
        // it ends by then. On a network error use it only if it is already
        // back: waiting would spend the time verifyOne's one retry needs.
        const m = err instanceof TimeoutError && mid ? { x: await mid } : midBack;
        const bad = m && judgeMiddle(m.x);
        if (bad) return bad;
        throw err;
    }
    const j = judgeBytes(s, { wantFtyp: Boolean(init) && containerOf(s.bytes) === 'mp4', init: Boolean(init) });
    if (!j.ok) return { ...j, reason: `segment ${j.reason}` };
  // Metadata comes from the playlist already fetched, never another request.
  // A rolling/live window must not be mistaken for a completed short movie.
  const finiteDurationSeconds = /^#EXT-X-ENDLIST\s*$/m.test(mediaText) ? hls.parseDuration(mediaText) : 0;
  const pass = finiteDurationSeconds > 0 ? { ...j, finiteDurationSeconds } : j;
    if (!mid) return pass;
    let timer;
    const grace = new Promise((r) => { timer = setTimeout(r, Math.max(0, middleGraceMs)); if (timer.unref) timer.unref(); });
    const m = await Promise.race([mid.then((x) => ({ x })), grace]);
    clearTimeout(timer);
    if (m) return judgeMiddle(m.x) || pass;
    // Not back in time: answer now. `later` (not enumerable, never sent)
    // settles by the deadline with the full verdict.
    Object.defineProperty(pass, 'later', { value: mid.then((x) => judgeMiddle(x) || pass) });
    return pass;
}

// One verdict for one stream: attempt, plus one retry on a network error.
// A timeout is a verdict (slow-to-dead), not a reason to retry.
async function verifyOne(stream, { fetchImpl = fetchWithFallback, attemptMs = ATTEMPT_MS, budgetEnd, middleGraceMs } = {}) {
    const end = Math.min(Date.now() + attemptMs, budgetEnd || Infinity);
    for (let tries = 0; tries < 2; tries++) {
        try {
            return await attempt(fetchImpl, stream, end, middleGraceMs);
        } catch (err) {
            if (err instanceof TimeoutError) return { ok: false, reason: 'timeout' };
            if (tries === 1 || Date.now() >= end) {
                return { ok: false, reason: `network ${String((err && err.message) || err).slice(0, 80)}` };
            }
        }
    }
    return { ok: false, reason: 'unreachable' };
}

function cachedVerify(stream, opts) {
    const url = stream.url;
    const hit = cacheGet(url);
    if (hit) return Promise.resolve(hit);
    if (inflight.has(url)) return inflight.get(url);
    const p = verifyOne(stream, opts).then((v) => {
        if (inflight.get(url) === p) {
            cacheSet(url, v); inflight.delete(url);
            // A middle verdict that came after the grace replaces this one,
            // unless the entry was forgotten or replaced meanwhile.
            if (v && v.later) v.later.then((full) => { if (full !== v && cache.has(url) && cache.get(url).verdict === v) cacheSet(url, full); }, () => {});
        }
    return v;
    }, (err) => {
        if (inflight.get(url) === p) inflight.delete(url);
    return { ok: false, reason: `error ${err && err.message}` };
    });
    inflight.set(url, p);
    return p;
}

function verifiable(stream, skipPrefix) {
    if (!stream || typeof stream.url !== 'string' || !/^https?:\/\//i.test(stream.url)) return false;
    // Our own routes (castle demux, hybrid) are built from verified sources
    // and fetching them here would start demux work.
    // Except text playlists over upstream segments, cheap to read, whose
    // segments can still be dead: /mm/hls/ (MultiMovies dash-direct, sacdn),
    // /showsst/m/ (lib/media/showsstManifest.js, ShowsSt inline manifest) and
    // /media/inline/ (lib/media/routes/inlineRoute.js, the engine's inline
    // playlists, ShowsSt since its move to the engine).
    if (skipPrefix && stream.url.startsWith(skipPrefix)) {
        const root = skipPrefix.replace(/\/+$/, '');
        return ['/mm/hls/', '/showsst/m/', '/media/inline/'].some((p) => stream.url.startsWith(`${root}${p}`));
    }
    return true;
}

// A refusal the provider measured itself (multimovies "segment http 403") is
// evidence; this check's "timeout" or "network" says only that it ran out of
// time. VM 2026-12-19 request adcaa960 (1384528, proxy.vidbolt.xyz): the
// provider logged the 403, the answer said "timeout", and the APK (which reads
// "http 403", Ranking.refusedBy) spent a proxy try on a dead row. Only bytes
// proven playable replace a provider refusal.
function inconclusive(v) {
    return !v.ok && /^(timeout|network|unreachable|error)\b/.test(String(v.reason || ''));
}

// Does this byteCheck prove the row dead, so the ranking sinks it inside its
// language group? A check that ran out of time is not a refusal: insertunit
// segments take ~3 s against the 2.5 s attempt cap (review 2026-12-20), and
// the canary already reads a timeout as slow. An HTTP status in the reason
// goes through segmentVerdict (lib/selfheal/classify), the one shared rule:
// only 403/404/410 are refused; 5xx and 429 are slow or throttled. Every
// other reason ('disguised', 'html', 'short 72b', 'no ftyp', empty playlist)
// says the bytes are not media and sinks the row.
function provenDead(byteCheck) {
    if (!byteCheck || byteCheck.ok !== false) return false;
    const reason = String(byteCheck.reason || '');
    if (inconclusive({ ok: false, reason })) return false;
    const m = /\bhttp (\d{3})\b/.exec(reason);
    if (m) return segmentVerdict({ status: Number(m[1]) }).verdict === 'refused';
    return true;
}

function annotate(streams, verdicts) {
    return streams.map((s) => {
        const v = s && verdicts.get(s.url);
        if (!v) return s;
        if (s.byteCheck && s.byteCheck.ok === false && inconclusive(v)) return s;
        // A finished playlist this check already read states the film length:
        // kept on the row (docs/api/streams.md durationSec), no extra request.
        const len = v.finiteDurationSeconds > 0 && !(Number(s.durationSec) > 0)
            ? { durationSec: Math.round(v.finiteDurationSeconds * 10) / 10, durationSource: 'hls-verify' } : {};
        return { ...s, byteCheck: { ok: v.ok, ...(v.reason ? { reason: v.reason } : {}) }, ...len };
    });
}

// Verify the top candidates of an already-sorted list, in parallel.
//
// Returns the SAME streams (same count, same objects where unverified) with a
// `byteCheck` field on each stream that has a verdict. Order is not changed
// here; the caller re-sorts.
//
// Latency: if the top candidate passes, return at once. The others keep
// running and land in the cache for the next request. If the top fails, wait
// for the rest (inside the total budget) so the caller knows which to lift.
async function verifyTopStreams(streams, opts = {}) {
    if (!Array.isArray(streams) || !streams.length) return streams || [];
    const topN = opts.topN || TOP_N;
    const budgetEnd = Date.now() + (opts.budgetMs || BUDGET_MS);
    const vopts = { fetchImpl: opts.fetchImpl || fetchWithFallback, attemptMs: opts.attemptMs || ATTEMPT_MS, budgetEnd };

    const verdicts = new Map();
    // Known verdicts apply to every stream, not just the top ones. Free.
    for (const s of streams) {
        if (!s || !s.url) continue;
        const hit = cacheGet(s.url);
        if (hit) verdicts.set(s.url, hit);
    }

    const candidates = streams.filter((s) => verifiable(s, opts.skipPrefix)).slice(0, topN);
    if (!candidates.length || typeof vopts.fetchImpl !== 'function') return annotate(streams, verdicts);

    const jobs = candidates.map((s) => cachedVerify(s, vopts).then((v) => { verdicts.set(s.url, v); return v; }));

    const budget = new Promise((r) => {
        const t = setTimeout(r, Math.max(0, budgetEnd - Date.now()));
        if (t.unref) t.unref();
    });
    const top = await Promise.race([jobs[0], budget]);
    if (!(top && top.ok)) await Promise.race([Promise.allSettled(jobs), budget]);
    return annotate(streams, verdicts);
}

// Start the same checks verifyTopStreams would start, without waiting.
//
// apiServer.js calls this while the early-answer floor holds a ready answer
// (EARLY_ANSWER_FLOOR_MS). The checks land in `inflight` and then `cache`,
// so the verifyTopStreams call after the floor joins them instead of paying
// the manifest + segment reads again. Verdicts and their attempt cap are the
// same as a cold call: cachedVerify is the only path in both cases.
// Returns the urls whose check is now running or cached.
function prewarmTopStreams(streams, opts = {}) {
    if (!Array.isArray(streams) || !streams.length) return [];
    const fetchImpl = opts.fetchImpl || fetchWithFallback;
    if (typeof fetchImpl !== 'function') return [];
    const topN = opts.topN || TOP_N;
    const attemptMs = opts.attemptMs || ATTEMPT_MS;
    const budgetEnd = Date.now() + (opts.budgetMs || BUDGET_MS);
    const candidates = streams.filter((s) => verifiable(s, opts.skipPrefix)).slice(0, topN);
    for (const s of candidates) cachedVerify(s, { fetchImpl, attemptMs, budgetEnd });
    return candidates.map((s) => s.url);
}

function forgetVerify(url) {
  const cached = cache.delete(url);
  const pending = inflight.delete(url);
  return cached || pending;
}

function clearVerifyCache() { cache.clear(); inflight.clear(); }

module.exports = {
    verifyTopStreams, prewarmTopStreams, verifyOne, provenDead, inconclusive, cachedVerify, forgetVerify, clearVerifyCache, judgeBytes, containerOf, verifiable,
    ATTEMPT_MS, BUDGET_MS, CACHE_MS, MIN_SEGMENT_BYTES, MIDDLE_GRACE_MS,
};
