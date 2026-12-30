'use strict';
// Known secret values out of error text and logs (engine 2 review B1, I2).
//
// The engine never puts a request address, a header or a body in an error
// (safeFetch names the host only). This is the second step: every path that
// returns or logs an engine error runs its text through scrubText, so a value
// a hook or a reader copied into a message still never leaves the server.
//
// Known values: the env PROVIDER_SECRET_* values of the server that produced
// the text (every one when no server is named; docs/provider-engine-spec.md 2.7), plus the
// values a caller passes (the engine passes what its deps gave it). A value
// under 8 characters is never matched (fix brief R3). Each value is matched
// raw and in the encodings the engine and HTTP use: URL (encodeURIComponent,
// encodeURI, form, lower-case hex, the WHATWG URL parser's normalised query,
// path and fragment forms, and each of those encoded twice), JSON string
// (\uXXXX and \/ escapes too), header (non-ASCII runs percent-encoded),
// base64 / base64url, and any base64 run that decodes to text holding the
// value (Basic user:secret).

const MARK = '[secret]';
const PREFIX = 'PROVIDER_SECRET_';
// Fix brief R3: a shorter value is refused where it is used (the engine names
// the variable) and never scrubbed, so it cannot damage normal text.
const MIN_LENGTH = 8;
const longEnough = (v) => typeof v === 'string' && v.trim() !== '' && v.length >= MIN_LENGTH;

/**
 * Every env PROVIDER_SECRET_* value of at least MIN_LENGTH characters. With
 * [refs], only PROVIDER_SECRET_<ref> for those refs.
 */
function envSecrets(env = process.env, refs = null) {
    const out = [];
    if (Array.isArray(refs)) {
        for (const r of refs) if (typeof r === 'string' && longEnough(env[`${PREFIX}${r}`])) out.push(env[`${PREFIX}${r}`]);
        return out;
    }
    for (const [k, v] of Object.entries(env)) if (k.startsWith(PREFIX) && longEnough(v)) out.push(v);
    return out;
}

/** The refs a record names in source.secrets. */
function refsOfRecord(record) {
    const s = record && record.source && record.source.secrets;
    // A string REF, or the object form's env REF (wave 1 K8).
    return s && typeof s === 'object' ? Object.values(s).map((r) => (r && typeof r === 'object' ? r.env : r)).filter((r) => typeof r === 'string') : [];
}

/**
 * The env values a text may be scrubbed with (fix brief R3: only the secrets
 * of the server that produced it). `who`: { record } or { provider: id } or
 * { refs }; none = every env value (text with no known owner).
 */
function envFor(who = {}) {
    if (!who || typeof who !== 'object') return envSecrets();
    if (Array.isArray(who.refs)) return envSecrets(process.env, who.refs);
    if (who.record) return envSecrets(process.env, refsOfRecord(who.record));
    if (who.provider !== undefined) {
        let rec = null;
        try { rec = require('./records').get(who.provider); } catch { rec = null; }
        return envSecrets(process.env, refsOfRecord(rec));
    }
    return envSecrets();
}

const lowerHex = (t) => t.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
const jsonAscii = (t, upper) => t.replace(/[\u007f-\uffff]/g, (c) => {
    const h = c.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${upper ? h.toUpperCase() : h}`;
});

function formsOf(v) {
    const s = String(v);
    const forms = new Set([s]);
    const add = (f) => { try { const x = f(); if (typeof x === 'string' && x.length >= MIN_LENGTH) forms.add(x); } catch { /* not encodable that way */ } };
    // URL encodings (encodeURIComponent, encodeURI, form) and the WHATWG URL
    // parser's normalised forms of each in a query, a path and a fragment.
    const url = [];
    const addUrl = (f) => { try { const x = f(); if (x) url.push(x); } catch { /* not encodable that way */ } };
    addUrl(() => s);
    addUrl(() => encodeURIComponent(s));
    addUrl(() => encodeURI(s));
    addUrl(() => new URLSearchParams({ a: s }).toString().slice(2));
    for (const u of url) {
        add(() => u);
        if (!/[#]/.test(u)) add(() => new URL(`https://h.example/?${u}`).search.slice(1));
        if (!/[?#\\]/.test(u) && !/(^|\/)\.\.?(\/|$)/.test(u)) add(() => new URL(`https://h.example/${u}`).pathname.slice(1));
        add(() => new URL(`https://h.example/#${u}`).hash.slice(1));
    }
    // Double URL encoding of every URL form.
    for (const f of [...forms]) if (f !== s) add(() => encodeURIComponent(f));
    // JSON string escapes: as JSON.stringify writes it, \uXXXX for non-ASCII (either case), \/ for /.
    const j = JSON.stringify(s).slice(1, -1);
    for (const x of [j, jsonAscii(j, false), jsonAscii(j, true)]) { add(() => x); add(() => x.replace(/\//g, '\\/')); }
    add(() => s.replace(/[^\x00-\x7f]+/g, (m) => encodeURIComponent(m)));
    add(() => Buffer.from(s, 'utf8').toString('base64'));
    add(() => Buffer.from(s, 'utf8').toString('base64').replace(/=+$/, ''));
    add(() => Buffer.from(s, 'utf8').toString('base64url'));
    for (const f of [...forms]) add(() => lowerHex(f));
    return [...forms];
}

/**
 * Every configured TMDB key (config tmdbApiKeys / tmdbApiKey, env TMDB_API_KEY and
 * TMDB_V3_KEY, the web host's name) and the served one. Scrubbed from every text, whoever wrote it:
 * a failed TMDB request's text once carried the key in its url (review 2026-12-30 L1).
 */
function tmdbKeys(env = process.env) {
    const out = [env.TMDB_API_KEY, env.TMDB_V3_KEY];
    try {
        const { config } = require('../../utils/config');
        if (config) out.push(config.tmdbApiKey, ...(Array.isArray(config.tmdbApiKeys) ? config.tmdbApiKeys : []));
        out.push(require('../../utils/tmdbKey').servedTmdbKey());
    } catch { /* no config here (a tool, the web host): the env names still count */ }
    return out.filter(longEnough).map((v) => v.trim());
}

/** The known values for a call: the env values for `who`, the TMDB keys, then the caller's. */
function valuesFor(extra = [], who = {}) {
    return [...new Set([...envFor(who), ...tmdbKeys(), ...(extra || [])].filter(longEnough))];
}

// A key-like query value in a url (api_key, token, sig, ...): the value becomes [secret]; the
// host, the path, the name and the rest of the text stay (review 2026-12-30 L1).
const KEY_QUERY = /([?&](?:api[_-]?key|apikey|key|keys|token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth|authorization|sig|signature|secret|client[_-]?secret|password|passwd|pwd|session|sessionid|jwt|bearer|x-amz-signature|x-amz-credential|x-amz-security-token|policy|key-pair-id)=)[^&\s'"#<>)]+/gi;
/** The text with every key-like query value in a url replaced by [secret]. */
function scrubQueryKeys(text) {
    return String(text == null ? '' : text).replace(KEY_QUERY, (m, name) => `${name}${MARK}`);
}

/** Every form of every value, longest first. */
function needlesOf(values) {
    const all = new Set();
    for (const v of values) for (const f of formsOf(v)) all.add(f);
    return [...all].sort((a, b) => b.length - a.length);
}

// A base64 run that may wrap a secret with other text (Basic user:secret):
// decoded and searched for the raw value.
const B64_RUN = /[A-Za-z0-9+/_-]{12,}={0,2}/g;
function decodedHolds(run, values) {
    let text;
    try { text = Buffer.from(run.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return false; }
    return values.some((v) => text.includes(v));
}

/** The text with every known secret value (raw or encoded) replaced by [secret]. */
function scrubText(text, extra = [], who = {}) {
    let out = scrubQueryKeys(text);
    const values = valuesFor(extra, who);
    if (!values.length) return out;
    for (const n of needlesOf(values)) if (out.includes(n)) out = out.split(n).join(MARK);
    return out.replace(B64_RUN, (m) => (decodedHolds(m, values) ? MARK : m));
}

/** True when the text holds a known secret value, raw or encoded. */
function holdsSecret(text, extra = [], who = {}) {
    const t = String(text == null ? '' : text);
    const values = valuesFor(extra, who);
    if (!values.length) return false;
    if (needlesOf(values).some((n) => t.includes(n))) return true;
    return (t.match(B64_RUN) || []).some((m) => decodedHolds(m, values));
}

/** The same error, its message and stack scrubbed in place. Non-errors pass through. */
function scrubError(e, extra = [], who = {}) {
    if (!e || typeof e !== 'object') return e;
    try {
        if (typeof e.message === 'string') e.message = scrubText(e.message, extra, who);
        if (typeof e.stack === 'string') e.stack = scrubText(e.stack, extra, who);
    } catch { /* a frozen error: its text was set by code that holds no secret */ }
    return e;
}

/** A JSON-safe value (a test result) with every string scrubbed. */
function scrubDeep(value, extra = [], who = {}) {
    if (typeof value === 'string') return scrubText(value, extra, who);
    if (Array.isArray(value)) return value.map((v) => scrubDeep(v, extra, who));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v, extra, who)]));
    return value;
}

module.exports = { scrubText, scrubError, scrubDeep, holdsSecret, envSecrets, scrubQueryKeys, tmdbKeys, MARK, MIN_LENGTH };
