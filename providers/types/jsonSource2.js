'use strict';
// json-source engine 2: the validator and the runtime for records with
// `source.engine: 2` (docs/provider-engine-spec.md, sections 2 to 6;
// docs/provider-framework.md "Engine 2 record"). Engine 1 records never reach
// this file: providers/types/json-source.js runs them unchanged.
//
// Flow per title (spec section 4):
//   gate -> ids (tmdb, imdb, title, year as the templates need) -> find
//   (hooks.find, or requests in order: buildRequest -> read -> statuses ->
//   decode -> extract -> choose -> take) -> pick -> proof -> subtitle request
//   -> label (whole list) -> read (files: one head read; masters: every one)
//   -> rows (with the mark rows.proof).
// Every answer, a hook's included, is data: the engine checks it, and a bad
// one is "answer shape changed".

const template = require('./template');
const hooks = require('./jsonSourceHooks');
const { scrubText, scrubError, holdsSecret, MIN_LENGTH: SECRET_MIN } = require('../../lib/providers/secretScrub');
const { knownLanguage, canonicalLanguage } = require('../../utils/streamSchema');

const core = () => require('./json-source')._internal;
// Lazy: canary loads the record list, which may load this file.
const filmLengthVerdict = (seconds, minutes) => require('../../lib/selfheal/canary').filmLengthVerdict(seconds, minutes);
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
const FIELD_KEYS_V2 = Object.freeze({
    files: ['list', 'url', 'quality', 'language', 'codec', 'kind', 'mode', 'each', 'parent', 'languageValue', 'urlBase'],
    master: ['url', 'list', 'language', 'label', 'urlBase', 'languageValue'],
});
const PARENT_KEYS = Object.freeze(['language', 'quality', 'codec', 'mode']);
const SUB_KEYS_V2 = Object.freeze(['list', 'url', 'language', 'languageHint', 'label', 'idPrefix', 'request', 'urlBase']);
// Header names a record may not set (review F9), and Content-Type (the engine sets it).
const BAD_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization|host|content-length|transfer-encoding|connection|range|content-type)$/i;
const SECRET_REF = /^[A-Z][A-Z0-9_]{2,39}$/;
const MASTERS_MAX = 8;
const HOOK_CALLS_MAX = 6;
const ID_TOKENS = ['{tmdb}', '{imdb}'];
// Built-ins per place.
const URL_BUILTINS = template.V2_BUILTINS;
const PLAYBACK_BUILTINS = Object.freeze(['base', 'tmdb', 'imdb', 'season', 'episode', 'title', 'year']);
const PATH_TOKENS = Object.freeze(['season', 'episode', 'tmdb', 'imdb']);
const QUALITY_WORD = /^(2160|1440|1080|720|480|360)$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '');
const asciiLower = (s) => s.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));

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
function checkSourceV2(c, source, { partial = false } = {}) {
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
    const usedSecrets = new Set();
    const tpl = (field, v, { builtins = URL_BUILTINS, values = [], secrets = secretNames, kind = 'raw' } = {}) => {
        if (typeof v !== 'string' || !v || v.length > 300 || /[\u0000-\u001f\u007f]/.test(v)) return c.err(field, 'must be text up to 300 characters');
        let used;
        try { used = template.scanV2(v, { builtins, values, secrets }); } catch (e) { return c.err(field, e.message); }
        for (const n of used) if (n.startsWith('secret.')) usedSecrets.add(n.slice(7));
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
    const headerSet = (field, v, opts) => {
        if (!isObj(v)) return c.err(field, 'must be an object of header names and values');
        const entries = Object.entries(v);
        if (entries.length > 10) return c.err(field, 'at most 10 headers');
        let looksSecret = () => false;
        try { looksSecret = require('../../lib/providers/schema').looksSecret; } catch { /* schema not loadable here: names still checked */ }
        for (const [k, x] of entries) {
            const hf = `${field}.${k}`;
            if (!/^[A-Za-z0-9-]{1,40}$/.test(k)) { c.err(hf, 'bad header name'); continue; }
            if (BAD_HEADER.test(k)) { c.err(hf, 'this header is set by the engine or refused (Cookie, Authorization, Host, Content-Length, Content-Type, Transfer-Encoding, Connection, Range)'); continue; }
            if (typeof x !== 'string' || x.length > 300 || /[\r\n\u2028\u2029\u0000-\u001f\u007f]/.test(x)) { c.err(hf, 'value must be one line up to 300 characters'); continue; }
            const viaSecret = x.includes('{secret.');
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
    const taken = [];          // every value name taken, in step order
    for (const [k, v] of Object.entries(source)) {
        const field = f(k);
        if (k === 'budgetMs' || k === 'stepTimeoutMs') { c.err(field, `not with engine 2: set limits.${k} (clamped)`); continue; }
        if (!SOURCE_KEYS_V2.includes(k)) { c.err(field, 'unknown field'); continue; }
        if (v === null && partial) continue;
        switch (k) {
            case 'engine':
                if (!Number.isInteger(v) || v < 1) c.err(field, 'a whole number from 1');
                else if (v > require('./json-source').ENGINE_VERSION) c.err(field, `needs engine ${v}; this server has engine ${require('./json-source').ENGINE_VERSION}`);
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
                headerSet(field, v, {});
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
                    const opts = { values: [...taken] };
                    if (s.url === undefined) c.err(`${sf}.url`, 'required'); else urlSpec(`${sf}.url`, s.url, opts);
                    if (s.headers !== undefined) headerSet(`${sf}.headers`, s.headers, opts);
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
                keysOnly(field, v, FIELD_KEYS_V2[out]);
                for (const [fk, fv] of Object.entries(v)) {
                    if (!FIELD_KEYS_V2[out].includes(fk)) continue;
                    if (fk === 'languageValue') {
                        if (typeof fv !== 'string' || !knownLanguage(fv)) c.err(`${field}.${fk}`, 'a known language name or code, like Telugu or te');
                    } else if (fk === 'urlBase') {
                        if (fv !== 'answer') tpl(`${field}.${fk}`, fv, { values: taken, secrets: [], kind: 'url' });
                    } else if (fk === 'parent') {
                        if (!isObj(fv) || !Object.keys(fv).length) { c.err(`${field}.parent`, 'an object of { language, quality, codec, mode } paths'); continue; }
                        keysOnly(`${field}.parent`, fv, PARENT_KEYS);
                        for (const [pk, pv] of Object.entries(fv)) if (PARENT_KEYS.includes(pk)) pathSpec(`${field}.parent.${pk}`, pv);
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
                keysOnly(field, v, SUB_KEYS_V2);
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
                    if (r.headers !== undefined) headerSet(`${rf}.headers`, r.headers, opts);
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
            case 'secrets':
                if (!isObj(v) || Object.keys(v).length < 1 || Object.keys(v).length > 3) { c.err(field, 'an object of 1 to 3 { name: REF }'); break; }
                for (const [n, ref] of Object.entries(v)) {
                    valueName(`${field}.${n}`, n);
                    if (typeof ref !== 'string' || !SECRET_REF.test(ref)) c.err(`${field}.${n}`, 'a reference like <ID>_KEY (A-Z 0-9 _, 3 to 40); the server reads env PROVIDER_SECRET_<REF>');
                }
                break;
            case 'hooks':
                if (!isObj(v)) { c.err(field, 'an object { point: name }'); break; }
                for (const [hk, hv] of Object.entries(v)) {
                    if (!hooks.POINTS.includes(hk)) c.err(`${field}.${hk}`, `unknown hook point; points: ${hooks.POINTS.join(', ')}`);
                    else if (typeof hv !== 'string' || !hooks.get(hk, hv)) c.err(`${field}.${hk}`, `unknown hook; registered: ${hooks.names(hk).join(', ') || 'none'}`);
                }
                break;
            default: c.err(field, 'unknown field');
        }
    }
    if (partial) return;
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
        const chose = chooseProves(source);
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
}

/** The record id as a REF prefix: capitals, any other character as _ (record ids are a-z 0-9). */
const refPrefix = (id) => String(id || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');
/** Fix brief R5: a REF belongs to the record whose id, in capitals, it is or starts with followed by _. */
function ownsSecretRef(id, ref) {
    const ID = refPrefix(id);
    return Boolean(ID) && typeof ref === 'string' && (ref === ID || ref.startsWith(`${ID}_`));
}

/** Record-level rules for engine 2 (assertRunnable): secrets stay on the server; film proof with checks.runtime. */
function checkRecordV2(c, record) {
    const source = record.source || {};
    for (const k of CAPABILITY_TOP_REFUSED) if (Object.prototype.hasOwnProperty.call(record, k)) c.err(k, 'a capability block lives inside source and needs source.engine 3');
    if (isObj(source.secrets) && ['device', 'both'].includes(record.resolveOn)) c.err('source.secrets', 'a record with secrets is server only (resolveOn server)');
    if (isObj(source.secrets)) {
        const ID = refPrefix(record.id);
        for (const [n, ref] of Object.entries(source.secrets)) {
            if (typeof ref === 'string' && SECRET_REF.test(ref) && !ownsSecretRef(record.id, ref)) c.err(`source.secrets.${n}`, `a record names only its own secrets: ${ID} or ${ID}_<WORD>, like ${ID}_KEY`);
        }
    }
    const runtimeOff = record.checks && record.checks.runtime === false;
    if (isObj(source.accepts) && source.accepts.movie && runtimeOff && !titleIdFor(source, 'movie') && !chooseProves(source)) {
        c.err('source.pick.titleId', 'a film needs proof: pick.titleId, a choose.where comparing with {tmdb} or {imdb}, or checks.runtime on');
    }
}

// ---- the runtime (engine 2) -------------------------------------------------------

/** Spec 3.4: a link as written when absolute https, else resolved against base. */
function resolveLink(raw, base) {
    const { httpsLink } = core();
    if (typeof raw !== 'string' || !raw.trim()) return null;
    if (httpsLink(raw)) return raw;
    if (!base) return null;
    try {
        const u = new URL(raw, base);
        return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
    } catch { return null; }
}

/** Subtitle files from raw items, relative links against base: https only, no repeats. */
function subtitlesOf2(list, spec = {}, base = null, start = []) {
    const { firstOf, httpsUrl } = core();
    const out = start.map((s) => ({ ...s }));
    for (const s of Array.isArray(list) ? list : []) {
        if (!s || typeof s !== 'object') continue;
        const raw = firstOf(s, spec.url || ['url']);
        const url = httpsUrl(raw) || resolveLink(raw == null ? null : String(raw), base);
        if (!url || out.some((x) => x.url === url)) continue;
        const code = firstOf(s, spec.language);
        const hint = firstOf(s, spec.languageHint);
        const label = String(firstOf(s, spec.label || ['label']) || '').trim() || null;
        const lang = (code && canonicalLanguage(code)) || knownLanguage(hint) || knownLanguage(label) || label || (code && String(code)) || `Subtitle ${out.length + 1}`;
        out.push({ url, lang, label: label || lang, id: `${spec.idPrefix || 'sub'}-${out.length}` });
    }
    return out;
}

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

const notListed = (why) => ({ notListed: true, ...(why ? { why } : {}) });

/**
 * The engine 2 resolver. Built lazily by json-source.js create() for a record
 * whose live source says engine 2. env: { record, current, deps, opts, patternKey }.
 */
function createV2(env) {
    const { record, current, deps, opts, patternKey } = env;
    const J = require('./json-source');
    const C = core();
    const tagged = require('../../lib/media/taggedHlsRow');
    const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');

    /** The secret values this record's deps give: scrubbed from every error and log line (review B1). */
    function secretValuesOf(rec) {
        const d = deps();
        if (!d.secret) return [];
        return Object.values((rec && rec.source && rec.source.secrets) || {}).map((ref) => d.secret(ref)).filter((v) => typeof v === 'string' && v.trim() && v.length >= SECRET_MIN);
    }
    // Fix brief R3: scrubbed with this record's own secrets only (its deps values and its env refs).
    const clean = (rec, text) => scrubText(text, secretValuesOf(rec), { record: rec });

    function hook(rec, point) {
        const name = rec.source.hooks && rec.source.hooks[point];
        if (!name) return null;
        const fn = hooks.get(point, name);
        if (!fn) throw new Error(`${rec.id}: hook ${point} "${name}" is not registered`);
        return Object.assign((...a) => Promise.resolve().then(() => fn(...a)).catch((e) => {
            throw Object.assign(new Error(`${rec.label || rec.id} hook ${point} "${name}" failed: ${clean(rec, String(e && e.message)).slice(0, 80)}`), { hookCrash: true });
        }), { hookName: name });
    }

    function setup(type, season, episode, tmdbId) {
        const rec = current();
        if (rec !== record) J.assertRunnable(rec);
        const source = rec.source;
        const runLimits = require('../../lib/providers/records').runLimits(rec);
        const lim = { ...J.ENGINE_DEFAULTS };
        for (const k of ['budgetMs', 'stepTimeoutMs']) if (Number.isFinite(runLimits[k])) lim[k] = C.clampLimit(k, runLimits[k]);
        Object.assign(lim, opts.limits || {});
        const d = deps();
        const signal = AbortSignal.timeout(lim.budgetMs);
        const label = rec.label || rec.id;
        // The values of the secrets this title filled in, for the reader's
        // cross-origin rule (review I1) and the scrub of its errors (B1).
        const secretValues = new Set();
        const read = async (url, { method = 'GET', headers = {}, body, bytes = false, maxBytes } = {}) => {
            if (!C.httpsUrl(url)) throw Object.assign(new Error(`refused address: https only (${label})`), { code: 'EBADSCHEME' });
            try {
                return await d.read(url, { signal, headers, timeoutMs: lim.stepTimeoutMs, ...(method !== 'GET' ? { method, body } : {}),
                    ...(bytes ? { bytes: true, maxBytes } : { maxBytes: C.TEXT_MAX }), ...(secretValues.size ? { secretValues: [...secretValues] } : {}) });
            } catch (e) {
                // An engine error never holds the request address (review B1): a reader may copy it in.
                throw scrubError(withoutAddress(e, url), [...secretValues], { record: rec });
            }
        };
        const runPattern = async (src, text) => {
            if (opts.sandbox) return require('../../lib/providers/patternSandbox').call('fns', 'firstGroup', [src, 'i', require('../../lib/providers/patternSandbox').cut(text)], patternKey);
            return require('../../lib/providers/patternFns').firstGroup(src, 'i', text);
        };
        const statuses = { ...C.DEFAULT_STATUSES, ...(source.statuses || {}) };
        const title = { type, season, episode, tmdbId: String(tmdbId) };
        return { rec, source, d, read, label, statuses, title, runPattern, secretValues, now: d.now(), tag: `[${rec.id}]`,
            desc: `${type} ${tmdbId}${type === 'tv' ? ` S${season}E${episode}` : ''}` };
    }

    /** Per-title state: values taken, the hook request count, secrets. */
    function titleState(s, ids) {
        const values = {};
        const secrets = s.source.secrets || {};
        let secretUses = 0;
        const secretOf = (name) => {
            if (!Object.prototype.hasOwnProperty.call(secrets, name)) throw new Error(`${s.label} secret ${name} is not named in source.secrets`);
            const v = s.d.secret ? s.d.secret(secrets[name]) : null;
            if (blank(v)) throw Object.assign(new Error(`${s.label} missing secret ${name}`), { code: 'MISSING_SECRET' });
            // Fix brief R3: a short value would make the scrub damage normal text. Named by its variable only.
            if (String(v).length < SECRET_MIN) throw Object.assign(new Error(`${s.label} secret ${name}: env PROVIDER_SECRET_${secrets[name]} is under ${SECRET_MIN} characters; refused`), { code: 'SHORT_SECRET' });
            s.secretValues.add(String(v));
            secretUses++;
            return String(v);
        };
        const lookup = (name) => {
            if (name.startsWith('v.')) return values[name.slice(2)];
            if (name.startsWith('secret.')) return secretOf(name.slice(7));
            switch (name) {
                case 'base': return s.source.base;
                case 'tmdb': return ids.tmdb;
                case 'imdb': return ids.imdb;
                case 'season': return s.title.season == null ? null : String(s.title.season);
                case 'episode': return s.title.episode == null ? null : String(s.title.episode);
                case 'timestamp': return String(Math.floor(s.now / 1000));
                case 'title': return ids.title;
                case 'year': return ids.year;
                default: return null;
            }
        };
        let hookCalls = 0;
        let lastUrl = null;
        const ctxRequest = async (req) => {
            if (++hookCalls > HOOK_CALLS_MAX) throw new Error(`${s.label} hook made more than ${HOOK_CALLS_MAX} requests`);
            if (!isObj(req) || typeof req.url !== 'string') throw C.shapeError(s.label);
            const method = req.method || 'GET';
            if (!['GET', 'POST'].includes(method)) throw C.shapeError(s.label);
            const headers = checkedHeaders(s, req.headers || {});
            if (req.body !== undefined && typeof req.body !== 'string') throw C.shapeError(s.label);
            // Fix brief R2: a hook request that carries a secret goes only to an origin the record lists.
            if (carriesSecret(s, { url: req.url, headers, body: req.body })) secretHostOk(s, { name: 'hook request' }, req.url);
            const res = await s.read(req.url, { method, headers, body: req.body });
            if (s.statuses.throttled.includes(res.status)) throw C.throttled(s.label, 'hook request', res);
            lastUrl = res.url || req.url;
            return { status: res.status, text: String(res.text == null ? '' : res.text), url: lastUrl };
        };
        return { values, lookup, secretOf, ctxRequest, lastUrl: () => lastUrl, secretUses: () => secretUses };
    }

    function checkedHeaders(s, h) {
        if (!isObj(h)) throw C.shapeError(s.label);
        const out = {};
        for (const [k, v] of Object.entries(h)) {
            if (typeof v !== 'string' || !/^[A-Za-z0-9-]{1,40}$/.test(k)) throw C.shapeError(s.label);
            if (/[\r\n]/.test(v)) throw new Error(`${s.label} header ${k} has a line break`);
            out[k] = v;
        }
        return out;
    }

    function fillHeaders(s, st, h, builtinsOnly = false) {
        const out = {};
        for (const [k, v] of Object.entries(h || {})) {
            const filled = v.includes('{') ? template.fillV2(v, builtinsOnly ? (n) => (n.includes('.') ? null : st.lookup(n)) : st.lookup, 'raw') : v;
            if (/[\r\n]/.test(filled)) throw new Error(`${s.label} header ${k} has a line break`);
            // Spec 9 F4: non-ASCII text in a header is sent percent-encoded (UTF-8), the same in Node and Kotlin.
            out[k] = filled.replace(/[^\x00-\x7f]+/g, (m) => encodeURIComponent(m));
        }
        return out;
    }

    function ctxOf(s, ids, st, extra = {}) {
        return { source: s.source, title: s.title, ids, values: st.values, now: s.now, label: s.label,
            request: st.ctxRequest, secret: st.secretOf, runPattern: s.runPattern, ...extra };
    }

    /** Throws unless the record itself lists the origin of [url]: scheme, host and port (fix brief C2, R2). */
    function secretHostOk(s, step, url) {
        let u = null;
        try { u = new URL(url); } catch { /* not a URL: the reader refuses it */ }
        if (u && listedOrigins(s.rec).has(u.origin)) return;
        throw Object.assign(new Error(`${s.label} ${step.name}: a secret is never sent to ${(u && u.host) || '?'}, a host the record does not list`), { code: 'ESECRETHOST' });
    }

    /** The record's own secret values: what this title filled in and what its deps give (fix brief R1, R2). */
    function ownSecrets(s) { return [...new Set([...secretValuesOf(s.rec), ...s.secretValues])]; }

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

    /** One request step (or the subtitle request): { root, url } or { notListed, why }. Throws on a broken answer. */
    async function runStep(s, ids, st, step, { last = false } = {}) {
        const type = s.title.type;
        const urlT = C.pathFor(step.url, type);
        if (!urlT) return notListed(`${step.name} has no ${type} address`);
        const method = step.method || 'GET';
        const usesBefore = st.secretUses();
        const headers = fillHeaders(s, st, step.headers);
        let body;
        if (step.body) {
            const entries = Object.entries(step.body.fields).map(([k, v]) => [k, typeof v === 'string' ? template.fillV2(v, st.lookup, 'raw') : v]);
            if (step.body.type === 'json') { body = JSON.stringify(Object.fromEntries(entries)); headers['Content-Type'] = 'application/json'; }
            else { body = new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
        }
        let req = { method, url: template.fillV2(urlT, st.lookup, 'url'), headers, body };
        const build = hook(s.rec, 'buildRequest');
        if (build) {
            const r = await build(ctxOf(s, ids, st, { step, built: { ...req, headers: { ...req.headers } } }));
            if (!isObj(r) || typeof r.url !== 'string' || (r.method && !['GET', 'POST'].includes(r.method)) || (r.body !== undefined && typeof r.body !== 'string')) throw C.shapeError(s.label);
            req = { method: r.method || 'GET', url: r.url, headers: checkedHeaders(s, r.headers || {}), body: r.body };
        }
        // Fix brief C2: a step that filled a secret (url, header or body) goes only to a host
        // the record lists; a host taken from an answer ({v.*}) never gets one.
        if (st.secretUses() > usesBefore || carriesSecret(s, req)) secretHostOk(s, step, req.url);
        const res = await s.read(req.url, { method: req.method, headers: req.headers, body: req.body });
        if (s.statuses.notListed.includes(res.status)) return notListed(step.name === 'request' ? null : `${step.name} HTTP ${res.status}`);
        if (s.statuses.throttled.includes(res.status)) throw C.throttled(s.label, step.name, res);
        if (res.status !== 200) throw Object.assign(new Error(`${s.label} ${step.name} HTTP ${res.status}`), { status: res.status });
        const ctx = ctxOf(s, ids, st, { step, source: { ...s.source, extract: step.extract || { from: 'json' } } });
        const decode = hook(s.rec, 'decode');
        const text = decode ? await decode(String(res.text == null ? '' : res.text), ctx) : String(res.text == null ? '' : res.text);
        if (typeof text !== 'string') throw C.shapeError(s.label);
        const extract = hook(s.rec, 'extract');
        const root = extract ? await extract(text, ctx) : await J.DEFAULTS.extract(text, ctx);
        if (root == null) return notListed(last ? null : `${step.name} has no data`);
        if (typeof root !== 'object') throw C.shapeError(s.label);
        let from = root;
        if (step.choose) {
            const list = C.at(root, step.choose.list);
            if (!Array.isArray(list)) throw C.shapeError(s.label);
            const want = step.choose.where.map((w) => ({ path: w.path, value: template.fillV2(w.equals, st.lookup, 'raw') }));
            from = list.find((it) => want.every((w) => sameText(str(C.at(it, w.path)), w.value)));
            if (from === undefined) return notListed(`no match in ${step.name}`);
        }
        for (const [n, p] of Object.entries(step.take || {})) {
            const v = str(C.at(from, p));
            if (v == null) return notListed(`${step.name} has no ${n}`);
            st.values[n] = v;
        }
        return { root, url: res.url || req.url };
    }

    const stepsOf = (source) => (Array.isArray(source.requests) ? source.requests
        : [{ name: 'request', method: 'GET', url: source.requestUrls, headers: source.requestHeaders, extract: source.extract }]);

    /** The finder: { kind, links, subtitles, proof, answerUrl } or { notListed, why }. */
    async function find(s, ids, st) {
        let root; let answerUrl = null;
        const findHook = hook(s.rec, 'find');
        if (findHook) {
            root = await findHook(ctxOf(s, ids, st));
            if (root == null) return notListed('find hook: not listed');
            if (typeof root !== 'object') throw C.shapeError(s.label);
            answerUrl = st.lastUrl();
        } else {
            const steps = stepsOf(s.source);
            for (let i = 0; i < steps.length; i++) {
                const r = await runStep(s, ids, st, steps[i], { last: i === steps.length - 1 });
                if (r.notListed) return r;
                root = r.root; answerUrl = r.url;
            }
        }
        const pickHook = hook(s.rec, 'pick');
        const ctx = ctxOf(s, ids, st, { answerUrl });
        const found = pickHook ? await pickHook(root, ctx) : pick(s, ids, st, root, answerUrl);
        if (!found || found.notListed) return notListed(found && found.why);
        if (!['files', 'master'].includes(found.kind) || !Array.isArray(found.links)) throw C.shapeError(s.label);
        // Spec 2.6: links present but none usable is a changed answer, not "not listed".
        const usable = found.links.filter((l) => l && C.httpsLink(l.url));
        if (!found.links.length) return notListed();
        if (!usable.length) throw C.shapeError(s.label);
        let proof = found.proof || null;
        if (pickHook) proof = idProof(s, ids, root, st) || null;
        if (proof === 'mismatch') return notListed('page is for another title');
        if (!proof && chooseProves(s.source) && !findHook) proof = 'id';
        return { kind: found.kind, links: usable, subtitles: Array.isArray(found.subtitles) ? found.subtitles : [], proof, answerUrl };
    }

    /** With a pick hook the engine still compares pick.titleId on the item. */
    function idProof(s, ids, root, st) {
        const idPath = C.pathFor((s.source.pick || {}).titleId, s.title.type);
        if (!idPath) return null;
        let item;
        try { item = C.at(root, fillPath(C.pathFor((s.source.pick || {}).item, s.title.type) || '', ids, s)); } catch { return null; }
        const id = str(C.at(item, idPath));
        if (id == null) return null;
        return id === String(ids[(s.source.accepts || {}).id] || ids.tmdb) ? 'id' : 'mismatch';
    }

    function fillPath(p, ids, s) {
        if (!p || !p.includes('{')) return p;
        const vals = { tmdb: ids.tmdb, imdb: ids.imdb, season: s.title.season == null ? null : String(s.title.season), episode: s.title.episode == null ? null : String(s.title.episode) };
        return template.fillV2(p, (n) => vals[n], 'path');
    }

    /** The default pick (engine 2). */
    function pick(s, ids, st, root, answerUrl) {
        const { source, title } = s;
        const type = title.type;
        const p = source.pick || {};
        const fields = source.fields || {};
        const F = (k) => C.pathFor(fields[k], type);
        let item;
        try { item = C.at(root, fillPath(C.pathFor(p.item, type) || '', ids, s)); } catch { return notListed('a path value holds a dot'); }
        const idPath = C.pathFor(p.titleId, type);
        const want = String(ids[(source.accepts || {}).id] || ids.tmdb);
        let proof = null;
        const compareId = (o) => {
            const id = idPath ? str(C.at(o, idPath)) : null;
            if (id == null) return null;
            return id === want ? 'id' : `page is for ${id}`;
        };
        if (type === 'tv' && p.episodes) {
            // Spec 2.3: {season} {episode} {tmdb} {imdb} are filled in these paths as in pick.item (review N1).
            let e;
            try { e = Object.fromEntries(Object.entries(p.episodes).map(([k, v]) => [k, fillPath(v, ids, s)])); } catch (err) {
                if (err && err.code === 'PATH_VALUE') return notListed('a path value holds a dot');
                throw err;
            }
            const seasons = C.at(item, e.seasons);
            if (!item || !Array.isArray(seasons)) return notListed();
            const r = compareId(item);
            if (r && r !== 'id') return notListed(r);
            proof = r;
            const se = seasons.find((x) => sameNumber(C.at(x, e.seasonNumber), title.season));
            const list = se ? C.at(se, e.list) : null;
            item = Array.isArray(list) ? list.find((x) => sameNumber(C.at(x, e.episodeNumber), title.episode)) : null;
            if (!item || (e.ready && C.at(item, e.ready) === false)) return notListed();
        } else if (idPath) {
            if (item && typeof item === 'object') {
                const r = compareId(item);
                if (r && r !== 'id') return notListed(r);
                proof = r;
            }
        }
        if (!item || typeof item !== 'object') return notListed();
        const base = urlBaseOf(fields.urlBase, st, answerUrl);
        const subSpec = source.subtitles || {};
        const subtitles = subtitlesOf2(C.at(item, C.pathFor(subSpec.list, type)), subSpec, urlBaseOf(subSpec.urlBase, st, answerUrl));
        const linkOf = (o, parent) => {
            const own = (k) => (F(k) ? C.at(o, F(k)) : undefined);
            const up = (k) => (parent && fields.parent && C.pathFor(fields.parent[k], type) ? C.at(parent, C.pathFor(fields.parent[k], type)) : undefined);
            const pickV = (k) => { const v = own(k); return blank(v) && parent ? up(k) : v; };
            return { raw: own('url'), url: resolveLink(own('url'), base), quality: pickV('quality'), language: pickV('language'), codec: pickV('codec'), mode: pickV('mode'),
                kind: fields.kind ? own('kind') : null, label: F('label') ? own('label') : undefined };
        };
        if (source.output === 'master') {
            let links;
            if (fields.list !== undefined) {
                const list = C.at(item, F('list'));
                if (list != null && !Array.isArray(list)) throw C.shapeError(s.label);
                links = (list || []).filter((t) => t && typeof t === 'object').map((t) => linkOf(t, null));
            } else {
                links = [linkOf(item, null)];
            }
            const present = links.filter((l) => !blank(l.raw));
            // Spec 4: at most MASTERS_MAX; Telugu first, then one per language, as for files.
            const ok = C.keepFiles(present.filter((l) => l.url).filter((l, i, a) => a.findIndex((x) => x.url === l.url) === i),
                MASTERS_MAX, (m) => console.log(`${s.tag} ${m}`), 'masters');
            if (!present.length) return notListed();
            if (!ok.length) throw C.shapeError(s.label);
            return { kind: 'master', links: ok.map((l) => ({ url: l.url, language: str(l.language), label: str(l.label) })), subtitles, proof };
        }
        const list = C.at(item, F('list'));
        if (list != null && !Array.isArray(list)) throw C.shapeError(s.label);
        const entries = [];
        for (const t of list || []) {
            if (!t || typeof t !== 'object') continue;
            if (fields.each !== undefined) {
                const inner = C.at(t, C.pathFor(fields.each, type));
                if (inner == null) continue;
                if (!Array.isArray(inner)) throw C.shapeError(s.label);
                for (const x of inner) if (x && typeof x === 'object') entries.push(linkOf(x, t));
            } else entries.push(linkOf(t, null));
        }
        // Same rule as engine 1 (86b1840): items there but none usable (no https
        // link of the wanted kind) is a changed answer; none at all is not listed.
        const kindWanted = String(source.fileKind || 'mp4').toLowerCase();
        const anyItem = entries.length > 0;
        const links = entries.filter((t) => t.url && String(t.kind || kindWanted).toLowerCase() === kindWanted)
            .filter((t, i, a) => a.findIndex((x) => x.url === t.url) === i)
            .map((t) => ({ url: t.url, quality: QUALITY_WORD.test(String(str(t.quality) || '')) ? `${String(t.quality)}p` : t.quality,
                language: t.language, codec: t.codec, mode: t.mode, kind: t.kind }));
        if (!links.length) { if (anyItem) throw C.shapeError(s.label); return notListed(); }
        return { kind: 'files', links: C.keepFiles(links, C.FILES_MAX, (m) => console.log(`${s.tag} ${m}`)), subtitles, proof };
    }

    function urlBaseOf(spec, st, answerUrl) {
        if (spec === undefined) return null;
        if (spec === 'answer') return answerUrl && C.httpsUrl(answerUrl) ? answerUrl : null;
        let u;
        try { u = template.fillV2(spec, st.lookup, 'url'); } catch { return null; }
        return C.httpsUrl(u) ? u : null;
    }

    /** Spec 2.5: the subtitle request. Never fails the title. */
    async function subtitleRequest(s, ids, st, found) {
        const spec = s.source.subtitles;
        if (!spec || !spec.request) return found.subtitles;
        try {
            const r = await runStep(s, ids, st, { name: 'subtitles', ...spec.request }, { last: true });
            if (r.notListed) throw new Error(r.why || 'not listed');
            const list = C.at(r.root, C.pathFor(spec.list, s.title.type));
            return subtitlesOf2(list, spec, urlBaseOf(spec.urlBase, st, r.url), found.subtitles);
        } catch (e) {
            console.log(`${s.tag} subtitles failed: ${clean(s.rec, String(e && e.message)).slice(0, 80)}`);
            return found.subtitles;
        }
    }

    /** Spec 5: the whole-list label. The record's originalAudio always wins. */
    async function labels(s, ids, st, links) {
        const originals = (s.source.originalAudio || []).map((v) => String(v).trim().toLowerCase());
        const isOriginal = (l) => originals.length > 0 && [l.mode, l.language].some((v) => originals.includes(String(v || '').trim().toLowerCase()));
        const fixed = s.source.fields && s.source.fields.languageValue ? knownLanguage(s.source.fields.languageValue) : null;
        const say = hook(s.rec, 'label');
        let answers;
        if (say) {
            answers = await say(links.map((l) => ({ ...l })), ctxOf(s, ids, st));
            if (!Array.isArray(answers) || answers.length !== links.length) throw C.shapeError(s.label);
        } else {
            answers = links.map((l) => {
                const stated = String(l.language || '').trim();
                const name = stated || fixed || 'Unknown';
                return { audioName: name, language: knownLanguage(name), original: false };
            });
        }
        return answers.map((x, i) => {
            const original = isOriginal(links[i]) || Boolean(x && x.original);
            const audioName = original ? 'Original' : String((x && x.audioName) || 'Unknown').slice(0, 40);
            return { original, audioName, language: original ? null : (x && typeof x.language === 'string' ? x.language : null) };
        });
    }

    function wrongFilm(s, n) {
        const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
        acct.found(n, 'runtime');
        acct.drop('policy', 'runtime', n);
        const summary = acct.summary([]);
        return attach(Object.assign([], { titleMiss: true }), opts.trial ? summary : recordDrops(summary));
    }

    const runtimeOn = (s) => s.title.type === 'movie' && !(s.rec.checks && s.rec.checks.runtime === false);

    // Spec 6 length rule, two levels: a shorter copy (0.6 to 0.82 of the TMDB
    // runtime) is kept and marked with its measured length. The answer's
    // sameNameFilm and lengthSuspect (lib/media/rowLength.js) and the players'
    // strict rule then decide; the engine never drops it.
    function markShorter(s, row, seconds, want) {
        row.durationSec = Math.round(seconds * 10) / 10;
        console.log(`${s.tag} ${s.desc} shorter copy ${Math.round(seconds / 60)}m vs TMDB ${want}m: kept with durationSec`);
    }

    async function readFiles(s, ids, st, found, headers) {
        const said = await labels(s, ids, st, found.links);
        const originalTags = (link, x) => (x.original ? C.shapeTags(s.d.cachedTags(link.url)) : null);
        const rows = found.links.map((l, i) => C.fileRow(s.rec, l, said[i], found.subtitles, originalTags(l, said[i]), headers));
        if (!rows.length) return Object.assign([], { notListed: true });
        const best = [...rows].sort((a, b) => Number(b.languages.includes('Telugu')) - Number(a.languages.includes('Telugu')) || C.heightOf(b) - C.heightOf(a))[0];
        let head;
        try {
            head = await s.read(best.url, { bytes: true, maxBytes: C.HEAD_BYTES + 1, headers: { ...headers, Range: `bytes=0-${C.HEAD_BYTES}` } });
        } catch (e) {
            throw new Error(`${s.label} file unreachable (${clean(s.rec, String(e && e.message)).slice(0, 60)})`);
        }
        if (s.statuses.throttled.includes(head.status)) throw C.throttled(s.label, 'file', head);
        if (head.status !== 200 && head.status !== 206) throw new Error(`${s.label} file HTTP ${head.status}`);
        const bytes = Buffer.isBuffer(head.bytes) ? head.bytes : Buffer.from(head.bytes || []);
        if (!/ftyp/.test(bytes.subarray(0, 64).toString('latin1'))) throw new Error(`${s.label} file not mp4`);
        if (runtimeOn(s)) {
            const { mp4Seconds } = require('../../lib/selfheal/proof');
            const seconds = mp4Seconds(bytes);
            const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
            const verdict = filmLengthVerdict(seconds, want);
            if (verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds / 60)}m vs TMDB ${want}m; rows dropped`);
                return wrongFilm(s, rows.length);
            }
            if (verdict === 'shorter') markShorter(s, best, seconds, want);
        }
        const cold = rows.map((row, i) => ({ row, url: found.links[i].url })).filter((x, i) => said[i].original && s.d.cachedTags(found.links[i].url) === undefined);
        if (cold.length) s.d.probeLater(s.rec.id, s.title.tmdbId, cold);
        console.log(`${s.tag} ${s.desc}: ${rows.length} file(s) ` + rows.map((r) => `${r.quality}:${r.languages.join('/') || 'und'}`).join(','));
        return rows;
    }

    /** Spec 4 step 10: an untagged master takes the link's stated language. Nothing is removed. */
    // The audio name is the master's label (fields.label) when it has one, else the language (spec 4 step 10).
    function stateLanguage(row, lang, label) {
        if (!lang || row.languages.length) return row;
        const name = String(label || '').trim().slice(0, 40) || null;
        // Several untagged renditions (review I3): the row keeps the stated
        // language for the ranking (CLAUDE.md rule 1), but no track is guessed
        // to be that one: the audio entries stay as the master has them.
        if (row.audio.length > 1) { /* tracks unchanged */ }
        else if (row.audio.length === 1) row.audio[0] = { ...row.audio[0], language: lang, name: name || row.audio[0].name || lang };
        else row.audio = [{ tagged: false, language: lang, languageCode: null, name: name || lang, uri: null, channels: null, codec: null, default: true }];
        row.languages = [lang];
        row.languageSource = 'record';
        row.title = row.title.replace(/ · Unknown$/, ` · ${lang}`);
        return row;
    }

    async function readMasters(s, ids, st, found, headers, refind) {
        const hosts = (s.rec.hostRoutes || []).map((h) => h.host).filter(Boolean);
        let results;
        for (let attempt = 0; attempt < 2; attempt++) {
            results = await Promise.all(found.links.map((l) => {
                const host = new URL(l.url).hostname;
                if (hosts.length && !hosts.includes(host)) console.log(`${s.tag} master on a new host ${host} for ${s.desc}`);
                return s.read(l.url, { headers }).then((r) => ({ r }), (e) => ({ e }));
            }));
            const expired = results.some((x) => x.r && s.statuses.expired.includes(x.r.status));
            if (!expired || attempt === 1) break;
            console.log(`${s.tag} master expired for ${s.desc}: finder read again for a fresh link`);
            found = await refind();
            if (found.notListed) return Object.assign([], { notListed: true });
        }
        const fixed = s.source.fields && s.source.fields.languageValue ? knownLanguage(s.source.fields.languageValue) : null;
        const rows = []; const texts = []; const failures = [];
        results.forEach((x, i) => {
            const link = found.links[i];
            let err = x.e || null;
            if (!err && s.statuses.throttled.includes(x.r.status)) err = C.throttled(s.label, 'master', x.r);
            else if (!err && x.r.status !== 200) err = Object.assign(new Error(`${s.label} master HTTP ${x.r.status}`), { status: x.r.status });
            let row = null;
            if (!err) {
                const display = link.label ? `${s.label} ${String(link.label).slice(0, 30)}` : s.label;
                row = tagged.rowFromMaster(x.r.text, link.url, { provider: s.rec.id, display, headers, subtitles: found.subtitles });
                if (!row) err = new Error(`${s.label} master has no variants`);
            }
            if (err) { failures.push(err); if (found.links.length > 1) console.log(`${s.tag} master ${i} failed: ${clean(s.rec, String(err.message)).slice(0, 80)}`); return; }
            const lang = (link.language && knownLanguage(link.language)) || fixed;
            rows.push(stateLanguage(row, lang, link.label));
            texts.push({ text: x.r.text, url: link.url });
        });
        if (!rows.length) throw failures[0];
        if (runtimeOn(s)) {
            const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
            const iTel = rows.findIndex((r) => r.languages.includes('Telugu'));
            const t = texts[iTel >= 0 ? iTel : 0];
            const rc = await tagged.runtimeCheck(t.text, t.url, want, (u) => s.read(u, { headers }));
            const verdict = rc.verdict === 'mismatch' ? filmLengthVerdict(rc.seconds, want) : rc.verdict;
            if (verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(rc.seconds / 60)}m vs TMDB ${want}m; rows dropped`);
                return wrongFilm(s, rows.length);
            }
            if (verdict === 'shorter') markShorter(s, rows[iTel >= 0 ? iTel : 0], rc.seconds, want);
            if (rc.seconds) console.log(`${s.tag} ${s.desc} runtime ${Math.round(rc.seconds / 60)}m vs TMDB ${want || '-'}m (${rc.verdict})`);
        }
        console.log(`${s.tag} ${s.desc}: ${rows.length} master(s) ` + rows.map((r) => `${r.quality}:${r.languages.join('/') || 'und'}`).join(','));
        return rows;
    }

    /** Every error the engine throws for a title: scrubbed of the record's secret values (review B1). */
    async function legacy(...args) {
        try {
            return await legacyIn(...args);
        } catch (e) {
            throw scrubError(e, secretValuesOf(current()), { record: current() });
        }
    }

    async function legacyIn(tmdbId, mediaType = 'movie', season = null, episode = null) {
        const type = mediaType === 'movie' ? 'movie' : 'tv';
        const accepts = current().source.accepts || {};
        if (!accepts[type]) return Object.assign([], { notListed: true });
        if (type === 'tv' && !(season && episode)) return Object.assign([], { notListed: true });
        const s = setup(type, season, episode, tmdbId);
        const used = namesUsed(s.source);
        const ids = { tmdb: String(tmdbId), imdb: null, title: null, year: null };
        const quietNotListed = (why) => { console.log(`${s.tag} not listed ${s.desc}: ${why}`); return Object.assign([], { notListed: true, why }); };
        if (accepts.id === 'imdb' || used.has('imdb')) {
            ids.imdb = await s.d.imdbOf(type, tmdbId).catch(() => null);
            if (!ids.imdb) { console.log(`${s.tag} no IMDb id for ${s.desc}`); return Object.assign([], { notListed: true }); }
        }
        if (used.has('title') || used.has('year')) {
            const info = s.d.titleInfo ? await s.d.titleInfo(type, tmdbId).catch(() => null) : null;
            ids.title = info && !blank(info.title) ? String(info.title) : null;
            ids.year = info && /^\d{4}$/.test(String(info.year || '')) ? String(info.year) : null;
            if (used.has('title') && !ids.title) return quietNotListed('no title');
            if (used.has('year') && !ids.year) return quietNotListed('no year');
        }
        const st = titleState(s, ids);
        const findOnce = async () => {
            try { return await find(s, ids, st); } catch (e) {
                if (e && e.code === 'TEMPLATE_VALUE') return notListed(`no ${String(e.placeholder || 'value').replace(/^v\./, '')}`);
                throw e;
            }
        };
        const found = await findOnce();
        if (found.notListed) return quietNotListed(found.why || 'not in its answer');
        // Spec 6: no id and no runtime check = no proof; not listed.
        if (!found.proof) {
            if (runtimeOn(s)) found.proof = 'runtime';
            else return quietNotListed('no id to prove the title');
        }
        found.subtitles = await subtitleRequest(s, ids, st, found);
        // Fix brief R1: a link or subtitle that holds a secret is dropped before any read.
        const dropped = { rows: 0, subs: 0 };
        const screen = (f) => {
            const before = { links: f.links.length, subs: f.subtitles.length };
            f.links = f.links.filter((l) => !itemHolds(s, l));
            f.subtitles = f.subtitles.filter((x) => !itemHolds(s, x));
            dropped.rows = before.links - f.links.length; dropped.subs = before.subs - f.subtitles.length;
            if (!f.links.length) throw secretDropError(s, dropped);
            return f;
        };
        screen(found);
        const headers = fillHeaders(s, st, s.source.playbackHeaders, true);
        const refind = async () => {
            const f2 = await findOnce();
            if (f2.notListed) return f2;
            f2.subtitles = await subtitleRequest(s, ids, st, f2);
            return screen(f2);
        };
        const rows = found.kind === 'master' ? await readMasters(s, ids, st, found, headers, refind) : await readFiles(s, ids, st, found, headers);
        if (!rows.titleMiss && !rows.notListed) rows.proof = found.proof;
        return withoutSecretItems(s, rows, dropped);
    }

    function secretDropError(s, dropped) {
        return Object.assign(new Error(secretDropText(s, dropped)), { code: 'ESECRETROW' });
    }
    function secretDropText(s, { rows, subs }) {
        const parts = [...(rows ? [`${rows} row(s)`] : []), ...(subs ? [`${subs} subtitle(s)`] : [])];
        return `${s.label}: ${parts.join(' and ')} dropped: each held a secret, and a link with a secret is never published`;
    }

    /**
     * Fix brief R1, last step: no row, subtitle, header or label leaves with one of the record's
     * secrets. Each such item is dropped (never scrubbed: a scrubbed link cannot play), counted in
     * the drop account, and named in the error: the title's error when no row is left, else the
     * partial error (rows.upstreamError).
     */
    function withoutSecretItems(s, rows, dropped) {
        if (!Array.isArray(rows) || !ownSecrets(s).length) return rows;
        for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i];
            if (row && Array.isArray(row.subtitles)) {
                const keep = row.subtitles.filter((x) => !itemHolds(s, x));
                dropped.subs += row.subtitles.length - keep.length;
                if (keep.length !== row.subtitles.length) rows[i] = { ...row, subtitles: keep };
            }
            if (itemHolds(s, rows[i])) { rows.splice(i, 1); dropped.rows++; }
        }
        if (!dropped.rows && !dropped.subs) return rows;
        const text = secretDropText(s, dropped);
        console.log(`${s.tag} ${s.desc}: ${text}`);
        if (!rows.length && !rows.titleMiss && !rows.notListed) throw secretDropError(s, dropped);
        const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
        acct.found(rows.length + dropped.rows);
        if (dropped.rows) acct.drop('secret', null, dropped.rows);
        if (dropped.subs) acct.drop('secret-subtitle', null, dropped.subs);
        const summary = acct.summary(rows);
        attach(rows, opts.trial ? summary : recordDrops(summary));
        if (rows.length) rows.upstreamError = text;
        return rows;
    }

    return { legacy, setup, find };
}

module.exports = { CAPABILITY_BLOCKS, CAPABILITY_TOP_REFUSED, checkSourceV2, checkRecordV2, createV2, patternSubsetError, resolveLink, str, namesUsed, templatesOf, ownsSecretRef };
