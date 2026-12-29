'use strict';
// json-source engine 2: the validator for records with `source.engine: 2`
// or more (docs/provider-engine-spec.md, sections 2 to 6;
// docs/provider-framework.md "Engine 2 record"). Engine 1 records never reach
// this file: providers/types/json-source.js checks them. The runtime for
// every engine is the one flow, providers/types/jsonSourceFlow.js (spec
// section 4). Point hooks are removed (spec section 5): every name in
// source.hooks fails here.

const template = require('./template');
const hooks = require('./jsonSourceHooks');

const { knownLanguage } = require('../../utils/streamSchema');
const core = () => require('./jsonSourceParts');
// Capability names (docs/provider-engine-spec.md, the general flow). A block
// lives inside source and needs source.engine 3; at record top level it is
// refused, because the app skips nothing it does not know there (spec 2).
const CAPABILITY_BLOCKS = Object.freeze(['gate', 'ids', 'hosts', 'session', 'find', 'decode', 'pick', 'pageProof', 'sources',
    'media', 'lengthProof', 'languages', 'verify', 'finish', 'late', 'delegate', 'heal', 'throttle', 'playback']);
// heal and languages are record fields today (served, stored on every record):
// they keep that meaning at top level and are capabilities only inside source.
const RECORD_FIELDS_KEPT = Object.freeze(['heal', 'languages']);
const CAPABILITY_TOP_REFUSED = Object.freeze(CAPABILITY_BLOCKS.filter((k) => !RECORD_FIELDS_KEPT.includes(k)));

const STEP_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
const STEP_KEYS = Object.freeze(['name', 'method', 'url', 'headers', 'body', 'extract', 'choose', 'take']);
const SUB_STEP_KEYS = Object.freeze(['method', 'url', 'headers', 'body', 'extract']);
const SOURCE_KEYS_V2 = Object.freeze(['engine', 'accepts', 'base', 'requestUrls', 'requestHeaders', 'requests', 'extract', 'pick', 'output', 'fields',
    'fileKind', 'subtitles', 'originalAudio', 'playbackHeaders', 'statuses', 'expiry', 'secrets', 'hooks']);
const REQUEST_FIELD_KEYS = Object.freeze({
    files: ['list', 'url', 'quality', 'language', 'codec', 'kind', 'mode', 'each', 'parent', 'languageValue', 'urlBase'],
    master: ['url', 'list', 'language', 'label', 'urlBase', 'languageValue'],
});
const PARENT_KEYS = Object.freeze(['language', 'quality', 'codec', 'mode']);
const REQUEST_SUB_KEYS = Object.freeze(['list', 'url', 'language', 'languageHint', 'label', 'idPrefix', 'request', 'urlBase']);
// Header names a record may not set (review F9), and Content-Type (the engine sets it).
const BAD_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization|host|content-length|transfer-encoding|connection|range|content-type)$/i;
const SECRET_REF = /^[A-Z][A-Z0-9_]{2,39}$/;
// Headers per set; a record's request sets may go up to the ceiling (source.requestHeadersMax, wave 4 decision 1).
const HEADERS_MAX = 10;
const REQUEST_HEADERS_CEILING = 16;
const ID_TOKENS = ['{tmdb}', '{imdb}'];
// Built-ins per place.
const URL_BUILTINS = template.V2_BUILTINS;
const PLAYBACK_BUILTINS = Object.freeze(['base', 'tmdb', 'imdb', 'season', 'episode', 'title', 'year']);
const PATH_TOKENS = Object.freeze(['season', 'episode', 'tmdb', 'imdb']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Spec 3.2: the string form of a JSON value; null for blank, objects and arrays. */
function str(v) {
    if (typeof v === 'string') return v.trim() === '' ? null : v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return null;
}
/** Spec 3.2: season and episode compare. */

/** Spec 3.6: the pattern subset. An error text, or null. */
function patternSubsetError(src) {
    if (typeof src !== 'string' || !src || src.length > 300) return 'a pattern is 1 to 300 characters';
    if (/[^\x20-\x7e]/.test(src)) return 'ASCII characters only';
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (ch === '\\') {
            const n = src[i + 1] || '';
            if (/[1-9]/.test(n) || (n === 'k' && src[i + 2] === '<')) return 'no back-references';
            if ((n === 'p' || n === 'P') && src[i + 2] === '{') return 'no \\p{...} classes';
            i++;
            continue;
        }
        if (ch === '(' && src[i + 1] === '?') {
            const rest = src.slice(i + 2);
            if (/^<[=!]/.test(rest)) return 'no lookbehind';
            if (rest[0] === '>') return 'no atomic groups';
            if (/^[a-zA-Z-]+[:)]/.test(rest)) return 'no inline flags';
        }
    }
    if (/[*+?}]\+/.test(src.replace(/\\./g, ''))) return 'no possessive repeats';
    try {
        const { nestedRepeat } = require('../../lib/providers/patternCheck');
        if (nestedRepeat(src)) return 'a repeated group holds another repeat: it can hang on some pages';
    } catch { /* patternCheck missing: the compile check still runs */ }
    return null;
}

// ---- validation (engine 2) ------------------------------------------------------

/** All template strings of a source, with their place: [{ where, t, kind }]. */
function templatesOf(source) {
    const out = [];
    const each = (where, v, kind) => {
        if (typeof v === 'string') out.push({ where, t: v, kind });
        else if (isObj(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out.push({ where: `${where}.${k}`, t: x, kind });
    };
    const step = (where, s) => {
        if (!isObj(s)) return;
        each(`${where}.url`, s.url, 'url');
        if (isObj(s.headers)) for (const [k, x] of Object.entries(s.headers)) each(`${where}.headers.${k}`, x, 'header');
        if (isObj(s.body) && isObj(s.body.fields)) for (const [k, x] of Object.entries(s.body.fields)) each(`${where}.body.fields.${k}`, x, 'body');
        if (isObj(s.choose) && Array.isArray(s.choose.where)) s.choose.where.forEach((w, i) => isObj(w) && each(`${where}.choose.where.${i}.equals`, w.equals, 'equals'));
    };
    if (isObj(source.requestUrls)) each('source.requestUrls', source.requestUrls, 'url');
    if (isObj(source.requestHeaders)) for (const [k, x] of Object.entries(source.requestHeaders)) each(`source.requestHeaders.${k}`, x, 'header');
    if (Array.isArray(source.requests)) source.requests.forEach((s, i) => step(`source.requests.${i}`, s));
    if (isObj(source.subtitles)) {
        step('source.subtitles.request', source.subtitles.request);
        if (typeof source.subtitles.urlBase === 'string' && source.subtitles.urlBase !== 'answer') each('source.subtitles.urlBase', source.subtitles.urlBase, 'url');
    }
    if (isObj(source.fields) && typeof source.fields.urlBase === 'string' && source.fields.urlBase !== 'answer') each('source.fields.urlBase', source.fields.urlBase, 'url');
    if (isObj(source.playbackHeaders)) for (const [k, x] of Object.entries(source.playbackHeaders)) each(`source.playbackHeaders.${k}`, x, 'playback');
    if (isObj(source.pick)) {
        each('source.pick.item', source.pick.item, 'path');
        if (isObj(source.pick.episodes)) for (const [k, x] of Object.entries(source.pick.episodes)) each(`source.pick.episodes.${k}`, x, 'path');
    }
    return out;
}

/** The placeholder names the source's templates use (for the ids step). */
function namesUsed(source) {
    const names = new Set();
    for (const { t } of templatesOf(source)) for (const m of t.matchAll(/\{([^{}]*)\}/g)) names.add(m[1]);
    return names;
}

/** Proof sources (spec 6): does a choose.where compare with {tmdb} or {imdb}? */
const chooseProves = (source) => Array.isArray(source.requests) && source.requests.some((s) => isObj(s) && isObj(s.choose) && Array.isArray(s.choose.where)
    && s.choose.where.some((w) => isObj(w) && typeof w.equals === 'string' && ID_TOKENS.some((tk) => w.equals.includes(tk))));
const titleIdFor = (source, type) => {
    const t = isObj(source.pick) ? source.pick.titleId : undefined;
    return isObj(t) ? t[type] : t;
};

/**
 * Checks an engine 2 source. `c` is lib/providers/schema.js's checker or the
 * small one in assertRunnable: c.err always; c.url and c.pattern when present.
 */
function checkRequestsSource(c, source, { partial = false, maxEngine = require('./json-source').ENGINE_VERSION } = {}) {
    // Engine 3: jsonSourceBlocksCheck checks the capability blocks and the engine 3 keys inside
    // engine 2 keys; the engine 2 checks below then see the source without them.
    const orig = source;
    const v3 = Number.isInteger(source.engine) && source.engine >= 3 && source.engine <= maxEngine ? require('./jsonSourceBlocksCheck') : null;
    if (v3) { v3.checkBlocks(orig, c, { partial }); source = v3.requestsView(orig); }
    const ask = v3 ? v3.askEachAt(orig) : null;   // {v.<as>} is a value from the askEach step on
    const { PATH, FORBIDDEN } = core();
    const f = (k) => `source.${k}`;
    const keysOnly = (field, v, allowed) => { for (const k of Object.keys(v)) if (!allowed.includes(k)) c.err(`${field}.${k}`, 'unknown field'); };
    const pathOk = (v, { blankOk = false, tokens = null } = {}) => {
        if (blankOk && v === '') return true;
        if (typeof v !== 'string') return false;
        let p = v;
        if (tokens && v.includes('{')) {
            for (const m of v.matchAll(/\{([^{}]*)\}/g)) if (!tokens.includes(m[1])) return false;
            p = v.replace(/\{[^{}]*\}/g, 'x');
        }
        return PATH.test(p) && !p.split('.').some((k) => FORBIDDEN.has(k));
    };
    const path = (field, v, opts = {}) => { if (!pathOk(v, opts)) c.err(field, opts.tokens ? 'a dotted path of field names; {season} {episode} {tmdb} {imdb} may sit inside a name' : 'a dotted path of field names, like data.items'); };
    const pathSpec = (field, v, opts) => {
        if (isObj(v)) { keysOnly(field, v, ['movie', 'tv']); for (const [k, x] of Object.entries(v)) if (k === 'movie' || k === 'tv') path(`${field}.${k}`, x, opts); }
        else path(field, v, opts);
    };
    const paths = (field, v) => {
        if (!Array.isArray(v) || !v.length || v.length > 5) return c.err(field, 'a list of 1 to 5 dotted paths');
        v.forEach((p, i) => path(`${field}.${i}`, p));
    };
    const secretNames = isObj(source.secrets) ? Object.keys(source.secrets) : [];
    const usedSecrets = new Set(v3 ? v3.secretsUsed(orig) : []);
    // Wave 3 heal.fields: {heal.<field>} in a find request header only.
    const healedNames = v3 ? v3.healedNames(orig) : [];
    // P0b: {v.<name>?} is query text a step part gives (queryValues), in a request address only.
    const queryNames = v3 ? v3.queryValues(orig) : [];
    // P0b D7: {config.<field>.<key>} in a find request address only, for keys source.configFields declares.
    const configNames = v3 ? v3.configNames(orig) : [];
    const usedConfigs = new Set();
    // {private.<field>}: a private config field (source.privateFields), in a request body field or header only.
    const privateNames = v3 ? v3.privateNames(orig) : [];
    const usedPrivates = new Set();
    const FIND_ADDRESS = /^source\.(requests\.\d+\.url|requestUrls)(\.(movie|tv))?$/;
    const tpl = (field, v, { builtins = URL_BUILTINS, values = [], secrets = secretNames, healed = [], kind = 'raw' } = {}) => {
        if (typeof v !== 'string' || !v || v.length > 300 || /[\u0000-\u001f\u007f]/.test(v)) return c.err(field, 'must be text up to 300 characters');
        if (v.includes('?}')) {
            for (const m of v.matchAll(/\{v\.([^{}?]*)\?\}/g)) {
                if (kind !== 'url' || !queryNames.includes(m[1]) || !values.includes(m[1])) return c.err(field, `{v.${m[1]}?}: only query text a step part gives, in a request address`);
            }
            v = v.replace(/\{v\.[^{}?]*\?\}/g, '');
            if (v.includes('?}')) return c.err(field, 'unknown placeholder');
        }
        let used;
        const configs = kind === 'url' && FIND_ADDRESS.test(field) ? configNames : [];
        const privates = kind === 'url' ? [] : privateNames;
        try { used = template.scanV2(v, { builtins, values, secrets, healed: kind === 'url' ? [] : healed, configs, privates }); } catch (e) { return c.err(field, e.message); }
        for (const n of used) if (n.startsWith('secret.')) usedSecrets.add(n.slice(7)); else if (n.startsWith('config.')) usedConfigs.add(n.slice(7)); else if (n.startsWith('private.')) usedPrivates.add(n.slice(8));
        if (kind === 'url') {
            // Fix brief C1: a {v.<name>} that starts the address is filled raw (template.fillV2),
            // so a site may hand out the next address. The run-time guard checks it (https only,
            // public host, every redirect hop; secrets only to hosts the record lists).
            if (v.startsWith('{base}') || /^\{v\.[^{}]+\}/.test(v)) return;
            if (!/^https:\/\//.test(v)) return c.err(field, 'must start with {base}, {v.<name>} or https://');
            if (c.url) {
                const sample = template.fillV2(v, (n) => (n.startsWith('secret.') ? 's' : n.startsWith('v.') ? 'v' : n === 'title' ? 't' : n === 'year' ? '2000' : n === 'imdb' ? 'tt1' : '1'), 'url');
                c.url(field, sample);
            }
        }
    };
    const urlSpec = (field, v, opts) => {
        if (typeof v === 'string') return tpl(field, v, { ...opts, kind: 'url' });
        if (!isObj(v) || (!v.movie && !v.tv)) return c.err(field, 'a template, or { movie, tv } templates');
        for (const [k, x] of Object.entries(v)) {
            if (k !== 'movie' && k !== 'tv') c.err(`${field}.${k}`, 'unknown field');
            else tpl(`${field}.${k}`, x, { ...opts, kind: 'url' });
        }
    };
    // Request header sets (not playbackHeaders) take the record's own cap.
    const requestCap = v3 ? v3.requestHeadersMax(orig) : HEADERS_MAX;
    const readNames = v3 ? [...v3.valuesBefore(orig)] : [];
    const readValue = (x) => { const m = /^\{v\.([A-Za-z][A-Za-z0-9]{0,19})\}$/.exec(x); return Boolean(m && readNames.includes(m[1])); };
    const headerSet = (field, v, opts, max = HEADERS_MAX) => {
        if (!isObj(v)) return c.err(field, 'must be an object of header names and values');
        const entries = Object.entries(v);
        if (entries.length > max) return c.err(field, `at most ${max} headers`);
        let looksSecret = () => false;
        try { looksSecret = require('../../lib/providers/schema').looksSecret; } catch { /* schema not loadable here: names still checked */ }
        for (const [k, x] of entries) {
            const hf = `${field}.${k}`;
            if (!/^[A-Za-z0-9-]{1,40}$/.test(k)) { c.err(hf, 'bad header name'); continue; }
            if (BAD_HEADER.test(k)) { c.err(hf, 'this header is set by the engine or refused (Cookie, Authorization, Host, Content-Length, Content-Type, Transfer-Encoding, Connection, Range)'); continue; }
            if (typeof x !== 'string' || x.length > 300 || /[\r\n\u2028\u2029\u0000-\u001f\u007f]/.test(x)) { c.err(hf, 'value must be one line up to 300 characters'); continue; }
            // A value read in this call ({v.<name>} alone, the name a value step gives) is not a stored secret.
            const viaSecret = x.includes('{secret.') || x.includes('{private.') || readValue(x);
            if (!viaSecret && (/key|token|secret|passw|session|signature|auth|cookie|bearer|credential/i.test(k) || looksSecret(x))) { c.err(hf, 'looks like a secret: name it in source.secrets and use {secret.<name>}'); continue; }
            if (x.includes('{') || x.includes('}')) tpl(hf, x, opts);
        }
    };
    const extractSpec = (field, v) => {
        if (!isObj(v)) return c.err(field, 'an object');
        if (!['json', 'next-rsc', 'pattern'].includes(v.from)) c.err(`${field}.from`, "one of 'json', 'next-rsc', 'pattern'");
        keysOnly(field, v, v.from === 'next-rsc' ? ['from', 'startKey'] : v.from === 'pattern' ? ['from', 'pattern'] : ['from']);
        if (v.from === 'next-rsc') { if (v.startKey === undefined) c.err(`${field}.startKey`, 'required'); else pathSpec(`${field}.startKey`, v.startKey); }
        if (v.from === 'pattern') {
            if (v.pattern === undefined) return c.err(`${field}.pattern`, 'required');
            const why = patternSubsetError(v.pattern);
            if (why) return c.err(`${field}.pattern`, why);
            if (c.pattern) c.pattern(`${field}.pattern`, v.pattern);
        }
    };
    const bodySpec = (field, v, opts) => {
        if (!isObj(v)) return c.err(field, 'an object { type, fields }');
        keysOnly(field, v, ['type', 'fields']);
        if (!['json', 'form'].includes(v.type)) c.err(`${field}.type`, "'json' or 'form'");
        if (!isObj(v.fields) || Object.keys(v.fields).length < 1 || Object.keys(v.fields).length > 20) return c.err(`${field}.fields`, 'an object of 1 to 20 fields');
        for (const [k, x] of Object.entries(v.fields)) {
            const bf = `${field}.fields.${k}`;
            if (!/^[A-Za-z0-9_.[\]-]{1,40}$/.test(k) || FORBIDDEN.has(k)) { c.err(bf, 'a field name: letters, digits, _ . - [ ]'); continue; }
            if (typeof x === 'number' || typeof x === 'boolean') { if (typeof x === 'number' && !Number.isFinite(x)) c.err(bf, 'a finite number'); continue; }
            tpl(bf, x, opts);
        }
    };
    const valueName = (field, n) => { if (!STEP_NAME.test(n)) c.err(field, 'a value name: a letter, then up to 19 letters or digits'); };

    // ---- the keys ----
    const engineNo = Number.isInteger(source.engine) ? source.engine : 2;
    // every value name taken, in step order; wave 4: names a step part gives before the first step
    const taken = v3 ? [...v3.valuesBefore(orig)] : [];
    for (const [k, v] of Object.entries(source)) {
        const field = f(k);
        if (k === 'budgetMs' || k === 'stepTimeoutMs') { c.err(field, `not with engine ${engineNo}: set limits.${k} (clamped)`); continue; }
        // A capability block in a source newer than this server (above maxEngine): known name, not built here.
        if (engineNo >= 3 && CAPABILITY_BLOCKS.includes(k) && !SOURCE_KEYS_V2.includes(k)) { c.err(field, 'not built yet'); continue; }
        if (!SOURCE_KEYS_V2.includes(k)) { c.err(field, 'unknown field'); continue; }
        if (v === null && partial) continue;
        switch (k) {
            case 'engine':
                if (!Number.isInteger(v) || v < 1) c.err(field, 'a whole number from 1');
                else if (v > maxEngine) c.err(field, `needs engine ${v}; this server has engine ${maxEngine}`);
                break;
            case 'accepts':
                if (!isObj(v)) { c.err(field, 'an object { movie, tv, id }'); break; }
                keysOnly(field, v, ['movie', 'tv', 'id']);
                for (const b of ['movie', 'tv']) if (typeof v[b] !== 'boolean') c.err(`${field}.${b}`, 'true or false');
                if (!['tmdb', 'imdb'].includes(v.id)) c.err(`${field}.id`, "'tmdb' or 'imdb'");
                if (v.movie === false && v.tv === false) c.err(field, 'accepts no title');
                break;
            case 'base': if (c.url) c.url(field, v); else if (!core().httpsUrl(v)) c.err(field, 'https only'); break;
            case 'requestUrls':
                if (source.requests !== undefined) { c.err(field, 'not together with requests'); break; }
                urlSpec(field, v, {});
                break;
            case 'requestHeaders':
                if (source.requests !== undefined) { c.err(field, 'not together with requests: each step has headers'); break; }
                headerSet(field, v, {}, requestCap);
                break;
            case 'requests': {
                if (!Array.isArray(v) || v.length < 1 || v.length > 3) { c.err(field, 'a list of 1 to 3 steps'); break; }
                const seen = new Set();
                v.forEach((s, i) => {
                    const sf = `${field}.${i}`;
                    if (!isObj(s)) return c.err(sf, 'a step object');
                    keysOnly(sf, s, STEP_KEYS);
                    if (typeof s.name !== 'string' || !STEP_NAME.test(s.name)) c.err(`${sf}.name`, 'a step name: a letter, then up to 19 letters or digits');
                    else if (seen.has(s.name)) c.err(`${sf}.name`, 'used twice'); else seen.add(s.name);
                    const method = s.method === undefined ? 'GET' : s.method;
                    if (!['GET', 'POST'].includes(method)) c.err(`${sf}.method`, "'GET' or 'POST'");
                    if (ask && ask.at === i) taken.push(ask.as);
                    const opts = { values: [...taken] };
                    if (s.url === undefined) c.err(`${sf}.url`, 'required'); else urlSpec(`${sf}.url`, s.url, opts);
                    if (s.headers !== undefined) headerSet(`${sf}.headers`, s.headers, { ...opts, healed: healedNames }, requestCap);
                    if (method === 'POST' && s.body === undefined) c.err(`${sf}.body`, 'required for POST');
                    if (method !== 'POST' && s.body !== undefined) c.err(`${sf}.body`, 'only with POST');
                    if (s.body !== undefined) bodySpec(`${sf}.body`, s.body, opts);
                    if (s.extract !== undefined) extractSpec(`${sf}.extract`, s.extract);
                    if (s.choose !== undefined) {
                        const ch = s.choose;
                        if (!isObj(ch)) c.err(`${sf}.choose`, 'an object { list, where }');
                        else {
                            keysOnly(`${sf}.choose`, ch, ['list', 'where']);
                            if (ch.list === undefined) c.err(`${sf}.choose.list`, 'required'); else path(`${sf}.choose.list`, ch.list, { blankOk: true });
                            if (!Array.isArray(ch.where) || ch.where.length < 1 || ch.where.length > 3) c.err(`${sf}.choose.where`, 'a list of 1 to 3 conditions');
                            else ch.where.forEach((w, j) => {
                                const wf = `${sf}.choose.where.${j}`;
                                if (!isObj(w)) return c.err(wf, 'an object { path, equals }');
                                keysOnly(wf, w, ['path', 'equals']);
                                if (w.path === undefined) c.err(`${wf}.path`, 'required'); else path(`${wf}.path`, w.path, { blankOk: true });
                                if (w.equals === undefined) c.err(`${wf}.equals`, 'required'); else tpl(`${wf}.equals`, w.equals, { ...opts, secrets: [] });
                            });
                        }
                    }
                    if (s.take !== undefined) {
                        if (!isObj(s.take) || Object.keys(s.take).length < 1 || Object.keys(s.take).length > 5) c.err(`${sf}.take`, 'an object of 1 to 5 { valueName: path }');
                        else for (const [n, p] of Object.entries(s.take)) {
                            valueName(`${sf}.take.${n}`, n);
                            if (taken.includes(n)) c.err(`${sf}.take.${n}`, 'value name used twice');
                            path(`${sf}.take.${n}`, p, { blankOk: true });
                            taken.push(n);
                        }
                    }
                    if (i < v.length - 1 && s.choose === undefined && s.take === undefined) c.err(sf, 'a step before the last needs choose or take');
                });
                break;
            }
            case 'extract':
                if (source.requests !== undefined) { c.err(field, 'not together with requests: each step has extract'); break; }
                extractSpec(field, v);
                break;
            case 'pick':
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                keysOnly(field, v, ['item', 'titleId', 'episodes']);
                if (v.item !== undefined) pathSpec(`${field}.item`, v.item, { blankOk: true, tokens: PATH_TOKENS });
                if (v.titleId !== undefined) pathSpec(`${field}.titleId`, v.titleId);
                if (v.episodes !== undefined) {
                    if (!isObj(v.episodes)) { c.err(`${field}.episodes`, 'an object'); break; }
                    keysOnly(`${field}.episodes`, v.episodes, ['seasons', 'seasonNumber', 'list', 'episodeNumber', 'ready']);
                    for (const r of ['seasons', 'seasonNumber', 'list', 'episodeNumber']) {
                        if (v.episodes[r] === undefined) c.err(`${field}.episodes.${r}`, 'required'); else path(`${field}.episodes.${r}`, v.episodes[r], { tokens: PATH_TOKENS });
                    }
                    if (v.episodes.ready !== undefined) path(`${field}.episodes.ready`, v.episodes.ready);
                }
                break;
            case 'output': if (!['files', 'master'].includes(v)) c.err(field, "'files' or 'master'"); break;
            case 'fields': {
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                const out = source.output === 'master' ? 'master' : 'files';
                keysOnly(field, v, REQUEST_FIELD_KEYS[out]);
                for (const [fk, fv] of Object.entries(v)) {
                    if (!REQUEST_FIELD_KEYS[out].includes(fk)) continue;
                    if (fk === 'languageValue') {
                        if (typeof fv !== 'string' || !knownLanguage(fv)) c.err(`${field}.${fk}`, 'a known language name or code, like Telugu or te');
                    } else if (fk === 'urlBase') {
                        if (fv !== 'answer') tpl(`${field}.${fk}`, fv, { values: taken, secrets: [], kind: 'url' });
                    } else if (fk === 'parent') {
                        if (!isObj(fv) || !Object.keys(fv).length) { c.err(`${field}.parent`, 'an object of { language, quality, codec, mode } paths'); continue; }
                        keysOnly(`${field}.parent`, fv, PARENT_KEYS);
                        for (const [pk, pv] of Object.entries(fv)) if (PARENT_KEYS.includes(pk)) pathSpec(`${field}.parent.${pk}`, pv);
                    } else if (v3 && fieldTokens(fv)) {
                        // Wave 1 K4: engine 3 fills {season} {episode} in a fields path (the episode key).
                        for (const [where, x] of (isObj(fv) ? Object.entries(fv).map(([k, y]) => [`${field}.${fk}.${k}`, y]) : [[`${field}.${fk}`, fv]])) {
                            if (typeof x === 'string' && x.includes('{') && [...x.matchAll(/\{([^{}]*)\}/g)].some((m) => !['season', 'episode'].includes(m[1]))) c.err(where, 'only {season} and {episode} here');
                            else if (isObj(fv) && !['movie', 'tv'].includes(where.split('.').pop())) c.err(where, 'unknown field');
                            else path(where, x, { tokens: ['season', 'episode'] });
                        }
                    } else pathSpec(`${field}.${fk}`, fv);
                }
                if (v.url === undefined) c.err(`${field}.url`, 'required');
                if (out === 'files' && v.list === undefined) c.err(`${field}.list`, 'required');
                if (out === 'files' && v.parent !== undefined && v.each === undefined) c.err(`${field}.parent`, 'only with each');
                if (out === 'master' && v.label !== undefined && v.list === undefined) c.err(`${field}.label`, 'only with list');
                break;
            }
            case 'fileKind': if (typeof v !== 'string' || !/^[a-z0-9]{1,10}$/.test(v)) c.err(field, 'a short word, like mp4'); break;
            case 'subtitles':
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                keysOnly(field, v, REQUEST_SUB_KEYS);
                if (v.list === undefined) c.err(`${field}.list`, 'required'); else pathSpec(`${field}.list`, v.list);
                for (const pk of ['url', 'language', 'languageHint', 'label']) if (v[pk] !== undefined) paths(`${field}.${pk}`, v[pk]);
                if (v.idPrefix !== undefined && (typeof v.idPrefix !== 'string' || !/^[a-z0-9-]{1,20}$/.test(v.idPrefix))) c.err(`${field}.idPrefix`, 'up to 20 of a-z 0-9 -');
                if (v.urlBase !== undefined && v.urlBase !== 'answer') tpl(`${field}.urlBase`, v.urlBase, { values: taken, secrets: [], kind: 'url' });
                if (v.request !== undefined) {
                    const rf = `${field}.request`;
                    const r = v.request;
                    if (!isObj(r)) { c.err(rf, 'a step object'); break; }
                    keysOnly(rf, r, SUB_STEP_KEYS);
                    const method = r.method === undefined ? 'GET' : r.method;
                    if (!['GET', 'POST'].includes(method)) c.err(`${rf}.method`, "'GET' or 'POST'");
                    const opts = { values: taken };
                    if (r.url === undefined) c.err(`${rf}.url`, 'required'); else urlSpec(`${rf}.url`, r.url, opts);
                    if (r.headers !== undefined) headerSet(`${rf}.headers`, r.headers, opts, requestCap);
                    if (method === 'POST' && r.body === undefined) c.err(`${rf}.body`, 'required for POST');
                    if (method !== 'POST' && r.body !== undefined) c.err(`${rf}.body`, 'only with POST');
                    if (r.body !== undefined) bodySpec(`${rf}.body`, r.body, opts);
                    if (r.extract !== undefined) extractSpec(`${rf}.extract`, r.extract);
                }
                break;
            case 'originalAudio':
                if (!Array.isArray(v) || v.length > 5 || !v.every((x) => typeof x === 'string' && /^[A-Za-z0-9 _-]{1,30}$/.test(x))) c.err(field, 'up to 5 short words');
                break;
            case 'playbackHeaders': headerSet(field, v, { builtins: PLAYBACK_BUILTINS, secrets: [] }); break;
            case 'statuses': {
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                keysOnly(field, v, ['notListed', 'throttled', 'expired']);
                const allowed = { notListed: [404, 410], throttled: [429, 503] };
                const list = (sk, sv, ok, words) => {
                    if (!Array.isArray(sv) || sv.length > 5 || !sv.every((n) => Number.isInteger(n) && ok(n))) c.err(`${field}.${sk}`, words);
                };
                if (v.notListed !== undefined) list('notListed', v.notListed, (n) => allowed.notListed.includes(n), 'only 404 and 410: other statuses are failures the breaker must see');
                if (v.throttled !== undefined) list('throttled', v.throttled, (n) => allowed.throttled.includes(n), 'only 429 and 503');
                if (v.expired !== undefined) {
                    list('expired', v.expired, (n) => n >= 400 && n <= 499, 'statuses 400 to 499');
                    const others = [...(v.notListed || [404]), ...(v.throttled || [429])];
                    if (Array.isArray(v.expired) && v.expired.some((n) => others.includes(n))) c.err(`${field}.expired`, 'must not repeat a notListed or throttled status');
                }
                break;
            }
            case 'expiry':
                if (!isObj(v)) { c.err(field, 'an object { param, addSec }'); break; }
                keysOnly(field, v, ['param', 'addSec']);
                if (typeof v.param !== 'string' || !/^[A-Za-z0-9_]{1,20}$/.test(v.param)) c.err(`${field}.param`, 'a query field name');
                if (v.addSec !== undefined && (!Number.isInteger(v.addSec) || v.addSec < 0 || v.addSec > 86400)) c.err(`${field}.addSec`, 'whole seconds 0 to 86400');
                break;
            case 'secrets': {
                // Engine 3 (wave 1 K8): up to the heal list cap, and a value may come from a config field.
                const max = v3 ? v3.SECRETS_MAX : 3;
                if (!isObj(v) || Object.keys(v).length < 1 || Object.keys(v).length > max) { c.err(field, `an object of 1 to ${max} { name: REF }`); break; }
                for (const [n, ref] of Object.entries(v)) {
                    valueName(`${field}.${n}`, n);
                    if (v3 && isObj(ref)) { secretFromCheck(`${field}.${n}`, ref, c); continue; }
                    if (typeof ref !== 'string' || !SECRET_REF.test(ref)) {
                        c.err(`${field}.${n}`, v3 ? "a reference like <ID>_KEY or { from: 'healField', field, index, env }" : 'a reference like <ID>_KEY (A-Z 0-9 _, 3 to 40); the server reads env PROVIDER_SECRET_<REF>');
                    }
                }
                break;
            }
            case 'hooks':
                if (!isObj(v)) { c.err(field, 'an object { point: name }'); break; }
                for (const hk of Object.keys(v)) {
                    if (!hooks.POINTS.includes(hk)) c.err(`${field}.${hk}`, `unknown hook point; points: ${hooks.POINTS.join(', ')}`);
                    else c.err(`${field}.${hk}`, 'unknown hook; registered: none');
                }
                break;
            default: c.err(field, 'unknown field');
        }
    }
    if (partial) return;
    // Wave 3 delegate: the embed page's listed services find the rows; no request keys (jsonSourceDelegate.js).
    if (v3 && require('./jsonSourceDelegate').on(orig)) { for (const k of ['engine', 'accepts', 'base']) if (source[k] === undefined) c.err(f(k), 'required'); return; }
    const findHook = isObj(source.hooks) && source.hooks.find;
    for (const k of ['engine', 'accepts', 'base', 'output', 'fields']) if (source[k] === undefined) c.err(f(k), 'required');
    if (!findHook && source.requests === undefined && source.requestUrls === undefined) c.err(f('requests'), 'required: requests or requestUrls');
    if (isObj(source.accepts)) {
        const urls = Array.isArray(source.requests) ? source.requests.map((s, i) => [`${f('requests')}.${i}.url`, isObj(s) ? s.url : undefined])
            : source.requestUrls !== undefined ? [[f('requestUrls'), source.requestUrls]] : [];
        for (const t of ['movie', 'tv']) {
            if (!source.accepts[t]) continue;
            for (const [where, u] of urls) if (isObj(u) && !u[t]) c.err(`${where}.${t}`, `required: accepts.${t} is true`);
        }
        // Proof (spec 6). checks.runtime is record level: assertRunnable applies it.
        const chose = chooseProves(source) || Boolean(v3 && (v3.idOnPageProves(orig) || v3.addressProves(orig) || v3.titleMatchProves(orig)));
        if (source.accepts.tv && !titleIdFor(source, 'tv') && !chose) c.err(f('pick.titleId'), 'a series needs proof: pick.titleId, or a choose.where comparing with {tmdb} or {imdb}');
    }
    for (const n of secretNames) if (!usedSecrets.has(n) && !(isObj(source.hooks) && Object.keys(source.hooks).length)) c.err(`${f('secrets')}.${n}`, 'not used by any template or hook');
    // Fix brief R1: urlBase 'answer' resolves links against the address of a request; when that
    // address holds a secret, every relative link would carry it into a public row or subtitle.
    const secretIn = (u) => (isObj(u) ? [u.movie, u.tv] : [u]).some((t) => typeof t === 'string' && t.includes('{secret.'));
    const lastStep = Array.isArray(source.requests) ? source.requests[source.requests.length - 1] : null;
    const findSecret = !findHook && secretIn(Array.isArray(source.requests) ? (isObj(lastStep) ? lastStep.url : undefined) : source.requestUrls);
    const subSecret = isObj(source.subtitles) && isObj(source.subtitles.request) && secretIn(source.subtitles.request.url);
    const why = "not 'answer' when the request it resolves against has a secret in its address: a link resolved there would carry the secret";
    if (isObj(source.fields) && source.fields.urlBase === 'answer' && findSecret) c.err(f('fields.urlBase'), why);
    if (isObj(source.subtitles) && source.subtitles.urlBase === 'answer' && (findSecret || subSecret)) c.err(f('subtitles.urlBase'), why);
    // P0b D7: a config value stays out of rows: no link resolves against an address that holds one,
    // and every declared key is used.
    if (configNames.length) {
        const configIn = (u) => (isObj(u) ? Object.values(u) : [u]).some((t) => typeof t === 'string' && t.includes('{config.'));
        const findConfig = Array.isArray(source.requests) ? source.requests.some((st) => isObj(st) && configIn(st.url)) : configIn(source.requestUrls);
        const cwhy = "not 'answer' when a find request has a {config.<field>.<key>} in its address: a link resolved there would carry the config value";
        if (findConfig && isObj(source.fields) && source.fields.urlBase === 'answer') c.err(f('fields.urlBase'), cwhy);
        if (findConfig && isObj(source.subtitles) && source.subtitles.urlBase === 'answer') c.err(f('subtitles.urlBase'), cwhy);
        for (const n of configNames) if (!usedConfigs.has(n)) c.err(f(`configFields.${n}`), 'not used by any find request address');
    }
    for (const n of privateNames) if (!usedPrivates.has(n)) c.err(f(`privateFields.${n}`), 'not used by any request body field or header');
}

/** Wave 1 K4: a fields value (string or { movie, tv }) that holds a placeholder. */
const fieldTokens = (fv) => (typeof fv === 'string' ? fv.includes('{') : isObj(fv) && Object.values(fv).some((x) => typeof x === 'string' && x.includes('{')));

const CONFIG_FIELD = /^[a-zA-Z][a-zA-Z0-9]{0,39}$/;
/** Wave 1 K8: the object form of a secret, { from: 'healField', field, index, env }. */
function secretFromCheck(field, ref, c) {
    for (const k of Object.keys(ref)) if (!['from', 'field', 'index', 'env', 'bytes'].includes(k)) c.err(`${field}.${k}`, 'unknown field');
    if (ref.from !== 'healField') c.err(`${field}.from`, "only 'healField'");
    if (typeof ref.field !== 'string' || !CONFIG_FIELD.test(ref.field)) c.err(`${field}.field`, 'a config field name');
    if (ref.index !== undefined && !(Number.isInteger(ref.index) && ref.index >= 0 && ref.index <= 7)) c.err(`${field}.index`, '0 to 7');
    if (ref.env !== undefined && (typeof ref.env !== 'string' || !SECRET_REF.test(ref.env))) c.err(`${field}.env`, 'a reference like <ID>_KEY (A-Z 0-9 _, 3 to 40)');
    // Wave 3: a value of another UTF-8 length is ignored (jsonSourceParts.secretValue).
    if (ref.bytes !== undefined && !(Number.isInteger(ref.bytes) && ref.bytes >= 8 && ref.bytes <= 64)) c.err(`${field}.bytes`, '8 to 64');
}

/** The env REF of a secret entry: the string itself, or the object form's env (may be absent). */
const secretRefOf = (ref) => (typeof ref === 'string' ? ref : isObj(ref) && typeof ref.env === 'string' ? ref.env : null);

/** The record id as a REF prefix: capitals, any other character as _ (record ids are a-z 0-9). */
const refPrefix = (id) => String(id || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
/** Fix brief R5: a REF belongs to the record whose id, in capitals, it is or starts with followed by _. */
function ownsSecretRef(id, ref) {
    const ID = refPrefix(id);
    return Boolean(ID) && typeof ref === 'string' && (ref === ID || ref.startsWith(`${ID}_`));
}

/** Record-level rules for engine 2 (assertRunnable): secrets stay on the server; film proof with checks.runtime. */
function checkRequestsRecord(c, record) {
    const source = record.source || {};
    privateInline(c, record);
    // Wave 2 W10: record languages.shareBySameFile.
    if (isObj(record.languages) && record.languages.shareBySameFile !== undefined && !['give', 'take'].includes(record.languages.shareBySameFile)) c.err('languages.shareBySameFile', "one of 'give', 'take'");
    for (const k of CAPABILITY_TOP_REFUSED) if (Object.prototype.hasOwnProperty.call(record, k)) c.err(k, 'a capability block lives inside source and needs source.engine 3');
    // Wave 1 K9: engine 3 refuses secrets only on a device-only record (clientDoc serves no
    // source when secrets exist, so the app keeps its own code); engine 2 stays server only.
    const engine3 = Number.isInteger(source.engine) && source.engine >= 3;
    if (isObj(source.secrets) && engine3 && record.resolveOn === 'device') c.err('source.secrets', 'a record with secrets cannot run on the device only (resolveOn device)');
    else if (isObj(source.secrets) && !engine3 && ['device', 'both'].includes(record.resolveOn)) c.err('source.secrets', 'a record with secrets is server only (resolveOn server)');
    if (isObj(source.secrets)) {
        const ID = refPrefix(record.id);
        for (const [n, entry] of Object.entries(source.secrets)) {
            const ref = secretRefOf(entry);
            const where = typeof entry === 'string' ? `source.secrets.${n}` : `source.secrets.${n}.env`;
            if (typeof ref === 'string' && SECRET_REF.test(ref) && !ownsSecretRef(record.id, ref)) c.err(where, typeof entry === 'string' ? `a record names only its own secrets: ${ID} or ${ID}_<WORD>, like ${ID}_KEY` : `<ID>_ prefix: ${ID} or ${ID}_<WORD>`);
        }
    }
    const runtimeOff = record.checks && record.checks.runtime === false;
    const idOnPage = Number.isInteger(source.engine) && source.engine >= 3
        && (require('./jsonSourceBlocksCheck').idOnPageProves(source) || require('./jsonSourceBlocksCheck').addressProves(source)
            || require('./jsonSourceDelegate').on(source));
    if (isObj(source.accepts) && source.accepts.movie && runtimeOff && !titleIdFor(source, 'movie') && !chooseProves(source) && !idOnPage) {
        c.err('source.pick.titleId', 'a film needs proof: pick.titleId, a choose.where comparing with {tmdb} or {imdb}, or checks.runtime on');
    }
}

/**
 * A private config field (source.privateFields) lives on this server only: the record may not hold it in its
 * config, nor hold the server's value anywhere. The value itself is never named in the error.
 */
function privateInline(c, record) {
    const PC = require('../../lib/providers/privateConfig');
    const names = PC.namesOf(record);
    if (!names.length) return;
    const text = JSON.stringify(record);
    for (const n of names) {
        if (isObj(record.config) && Object.prototype.hasOwnProperty.call(record.config, n)) c.err(`config.${n}`, 'a private field (source.privateFields): its value lives on this server only, never in the record');
        const v = PC.valueOf(record.id, n);
        if (v && (text.includes(v) || text.includes(JSON.stringify(v).slice(1, -1)))) c.err(`source.privateFields.${n}`, 'the record holds the value of this private field: it lives on this server only');
    }
}

// The runtime of every engine is jsonSourceFlow.js.
const { resolveLink } = core();

module.exports = { CAPABILITY_BLOCKS, CAPABILITY_TOP_REFUSED, HEADERS_MAX, REQUEST_HEADERS_CEILING, REQUEST_FIELD_KEYS, REQUEST_SUB_KEYS, checkRequestsSource, checkRequestsRecord, patternSubsetError, resolveLink, str, namesUsed, chooseProves, templatesOf, ownsSecretRef, secretRefOf };
