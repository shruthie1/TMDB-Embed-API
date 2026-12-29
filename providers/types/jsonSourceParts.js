'use strict';
// json-source parts: pure helpers the validators (json-source.js, jsonSourceRequestsCheck.js,
// jsonSourceBlocksCheck.js), the flow (jsonSourceFlow.js) and the blocks
// (jsonSourceBlocks.js) share. This file requires no other engine file, so there is
// no require cycle between them.

const template = require('./template');
const { knownLanguage, canonicalLanguage } = require('../../utils/streamSchema');
const { scrubText, holdsSecret, MIN_LENGTH: SECRET_MIN } = require('../../lib/providers/secretScrub');

// The newest source.engine this server runs. source.engine stays the stored key.
const ENGINE_VERSION = 3;
// The engine a new admin record opens with. Stays 2 until an engine 3 block is built.
const FORM_ENGINE = 2;
const ENGINE_DEFAULTS = Object.freeze({ budgetMs: 12000, stepTimeoutMs: 10000 });
const HEAD_BYTES = 65535;
const TEXT_MAX = 1024 * 1024;
// A playlist read (master, media playlist, length read): a long film's media playlist nears 1 MiB (906,121 bytes
// recorded). Up to 4 MiB it is read whole; past that it is cut (read.cut) and its row stays without a length.
const PLAYLIST_MAX = 4 * 1024 * 1024;
const FILES_MAX = 40;
const MASTERS_MAX = 8;
const DEFAULT_STATUSES = Object.freeze({ notListed: [404], throttled: [429], expired: [] });
const LIMIT_RANGE = Object.freeze({ budgetMs: [1000, 20000], stepTimeoutMs: [500, 15000] });
const clampLimit = (k, v) => Math.min(LIMIT_RANGE[k][1], Math.max(LIMIT_RANGE[k][0], v));
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const PATH = /^(?:[A-Za-z0-9_$-]{1,40})(?:\.[A-Za-z0-9_$-]{1,40}){0,7}$/;
const QUALITY_WORD = /^(2160|1440|1080|720|480|360)$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '');
const asciiLower = (s) => s.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
const notListed = (why) => ({ notListed: true, ...(why ? { why } : {}) });

/** The value at a dotted path ('' = the object itself). Own keys only; numbers index arrays. */
function at(obj, dotted) {
    if (dotted === '' || dotted == null) return obj;
    let cur = obj;
    for (const k of String(dotted).split('.')) {
        if (cur == null || typeof cur !== 'object' || FORBIDDEN.has(k)) return undefined;
        if (!Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
        cur = cur[k];
    }
    return cur;
}
/** A path spec for this title type: a string, or { movie, tv }. */
const pathFor = (spec, type) => (spec && typeof spec === 'object' ? spec[type] : spec);
const firstOf = (obj, paths) => {
    for (const p of [].concat(paths || [])) { const v = at(obj, p); if (v != null && String(v).trim() !== '') return v; }
    return null;
};
const httpsUrl = (v) => { try { const u = new URL(String(v)); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; } };
/** The link as the site wrote it, when it is a plain https address; else null. */
const httpsLink = (v) => (typeof v === 'string' && httpsUrl(v) ? v : null);

/** Spec 3.2: the string form of a JSON value; null for blank, objects and arrays. */
function str(v) {
    if (typeof v === 'string') return v.trim() === '' ? null : v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return null;
}
/** Spec 3.2: season and episode compare. */
const sameNumber = (a, b) => {
    const x = String(a == null ? '' : a).trim(); const y = String(b == null ? '' : b).trim();
    return /^\d+$/.test(x) && /^\d+$/.test(y) && Number(x) === Number(y);
};
const sameText = (a, b) => a != null && b != null && asciiLower(String(a).trim()) === asciiLower(String(b).trim());

/** The page's RSC text (all self.__next_f.push string records joined), or null. */
function rscText(html) {
    const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
    let m; let out = ''; let any = false;
    while ((m = re.exec(String(html || '')))) {
        try { out += JSON.parse(m[1]); any = true; } catch { /* a record that is not a JSON string */ }
    }
    return any ? out : null;
}
/** The JSON object that starts at text[i] ('{'), parsed, or null. */
function objectAt(text, i0) {
    if (text[i0] !== '{') return null;
    let depth = 0; let inStr = false;
    for (let i = i0; i < text.length; i++) {
        const c = text[i];
        if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(i0, i + 1)); } catch { return null; } }
    }
    return null;
}

/** At most `max` files in the site's order. When some must go, Telugu stays first, then one file of every language. */
function keepFiles(links, max, log, noun = 'files') {
    if (links.length <= max) return links;
    const langs = new Set();
    const rank = new Map(links.map((l) => {
        const said = String(l.language || '').trim();
        const language = knownLanguage(said) || said.toLowerCase();
        const first = !langs.has(language); langs.add(language);
        return [l, language === 'Telugu' ? 0 : first ? 1 : 2];
    }));
    const kept = new Set([...links].sort((a, b) => rank.get(a) - rank.get(b)).slice(0, max));
    log(`${links.length} ${noun}, kept ${max}: Telugu, then one per language, then the rest`);
    return links.filter((l) => kept.has(l));
}
const shapeError = (label) => new Error(`${label} answer shape changed`);

/** Subtitle files from raw items: https only, no repeats (engine 1). */
function subtitlesOf(list, spec = {}) {
    const out = [];
    for (const s of Array.isArray(list) ? list : []) {
        if (!s || typeof s !== 'object') continue;
        const url = httpsUrl(firstOf(s, spec.url || ['url']));
        if (!url || out.some((x) => x.url === url)) continue;
        const code = firstOf(s, spec.language);
        const hint = firstOf(s, spec.languageHint);
        const label = String(firstOf(s, spec.label || ['label']) || '').trim() || null;
        const lang = (code && canonicalLanguage(code)) || knownLanguage(hint) || knownLanguage(label) || label || (code && String(code)) || `Subtitle ${out.length + 1}`;
        out.push({ url, lang, label: label || lang, id: `${spec.idPrefix || 'sub'}-${out.length}` });
    }
    return out;
}

/** Spec 3.4: a link as written when absolute https, else resolved against base. */
function resolveLink(raw, base) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    if (httpsLink(raw)) return raw;
    if (!base) return null;
    try {
        const u = new URL(raw, base);
        return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
    } catch { return null; }
}

/** Subtitle files from raw items, relative links against base: https only, no repeats (engine 2 and 3). */
function subtitlesOf2(list, spec = {}, base = null, start = []) {
    const out = start.map((s) => ({ ...s }));
    for (const s of Array.isArray(list) ? list : []) {
        if (!s || typeof s !== 'object') continue;
        const raw = firstOf(s, spec.url || ['url']);
        const url = httpsUrl(raw) || resolveLink(raw == null ? null : String(raw), base);
        // subtitles.asListed (a step part's key): repeats kept, the label as written, ids by place.
        if (spec.asListed === true) { listedSubtitle(out, s, spec, httpsLink(raw) || url); continue; }
        if (!url || out.some((x) => x.url === url)) continue;
        // Wave 2 W9: filesOnly drops playlists; bareLabel names the language without copy number or tail.
        if (spec.filesOnly === true && require('./jsonSourceKeys').isPlaylistUrl(url)) continue;
        const code = firstOf(s, spec.language);
        const hint = firstOf(s, spec.languageHint);
        const label = String(firstOf(s, spec.label || ['label']) || '').trim() || null;
        const lang = (spec.bareLabel === true ? require('./jsonSourceKeys').bareLanguage(code, label) : null)
            || (code && canonicalLanguage(code)) || knownLanguage(hint) || knownLanguage(label) || label || (code && String(code)) || `Subtitle ${out.length + 1}`;
        out.push({ url, lang, label: label || lang, id: `${spec.idPrefix || 'sub'}-${out.length}` });
    }
    return out;
}

function listedSubtitle(out, item, spec, url) {
    if (!url) return;
    const label = firstOf(item, spec.label || ['label']);
    out.push({ url, lang: (label && String(label)) || `Subtitle ${out.length + 1}`, id: `${spec.idPrefix || 'sub'}-${out.length}` });
}

/** File tags -> { audio, languages }, or null. `und` and other non-languages stay null. */
function shapeTags(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    const audio = tracks.map((t) => ({ language: (t.language && canonicalLanguage(t.language)) || null, name: null, channels: t.channels || null, codec: t.codec || null }));
    return { audio, languages: [...new Set(audio.map((a) => a.language).filter(Boolean))] };
}

function fileRow(record, link, said, subtitles, tags, headers) {
    const { original, audioName } = said;
    const language = original ? null : (said.language && knownLanguage(said.language)) || null;
    const languages = original ? (tags ? tags.languages : []) : language ? [language] : [];
    const audio = original && tags ? tags.audio.map((a) => ({ ...a, name: 'Original' })) : [{ language, name: audioName, channels: null, codec: null }];
    const stated = Number((/\b(2160|1440|1080|720|480|360)p\b/i.exec(String(link.quality || '')) || [])[1]) || 0;
    const quality = stated ? `${stated}p` : 'Auto';
    const codec = String(link.codec || '');
    return {
        name: `${record.label} | ${quality} | ${audioName}`,
        title: `${record.label} · ${audioName}${languages.length && languages[0] !== audioName ? ` (${languages.join('/')})` : ''}`,
        url: link.url, provider: record.id, quality, container: 'mp4',
        languages, audio, selectableAudio: false,
        ...(original && tags && languages.length ? { languageSource: 'mp4-tag' } : {}),
        levels: stated ? [{ height: stated, quality, bandwidth: 0, codecs: null }] : [],
        ...(/^(h264|avc)/i.test(codec) ? { videoCodec: 'avc' } : /^(h265|hevc)/i.test(codec) ? { videoCodec: 'hevc' } : {}),
        subtitles: subtitles.map((s) => ({ ...s })),
        headers: { ...headers },
    };
}
const heightOf = (r) => Number(String(r.quality).replace(/p$/, '')) || 0;
// `wait`: the seconds the record's gate.coolDown gives (jsonSourceBlocks throttleWait); absent = Retry-After or 60.
const throttled = (label, what, res, wait) => Object.assign(new Error(`${label} ${what} HTTP ${res.status}`),
    { status: res.status, throttleScope: 'provider', retryAfter: wait || Number(res.retryAfter) || 60 });

/**
 * The origins a record itself lists (fix brief C2, R2: scheme, host and port):
 * source.base, every request address written as https://<host>[:port], and
 * hostRoutes (https, port 443). A host that a {v.*} value fills in comes from
 * an answer and is not listed.
 */
function listedOrigins(rec) {
    const src = (rec && rec.source) || {};
    const out = new Set();
    const add = (u) => { try { out.add(new URL(u).origin); } catch { /* not an address */ } };
    const literal = (t) => {
        const m = typeof t === 'string' ? /^https:\/\/([^/?#]*)/.exec(t) : null;
        if (m && !m[1].includes('{')) add(`https://${m[1]}/`);
    };
    const spec = (v) => { if (isObj(v)) { literal(v.movie); literal(v.tv); } else literal(v); };
    if (typeof src.base === 'string') add(src.base);
    spec(src.requestUrls);
    for (const step of Array.isArray(src.requests) ? src.requests : []) spec(step && step.url);
    if (isObj(src.subtitles) && isObj(src.subtitles.request)) spec(src.subtitles.request.url);
    for (const h of (rec && rec.hostRoutes) || []) if (h && typeof h.host === 'string') add(`https://${h.host}/`);
    return out;
}

/** The error with the request address replaced by its host (review B1: a reader may copy the address in). */
function withoutAddress(e, url) {
    if (!e || typeof e !== 'object' || typeof e.message !== 'string' || !url) return e;
    let host = '?';
    try { host = new URL(url).host; } catch { /* not a URL: nothing to replace but the text itself */ }
    const strip = (t) => t.split(url).join(host);
    try {
        if (e.message.includes(url)) e.message = strip(e.message);
        if (typeof e.stack === 'string' && e.stack.includes(url)) e.stack = strip(e.stack);
    } catch { return Object.assign(new Error(strip(e.message)), { code: e.code, status: e.status }); }
    return e;
}

// ---- secrets (engine 2 and 3; s is the title state from the flow's setup) -------------------

/**
 * One source.secrets entry's value (wave 1 K8). A REF string: env PROVIDER_SECRET_<REF>
 * (d.secret). { from: 'healField', field, index, env }: the record's config field (heal,
 * then remote, then built-in, then the record's own config block; d.healValue), element
 * `index` of a list (a string is index 0 only); not a string of at least SECRET_MIN
 * characters there: env `env`. Neither: null (the caller's missing-secret error).
 * Wave 3 `bytes`: a value of another UTF-8 length fails the shape check and is ignored: a
 * healed or remote value falls back to the record's own config value, then env.
 */
const shapeOk = (entry, v) => !Number.isInteger(entry.bytes) || Buffer.byteLength(v, 'utf8') === entry.bytes;
function secretValue(rec, entry, d) {
    if (typeof entry === 'string') return d && d.secret ? d.secret(entry) : null;
    if (!isObj(entry)) return null;
    const idx = Number.isInteger(entry.index) ? entry.index : 0;
    const fallback = rec && isObj(rec.config) ? rec.config[entry.field] : undefined;
    let v = null;
    try { v = d && d.healValue ? d.healValue(rec.id, entry.field, fallback) : fallback; } catch { v = null; }
    const pick = (x) => { const o = Array.isArray(x) ? x[idx] : (idx === 0 ? x : undefined); return typeof o === 'string' && o.trim() && o.length >= SECRET_MIN && shapeOk(entry, o) ? o : null; };
    const one = pick(v) || (Number.isInteger(entry.bytes) && v !== fallback ? pick(fallback) : null);
    if (one) return one;
    return typeof entry.env === 'string' && d && d.secret ? d.secret(entry.env) : null;
}

/** The secret values a record's deps give: scrubbed from every error and log line (review B1). */
function secretValuesOf(rec, d) {
    // Private config fields are scrubbed and guarded as the record's own secrets.
    const privates = require('../../lib/providers/privateConfig').valuesOf(rec);
    if (!d || (!d.secret && !d.healValue)) return privates;
    const own = Object.values((rec && rec.source && rec.source.secrets) || {}).map((entry) => { try { return secretValue(rec, entry, d); } catch { return null; } })
        .filter((v) => typeof v === 'string' && v.trim() && v.length >= SECRET_MIN);
    return [...own, ...privates];
}
// Fix brief R3: scrubbed with this record's own secrets only (its deps values and its env refs).
const clean = (rec, text, d) => scrubText(text, secretValuesOf(rec, d), { record: rec });
/** The record's own secret values: what this title filled in and what its deps give (fix brief R1, R2). */
function ownSecrets(s) { return [...new Set([...secretValuesOf(s.rec, s.d), ...(s.secretValues || [])])]; }
/** True when a request (url, header values, body) holds one of the record's own secret values, in any form. */
function carriesSecret(s, req) {
    const values = ownSecrets(s);
    if (!values.length) return false;
    return [req.url, ...Object.values(req.headers || {}), req.body].some((t) => typeof t === 'string' && holdsSecret(t, values, { refs: [] }));
}
/** True when a public item (row, link, subtitle) holds one of the record's own secret values, in any form (fix brief R1). */
function itemHolds(s, item) {
    const values = ownSecrets(s);
    return values.length > 0 && holdsSecret(JSON.stringify(item), values, { refs: [] });
}
/** Throws unless the record itself lists the origin of [url]: scheme, host and port (fix brief C2, R2). */
function secretHostOk(s, step, url) {
    let u = null;
    try { u = new URL(url); } catch { /* not a URL: the reader refuses it */ }
    if (u && listedOrigins(s.rec).has(u.origin)) return;
    throw Object.assign(new Error(`${s.label} ${step.name}: a secret is never sent to ${(u && u.host) || '?'}, a host the record does not list`), { code: 'ESECRETHOST' });
}

function checkedHeaders(s, h) {
    if (!isObj(h)) throw shapeError(s.label);
    const out = {};
    for (const [k, v] of Object.entries(h)) {
        if (typeof v !== 'string' || !/^[A-Za-z0-9-]{1,40}$/.test(k)) throw shapeError(s.label);
        if (/[\r\n]/.test(v)) throw new Error(`${s.label} header ${k} has a line break`);
        out[k] = v;
    }
    return out;
}

/** `v.<name>` for each page value of this record's parts (empty without parts). */
function pageNames(s) {
    const steps = require('./jsonSourceSteps');
    return new Set(steps.on(s) ? steps.pageValues(s.source).map((n) => `v.${n}`) : []);
}

/** Headers with their templates filled from st.lookup (builtinsOnly: no {v.*} or {secret.*}). */
function fillHeaders(s, st, h, builtinsOnly = false) {
    const out = {};
    // A part's page values ({v.<name>}, never secrets) may fill a playback header too.
    const page = builtinsOnly && Object.values(h || {}).some((v) => String(v).includes('{v.')) ? pageNames(s) : null;
    for (const [k, v] of Object.entries(h || {})) {
        let filled;
        try {
            filled = v.includes('{') ? template.fillV2(v, builtinsOnly ? (n) => (n.includes('.') && !(page && page.has(n)) ? null : st.lookup(n)) : st.lookup, 'raw') : v;
        } catch (e) {
            // P0b: with step parts on, a header whose {v.<name>} value is blank or did not come (a session
            // token) is left out, as the server code it replaces did. Without parts the step fails as before.
            if (e && e.code === 'TEMPLATE_VALUE' && String(e.placeholder).startsWith('v.') && require('./jsonSourceSteps').on(s)) continue;
            throw e;
        }
        if (/[\r\n]/.test(filled)) throw new Error(`${s.label} header ${k} has a line break`);
        // Spec 9 F4: non-ASCII text in a header is sent percent-encoded (UTF-8), the same in Node and Kotlin.
        out[k] = filled.replace(/[^\x00-\x7f]+/g, (m) => encodeURIComponent(m));
    }
    return out;
}

// ---- default deps ---------------------------------------------------------------------------

const defaultDeps = () => ({
    read: (url, opts) => {
        const sf = require('../../lib/providers/safeFetch');
        // Engine 2 only: a POST through a reader that cannot send a body would
        // go out as a bodiless request. Refused until safeFetch.read sends one.
        if (opts && opts.method && opts.method !== 'GET' && !sf.read.acceptsBody) {
            return Promise.reject(new Error('POST needs a reader that sends a body'));
        }
        return sf.read(url, opts);
    },
    imdbOf: (type, tmdbId) => require('../../utils/tmdb').resolveImdbId(type, tmdbId),
    // Engine 2: {title} {year}. TMDB title (film) or name (series), first 4 of the date.
    // Wave 3: null only for TMDB's own answer that it has no such title (HTTP 404 or no title in a
    // 200); a failed lookup (timeout, reset, 429, 5xx, a body that is not JSON) throws its own error.
    titleInfo: async (type, tmdbId) => {
        let d;
        try { d = await require('../../utils/tmdb').getDetails(type === 'movie' ? 'movie' : 'tv', tmdbId); } catch (e) {
            if (e && e.tmdbStatus === 404) return null;
            throw e;
        }
        if (!d) return null;
        return { title: (type === 'movie' ? d.title : d.name) || null, year: String((type === 'movie' ? d.release_date : d.first_air_date) || '').slice(0, 4) || null };
    },
    // Wave 4: TMDB's whole details answer for step parts (same request and cache as titleInfo);
    // null only for TMDB's own 404, any other failure throws.
    titleDetails: async (type, tmdbId) => {
        try { return (await require('../../utils/tmdb').getDetails(type === 'movie' ? 'movie' : 'tv', tmdbId)) || null; } catch (e) {
            if (e && e.tmdbStatus === 404) return null;
            throw e;
        }
    },
    // Engine 2: source.secrets values, from env PROVIDER_SECRET_<REF>. Never logged.
    secret: (ref) => process.env[`PROVIDER_SECRET_${ref}`] || null,
    // Engine 3 (wave 1 K8): a secret's config field, heal then remote then built-in, else the record's config block.
    // Wave 2 W3: a key under test in a heal run wins over the stored value.
    healValue: (id, field, fallback) => require('../../lib/selfheal/keys').trial(id, field) || require('../../lib/selfheal/config').cfg(id, field, fallback),
    // Wave 2 W6, W7, W8: byte check, file tags and late answers (lib/media).
    verifyBytes: (row, o) => (o && o.fresh ? require('../../lib/media/segmentVerify').verifyOne(row) : require('../../lib/media/segmentVerify').cachedVerify(row)),
    forgetBytes: (url) => require('../../lib/media/segmentVerify').forgetVerify(url),
    tsCached: (text, url) => require('../../lib/media/tsLanguages').cachedSegmentLanguages(text, url),
    tsProbe: (text, url, headers) => require('../../lib/media/tsLanguages').probeSegmentLanguages(text, url, headers),
    later: (id, tmdbId, work) => require('../../lib/media/languagesLater').later(id, tmdbId, work),
    subtitlesWithin: (o) => require('../../lib/media/languagesLater').subtitlesWithin(o),
    pinnedBase: (id) => { const u = require('../../utils/upstreamBase'); return typeof u.pinned === 'function' ? u.pinned(id) : null; },
    runtimeMinutes: (tmdbId) => require('../../lib/selfheal/proof').runtimeMinutes(tmdbId),
    cachedTags: (url) => require('../../lib/media/mp4AudioProbe').cachedAudioTracks(url),
    // True on a host where work after the answer is lost (lib/media/tagHost): tag reads are waited for in the call.
    tagsInCall: () => require('../../lib/media/tagHost').finishInCall(),
    // Why a file's mp4 tags still need ffprobe after the JS read (lib/media/mp4AudioProbe), else null.
    tagsUnread: (url) => require('../../lib/media/mp4AudioProbe').unreadReason(url),
    probeLater: (id, tmdbId, cold) => require('../../lib/media/languagesLater').later(id, tmdbId, async () => {
        const { probeAudioTracks } = require('../../lib/media/mp4AudioProbe');
        const changed = [];
        await Promise.all(cold.map(async ({ row, url }) => {
            const tags = shapeTags(await probeAudioTracks(url, {}).catch(() => null));
            if (!tags) return;
            row.audio = tags.audio.map((a) => ({ ...a, name: 'Original' }));
            if (tags.languages.length) { row.languages = tags.languages; row.languageSource = 'mp4-tag'; }
            changed.push(row);
        }));
        return changed;
    }),
    // P0b C2 (step parts): a raw GET or HEAD with a body stream (a web Response, as global fetch gives), https
    // only, through the address guard on every hop; redirects are followed here, each hop checked again.
    fetch: (url, init) => guardedFetch(url, init),
    // Wave 4: the read of a record with source.exactHeaders (plainRead).
    readExact: (url, opts) => plainRead(url, opts),
    // P0b C2: the mp4 tag probe with headers (lib/media/mp4AudioProbe), for a public https address only.
    probeTags: async (url, headers) => {
        if (!httpsUrl(url)) throw Object.assign(new Error('refused address: https only'), { code: 'EBADSCHEME' });
        if (await require('../../lib/net/addressGuard').refusesUrl(url)) throw Object.assign(new Error('refused address: not a public address'), { code: 'EPRIVATEADDR' });
        return require('../../lib/media/mp4AudioProbe').probeAudioTracks(url, headers || {});
    },
    now: () => Date.now(),
});

/** P0b C2: deps.fetch. GET or HEAD, at most 5 redirects; another origin drops credential headers (safeFetch.nextHop). */
async function guardedFetch(url, { method = 'GET', headers = {}, signal } = {}) {
    const sf = require('../../lib/providers/safeFetch');
    const guard = require('../../lib/net/addressGuard');
    if (method !== 'GET' && method !== 'HEAD') throw new Error('deps.fetch: GET or HEAD only');
    let at = String(url);
    let h = { ...headers };
    for (let hop = 0; hop <= 5; hop++) {
        if (!sf.schemeOk(at)) throw Object.assign(new Error('refused address: https only'), { code: 'EBADSCHEME' });
        const res = await guard.guardedFetch(at, { method, headers: h, redirect: 'manual', ...(signal ? { signal } : {}) });
        const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        if (!loc) return res;
        const next = new URL(loc, at).href;
        try { if (res.body) await res.body.cancel(); } catch { /* drained */ }
        ({ headers: h } = sf.nextHop({ status: res.status, method, headers: h, from: at, to: next }));
        at = next;
    }
    throw Object.assign(new Error('too many redirects'), { code: 'EREDIRECTS' });
}

/**
 * Wave 4 (source.exactHeaders): the json-source read through the built-in fetch, so a request carries only the
 * headers the record names (the node-fetch reader adds Accept and Accept-Encoding). Same answer shape as
 * safeFetch.read; GET or HEAD; every hop checked (address guard, https, safeFetch.nextHop credential rule).
 */
async function plainRead(url, { headers = {}, signal, timeoutMs, bytes = false, maxBytes, cut = false, method = 'GET', followRedirects, secretValues } = {}) {
    if (method !== 'GET' && method !== 'HEAD') throw Object.assign(new Error('exact headers: GET or HEAD only'), { code: 'EBADMETHOD' });
    const sf = require('../../lib/providers/safeFetch');
    const guard = require('../../lib/net/addressGuard');
    const host = (u) => { try { return new URL(u).host; } catch { return '?'; } };
    const all = AbortSignal.any([AbortSignal.timeout(Number(timeoutMs) || 10000), ...(signal ? [signal] : [])]);
    let at = String(url);
    let h = { ...headers };
    for (let hop = 0; hop <= 5; hop++) {
        if (!sf.schemeOk(at)) throw Object.assign(new Error('refused address: https only'), { code: 'EBADSCHEME' });
        const res = await guard.guardedFetch(at, { method, headers: h, redirect: 'manual', signal: all });
        const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        const retryAfter = res.headers.get('retry-after');
        if (loc && followRedirects === false) { try { if (res.body) await res.body.cancel(); } catch { /* drained */ } return { status: res.status, text: '', retryAfter, url: at, location: loc }; }
        if (loc) {
            const next = new URL(loc, at).href;
            try { if (res.body) await res.body.cancel(); } catch { /* drained */ }
            ({ headers: h } = sf.nextHop({ status: res.status, method, headers: h, from: at, to: next, secretValues: secretValues || [] }));
            at = next;
            continue;
        }
        const max = Number(maxBytes) || (bytes ? 65536 : TEXT_MAX);
        const chunks = []; let size = 0;
        if (res.body) {
            for await (const c of res.body) { chunks.push(Buffer.from(c)); size += c.length; if (size > max) break; }
        }
        const buf = Buffer.concat(chunks);
        if (bytes) return { status: res.status, bytes: buf.subarray(0, max), retryAfter, url: at };
        if (buf.length > max && cut) return { status: res.status, text: sf.cutText(buf, max), retryAfter, url: at, cut: true };
        if (buf.length > max) throw Object.assign(new Error(`answer larger than ${max} bytes (${host(url)})`), { code: 'ETOOBIG' });
        return { status: res.status, text: buf.toString('utf8'), retryAfter, url: at };
    }
    throw Object.assign(new Error(`too many redirects (${host(url)})`), { code: 'EREDIRECTS' });
}

module.exports = {
    ENGINE_VERSION, FORM_ENGINE, ENGINE_DEFAULTS, HEAD_BYTES, TEXT_MAX, PLAYLIST_MAX, FILES_MAX, MASTERS_MAX, DEFAULT_STATUSES, LIMIT_RANGE, clampLimit,
    FORBIDDEN, PATH, QUALITY_WORD, isObj, blank, notListed, at, pathFor, firstOf, httpsUrl, httpsLink, str, sameNumber, sameText,
    rscText, objectAt, keepFiles, shapeError, subtitlesOf, subtitlesOf2, resolveLink, shapeTags, fileRow, heightOf, throttled,
    listedOrigins, withoutAddress, secretValue, secretValuesOf, clean, ownSecrets, carriesSecret, itemHolds, secretHostOk, checkedHeaders, fillHeaders,
    defaultDeps,
};
