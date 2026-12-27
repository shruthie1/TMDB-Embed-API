'use strict';
// Test before save (docs/provider-architecture.md, section 9).
//
// Runs one record on a known title (default RRR, TMDB 579974), proves it is
// the right film (the row's length against the TMDB runtime, the client's rule
// in lib/media/masterRow.runtimeCheck), then reads the master, one variant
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
// The series test of a record that accepts.tv (docs/provider-engine-spec.md section 7):
// Dhootha S1E1, a Telugu series (test/gdMirrorSeriesFallback.test.js, mmHubPage).
const DEFAULT_SERIES = Object.freeze({ tmdbId: '200946', type: 'tv', season: 1, episode: 1 });
const DAY_MS = 24 * 3600000;
const PROOFS = Object.freeze(['id', 'address', 'runtime', 'none']);
const RESOLVE_MS = 30000;
const STEP_MS = 10000;
const SEGMENT_BYTES = 65536;
// Headers a browser page cannot set on a media request.
const BROWSER_CANNOT = ['referer', 'user-agent', 'origin', 'cookie', 'host'];
const REASON_FOR = { referer: 'referer_required', origin: 'cors_blocked', 'user-agent': 'user_agent_bound', cookie: 'referer_required', host: 'referer_required' };
// Fields that do not change what a provider fetches: no new test for them.
// `favourite` (owner 2026-12-26) only lifts its rows in the order.
const COSMETIC = ['label', 'group', 'order', 'state', 'favourite'];
// The stored row layout, not content: a migration must not void a test pass.
const META = ['schemaVersion'];

const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);

/** The hash of what a record fetches and how: everything but label, group, order and state. */
function contentHash(record) {
    const rest = Object.fromEntries(Object.entries(record).filter(([k]) => !COSMETIC.includes(k) && !META.includes(k)));
    return crypto.createHash('sha256').update(JSON.stringify(canonical(rest))).digest('hex').slice(0, 32);
}

/** Host and path shape of a URL: words kept, ids and tokens as *, no query. */
function urlShape(url) {
    let u;
    try { u = new URL(String(url)); } catch { return '?'; }
    const path = u.pathname.split('/').map((seg) => (seg === '' || /^[A-Za-z_-]{1,24}(\.[A-Za-z0-9]{2,4})?$/.test(seg) ? seg : '*')).join('/');
    return `${u.host}${path}${u.search ? '?…' : ''}`;
}
/** Error text without URLs, query strings or long tokens. With [record]: only its own secrets (fix brief R3). */
function scrub(text, record) {
    return require('./secretScrub').scrubText(String(text || ''), [], record ? { record } : {}).replace(/https?:\/\/[^\s"'<>)]+/g, (m) => urlShape(m))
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
        languages: [], qualities: [], proof: proofOf(record, t.type), advice: null, steps };

    let rows;
    const t0 = Date.now();
    try {
        rows = await withTimeout(Promise.resolve(deps.run(t)), RESOLVE_MS, 'resolve');
        rows = Array.isArray(rows) ? rows : [];
        // Engine 2 marks the proof it used (rows.proof); else the record rule.
        if (PROOFS.includes(rows.proof)) out.proof = rows.proof;
    } catch (e) {
        step('resolve', false, { ms: Date.now() - t0, error: scrub(e && e.message, record) });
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
        step('master', false, { at: urlShape(row.url), error: scrub(e && e.message, record) });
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
            } catch (e) { step('variant', false, { at: urlShape(best.url), error: scrub(e && e.message, record) }); return out; }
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
            step('title', true, { verdict: 'unknown', error: scrub(e && e.message, record) });
        }
    } else {
        step('title', true, { verdict: 'unknown', note: t.type === 'movie' ? 'single file: no playlist length' : 'series: runtime not compared' });
    }

    // One segment: real video bytes?
    let seg;
    try {
        seg = await deps.fetchBytes(segmentUrl, headers, STEP_MS, SEGMENT_BYTES);
    } catch (e) {
        step('segment', false, { at: urlShape(segmentUrl), error: scrub(e && e.message, record) });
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

// ---- proof and the parts of a test (docs/provider-engine-spec.md sections 6 and 7) -------------

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ID_TOKEN = /\{(tmdb|imdb)\}/;

/**
 * How a record proves the title is the right one, from the record alone:
 * 'id' (pick.titleId, or a requests[].choose.where comparing with {tmdb} or
 * {imdb}), 'runtime' (a film with checks.runtime not false), else 'none'.
 */
function proofOf(record, type = 'movie') {
    const src = (record && isObj(record.source) && record.source) || {};
    if (record && record.type === 'json-source') {
        const pick = isObj(src.pick) ? src.pick : {};
        const titleId = isObj(pick.titleId) ? pick.titleId[type === 'tv' ? 'tv' : 'movie'] : pick.titleId;
        if (typeof titleId === 'string' && titleId) return 'id';
        const steps = Array.isArray(src.requests) ? src.requests : [];
        if (steps.some((st) => isObj(st) && isObj(st.choose) && Array.isArray(st.choose.where)
            && st.choose.where.some((w) => isObj(w) && typeof w.equals === 'string' && ID_TOKEN.test(w.equals)))) return 'id';
    }
    if (type !== 'tv' && !(record && record.checks && record.checks.runtime === false)) return 'runtime';
    return 'none';
}

/** 'series' for a tv title, else 'film'. */
function partOf(title) { return title && title.type === 'tv' ? 'series' : 'film'; }

/**
 * The parts a record needs fresh before it goes on. A json-source record: the
 * film test when accepts.movie is not false, the series test when accepts.tv.
 * Any other record, and a shipped json-source record (Atlantic, Silverline:
 * their tests have no series fixture yet), keeps one pass of either (the rule
 * before engine 2).
 */
function needFor(record) {
    if (record && record.type === 'json-source' && !require('./records').isShipped(record.id)) {
        const acc = (isObj(record.source) && isObj(record.source.accepts) && record.source.accepts) || {};
        const series = acc.tv === true;
        return { film: acc.movie !== false || !series, series };
    }
    return { either: true };
}

// The film and series parts of a stored result. A result kept before parts
// existed is one part, by its title.
function partsOf(result) {
    if (!result) return { film: null, series: null };
    if ('film' in result || 'series' in result) return { film: result.film || null, series: result.series || null };
    return partOf(result.title) === 'series' ? { film: null, series: result } : { film: result, series: null };
}
const partFresh = (p, hash, at) => Boolean(p && p.contentHash === hash && p.passed && p.videoBytes && at - p.at < DAY_MS);

/** The parts still missing a fresh pass: [] when this content may go on. */
function missingParts(result, hash, at = Date.now(), need = { either: true }) {
    if (!result || result.contentHash !== hash) return need.either ? ['film'] : ['film', 'series'].filter((k) => need[k]);
    const parts = partsOf(result);
    if (need.either) return partFresh(parts.film, hash, at) || partFresh(parts.series, hash, at) ? [] : ['film'];
    return ['film', 'series'].filter((k) => need[k] && !partFresh(parts[k], hash, at));
}

/** True when `result` lets this content go on: every part it needs passed, read real video, less than 24 h old. */
function freshPass(result, hash, at = Date.now(), need = { either: true }) {
    return missingParts(result, hash, at, need).length === 0;
}

/**
 * One part's result put together with the stored result of the same content.
 * The answer keeps the old top-level fields (those of this run) and adds
 * { film, series }. `passed` is true when every part run now passed.
 */
function combine(prev, runs, record) {
    const hash = runs[0].contentHash;
    const kept = prev && prev.contentHash === hash ? partsOf(prev) : { film: null, series: null };
    const parts = { ...kept };
    for (const r of runs) parts[partOf(r.title)] = { ...r, proof: r.proof || proofOf(record, r.title && r.title.type) };
    const last = runs[runs.length - 1];
    const first = parts[partOf(runs[0].title)];
    return { ...first, contentHash: hash, provider: last.provider, at: Math.max(...runs.map((r) => Number(r.at) || 0)),
        passed: runs.every((r) => r.passed && r.videoBytes), videoBytes: runs.every((r) => r.videoBytes),
        film: parts.film, series: parts.series };
}

module.exports = { runTest, contentHash, urlShape, scrub, freshPass, missingParts, needFor, partOf, proofOf, combine, isVideo, readMaster, readMedia,
    DEFAULT_TITLE, DEFAULT_SERIES, COSMETIC };
