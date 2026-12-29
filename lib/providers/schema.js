'use strict';
// Input checks for admin writes (docs/provider-architecture.md, sections 1 and 9).
//
//   validateCreate(input)            a new custom provider (data types only)
//   validateChanges(record, changes) an edit of an existing record
//
// Both resolve { ok: true, value } or { ok: false, errors: [{ field, error }] }.
// Rules:
//   - unknown fields are refused; id ^[a-z0-9]{2,30}$; label 1 to 40 characters, plain text
//   - URLs https only and public addresses only (lib/net/addressGuard.js); the
//     fetch path checks again at every hop (lib/providers/safeFetch.js)
//   - template placeholders only from providers/types/template.js
//   - patterns up to 300 characters, must compile, and must not be slow
//     (lib/providers/patternCheck.js)
//   - header names and values without line breaks, no Cookie or Authorization,
//     no header the HTTP layer or the engine owns (Host, Content-Length,
//     Transfer-Encoding, Connection, Range, Content-Type: review F9), no value
//     that looks like a secret
//   - no secret inside free text either (User-Agent, label, group, notes):
//     looksSecretText; and every string of a save is swept (secretFields)
//   - a custom provider's `hostRoutes`: host entries only, the shipped checks (review F2)
//   - needsProxy true needs a reason from PROXY_REASONS; limits clamped;
//     order a whole number 1 to 999 or empty
//   - a shipped provider: only SHIPPED_EDITABLE fields. Its code stays as shipped;
//     `config` and `source` take only the settings in lib/providers/configFields.js,
//     as { field: value }, null puts the shipped value back; `hostRoutes` takes
//     host entries, and its shipped pattern entries only unchanged
//
// template.js is a leaf module with no imports, read here so the admin form and
// the runner know the same placeholders.

const template = require('../../providers/types/template');
const { checkPatterns, nestedRepeat } = require('./patternCheck');

const ID = /^[a-z0-9]{2,30}$/;
const STATES = Object.freeze(['off', 'testing', 'on']);
const DATA_TYPES = Object.freeze(['embed-hls', 'catalogue-hls', 'linked', 'json-source']);
// What admin can create. json-source opened with engine version 2 (docs/provider-framework.md section 6).
const createTypes = () => [...DATA_TYPES];
const PROXY_REASONS = Object.freeze(['referer_required', 'user_agent_bound', 'cors_blocked', 'ip_bound', 'needs_repackaging']);
// records.js holds the list: it filters stored shipped rows with it on load (review F10).
const { SHIPPED_EDITABLE } = require('./records');
const CUSTOM_FIELDS = Object.freeze(['id', 'label', 'group', 'type', 'state', 'order', 'favourite', 'needsProxy', 'proxyReason', 'surfaces', 'limits', 'checks', 'source', 'hostRoutes']);
const CUSTOM_EDITABLE = Object.freeze(CUSTOM_FIELDS.filter((f) => f !== 'id' && f !== 'type'));
// segmentTimeoutMs starts at 5000: installed apps ignore a smaller value (android RouteTable SEGMENT_MIN_MS).
const LIMITS = Object.freeze({ budgetMs: [1000, 20000], stepTimeoutMs: [500, 15000], cooldownMs: [0, 3600000], segmentTimeoutMs: [5000, 60000] });
const PATTERN_MAX = 300;
const TEXT_MAX = 300;

// Per type: source fields and what kind each is.
const SOURCE = Object.freeze({
    'embed-hls': { base: 'url', userAgent: 'agent', pageUrls: 'templates', hlsPatterns: 'patterns', seasonsPatterns: 'patterns',
        seasons: 'fieldMap', notListedStatus: 'statuses', subtitles: 'subtitles', budgetMs: 'limit', stepTimeoutMs: 'limit' },
    'catalogue-hls': { catalogue: 'url', base: 'url', userAgent: 'agent', entryUrls: 'templates', tvEntry: 'tvEntry',
        masterHeaders: 'headers', rejectLinkPatterns: 'patterns', primaryFolder: 'folder', extraFolders: 'folders',
        extraPolicyPattern: 'pattern', extraNeedsPattern: 'pattern', budgetMs: 'limit', stepTimeoutMs: 'limit' },
    linked: { base: 'url', directUrls: 'templates', linkFinderServer: 'pattern', keyParam: 'param', listedPattern: 'placeholderPattern',
        cataloguePage: 'cataloguePage', budgetMs: 'limit', stepTimeoutMs: 'limit' },
});
const REQUIRED = Object.freeze({
    'embed-hls': ['base', 'pageUrls'], 'catalogue-hls': ['catalogue', 'base', 'entryUrls'], linked: ['base', 'directUrls', 'linkFinderServer', 'cataloguePage'],
    // requestUrls (engine 1) or requests (engine 2): the engine's checkSource says which.
    'json-source': ['engine', 'accepts', 'base', 'output', 'fields'],
});

const BAD_HEADERS = /^(cookie|set-cookie|authorization|proxy-authorization)$/i;
// Set by the HTTP layer or the engine, never by a record (review F9).
const OWNED_HEADERS = /^(host|content-length|transfer-encoding|connection|range|content-type)$/i;
const SECRET_NAME = /key|token|secret|passw|session|signature|auth|cookie|bearer|credential/i;
// A long run of hex or base64 with no scheme, a JWT, or a bearer value: a secret, not a host or a path.
const SECRET_VALUE = /(^(?![a-z]+:\/\/)[A-Za-z0-9+/=_-]{32,}$)|(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})|(^bearer\s)/i;
const LINE_BREAK = /[\r\n\u2028\u2029]/;
const CONTROL = /[\u0000-\u001f\u007f]/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const plainText = (v, max) => typeof v === 'string' && v.trim() === v && v.length >= 1 && v.length <= max
    && !CONTROL.test(v) && !/[<>]/.test(v);

/** True when a string looks like a secret (alone, or as a query value). */
function looksSecret(v) {
    if (typeof v !== 'string') return false;
    if (SECRET_VALUE.test(v)) return true;
    const q = v.indexOf('?');
    if (q < 0) return false;
    return [...new URLSearchParams(v.slice(q + 1))].some(([k, x]) => (SECRET_NAME.test(k) && x && !x.startsWith('{')) || SECRET_VALUE.test(x));
}

// Inside any text: a JWT, "bearer" and a long token, or a secret name set to a
// value with a digit. A template placeholder ({key}) or a pattern group is no value.
const SECRET_IN_TEXT = new RegExp([
    'eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}',
    '(?:^|[^A-Za-z0-9])bearer\\s+[A-Za-z0-9._~+/=-]{16,}',
    '(?:^|[^A-Za-z0-9])(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|passw(?:or)?d|session[_-]?id|signature|sig)\\s*[=:]\\s*(?=[^\\s{}&()[\\]\\\\|]*\\d)[^\\s{}&()[\\]\\\\|]{8,}',
].join('|'), 'i');
// A word of 32 or more token characters inside free text (a User-Agent, a label, a note).
const LONG_WORD = /(?:^|[\s;,()"'])[A-Za-z0-9+/=_-]{32,}(?=$|[\s;,()"'])/;

/**
 * True when free text holds a secret anywhere: alone, after other words, or as
 * key=value. For User-Agents, labels, groups and notes, which can reach a public answer.
 */
function looksSecretText(v) {
    if (typeof v !== 'string') return false;
    return looksSecret(v) || SECRET_IN_TEXT.test(v) || LONG_WORD.test(v);
}

/**
 * Paths of every string in `value` that holds a secret by SECRET_IN_TEXT.
 * Run on the whole checked value of a save, so a nested source, header or
 * setting string that no field check covers is refused too. A record never
 * holds a secret value: source.secrets names env references only.
 */
function secretFields(value, at = '') {
    const out = [];
    const walk = (v, p) => {
        if (typeof v === 'string') { if (SECRET_IN_TEXT.test(v)) out.push(p); return; }
        if (Array.isArray(v)) { v.forEach((x, i) => walk(x, p ? `${p}.${i}` : String(i))); return; }
        if (isObj(v)) for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
    };
    walk(value, at);
    return out;
}
function sweepSecrets(c, value) {
    for (const p of secretFields(value)) if (!c.errors.some((e) => e.field === p)) c.err(p, 'looks like it holds a secret');
}

/**
 * stored: the load check of a row already in the store. Headers 86b1840
 * allowed (OWNED_HEADERS) are kept there, so a saved row keeps loading
 * (fix brief M1); a new save or an edit still refuses them.
 */
function createChecker({ stored = false } = {}) {
    const errors = [];
    const urls = [];
    const patterns = [];
    const err = (field, error) => { errors.push({ field, error }); };

    function url(field, v) {
        if (typeof v !== 'string' || v.length > TEXT_MAX) return err(field, 'must be a URL up to 300 characters');
        let u;
        try { u = new URL(v); } catch { return err(field, 'not a URL'); }
        if (u.protocol !== 'https:') return err(field, 'https only');
        if (u.username || u.password) return err(field, 'no user or password in a URL');
        if (u.hash) return err(field, 'no # part in a URL');
        if (looksSecret(v)) return err(field, 'looks like it holds a secret');
        urls.push({ field, url: u.href });
    }
    function templateText(field, v, { allowed } = {}) {
        if (typeof v !== 'string' || !v || v.length > TEXT_MAX || CONTROL.test(v)) return err(field, 'must be text up to 300 characters');
        try { template.placeholders(v, allowed); } catch (e) { return err(field, e.message); }
        if (looksSecret(v)) return err(field, 'looks like it holds a secret');
        if (!v.startsWith('{base}')) {
            // A literal address must be a public https one too.
            if (!/^https:\/\//.test(v)) return err(field, 'must start with {base} or https://');
            try { url(field, template.fill(v, { tmdb: '1', imdb: 'tt1', season: '1', episode: '1', key: 'k', timestamp: '1' }, encodeURIComponent, false, allowed)); } catch (e) { err(field, e.message); }
        }
    }
    function pattern(field, v, { placeholders = false } = {}) {
        if (typeof v !== 'string' || !v || v.length > PATTERN_MAX) return err(field, 'a pattern is 1 to 300 characters');
        let src = v;
        if (placeholders) {
            try { src = template.fillPattern(v, { base: 'https://a.example', tmdb: '1', imdb: 'tt1', season: '1', episode: '1', key: 'k' }); }
            catch (e) { return err(field, e.message); }
        }
        try { new RegExp(src, 'i'); } catch (e) { return err(field, `does not compile: ${e.message}`); }
        if (nestedRepeat(src)) return err(field, 'a repeated group holds another repeat, e.g. (\\w+\\s?)+: it can hang on some pages; write it without the nested repeat');
        patterns.push({ field, src });
    }
    function headers(field, v) {
        if (!isObj(v)) return err(field, 'must be an object of header names and values');
        const entries = Object.entries(v);
        if (entries.length > 10) return err(field, 'at most 10 headers');
        for (const [k, x] of entries) {
            if (!/^[A-Za-z0-9-]{1,40}$/.test(k)) { err(`${field}.${k}`, 'bad header name'); continue; }
            if (BAD_HEADERS.test(k)) { err(`${field}.${k}`, 'Cookie and Authorization headers are refused'); continue; }
            if (!stored && OWNED_HEADERS.test(k)) { err(`${field}.${k}`, 'Host, Content-Length, Transfer-Encoding, Connection, Range and Content-Type are set by the server, not by a record'); continue; }
            if (typeof x !== 'string' || x.length > TEXT_MAX || LINE_BREAK.test(x) || CONTROL.test(x)) { err(`${field}.${k}`, 'value must be one line up to 300 characters'); continue; }
            if (SECRET_NAME.test(k) || (stored ? looksSecret(x) : looksSecretText(x))) { err(`${field}.${k}`, 'looks like a secret'); continue; }
            if (x.includes('{')) { try { template.placeholders(x); } catch (e) { err(`${field}.${k}`, e.message); } }
        }
    }
    return { stored, errors, urls, patterns, err, url, templateText, pattern, headers };
}

function checkSource(c, type, source, { partial = false } = {}) {
    // json-source has nested sections: its own strict checker (every unknown key at its path).
    if (type === 'json-source') return require('../../providers/types/json-source').checkSource(c, source, { partial });
    if (!isObj(source)) return c.err('source', 'must be an object');
    const kinds = SOURCE[type];
    for (const [k, v] of Object.entries(source)) {
        const f = `source.${k}`;
        const kind = kinds[k];
        if (!kind) { c.err(f, 'unknown field'); continue; }
        if (v === null && partial) continue;
        switch (kind) {
            case 'url': c.url(f, v); break;
            case 'agent':
                if (typeof v !== 'string' || !v || v.length > TEXT_MAX || LINE_BREAK.test(v) || CONTROL.test(v)) c.err(f, 'one line up to 300 characters');
                // Rows carry the User-Agent, so it reaches /api/streams.
                else if (!c.stored && looksSecretText(v)) c.err(f, 'looks like it holds a secret');
                break;
            case 'templates':
                if (!isObj(v) || !v.movie) { c.err(f, 'needs movie (and optional tv) templates'); break; }
                for (const [tk, tv] of Object.entries(v)) {
                    if (tk !== 'movie' && tk !== 'tv') c.err(`${f}.${tk}`, 'unknown field'); else c.templateText(`${f}.${tk}`, tv);
                }
                break;
            case 'patterns':
                if (!Array.isArray(v) || v.length > 10) { c.err(f, 'a list of at most 10 patterns'); break; }
                v.forEach((p, i) => c.pattern(`${f}.${i}`, p));
                break;
            case 'pattern': c.pattern(f, v); break;
            case 'placeholderPattern': c.pattern(f, v, { placeholders: true }); break;
            case 'headers': c.headers(f, v); break;
            case 'fieldMap':
                if (!isObj(v)) { c.err(f, 'must be an object'); break; }
                for (const [mk, mv] of Object.entries(v)) {
                    if (!['season', 'episodes', 'episode', 'url', 'subtitles'].includes(mk)) c.err(`${f}.${mk}`, 'unknown field');
                    else if (typeof mv !== 'string' || !/^[A-Za-z0-9_]{1,40}$/.test(mv)) c.err(`${f}.${mk}`, 'a field name');
                }
                break;
            case 'statuses':
                if (!Array.isArray(v) || v.length > 5 || !v.every((n) => Number.isInteger(n) && n >= 400 && n <= 599)) c.err(f, 'up to 5 HTTP statuses 400 to 599');
                break;
            case 'subtitles':
                if (v === null) break;
                if (!isObj(v)) { c.err(f, 'an object or null'); break; }
                for (const [sk, sv] of Object.entries(v)) {
                    if (sk === 'pattern') c.pattern(`${f}.pattern`, sv);
                    else if (sk === 'idPrefix') { if (typeof sv !== 'string' || !/^[a-z0-9-]{1,20}$/.test(sv)) c.err(`${f}.idPrefix`, 'up to 20 of a-z 0-9 -'); }
                    else if (sk === 'languages') {
                        if (!isObj(sv) || Object.keys(sv).length > 30 || !Object.entries(sv).every(([a, b]) => plainText(a, 20) && plainText(b, 30) && (c.stored || (!looksSecretText(a) && !looksSecretText(b))))) c.err(`${f}.languages`, 'up to 30 short words');
                    } else c.err(`${f}.${sk}`, 'unknown field');
                }
                if (!v.pattern) c.err(`${f}.pattern`, 'required');
                break;
            case 'tvEntry': if (v !== 'episode-map') c.err(f, "only 'episode-map'"); break;
            case 'cataloguePage': if (!require('../media/cataloguePage').NAMES.includes(v)) c.err(f, `one of ${require('../media/cataloguePage').NAMES.join(', ')}`); break;
            case 'folder': if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(v)) c.err(f, 'a folder name'); break;
            case 'folders':
                if (!Array.isArray(v) || v.length > 5 || !v.every((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(x))) c.err(f, 'up to 5 folder names');
                break;
            case 'param': if (typeof v !== 'string' || !/^[A-Za-z0-9_]{1,40}$/.test(v)) c.err(f, 'a query field name'); break;
            case 'limit': if (!Number.isFinite(v)) c.err(f, 'a number'); break;
            default: c.err(f, 'unknown field');
        }
    }
}

// Which limits something reads (review 2026-12-26, finding 9). A data type
// reads budgetMs and stepTimeoutMs (records.runLimits); the apps read
// segmentTimeoutMs from the route table. A code provider reads only
// segmentTimeoutMs. Nothing reads cooldownMs, so it is refused.
function limitsFor(type) {
    return DATA_TYPES.includes(type) ? ['budgetMs', 'stepTimeoutMs', 'segmentTimeoutMs'] : ['segmentTimeoutMs'];
}

/** limits clamped to the safe ranges. Returns null for null. */
function clampLimits(c, v, allowed = Object.keys(LIMITS)) {
    if (v === null) return null;
    if (!isObj(v)) { c.err('limits', 'an object or null'); return null; }
    const out = {};
    for (const [k, x] of Object.entries(v)) {
        if (k === 'why') { if (!plainText(x, TEXT_MAX)) c.err('limits.why', 'plain text up to 300 characters'); else if (looksSecretText(x)) c.err('limits.why', 'looks like it holds a secret'); else out.why = x; continue; }
        const range = LIMITS[k];
        if (!range) { c.err(`limits.${k}`, 'unknown field'); continue; }
        if (!allowed.includes(k)) { c.err(`limits.${k}`, `nothing reads it for this provider; allowed: ${allowed.join(', ')}`); continue; }
        if (!Number.isFinite(x)) { c.err(`limits.${k}`, 'a number'); continue; }
        out[k] = Math.min(range[1], Math.max(range[0], Math.round(x)));
    }
    return out;
}

function checkBool(c, field, v, keys) {
    if (!isObj(v)) return c.err(field, 'an object');
    for (const [k, x] of Object.entries(v)) {
        if (!keys.includes(k)) c.err(`${field}.${k}`, 'unknown field');
        else if (typeof x !== 'boolean') c.err(`${field}.${k}`, 'true or false');
    }
}

/**
 * The common fields of a create or an edit. `next` is the record after the
 * change (for the proxy rule), `before` the record before it (null on create).
 */
// True when `v` equals the shipped record's own proxyReason.
function shippedReasonIs(before, v) {
    const sh = before && before.id ? require('./records').shippedOf(before.id) : null;
    return Boolean(sh && sh.proxyReason && sh.proxyReason.code === v.code && (v.note === undefined || v.note === sh.proxyReason.note));
}
function checkCommon(c, changes, next, before) {
    const out = {};
    for (const [k, v] of Object.entries(changes)) {
        switch (k) {
            case 'label': if (!plainText(v, 40)) c.err('label', '1 to 40 characters of plain text'); else if (looksSecretText(v)) c.err('label', 'looks like it holds a secret'); else out.label = v; break;
            case 'group':
                if (v !== null && !plainText(v, 40)) c.err('group', 'empty or 1 to 40 characters of plain text');
                else if (v !== null && looksSecretText(v)) c.err('group', 'looks like it holds a secret');
                else out.group = v;
                break;
            case 'state': if (!STATES.includes(v)) c.err('state', `one of ${STATES.join(', ')}`); else out.state = v; break;
            case 'order':
                if (v === null || v === '') out.order = null;
                else if (!Number.isInteger(v) || v < 1 || v > 999) c.err('order', 'a whole number 1 to 999, or empty');
                else out.order = v;
                break;
            case 'favourite': if (typeof v !== 'boolean') c.err('favourite', 'true or false'); else out.favourite = v; break;
            case 'surfaces': checkBool(c, 'surfaces', v, ['server', 'web', 'apk']); out.surfaces = { ...((before && before.surfaces) || {}), ...v }; break;
            case 'needsProxy': checkBool(c, 'needsProxy', v, ['web', 'apk']); out.needsProxy = { ...((before && before.needsProxy) || { web: false, apk: false }), ...v }; break;
            case 'proxyReason':
                if (v === null) { out.proxyReason = null; break; }
                if (!isObj(v)) { c.err('proxyReason', 'an object or null'); break; }
                for (const pk of Object.keys(v)) if (!['code', 'note'].includes(pk)) c.err(`proxyReason.${pk}`, 'unknown field');
                if (v.note !== undefined && !plainText(v.note, TEXT_MAX)) c.err('proxyReason.note', 'plain text up to 300 characters');
                else if (v.note !== undefined && looksSecretText(v.note)) c.err('proxyReason.note', 'looks like it holds a secret');
                // The code is always one from the list (review 2026-12-26, finding 6).
                // The one exception is a shipped record's own reason sent back unchanged.
                if (!PROXY_REASONS.includes(v.code) && !shippedReasonIs(before, v)) c.err('proxyReason.code', `one of: ${PROXY_REASONS.join(', ')}`);
                out.proxyReason = { code: v.code, note: v.note || '' };
                break;
            case 'limits': out.limits = clampLimits(c, v, limitsFor((before && before.type) || changes.type)); break;
            case 'checks':
                checkBool(c, 'checks', v, ['runtime']);
                out.checks = { ...((before && before.checks) || {}), ...v };
                break;
            default: break;
        }
    }
    // needsProxy true needs a reason from the list (an unchanged shipped reason stays valid).
    const np = (out.needsProxy || next.needsProxy || {});
    if (np.web || np.apk) {
        const reason = 'proxyReason' in out ? out.proxyReason : next.proxyReason;
        const unchanged = before && JSON.stringify(reason) === JSON.stringify(before.proxyReason) && before.proxyReason;
        if (!reason || (!unchanged && !PROXY_REASONS.includes(reason.code))) {
            c.err('proxyReason', `needsProxy true needs a reason: ${PROXY_REASONS.join(', ')}`);
        } else if (!unchanged && !reason.note) {
            out.proxyReason = { ...reason, note: reason.code };
        }
    }
    return out;
}

// A shipped provider's settings (configFields.js): { field: value | null } per section.
function checkSettings(c, record, section, v) {
    const fields = require('./configFields').fieldsOf(record.id).filter((f) => f.in === section);
    if (!fields.length) { c.err(section, section === 'source' ? 'a shipped provider keeps its source as shipped; it has no editable setting here' : 'this provider has no editable setting here'); return undefined; }
    if (!isObj(v) || !Object.keys(v).length) { c.err(section, 'an object with at least one setting'); return undefined; }
    const out = {};
    for (const [k, x] of Object.entries(v)) {
        const f = fields.find((y) => y.key === k);
        if (!f) { c.err(`${section}.${k}`, fields.length ? `not editable; editable: ${fields.map((y) => y.key).join(', ')}` : 'nothing here is editable for this provider'); continue; }
        if (x === null) { out[k] = null; continue; }
        const r = require('./configFields').check(f, x);
        if (r.error) { c.err(r.at === undefined ? `${section}.${k}` : `${section}.${k}.${r.at}`, r.error); continue; }
        for (const u of r.urls || []) c.url(`${section}.${k}`, u);
        out[k] = r.value;
    }
    return out;
}

// Host routes of a shipped provider: host entries an admin may add, change or
// remove; a shipped pattern entry (hostPattern, pathPattern) only kept as shipped.
const HOST = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
function checkHostRoutes(c, record, v) {
    if (!Array.isArray(v) || v.length > 20) { c.err('hostRoutes', 'a list of at most 20 routes'); return undefined; }
    const shipped = (require('./records').shippedOf(record.id) || {}).hostRoutes || [];
    const seen = new Set();
    const out = [];
    v.forEach((e, i) => {
        const f = `hostRoutes.${i}`;
        if (shipped.some((s) => JSON.stringify(s) === JSON.stringify(e))) { out.push(e); if (e.host) seen.add(e.host); return; }
        if (!isObj(e)) return c.err(f, 'a route');
        for (const k of Object.keys(e)) if (!['host', 'needsProxy', 'webReferrer', 'why'].includes(k)) c.err(`${f}.${k}`, 'unknown field');
        if (typeof e.host !== 'string' || !HOST.test(e.host)) return c.err(`${f}.host`, 'a host name, like cdn.example.com');
        if (seen.has(e.host)) return c.err(`${f}.host`, 'listed twice');
        seen.add(e.host);
        if (!isObj(e.needsProxy) || typeof e.needsProxy.web !== 'boolean' || typeof e.needsProxy.apk !== 'boolean' || Object.keys(e.needsProxy).length !== 2) return c.err(`${f}.needsProxy`, 'web and apk, true or false');
        if (e.webReferrer !== undefined && e.webReferrer !== 'origin') return c.err(`${f}.webReferrer`, "only 'origin'");
        if (e.why !== undefined && !plainText(e.why, TEXT_MAX)) return c.err(`${f}.why`, 'plain text up to 300 characters');
        out.push({ host: e.host, needsProxy: { web: e.needsProxy.web, apk: e.needsProxy.apk },
            ...(e.webReferrer ? { webReferrer: e.webReferrer } : {}), ...(e.why ? { why: e.why } : {}) });
    });
    return out;
}

async function finish(c, value) {
    if (!c.errors.length) {
        const { slow, bad } = await checkPatterns(c.patterns.map((p) => p.src));
        for (const p of c.patterns) {
            if (slow.includes(p.src)) c.err(p.field, 'pattern is too slow on hostile text');
            const b = bad.find((x) => x.src === p.src);
            if (b) c.err(p.field, `does not compile: ${b.error}`);
        }
    }
    if (!c.errors.length) {
        const guard = require('../net/addressGuard');
        // Every provider connection is checked again at connect time
        // (addressGuard asProvider). A name with no DNS answer is refused here
        // too: it could only fail, or later resolve to anything.
        for (const u of c.urls) {
            const why = await guard.saveProblem(u.url);
            if (why === 'private') c.err(u.field, 'not a public address');
            else if (why === 'unresolved') c.err(u.field, 'this name does not resolve (no DNS answer)');
        }
    }
    return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value };
}

// A capability block (engine 3) sent at record top level: say where it goes.
function unknownField(k, plain = 'unknown field') {
    return require('../../providers/types/jsonSourceRequestsCheck').CAPABILITY_TOP_REFUSED.includes(k) ? 'a capability block lives inside source and needs source.engine 3' : plain;
}

/** A new custom provider. Starts off. */
async function validateCreate(input, { shippedIds = [], types = createTypes() } = {}) {
    const c = createChecker();
    if (!isObj(input)) return { ok: false, errors: [{ field: '', error: 'body must be an object' }] };
    for (const k of Object.keys(input)) if (!CUSTOM_FIELDS.includes(k)) c.err(k, unknownField(k));
    if (typeof input.id !== 'string' || !ID.test(input.id)) c.err('id', 'must match ^[a-z0-9]{2,30}$');
    else if (shippedIds.includes(input.id)) c.err('id', 'a shipped provider has this id');
    if (!types.includes(input.type)) c.err('type', `one of ${types.join(', ')} (a code provider needs a code change)`);
    if (input.label === undefined) c.err('label', 'required');
    if (input.state !== undefined && input.state !== 'off') c.err('state', 'a new provider starts off');
    const common = checkCommon(c, { ...input, state: 'off' }, { needsProxy: input.needsProxy || {}, proxyReason: input.proxyReason || null }, null);
    if (DATA_TYPES.includes(input.type)) {
        if (input.source === undefined) c.err('source', 'required');
        else {
            checkSource(c, input.type, input.source);
            for (const k of REQUIRED[input.type]) if (isObj(input.source) && input.source[k] === undefined) c.err(`source.${k}`, 'required');
        }
    }
    let hostRoutes;
    if (input.hostRoutes !== undefined) hostRoutes = checkHostRoutes(c, { id: input.id }, input.hostRoutes);
    const value = { id: input.id, type: input.type, ...common, state: 'off', ...(isObj(input.source) ? { source: input.source } : {}),
        ...(hostRoutes ? { hostRoutes } : {}) };
    sweepSecrets(c, value);
    return finish(c, value);
}

/**
 * An edit. `record` is the live record, `shipped` true for a shipped provider.
 * The answer's value is the checked changes, nested objects completed.
 */
async function validateChanges(record, changes, { shipped = false } = {}) {
    const c = createChecker();
    if (!isObj(changes) || !Object.keys(changes).length) return { ok: false, errors: [{ field: 'changes', error: 'an object with at least one field' }] };
    const allowed = shipped ? SHIPPED_EDITABLE : CUSTOM_EDITABLE;
    for (const k of Object.keys(changes)) {
        if (!allowed.includes(k)) c.err(k, shipped ? `a shipped provider allows only ${SHIPPED_EDITABLE.join(', ')}` : unknownField(k, 'unknown or fixed field'));
    }
    const next = { ...record, ...changes };
    const value = checkCommon(c, changes, next, record);
    if (shipped) {
        for (const section of ['config', 'source']) {
            if (changes[section] !== undefined) { const v = checkSettings(c, record, section, changes[section]); if (v) value[section] = v; }
        }
    }
    // Host entries on a shipped or a custom record (a custom record has no shipped pattern entries).
    if (changes.hostRoutes !== undefined) { const v = checkHostRoutes(c, record, changes.hostRoutes); if (v) value.hostRoutes = v; }
    if (!shipped && changes.source !== undefined) {
        const whole = record.type === 'json-source';
        if (!whole) checkSource(c, record.type, changes.source, { partial: true });
        if (isObj(changes.source)) {
            const merged = { ...(record.source || {}) };
            for (const [k, v] of Object.entries(changes.source)) { if (v === null) delete merged[k]; else merged[k] = v; }
            // json-source sections depend on each other (output and fields): the merged source is checked whole.
            if (whole) checkSource(c, record.type, merged);
            for (const k of REQUIRED[record.type] || []) if (merged[k] === undefined) c.err(`source.${k}`, 'required');
            value.source = merged;
        }
    }
    sweepSecrets(c, value);
    return finish(c, value);
}

/**
 * The load check of a stored custom record (docs/provider-engine-spec.md section 1): what it
 * needs to run, with no network. Throws { code: 'RECORD_INVALID' } naming
 * every bad field. A json-source record runs the engine's assertRunnable.
 */
function checkStoredRecord(record) {
    const c = createChecker({ stored: true });
    if (!isObj(record)) throw Object.assign(new Error('not a record'), { code: 'RECORD_INVALID' });
    if (!DATA_TYPES.includes(record.type)) c.err('type', `one of ${DATA_TYPES.join(', ')}`);
    else if (record.type === 'json-source') {
        try { require('../../providers/types/json-source').assertRunnable(record); } catch (e) { c.err('source', String(e.message || e).replace(`${record.id}: `, '')); }
    } else {
        checkSource(c, record.type, record.source);
        for (const k of REQUIRED[record.type]) if (isObj(record.source) && record.source[k] === undefined) c.err(`source.${k}`, 'required');
    }
    if (record.hostRoutes !== undefined && record.hostRoutes !== null && !(Array.isArray(record.hostRoutes) && !record.hostRoutes.length)) {
        checkHostRoutes(c, record, record.hostRoutes);
    }
    if (c.errors.length) throw Object.assign(new Error(c.errors.map((e) => `${e.field}: ${e.error}`).join('; ')), { code: 'RECORD_INVALID', errors: c.errors });
}

module.exports = { validateCreate, validateChanges, checkStoredRecord, CUSTOM_FIELDS, looksSecret, looksSecretText, secretFields, ID, STATES, DATA_TYPES, createTypes, PROXY_REASONS, SHIPPED_EDITABLE, CUSTOM_EDITABLE, LIMITS };
