'use strict';
// Capability block rules: the names, limits and defaults the block check uses, the checks of
// single keys (config and private fields, read headers, start host, playback set, drop rules,
// fallback), the record views (requestsView, the proves rules) and builtBlocks, the frozen
// settings the runtime reads. jsonSourceBlocksCheck.js holds checkBlocks and gives this
// module's names with it.

const core = () => require('./jsonSourceParts');
// R20: a relay origin passes the lexical public-host check (lib/media/relayHosts.js).
// Lazy: jsonSourceRequestsCheck loads this file.
// pick is an engine 2 source key: engine 2 checks it, checkBlocks its engine 3 keys.
const capabilityBlocks = () => require('./jsonSourceRequestsCheck').CAPABILITY_BLOCKS.filter((k) => k !== 'pick');
// Wave 4: step parts (jsonSourceSteps.js) own keys of their own; the checks below see the record without them.
const STEPS = () => require('./jsonSourceSteps');
const relayHostOk = (origin) => require('../../lib/media/relayHosts').publicHost(origin) != null;

const BUILT = Object.freeze({
    gate: { keys: ['coolDown', 'throttle', 'episodeRequired'] },
    ids: { keys: ['imdb', 'absoluteEpisode'] },
    hosts: { keys: ['followMove', 'relays', 'badHostMs', 'timeoutMarksBad', 'walk'] },
    find: { keys: ['retry', 'titleSearch', 'catalogueLink', 'cacheMs'] },
    decode: { keys: ['hook', 'into', 'secrets', 'maxIterations', 'field', 'body', 'keyPart'] },
    pageProof: { keys: ['idOnPage', 'episodeOnPage', 'sameTitle', 'idInAddress', 'mismatch', 'otherEpisodeInPath', 'listedMarker', 'idCrossCheck', 'seasonName'] },
    sources: { keys: ['mode', 'afterMs', 'askEach', 'firstErrorStops', 'failedError', 'partialOn', 'noRowsError'] },
    lengthProof: { keys: ['pageRuntime', 'perSource', 'rule', 'onDevice', 'waitInBudget', 'seriesRuntime', 'wrongFilm', 'fromAnswerOnly'] },
    heal: { keys: ['redirectMove', 'fields', 'startHost'] },
    // Lead decision L7: readHeaders only; the other media keys DESIGN.md names wait.
    media: { keys: ['readHeaders', 'retry', 'mediaPlaylistRow', 'timeoutMs', 'noRead'] },
    // Wave 2 (moves/wave2/keys.md): checked in jsonSourceKeysCheck.js.
    languages: { keys: ['stated', 'trackName', 'statedText', 'aliases', 'oneClaimWins'] },
    verify: { keys: ['firstSegment'] },
    finish: { keys: ['fileLanguages', 'subtitles'] },
    // Wave 3: delegate, find.catalogueLink, pageProof.listedMarker; checked in jsonSourceDelegate.js.
    delegate: { keys: ['url', 'handTo', 'directoryOf', 'directoryPlayer'] },
    // Wave 3 (jsonSourceSearchCheck.js).
    late: { keys: ['lastGood'] },
});
// A capability block or key that is not built is an "unknown field" (no hand-kept
// lists). Two texts stay "not built yet" because saved cases check them:
// source.find.mode and sources.mode race or phased.
const KEPT_NOT_BUILT = Object.freeze({ find: ['mode'] });
// pick is an engine 2 key; engine 3 adds keys inside it.
const PICK_BLOCK_KEYS = Object.freeze(['answerOk', 'dropWhen', 'notHereWhen', 'answerHasOne']);
const EXTRACT_REQUEST_FROM = Object.freeze(['json', 'next-rsc', 'pattern']);
const SIDES = Object.freeze(['server', 'device', 'both']);
const MODES = Object.freeze(['all', 'inTurn', 'hedge']);
const MODES_NOT_BUILT = Object.freeze(['race', 'phased']);
// requests[i].extract.from (wave 1 K3): 'text' or { movie, tv } of 'json' | 'text'.
const EXTRACT_TEXT_FROM = Object.freeze(['json', 'text']);
// pick.dropWhen (wave 1 K5): lib/selfheal/dropAccount.js reasons a record may give.
const DROP_IN = Object.freeze(['link', 'path', 'query']);
const DROP_WHEN = Object.freeze(['matches', 'notMatches']);
const DROP_THEN = Object.freeze(['skip', 'drop']);
const DROP_REASONS = Object.freeze(['shape', 'policy', 'unsupported-kind', 'parse', 'hevc', 'no-variants']);
const DROP_MAX = 8;
// decode.secrets and the engine 3 secrets list (wave 1): the heal list cap (lib/selfheal/config.js MAX_SEAL_SECRETS).
const SECRETS_MAX = 8;
const LENGTH_RULES = Object.freeze(['oneLevel', 'twoLevel']);
const PLAYBACK_TOKENS = Object.freeze(['base', 'tmdb', 'imdb', 'season', 'episode', 'title', 'year']);

const VALUE_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
const SCRIPT_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const LIST_WORD = /^[A-Za-z0-9_.-]{1,40}$/;
const FALLBACK_FILLED = /^[A-Za-z0-9._-]{1,40}$/;
// media.readHeaders (L7): header rules as engine 2 headerSet; placeholders that need no lookup.
const HEADER_NAME = /^[A-Za-z0-9-]{1,40}$/;
const BAD_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization|host|content-length|transfer-encoding|connection|range|content-type)$/i;
const SECRET_NAME = /key|token|secret|passw|session|signature|auth|cookie|bearer|credential/i;
const READ_TOKENS = Object.freeze(['base', 'tmdb', 'season', 'episode']);

const DEFAULTS = Object.freeze({
    on: 'both', coolDownMaxSec: 86400, coolDownDefaultSec: 60, retryDelayMs: 100, relaysMax: 3, badHostMs: 43200000,
    decodeInto: 'decoded', maxIterations: 1000000, yearSlack: 0,
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

function pathOk(v) {
    const { PATH, FORBIDDEN } = core();
    return typeof v === 'string' && PATH.test(v) && !v.split('.').some((k) => FORBIDDEN.has(k));
}

function httpsOrigin(v) {
    if (typeof v !== 'string') return null;
    let u;
    try { u = new URL(v); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash || u.pathname !== '/') return null;
    return v === u.origin || v === `${u.origin}/` ? u.origin : null;
}

const stepsOf = (source) => (Array.isArray(source.requests) ? source.requests : []);
const stepIndex = (source, name) => (typeof name === 'string' ? stepsOf(source).findIndex((s) => isObj(s) && s.name === name) : -1);
const takenNames = (source) => stepsOf(source).flatMap((s) => (isObj(s) && isObj(s.take) ? Object.keys(s.take) : []));
const titleIdOf = (source) => isObj(source.pick) && source.pick.titleId !== undefined;

/**
 * P0b D7 source.configFields: { <field>: { <key>: { rule, fallback } } }, 1 to 4 fields of 1 to 8 keys.
 * {config.<field>.<key>} in a find request address is that key of the record's config field (heal, then
 * remote, then built-in, then the record's own config block; deps.healValue); a value that is not text
 * matching `rule` gives `fallback`. rule: anchored (^...$), up to 60 characters, no groups, alternation or
 * back references (a stored value can never make it hang). A field that holds a secret or a key part is
 * refused: its value would go into an address in plain text.
 */
const CONFIG_FIELD = /^[a-z][a-zA-Z0-9]{0,19}$/;
const CONFIG_VALUE_MAX = 64;
function configRuleProblem(rule) {
    if (typeof rule !== 'string' || rule.length < 3 || rule.length > 60) return 'a pattern of 3 to 60 characters';
    if (!rule.startsWith('^') || !rule.endsWith('$') || rule.endsWith('\\$')) return 'starts with ^ and ends with $';
    if (/[()|]/.test(rule) || /\\[1-9k]/.test(rule)) return 'no groups, alternation or back references';
    try { new RegExp(rule); } catch { return 'does not compile'; }
    return null;
}
function configFieldsCheck(source, c) {
    const v = source.configFields;
    const field = 'source.configFields';
    if (!isObj(v) || !Object.keys(v).length || Object.keys(v).length > 4) return c.err(field, 'an object of 1 to 4 config fields');
    const secretFields = new Set(Object.values(isObj(source.secrets) ? source.secrets : {}).filter(isObj).map((e) => e.field));
    if (isObj(source.decode) && isObj(source.decode.keyPart)) secretFields.add(source.decode.keyPart.field);
    for (const [name, keys] of Object.entries(v)) {
        const ff = `${field}.${name}`;
        if (!CONFIG_FIELD.test(name)) { c.err(ff, 'a config field name'); continue; }
        if (secretFields.has(name)) { c.err(ff, 'a field that holds a secret or a key part never goes into an address'); continue; }
        if (!isObj(keys) || !Object.keys(keys).length || Object.keys(keys).length > 8) { c.err(ff, 'an object of 1 to 8 keys { rule, fallback }'); continue; }
        for (const [key, spec] of Object.entries(keys)) {
            const kf = `${ff}.${key}`;
            if (!CONFIG_FIELD.test(key)) { c.err(kf, 'a key name'); continue; }
            if (!isObj(spec)) { c.err(kf, 'an object { rule, fallback }'); continue; }
            for (const k of Object.keys(spec)) if (k !== 'rule' && k !== 'fallback') c.err(`${kf}.${k}`, 'unknown field');
            const why = configRuleProblem(spec.rule);
            if (why) { c.err(`${kf}.rule`, why); continue; }
            if (typeof spec.fallback !== 'string' || !spec.fallback || spec.fallback.length > CONFIG_VALUE_MAX || !new RegExp(spec.rule).test(spec.fallback)) {
                c.err(`${kf}.fallback`, `text of 1 to ${CONFIG_VALUE_MAX} characters that matches rule`);
            }
        }
    }
}
/** source.privateFields: 1 to 4 field names, each a private config field read as {private.<field>}. */
function privateFieldsCheck(source, c) {
    const v = source.privateFields;
    const NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
    if (!Array.isArray(v) || !v.length || v.length > 4 || !v.every((n) => typeof n === 'string' && NAME.test(n)) || new Set(v).size !== v.length) {
        c.err('source.privateFields', '1 to 4 field names (a letter, then up to 19 letters or digits), each once');
    }
}

/** The names {private.<name>} may use (source.privateFields). */
const privateNames = (source) => (isObj(source) && Array.isArray(source.privateFields) ? source.privateFields.filter((n) => typeof n === 'string') : []);

/** The names {config.<name>} may use: '<field>.<key>' of source.configFields. */
const configNames = (source) => (isObj(source) && isObj(source.configFields)
    ? Object.entries(source.configFields).flatMap(([f, keys]) => (isObj(keys) ? Object.keys(keys).map((k) => `${f}.${k}`) : [])) : []);

/** Wave 4 decision 1: the request header cap of a source (default jsonSourceRequestsCheck HEADERS_MAX). */
function requestHeadersMax(source) {
    const { HEADERS_MAX, REQUEST_HEADERS_CEILING } = require('./jsonSourceRequestsCheck');
    const v = isObj(source) ? source.requestHeadersMax : undefined;
    return intIn(v, HEADERS_MAX + 1, REQUEST_HEADERS_CEILING) ? v : HEADERS_MAX;
}

/**
 * L7 media.readHeaders: 1..4 { Header: template } sent on master, variant and length reads.
 * Never a secret (those reads go to hosts the record does not list), never a row header.
 */
function readHeadersCheck(field, v, c) {
    if (!isObj(v) || Object.keys(v).length < 1 || Object.keys(v).length > 4) return c.err(field, '1 to 4 { Header: template }');
    let looksSecret = () => false;
    try { looksSecret = require('../../lib/providers/schema').looksSecret; } catch { /* schema not loadable here: names still checked */ }
    for (const [k, x] of Object.entries(v)) {
        const hf = `${field}.${k}`;
        if (!HEADER_NAME.test(k)) { c.err(hf, 'bad header name'); continue; }
        if (BAD_HEADER.test(k)) { c.err(hf, 'this header is set by the engine or refused (Cookie, Authorization, Host, Content-Length, Content-Type, Transfer-Encoding, Connection, Range)'); continue; }
        if (typeof x !== 'string' || !x || x.length > 300 || /[\r\n\u2028\u2029\u0000-\u001f\u007f]/.test(x)) { c.err(hf, 'value must be one line up to 300 characters'); continue; }
        if (x.includes('{secret.')) { c.err(hf, 'never {secret.*}: master reads go to hosts the record does not list'); continue; }
        if (SECRET_NAME.test(k) || looksSecret(x)) { c.err(hf, 'looks like a secret: master reads never carry one'); continue; }
        const names = [...x.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
        if (names.some((n) => !READ_TOKENS.includes(n)) || /[{}]/.test(x.replace(/\{[^{}]*\}/g, ''))) c.err(hf, 'only {base} {tmdb} {season} {episode}');
    }
}

/**
 * heal.startHost { seedField?, hostStore?, envFirst? }: a title starts on the host the heal store serves (utils/upstreamBase
 * getBase, a verify pin included). The seed it heals over is the first entry of config field seedField (heal, admin,
 * remote, built-in; deps.healValue) when that is an https address, else source.base. hostStore false: the seed alone
 * (no heal store, no verify pin). envFirst: an env variable ending in _BASE whose address, when set, is tried first.
 */
function startHostCheck(v, field, c) {
    if (!isObj(v)) return c.err(field, 'an object { seedField?, hostStore?, envFirst? }');
    for (const k of Object.keys(v)) if (!['seedField', 'hostStore', 'envFirst'].includes(k)) c.err(`${field}.${k}`, 'unknown field');
    if (has(v, 'seedField') && !(typeof v.seedField === 'string' && VALUE_NAME.test(v.seedField))) c.err(`${field}.seedField`, 'a config field name');
    if (has(v, 'hostStore') && v.hostStore !== false) c.err(`${field}.hostStore`, 'false or absent');
    if (has(v, 'envFirst') && !(typeof v.envFirst === 'string' && ENV_HOST.test(v.envFirst))) c.err(`${field}.envFirst`, 'an env variable name ending in _BASE');
}
const ENV_HOST = /^[A-Z][A-Z0-9_]{0,40}_BASE$/;

/** The last find step's address: requests[last].url, else requestUrls. */
function lastStepUrl(source) {
    const steps = stepsOf(source);
    if (steps.length) { const l = steps[steps.length - 1]; return isObj(l) ? l.url : undefined; }
    return source.requestUrls;
}

/**
 * Wave 1 K6: one header set of sources.askEach.playbackHeaders, the rules of
 * source.playbackHeaders (engine 2 headerSet with the playback built-ins, no secrets).
 */
function playbackSetCheck(field, v, c) {
    if (!isObj(v)) return c.err(field, 'must be an object of header names and values');
    if (Object.keys(v).length > 10) return c.err(field, 'at most 10 headers');
    let looksSecret = () => false;
    try { looksSecret = require('../../lib/providers/schema').looksSecret; } catch { /* schema not loadable here: names still checked */ }
    for (const [k, x] of Object.entries(v)) {
        const hf = `${field}.${k}`;
        if (!HEADER_NAME.test(k)) { c.err(hf, 'bad header name'); continue; }
        if (BAD_HEADER.test(k)) { c.err(hf, 'this header is set by the engine or refused (Cookie, Authorization, Host, Content-Length, Content-Type, Transfer-Encoding, Connection, Range)'); continue; }
        if (typeof x !== 'string' || x.length > 300 || /[\r\n\u2028\u2029\u0000-\u001f\u007f]/.test(x)) { c.err(hf, 'value must be one line up to 300 characters'); continue; }
        if (x.includes('{secret.')) { c.err(hf, 'never {secret.*} in playback headers'); continue; }
        if (SECRET_NAME.test(k) || looksSecret(x)) { c.err(hf, 'looks like a secret: playback headers never carry one'); continue; }
        const names = [...x.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
        if (names.some((n) => !PLAYBACK_TOKENS.includes(n)) || /[{}]/.test(x.replace(/\{[^{}]*\}/g, ''))) c.err(hf, 'only {base} {tmdb} {imdb} {season} {episode} {title} {year}');
    }
}

/** Wave 1 K5: pick.dropWhen, 1 to 8 { match, in, when, then, reason, onlyFor }. */
function dropWhenCheck(field, v, c, words) {
    if (!Array.isArray(v) || v.length < 1 || v.length > DROP_MAX) return c.err(field, `1 to ${DROP_MAX} entries`);
    v.forEach((e, i) => {
        const ef = `${field}.${i}`;
        if (!isObj(e)) return c.err(ef, 'an object { match, in, when, then, reason, onlyFor }');
        for (const k of Object.keys(e)) if (!['match', 'in', 'when', 'then', 'reason', 'onlyFor'].includes(k)) c.err(`${ef}.${k}`, 'unknown field');
        const why = require('./jsonSourceRequestsCheck').patternSubsetError(e.match);
        if (why) c.err(`${ef}.match`, why);
        else if (c.pattern) c.pattern(`${ef}.match`, e.match);
        if (!DROP_IN.includes(e.in)) c.err(`${ef}.in`, "one of 'link', 'path', 'query'");
        if (e.when !== undefined && !DROP_WHEN.includes(e.when)) c.err(`${ef}.when`, "one of 'matches', 'notMatches'");
        if (!DROP_THEN.includes(e.then)) c.err(`${ef}.then`, "one of 'skip', 'drop'");
        if (e.then === 'drop') {
            if (e.reason === undefined) c.err(`${ef}.reason`, 'required with drop');
            else if (!DROP_REASONS.includes(e.reason)) c.err(`${ef}.reason`, `one of ${DROP_REASONS.map((r) => `'${r}'`).join(', ')}`);
        } else if (e.reason !== undefined) c.err(`${ef}.reason`, 'only with drop');
        if (e.onlyFor !== undefined && (!Array.isArray(e.onlyFor) || !e.onlyFor.length || !e.onlyFor.every((w) => typeof w === 'string' && words.includes(w)))) {
            c.err(`${ef}.onlyFor`, 'words from sources.askEach.list');
        }
    });
}

/** ids.imdb.fallback: 1..100 characters, only {tmdb} {season} {episode}, filled text short and plain. */
function fallbackCheck(field, v, c) {
    const filledWords = 'the filled text must be 1 to 40 of A-Z a-z 0-9 . _ -';
    if (typeof v !== 'string' || v.length < 1 || v.length > 100) return c.err(field, filledWords);
    const names = [...v.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
    if (names.some((n) => !['tmdb', 'season', 'episode'].includes(n)) || /[{}]/.test(v.replace(/\{[^{}]*\}/g, ''))) return c.err(field, 'only {tmdb} {season} {episode}');
    const sample = v.replace(/\{tmdb\}/g, '12345678').replace(/\{season\}/g, '10').replace(/\{episode\}/g, '100');
    if (!FALLBACK_FILLED.test(sample)) c.err(field, filledWords);
}

/**
 * The source as engine 2 checks it: blocks and engine 3 keys inside engine 2
 * keys removed (checkBlocks checks those). Returns the same object when there
 * is nothing to remove.
 */
function requestsView(source) {
    if (!isObj(source)) return source;
    // Wave 4: keys a step part holds are not engine 2 keys.
    const held = STEPS().baseView(source);
    let changed = held !== source;
    source = held;
    const out = {};
    for (const [k, v] of Object.entries(source)) {
        if (k === 'requestHeadersMax' || k === 'configFields' || k === 'privateFields' || k === 'exactHeaders' || k === 'stepRedirects') { changed = true; continue; }
        if (capabilityBlocks().includes(k)) { changed = true; continue; }
        out[k] = v;
    }
    if (isObj(source.pick) && Object.keys(source.pick).some((k) => PICK_BLOCK_KEYS.includes(k))) {
        out.pick = Object.fromEntries(Object.entries(source.pick).filter(([k]) => !PICK_BLOCK_KEYS.includes(k)));
        changed = true;
    }
    if (isObj(source.fields) && has(source.fields, 'thumbs')) {
        out.fields = Object.fromEntries(Object.entries(source.fields).filter(([k]) => k !== 'thumbs'));
        changed = true;
    }
    if (require('./jsonSourceKeysCheck').view({ ...source, ...(out.fields ? { fields: out.fields } : {}) }, out)) changed = true;
    const own = (s) => isObj(s) && isObj(s.extract) && (!EXTRACT_REQUEST_FROM.includes(s.extract.from) || has(s.extract, 'unreadable'));
    if (Array.isArray(source.requests) && source.requests.some(own)) {
        out.requests = source.requests.map((s) => {
            if (!own(s)) return s;
            const { extract, ...rest } = s;
            if (!EXTRACT_REQUEST_FROM.includes(extract.from)) return rest;
            const { unreadable, ...plain } = extract;   // eslint-disable-line no-unused-vars
            return { ...rest, extract: plain };
        });
        changed = true;
    }
    return changed ? out : source;
}

/** The askEach value: { as, at } where `at` is the fromStep index, or null. */
function askEachAt(source) {
    const ae = isObj(source) && isObj(source.sources) && isObj(source.sources.askEach) ? source.sources.askEach : null;
    if (!ae || typeof ae.as !== 'string' || !VALUE_NAME.test(ae.as)) return null;
    const at = stepIndex(source, ae.fromStep);
    return at < 0 ? null : { as: ae.as, at };
}

/** Spec 6 proof: pageProof.idOnPage counts like pick.titleId (film and series); never with hooks.pick (R1). */
function idOnPageProves(source) {
    if (isObj(source) && isObj(source.hooks) && source.hooks.pick) return false;
    return isObj(source) && isObj(source.pageProof) && isObj(source.pageProof.idOnPage) && typeof source.pageProof.idOnPage.path === 'string';
}

/** Wave 1 K1: pageProof.idInAddress counts as proof like idOnPage (film and series); never with hooks.pick. */
function addressProves(source) {
    if (isObj(source) && isObj(source.hooks) && source.hooks.pick) return false;
    // pageProof.idCrossCheck (wave 3) proves the title by id too.
    return isObj(source) && isObj(source.pageProof) && (isObj(source.pageProof.idInAddress) || require('./jsonSourceSearchCheck').idProves(source));
}

/** A step part's own title match proves the title (part fn provesTitle); never with hooks.pick. */
function titleMatchProves(source) {
    if (isObj(source) && isObj(source.hooks) && source.hooks.pick) return false;
    return isObj(source) && STEPS().provesTitle(source);
}

/** Wave 1 K4: true when a fields path holds {season} or {episode} (engine 3 only). */
function fieldsTokens(source) {
    const f = isObj(source) && isObj(source.fields) ? source.fields : null;
    if (!f) return false;
    const strs = (v) => (typeof v === 'string' ? [v] : isObj(v) ? Object.values(v).filter((x) => typeof x === 'string') : []);
    return Object.entries(f).some(([k, v]) => !['urlBase', 'languageValue', 'thumbs', 'parent'].includes(k) && strs(v).some((x) => x.includes('{')));
}

/** Secret names a block uses (decode.secrets): they count as used (spec 2.7 rule). */
function secretsUsed(source) {
    const d = isObj(source) && isObj(source.decode) ? source.decode : null;
    return d && Array.isArray(d.secrets) ? d.secrets.filter((n) => typeof n === 'string') : [];
}

const deepFreeze = (o) => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
    return o;
};

/**
 * The built settings of a valid engine 3 source, defaults filled, frozen.
 * `side` ('server' default for Node, 'device', or null for both): a block whose
 * `on` excludes the side is off (SPEC 0.6). Off = null or false.
 *
 * Shape:
 *   gate:        { on, coolDown: { maxSec, defaultSec (default 60), dailyLimit: bool, quotaSec | null, fromBody: bool } | null,
 *                  throttle: 'plainError' | null (review 2 F2) }
 *   ids:         { on, imdb: { required, optional, fallback, waitMs } | null }   (waitMs null = within the budget)
 *   find:        { on, retry: { times, delayMs, per: 'hop' (only when set) } | null,
 *                  titleSearch: { step, stepIndex, list, title, year, spellings: { withYear } | null } | null }
 *   hosts:       { on, followMove: bool, relays: { from, max } | { list } | null, badHostMs | null, timeoutMarksBad: bool }
 *   decode:      { on, hook, into, secrets: [], maxIterations } | null
 *   pick:        { answerOk: path | null, dropWhen: [{ match, in, when, then, reason, onlyFor }] | null }
 *   pageProof:   { on, idOnPage: { path, required, whenPresent: [] } | null,
 *                  episodeOnPage: { season, episode, kind, filmKind } | null, sameTitle: { yearSlack } | null,
 *                  idInAddress: bool, mismatch: 'notListed' | 'error' (K19), otherEpisodeInPath: 'notListed' | null }
 *   sources:     { on, mode, afterMs | null, failedError: 'generic' (only when set), askEach: { as, list, fromStep, fromIndex, playbackHeaders: { word: set } | null } | null } | null
 *   lengthProof: { on, pageRuntime: [] | null, perSource: bool, rule: 'oneLevel' | 'twoLevel' | null,
 *                  onDevice: bool (K14, default true; read whatever `on` says; the server ignores it),
 *                  waitInBudget: bool (K17), seriesRuntime: 'page' | null (K18), wrongFilm: 'notListed' | null (review 2 F4) }
 *   heal:        { on, redirectMove: bool, startHost: { seedField | null, hostStore: bool, envFirst | null } | null }
 *   media:       { on, readHeaders: { <Header>: template } | null }
 *   fields:      { thumbs: { vtt, sprite | null } | null }
 *   scripts:     { <step index>: { <valueName>: NAME } }   (requests[i].extract from 'script')
 *   texts:       { <step index>: 'text' | { movie, tv } }   (requests[i].extract from 'text' or per type)
 *   unreadable:  { <step index>: 'notListed' | 'dropped' }   (requests[i].extract.unreadable, wave 1 review fault 4)
 *   fieldsTokens: bool   (a fields path holds {season} or {episode})
 */
function builtBlocks(source, { side = 'server' } = {}) {
    // Wave 4: the engine's own settings come from the record without the keys step parts hold.
    const s = isObj(source) ? STEPS().baseView(source) : {};
    const live = (name) => {
        const b = s[name];
        if (!isObj(b)) return null;
        const on = SIDES.includes(b.on) ? b.on : DEFAULTS.on;
        if (side && on !== 'both' && on !== side) return null;
        return { b, on };
    };
    const out = {};

    const g = live('gate');
    out.gate = { on: g ? g.on : DEFAULTS.on,
        coolDown: g && isObj(g.b.coolDown) ? { maxSec: Number.isInteger(g.b.coolDown.maxSec) ? g.b.coolDown.maxSec : DEFAULTS.coolDownMaxSec,
            defaultSec: Number.isInteger(g.b.coolDown.defaultSec) ? g.b.coolDown.defaultSec : DEFAULTS.coolDownDefaultSec,
            dailyLimit: g.b.coolDown.dailyLimit === true,
            quotaSec: Number.isInteger(g.b.coolDown.quotaSec) ? g.b.coolDown.quotaSec : null,
            fromBody: g.b.coolDown.fromBody === true } : null,
        throttle: g && g.b.throttle === 'plainError' ? 'plainError' : null };

    const i = live('ids');
    const im = i && isObj(i.b.imdb) ? i.b.imdb : null;
    out.ids = { on: i ? i.on : DEFAULTS.on,
        imdb: im ? { required: im.required === true, optional: im.optional === true,
            fallback: im.optional === true && typeof im.fallback === 'string' ? im.fallback : null,
            waitMs: Number.isInteger(im.waitMs) ? im.waitMs : null } : null };

    const fd = live('find');
    // A list in retry.on (wave 3) is run by jsonSourceSearch.js, not by the reset retry.
    const rt = fd && isObj(fd.b.retry) && !Array.isArray(fd.b.retry.on) ? fd.b.retry : null;
    const ts = fd && isObj(fd.b.titleSearch) ? fd.b.titleSearch : null;
    out.find = { on: fd ? fd.on : DEFAULTS.on,
        retry: rt ? { times: rt.times, delayMs: Number.isInteger(rt.delayMs) ? rt.delayMs : DEFAULTS.retryDelayMs, ...(rt.per === 'hop' ? { per: 'hop' } : {}) } : null,
        titleSearch: ts ? { step: ts.step, stepIndex: stepIndex(s, ts.step), list: ts.list, title: ts.title, year: ts.year === undefined ? null : ts.year,
            spellings: isObj(ts.spellings) ? { withYear: ts.spellings.withYear === true } : null } : null };

    const h = live('hosts');
    const rl = h && isObj(h.b.relays) ? h.b.relays : null;
    const relays = !rl ? null : Array.isArray(rl.list) ? { list: rl.list.map(httpsOrigin) } : { from: rl.from, max: Number.isInteger(rl.max) ? rl.max : DEFAULTS.relaysMax };
    out.hosts = { on: h ? h.on : DEFAULTS.on, followMove: Boolean(h && isObj(h.b.followMove)), relays,
        badHostMs: relays ? (Number.isInteger(h.b.badHostMs) ? h.b.badHostMs : DEFAULTS.badHostMs) : null,
        timeoutMarksBad: Boolean(relays && h.b.timeoutMarksBad === true) };

    const d = live('decode');
    out.decode = d ? { on: d.on, hook: d.b.hook, into: typeof d.b.into === 'string' ? d.b.into : DEFAULTS.decodeInto,
        secrets: Array.isArray(d.b.secrets) ? [...d.b.secrets] : [],
        maxIterations: Number.isInteger(d.b.maxIterations) ? d.b.maxIterations : DEFAULTS.maxIterations,
        ...(d.b.field === 'url' ? { field: 'url' } : {}),
        ...(isObj(d.b.keyPart) ? { keyPart: { field: d.b.keyPart.field, bytes: Number.isInteger(d.b.keyPart.bytes) ? d.b.keyPart.bytes : 16,
            value: typeof d.b.keyPart.value === 'string' ? d.b.keyPart.value : 'session' } } : {}) } : null;

    out.pick = { answerOk: isObj(s.pick) && typeof s.pick.answerOk === 'string' ? s.pick.answerOk : null,
        dropWhen: isObj(s.pick) && Array.isArray(s.pick.dropWhen) && s.pick.dropWhen.length
            ? s.pick.dropWhen.map((e) => ({ match: e.match, in: e.in, when: e.when === 'notMatches' ? 'notMatches' : 'matches', then: e.then,
                reason: e.then === 'drop' ? e.reason : null, onlyFor: Array.isArray(e.onlyFor) ? [...e.onlyFor] : null })) : null };

    const pp = live('pageProof');
    const io = pp && isObj(pp.b.idOnPage) ? pp.b.idOnPage : null;
    const ep = pp && isObj(pp.b.episodeOnPage) ? pp.b.episodeOnPage : null;
    const st = pp && isObj(pp.b.sameTitle) ? pp.b.sameTitle : null;
    out.pageProof = { on: pp ? pp.on : DEFAULTS.on,
        idOnPage: io ? { path: io.path, required: io.required === true, whenPresent: Array.isArray(io.whenPresent) ? [...io.whenPresent] : [] } : null,
        episodeOnPage: ep ? { season: ep.season, episode: ep.episode, kind: ep.kind === undefined ? null : ep.kind, filmKind: ep.filmKind === undefined ? null : ep.filmKind } : null,
        sameTitle: st ? { yearSlack: st.yearSlack === 1 ? 1 : DEFAULTS.yearSlack } : null,
        idInAddress: Boolean(pp && isObj(pp.b.idInAddress)),
        mismatch: pp && pp.b.mismatch === 'error' ? 'error' : 'notListed',
        otherEpisodeInPath: pp && pp.b.otherEpisodeInPath === 'notListed' ? 'notListed' : null };

    const so = live('sources');
    const ae = so && isObj(so.b.askEach) ? so.b.askEach : null;
    out.sources = so ? { on: so.on, mode: so.b.mode, afterMs: so.b.mode === 'hedge' ? so.b.afterMs : null,
        ...(so.b.firstErrorStops === true || so.b.firstErrorStops === 'find' ? { firstErrorStops: so.b.firstErrorStops } : {}),
        ...(so.b.noRowsError === 'firstSource' || so.b.noRowsError === 'countLast' ? { noRowsError: so.b.noRowsError } : {}),
        ...(so.b.failedError === 'generic' ? { failedError: 'generic' } : {}),
        askEach: ae ? { as: ae.as, list: Array.isArray(ae.list) ? [...ae.list] : [], fromStep: ae.fromStep, fromIndex: stepIndex(s, ae.fromStep),
            ...(isObj(ae.playbackHeaders) ? { playbackHeaders: JSON.parse(JSON.stringify(ae.playbackHeaders)) } : {}) } : null } : null;

    const lp = live('lengthProof');
    out.lengthProof = { on: lp ? lp.on : DEFAULTS.on,
        pageRuntime: lp && Array.isArray(lp.b.pageRuntime) ? [...lp.b.pageRuntime] : null,
        perSource: Boolean(lp && lp.b.perSource === true),
        rule: lp && LENGTH_RULES.includes(lp.b.rule) ? lp.b.rule : null,
        onDevice: !(isObj(s.lengthProof) && s.lengthProof.onDevice === false),
        waitInBudget: Boolean(lp && lp.b.waitInBudget === true),
        seriesRuntime: lp && lp.b.seriesRuntime === 'page' ? 'page' : null,
        wrongFilm: lp && lp.b.wrongFilm === 'notListed' ? 'notListed' : null };

    const hl = live('heal');
    out.heal = { on: hl ? hl.on : DEFAULTS.on, redirectMove: Boolean(hl && isObj(hl.b.redirectMove)),
        startHost: hl && isObj(hl.b.startHost) ? { seedField: typeof hl.b.startHost.seedField === 'string' ? hl.b.startHost.seedField : null,
            hostStore: hl.b.startHost.hostStore !== false, envFirst: typeof hl.b.startHost.envFirst === 'string' ? hl.b.startHost.envFirst : null } : null };

    const md = live('media');
    out.media = { on: md ? md.on : DEFAULTS.on, readHeaders: md && isObj(md.b.readHeaders) ? { ...md.b.readHeaders } : null };

    const th = isObj(s.fields) && isObj(s.fields.thumbs) ? s.fields.thumbs : null;
    out.fields = { thumbs: th ? { vtt: th.vtt, sprite: th.sprite === undefined ? null : th.sprite } : null };

    out.scripts = {};
    stepsOf(s).forEach((step, n) => {
        if (isObj(step) && isObj(step.extract) && step.extract.from === 'script' && isObj(step.extract.names)) out.scripts[n] = { ...step.extract.names };
    });
    out.texts = {};
    stepsOf(s).forEach((step, n) => {
        const from = isObj(step) && isObj(step.extract) ? step.extract.from : undefined;
        if (from === 'text') out.texts[n] = 'text';
        else if (isObj(from)) out.texts[n] = { ...from };
    });
    out.unreadable = {};
    stepsOf(s).forEach((step, n) => {
        if (isObj(step) && isObj(step.extract) && ['notListed', 'dropped'].includes(step.extract.unreadable)) out.unreadable[n] = step.extract.unreadable;
    });
    out.fieldsTokens = fieldsTokens(s);
    out.stepKeys = require('./jsonSourceKeysCheck').settingsOf(s);
    out.searchKeys = require('./jsonSourceSearchCheck').settingsOf(s, { side });
    out.parts = isObj(source) ? STEPS().settingsOf(source, { side }) : null;
    return deepFreeze(out);
}

/**
 * True when builtBlocks gives at least one setting on for this side (`on` alone does
 * not count). Lead decision L4: an engine 3 record with none runs the engine 2 path
 * unchanged, with no 2.14 serverLabel or providerGroup.
 */
function anyBuilt(source, { side = 'server' } = {}) {
    const w = builtBlocks(source, { side });
    return Boolean(w.gate.coolDown || w.gate.throttle || w.ids.imdb || w.find.retry || w.find.titleSearch
        || w.hosts.followMove || w.hosts.relays || w.decode || w.pick.answerOk
        || w.pageProof.idOnPage || w.pageProof.episodeOnPage || w.pageProof.sameTitle || w.pageProof.idInAddress
        || w.sources || w.lengthProof.pageRuntime || w.lengthProof.perSource || w.lengthProof.waitInBudget
        || w.lengthProof.seriesRuntime || w.lengthProof.wrongFilm || w.pageProof.otherEpisodeInPath || w.pick.dropWhen
        || w.heal.redirectMove || w.heal.startHost || w.fields.thumbs || w.media.readHeaders || Object.keys(w.scripts).length
        || Object.keys(w.texts).length || Object.keys(w.unreadable).length || w.fieldsTokens || w.stepKeys || w.searchKeys || w.parts);
}

module.exports = {
    capabilityBlocks, STEPS, relayHostOk, BUILT, KEPT_NOT_BUILT, EXTRACT_REQUEST_FROM, SIDES, MODES,
    MODES_NOT_BUILT, EXTRACT_TEXT_FROM, SECRETS_MAX, LENGTH_RULES, VALUE_NAME, SCRIPT_NAME, LIST_WORD, DEFAULTS,
    isObj, has, intIn, pathOk, httpsOrigin, stepsOf, stepIndex, takenNames, titleIdOf, configFieldsCheck,
    privateFieldsCheck, requestHeadersMax, readHeadersCheck, startHostCheck, lastStepUrl, playbackSetCheck,
    dropWhenCheck, fallbackCheck, PICK_BLOCK_KEYS, CONFIG_VALUE_MAX, configNames, privateNames, requestsView,
    askEachAt, idOnPageProves, addressProves, titleMatchProves, fieldsTokens, secretsUsed, builtBlocks, anyBuilt,
};
