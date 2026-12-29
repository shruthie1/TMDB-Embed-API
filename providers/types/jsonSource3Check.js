'use strict';
// Engine 3 capability blocks: validation and the normalised settings
// (docs/provider-engine3-spec.md sections 0, 2 and 4).
//
// checkSourceV2 (jsonSource2.js) calls checkBlocks for a source with
// `engine: 3` or more, then checks the engine 2 keys on engine2View(source):
// the same source without the engine 3 additions, which checkBlocks checks.
// builtBlocks gives the runtime (jsonSource3.js) one frozen object with every
// default filled. A block or key the record does not write is off (null/false).

const hooks = require('./jsonSourceHooks');

const core = () => require('./jsonSourceParts');
// R20: a relay origin passes the lexical public-host check (lib/media/relayHosts.js).
// Lazy: jsonSource2 loads this file.
// pick is an engine 2 source key: engine 2 checks it, checkBlocks its engine 3 keys.
const capabilityBlocks = () => require('./jsonSource2').CAPABILITY_BLOCKS.filter((k) => k !== 'pick');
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
const PICK_V3_KEYS = Object.freeze(['answerOk', 'dropWhen', 'notHereWhen', 'answerHasOne']);
const EXTRACT_V2_FROM = Object.freeze(['json', 'next-rsc', 'pattern']);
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
 * Checks every capability block of an engine 3 source and the engine 3 keys
 * inside engine 2 keys (pick.answerOk, requests[i].extract script, fields.thumbs).
 * `c` is the checker (c.err(path, message)). ctx: { partial } (admin patch: null
 * clears a key, and rules between keys wait for the whole record).
 */
function checkBlocks(source, c, ctx = {}) {
    if (!isObj(source)) return;
    // Wave 4: keys a step part holds are checked by that part (end of this function).
    const orig = source;
    source = STEPS().baseView(orig);
    const partial = Boolean(ctx.partial);
    const f = (k) => `source.${k}`;
    const path = (field, v) => { if (!pathOk(v)) c.err(field, 'a dotted path of field names, like data.items'); };
    const findHook = isObj(source.hooks) && Boolean(source.hooks.find);
    // R1, R2 (SPEC 10): a pick or extract hook replaces the engine step these keys belong to.
    const pickHook = isObj(source.hooks) && Boolean(source.hooks.pick);
    const extractHook = isObj(source.hooks) && Boolean(source.hooks.extract);
    const notWithPick = (field) => { if (pickHook) c.err(field, 'not with hooks.pick'); };
    // R3: the side a block runs on (absent `on` = both).
    const sideOf = (b) => (isObj(b) && SIDES.includes(b.on) ? b.on : DEFAULTS.on);
    const secretNames = isObj(source.secrets) ? Object.keys(source.secrets) : [];

    // Block keys: built ones checked below, others unknown.
    const blockKeys = (name, v) => {
        const spec = BUILT[name];
        for (const k of Object.keys(v)) {
            if (k === 'on') { if (!SIDES.includes(v.on)) c.err(`${f(name)}.on`, "one of 'server', 'device', 'both'"); continue; }
            if ((KEPT_NOT_BUILT[name] || []).includes(k)) c.err(`${f(name)}.${k}`, 'not built yet');
            else if (!spec.keys.includes(k)) c.err(`${f(name)}.${k}`, 'unknown field');
        }
    };
    const inner = (field, v, keys) => {
        for (const k of Object.keys(v)) if (!keys.includes(k)) c.err(`${field}.${k}`, 'unknown field');
    };
    const blocks = {};
    for (const [name, v] of Object.entries(source)) {
        if (!BUILT[name]) { if (capabilityBlocks().includes(name)) c.err(f(name), 'unknown field'); continue; }
        if (v === null && partial) continue;
        if (!isObj(v)) { c.err(f(name), 'an object'); continue; }
        blockKeys(name, v);
        blocks[name] = v;
    }
    const { gate, ids, hosts, find, decode, pageProof, sources, lengthProof, heal, media } = blocks;

    // One side per record (fault 12): every block that sets `on` sets the same value.
    // A block with no `on` keeps meaning both, as before.
    // Walked in the fixed BUILT order (Kotlin Capabilities.check walks the same list), so the
    // error names the same block whatever the record's key order.
    let firstSide = null;
    for (const name of Object.keys(BUILT)) {
        const v = blocks[name];
        if (!v || !SIDES.includes(v.on)) continue;
        if (firstSide === null) firstSide = v.on;
        else if (v.on !== firstSide) c.err(`${f(name)}.on`, `one side per record: every block that sets on must set the same value (first: ${firstSide})`);
    }

    // 2.1 gate.coolDown
    if (gate && has(gate, 'coolDown')) {
        const cd = gate.coolDown;
        const cf = f('gate.coolDown');
        if (!isObj(cd)) c.err(cf, 'an object { maxSec }');
        else {
            inner(cf, cd, ['maxSec', 'defaultSec', 'dailyLimit', 'quotaSec', 'fromBody']);
            if (cd.maxSec !== undefined && !intIn(cd.maxSec, 1, 86400)) c.err(`${cf}.maxSec`, 'whole seconds 1 to 86400');
            // Wave 1 review fault 2: the wait with no Retry-After, and a daily plan limit to 00:00 UTC.
            if (cd.defaultSec !== undefined && !intIn(cd.defaultSec, 1, 86400)) c.err(`${cf}.defaultSec`, 'whole seconds 1 to 86400');
            if (cd.dailyLimit !== undefined && cd.dailyLimit !== true) c.err(`${cf}.dailyLimit`, 'true or absent');
            // Wave 1 follow-up: the wait for a non-daily quota answer (old 3600 s).
            if (cd.quotaSec !== undefined && !intIn(cd.quotaSec, 1, 86400)) c.err(`${cf}.quotaSec`, 'whole seconds 1 to 86400');
            // Review 2 F1: a non-2xx answer whose body says quota or rate limit is a throttle answer too.
            if (cd.fromBody !== undefined && cd.fromBody !== true) c.err(`${cf}.fromBody`, 'true or absent');
        }
    }
    // Review 2 F2: a throttled answer is a plain error (no status, no wait, no provider scope).
    if (gate && has(gate, 'throttle')) {
        const tf = f('gate.throttle');
        if (gate.throttle !== 'plainError') c.err(tf, "'plainError' or absent");
        else if (has(gate, 'coolDown')) c.err(tf, 'not with gate.coolDown');
    }

    // 2.2 ids.imdb
    if (ids && has(ids, 'imdb')) {
        const im = ids.imdb;
        const imf = f('ids.imdb');
        const oneOf = 'one of { required: true } or { optional: true, fallback }';
        if (!isObj(im)) c.err(imf, oneOf);
        else {
            inner(imf, im, ['required', 'optional', 'fallback', 'waitMs']);
            const req = im.required === true;
            const opt = im.optional === true;
            const badFlag = (im.required !== undefined && im.required !== true) || (im.optional !== undefined && im.optional !== true);
            if (req === opt || badFlag || (req && im.fallback !== undefined)) c.err(imf, oneOf);
            else if (opt) {
                if (im.fallback === undefined) c.err(`${imf}.fallback`, 'required with optional');
                else fallbackCheck(`${imf}.fallback`, im.fallback, c);
                if (!partial && isObj(source.accepts) && source.accepts.id === 'imdb') c.err(`${imf}.optional`, 'not with accepts.id imdb: the title id must exist');
            }
            if (im.waitMs !== undefined && !intIn(im.waitMs, 1, 4000)) c.err(`${imf}.waitMs`, 'whole milliseconds 1 to 4000');
        }
    }

    // 2.3 find.retry, 2.6 find.titleSearch
    if (find && has(find, 'retry')) {
        const r = find.retry;
        const rf = f('find.retry');
        if (!isObj(r)) c.err(rf, 'an object { on, times, delayMs }');
        else {
            inner(rf, r, ['on', 'times', 'delayMs', 'per', 'growth']);
            // A list in on (wave 3) is checked in jsonSourceSearchCheck.js.
            if (r.on !== 'reset' && !Array.isArray(r.on)) c.err(`${rf}.on`, "only 'reset'");
            if (!intIn(r.times, 1, 3)) c.err(`${rf}.times`, '1 to 3');
            if (r.delayMs !== undefined && !intIn(r.delayMs, 0, 1000)) c.err(`${rf}.delayMs`, 'whole milliseconds 0 to 1000');
            // Wave 1 gate 2: 'hop' retries only the redirect hop that reset; only hosts.followMove reads hop by hop.
            if (r.per !== undefined && r.per !== 'request' && r.per !== 'hop') c.err(`${rf}.per`, "'request', 'hop' or absent");
            else if (r.per === 'hop' && !partial && !(hosts && has(hosts, 'followMove'))) c.err(`${rf}.per`, "'hop' only with hosts.followMove");
            if (findHook) c.err(rf, 'not with hooks.find');
        }
    }
    let searchAt = -1;
    if (find && has(find, 'titleSearch')) {
        const ts = find.titleSearch;
        const tf = f('find.titleSearch');
        if (!isObj(ts)) c.err(tf, 'an object { step, list, title, year, spellings }');
        else {
            inner(tf, ts, ['step', 'list', 'title', 'year', 'spellings', 'match', 'seasonWord']);
            searchAt = stepIndex(source, ts.step);
            if (searchAt < 0) c.err(`${tf}.step`, 'names a step in requests');
            else {
                const step = source.requests[searchAt];
                if (step.choose !== undefined) c.err(`${tf}.step`, 'that step has choose: titleSearch picks the item');
                const urls = typeof step.url === 'string' ? [step.url] : isObj(step.url) ? Object.values(step.url) : [];
                // P0b D6: a part's findTitle sends the keyword itself ({v.<name>?}), so {title} is not needed then.
                const partSends = STEPS().findsTitle(orig);
                if (!urls.length || urls.some((u) => typeof u !== 'string' || (!partSends && !u.includes('{title}')))) c.err(`${tf}.step`, 'its url needs {title}');
            }
            for (const k of ['list', 'title']) { if (ts[k] === undefined) c.err(`${tf}.${k}`, 'required'); else path(`${tf}.${k}`, ts[k]); }
            if (ts.year !== undefined) path(`${tf}.year`, ts.year);
            if (ts.spellings !== undefined) {
                const sp = ts.spellings;
                if (!isObj(sp)) c.err(`${tf}.spellings`, 'an object { withYear }');
                else {
                    inner(`${tf}.spellings`, sp, ['withYear']);
                    if (sp.withYear !== undefined && typeof sp.withYear !== 'boolean') c.err(`${tf}.spellings.withYear`, 'true or false');
                }
            }
            if (!partial && !(pageProof && has(pageProof, 'sameTitle') && sideOf(pageProof) === sideOf(find))) c.err(tf, 'needs pageProof.sameTitle on the same side');
            if (findHook) c.err(tf, 'not with hooks.find');
        }
    }

    // 2.4 hosts.followMove, 2.5 hosts.relays and badHostMs
    if (hosts && has(hosts, 'followMove')) {
        const fm = hosts.followMove;
        const ff = f('hosts.followMove');
        if (!isObj(fm)) c.err(ff, 'an empty object');
        else {
            if (Object.keys(fm).length) c.err(ff, 'an empty object');
        }
        if (findHook) c.err(ff, 'not with hooks.find');
    }
    if (hosts && has(hosts, 'relays')) {
        const r = hosts.relays;
        const rf = f('hosts.relays');
        const shape = '{ from, max } or { list }';
        if (!isObj(r)) c.err(rf, shape);
        else {
            const keys = Object.keys(r);
            const fromForm = has(r, 'from') && !has(r, 'list') && keys.every((k) => k === 'from' || k === 'max');
            const listForm = has(r, 'list') && keys.every((k) => ['list', 'perHostHeaders', 'onlyListedOrigins'].includes(k));
            if (!fromForm && !listForm) c.err(rf, shape);
            else if (fromForm) {
                path(`${rf}.from`, r.from);
                if (r.max !== undefined && !intIn(r.max, 1, 4)) c.err(`${rf}.max`, '1 to 4');
            } else if (!Array.isArray(r.list) || r.list.length < 1 || r.list.length > 4 || !r.list.every((h) => httpsOrigin(h) && relayHostOk(httpsOrigin(h)))) {
                c.err(`${rf}.list`, '1 to 4 https origins with no path');
            }
        }
        if (!partial && source.output !== 'master') c.err(rf, 'only with output master');
    }
    if (hosts && has(hosts, 'badHostMs')) {
        const bf = f('hosts.badHostMs');
        if (!partial && !has(hosts, 'relays')) c.err(bf, 'only with hosts.relays');
        if (!intIn(hosts.badHostMs, 0, 86400000)) c.err(bf, 'whole milliseconds 0 to 86400000');
    }
    if (hosts && has(hosts, 'timeoutMarksBad')) {
        const tf = f('hosts.timeoutMarksBad');
        if (hosts.timeoutMarksBad !== true) c.err(tf, 'true or absent');
        else if (!partial && !has(hosts, 'relays')) c.err(tf, 'only with hosts.relays');
    }

    // 2.7 requests[i].extract { from: 'script', names }
    stepsOf(source).forEach((s, i) => {
        if (!isObj(s) || !isObj(s.extract)) return;
        const ef = `${f('requests')}.${i}.extract`;
        const ex = s.extract;
        // Wave 1 review fault 4: unreadable 'notListed', a JSON answer that does not parse is "not listed".
        // Wave 2 F3: 'dropped', the same answer is a parse drop (no breaker miss, not cached).
        if (ex.unreadable !== undefined && (!['notListed', 'dropped'].includes(ex.unreadable) || !(ex.from === 'json' || (isObj(ex.from) && Object.values(ex.from).includes('json'))))) {
            c.err(`${ef}.unreadable`, "'notListed' or 'dropped', only with from 'json' or { movie, tv } with a 'json'");
        }
        if (EXTRACT_V2_FROM.includes(ex.from)) return;   // engine 2 checks it
        if (ex.from === 'text' || isObj(ex.from)) {
            // Wave 1 K3: the answer as text (root { text }), or a kind per title type.
            inner(ef, ex, ['from', 'unreadable']);
            if (extractHook) c.err(ef, 'not with hooks.extract');
            const kinds = isObj(ex.from) ? ex.from : null;
            if (kinds && (!Object.keys(kinds).length || Object.keys(kinds).some((k) => !['movie', 'tv'].includes(k)) || !Object.values(kinds).every((x) => EXTRACT_TEXT_FROM.includes(x)))) {
                c.err(`${ef}.from`, "one of 'json', 'text', 'script', or { movie, tv } of 'json' | 'text'");
            }
            return;
        }
        if (ex.from !== 'script') { c.err(`${ef}.from`, "one of 'json', 'next-rsc', 'pattern', 'script'"); return; }
        inner(ef, ex, ['from', 'names', 'assign']);
        if (extractHook) c.err(ef, 'not with hooks.extract');
        if (!isObj(ex.names) || Object.keys(ex.names).length < 1 || Object.keys(ex.names).length > 3) { c.err(`${ef}.names`, '1 to 3 { valueName: NAME }'); return; }
        for (const [n, name] of Object.entries(ex.names)) {
            if (!VALUE_NAME.test(n)) c.err(`${ef}.names.${n}`, 'a value name: a letter, then up to 19 letters or digits');
            else if (typeof name !== 'string' || !SCRIPT_NAME.test(name)) c.err(`${ef}.names.${n}`, 'a NAME of letters, digits and _');
        }
    });

    // 2.8 decode
    if (decode) {
        const df = f('decode');
        const registered = hooks.blockNames('decode');
        if (typeof decode.hook !== 'string' || !hooks.getBlock('decode', decode.hook)) c.err(`${df}.hook`, `unknown hook; registered: ${registered.join(', ') || 'none'}`);
        if (decode.into !== undefined && !(typeof decode.into === 'string' && pathOk(decode.into) && !decode.into.includes('.'))) c.err(`${df}.into`, 'one field name');
        if (decode.secrets !== undefined) {
            if (!Array.isArray(decode.secrets) || decode.secrets.length > SECRETS_MAX) c.err(`${df}.secrets`, `0 to ${SECRETS_MAX} names from source.secrets`);
            else decode.secrets.forEach((n, i) => { if (typeof n !== 'string' || !secretNames.includes(n)) c.err(`${df}.secrets.${i}`, 'not named in source.secrets'); });
        }
        if (decode.maxIterations !== undefined && !intIn(decode.maxIterations, 1, 1000000)) c.err(`${df}.maxIterations`, '1 to 1000000');
        // Wave 4 (P0b D2, DESIGN 5.2): decode.keyPart { field, bytes, value }: a body hook reads one config field
        // (never a secret) and one value of the title through its ctx.
        if (decode.keyPart !== undefined) {
            const kf = `${df}.keyPart`; const kp = decode.keyPart;
            if (!isObj(kp)) c.err(kf, 'an object { field, bytes, value }');
            else {
                for (const k of Object.keys(kp)) if (!['field', 'bytes', 'value'].includes(k)) c.err(`${kf}.${k}`, 'unknown field');
                if (typeof kp.field !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(kp.field)) c.err(`${kf}.field`, 'a config field name');
                if (kp.bytes !== undefined && ![16, 24, 32].includes(kp.bytes)) c.err(`${kf}.bytes`, '16, 24 or 32');
                if (kp.value !== undefined && (typeof kp.value !== 'string' || !VALUE_NAME.test(kp.value))) c.err(`${kf}.value`, 'a value name');
                if (decode.body === undefined || hooks.blockTakes('decode', decode.hook) !== 'body') c.err(kf, 'only with decode.body and a hook that reads the whole body');
                else if (!partial && ![...STEPS().valuesBefore(orig), ...takenNames(source)].includes(kp.value === undefined ? 'session' : kp.value)) {
                    c.err(`${kf}.value`, 'names a value given before the find steps or taken by a step');
                }
            }
        }
    }

    // 2.9 pick (engine 2 key) with engine 3 keys
    if (isObj(source.pick)) {
        const pf = f('pick');
        if (source.pick.answerOk !== undefined && !pathOk(source.pick.answerOk)) c.err(`${pf}.answerOk`, 'a dotted path');
        if (source.pick.answerOk !== undefined) notWithPick(`${pf}.answerOk`);
        if (source.pick.dropWhen !== undefined) {
            dropWhenCheck(`${pf}.dropWhen`, source.pick.dropWhen, c, isObj(source.sources) && isObj(source.sources.askEach) && Array.isArray(source.sources.askEach.list) ? source.sources.askEach.list : []);
            notWithPick(`${pf}.dropWhen`);
        }
    }

    // 2.10 pageProof.idOnPage and episodeOnPage, 2.6 pageProof.sameTitle
    if (pageProof && has(pageProof, 'idOnPage')) {
        const io = pageProof.idOnPage;
        const iof = f('pageProof.idOnPage');
        if (!isObj(io)) c.err(iof, 'an object { path, required, whenPresent }');
        else {
            inner(iof, io, ['path', 'required', 'whenPresent']);
            if (io.path === undefined) c.err(`${iof}.path`, 'required'); else path(`${iof}.path`, io.path);
            if (io.required !== undefined && typeof io.required !== 'boolean') c.err(`${iof}.required`, 'true or false');
            if (io.whenPresent !== undefined && (!Array.isArray(io.whenPresent) || io.whenPresent.length < 1 || io.whenPresent.length > 3 || !io.whenPresent.every(pathOk))) {
                c.err(`${iof}.whenPresent`, '1 to 3 dotted paths');
            }
        }
        if (titleIdOf(source)) c.err(iof, 'not with pick.titleId: one place for the id');
        notWithPick(iof);
    }
    if (pageProof && has(pageProof, 'episodeOnPage')) {
        const ep = pageProof.episodeOnPage;
        const ef = f('pageProof.episodeOnPage');
        if (!isObj(ep)) c.err(ef, 'an object { season, episode, kind, filmKind }');
        else {
            inner(ef, ep, ['season', 'episode', 'kind', 'filmKind']);
            for (const k of ['season', 'episode']) { if (ep[k] === undefined) c.err(`${ef}.${k}`, 'required'); else path(`${ef}.${k}`, ep[k]); }
            if (ep.kind !== undefined) {
                path(`${ef}.kind`, ep.kind);
                if (ep.filmKind === undefined) c.err(`${ef}.filmKind`, 'required with kind');
            } else if (ep.filmKind !== undefined) c.err(`${ef}.filmKind`, 'only with kind');
            if (ep.filmKind !== undefined && !(typeof ep.filmKind === 'string' && ep.filmKind.trim() && ep.filmKind.length <= 20)) c.err(`${ef}.filmKind`, 'text of 1 to 20 characters');
        }
        notWithPick(ef);
    }
    // Wave 1 follow-up K19: a page for another title is an error, not "not listed".
    if (pageProof && has(pageProof, 'mismatch')) {
        const mf = f('pageProof.mismatch');
        if (pageProof.mismatch !== 'error') c.err(mf, "'error' or absent");
        else if (!has(pageProof, 'idOnPage') && !has(pageProof, 'episodeOnPage')) c.err(mf, 'needs pageProof.idOnPage or pageProof.episodeOnPage');
    }
    // Review 2: with mismatch 'error', a series page for another real episode reached at an address whose
    // path ends in that episode's two numbers is not listed (the site sent a missing episode elsewhere).
    if (pageProof && has(pageProof, 'otherEpisodeInPath')) {
        const of = f('pageProof.otherEpisodeInPath');
        if (pageProof.otherEpisodeInPath !== 'notListed') c.err(of, "'notListed' or absent");
        else if (pageProof.mismatch !== 'error' || !has(pageProof, 'episodeOnPage')) c.err(of, "needs pageProof.mismatch 'error' and pageProof.episodeOnPage");
    }
    if (pageProof && has(pageProof, 'idInAddress')) {
        const ia = pageProof.idInAddress;
        const iaf = f('pageProof.idInAddress');
        if (!isObj(ia) || Object.keys(ia).length) c.err(iaf, 'an empty object');
        notWithPick(iaf);
        if (!partial && isObj(source.accepts)) {
            const token = source.accepts.id === 'imdb' ? '{imdb}' : '{tmdb}';
            const last = lastStepUrl(source);
            for (const t of ['movie', 'tv']) {
                if (!source.accepts[t]) continue;
                const u = isObj(last) ? last[t] : last;
                if (typeof u !== 'string' || !u.includes(token)) c.err(iaf, `the last step's ${t} address needs ${token}`);
            }
        }
    }
    if (pageProof && has(pageProof, 'sameTitle')) {
        const st = pageProof.sameTitle;
        const sf = f('pageProof.sameTitle');
        if (!isObj(st)) c.err(sf, 'an object { yearSlack }');
        else {
            inner(sf, st, ['yearSlack']);
            if (st.yearSlack !== undefined && st.yearSlack !== 0 && st.yearSlack !== 1) c.err(`${sf}.yearSlack`, '0 or 1');
        }
        if (!partial && !(find && has(find, 'titleSearch') && sideOf(find) === sideOf(pageProof))) c.err(sf, 'needs find.titleSearch on the same side');
    }

    // 2.11 sources
    if (sources) {
        const sf = f('sources');
        const ae = sources.askEach;
        // Wave 4: a step part may run a mode of its own (runMode).
        const partMode = typeof sources.mode === 'string' && STEPS().modeOwner(sources.mode) !== null;
        if (MODES_NOT_BUILT.includes(sources.mode) && !partMode) c.err(`${sf}.mode`, 'not built yet');
        else if (!MODES.includes(sources.mode) && !partMode) c.err(`${sf}.mode`, `one of ${[...MODES, ...STEPS().parts().flatMap((p) => Object.keys(p.runMode))].map((m) => `'${m}'`).join(', ')}`);
        else if (sources.mode === 'hedge' && ae === undefined) c.err(`${sf}.mode`, 'hedge needs sources.askEach');
        else if (!partial && ae === undefined && source.output !== 'master') c.err(`${sf}.mode`, 'only with output master or sources.askEach');
        if (sources.mode === 'hedge') { if (!intIn(sources.afterMs, 100, 60000)) c.err(`${sf}.afterMs`, 'whole milliseconds 100 to 60000'); }
        else if (sources.afterMs !== undefined) c.err(`${sf}.afterMs`, 'only with mode hedge');
        if (sources.firstErrorStops !== undefined) {
            // P0b A9: 'find' stops on a find error of the first source only, not on a failed read of its links.
            if (sources.firstErrorStops !== true && sources.firstErrorStops !== 'find') c.err(`${sf}.firstErrorStops`, "true or absent, or 'find'");
            else if (sources.mode !== 'inTurn' && sources.mode !== 'hedge') c.err(`${sf}.firstErrorStops`, 'only with mode inTurn or hedge');
        }
        // P0b A8, A11: what the title gives when no source has a row and one failed (default: the first error).
        if (sources.noRowsError !== undefined) {
            if (sources.noRowsError !== 'firstSource' && sources.noRowsError !== 'countLast') c.err(`${sf}.noRowsError`, "'firstSource', 'countLast' or absent");
            else if (!partial && ae === undefined) c.err(`${sf}.noRowsError`, 'only with sources.askEach');
        }
        if (sources.failedError !== undefined) {
            if (sources.failedError !== 'generic') c.err(`${sf}.failedError`, "'generic' or absent");
            else if (!partial && ae !== undefined) c.err(`${sf}.failedError`, 'not with sources.askEach');
        }
        if (ae !== undefined) {
            const af = `${sf}.askEach`;
            if (!isObj(ae)) c.err(af, 'an object { as, list, fromStep }');
            else {
                inner(af, ae, ['as', 'list', 'fromStep', 'playbackHeaders']);
                if (typeof ae.as !== 'string' || !VALUE_NAME.test(ae.as) || takenNames(source).includes(ae.as)) c.err(`${af}.as`, 'a value name not taken by a step');
                // P0b: a step part may give the list at run time (givesList); a written list is still checked.
                const listLater = ae.list === undefined && STEPS().givesList(orig);
                if (!listLater && (!Array.isArray(ae.list) || ae.list.length < 1 || ae.list.length > 16 || !ae.list.every((x) => typeof x === 'string' && LIST_WORD.test(x))
                    || new Set(ae.list).size !== ae.list.length)) c.err(`${af}.list`, '1 to 16 distinct short words');
                const at = stepIndex(source, ae.fromStep);
                if (at < 0 || (searchAt >= 0 && at <= searchAt)) c.err(`${af}.fromStep`, 'names a step in requests after the titleSearch step');
                if (ae.playbackHeaders !== undefined) {
                    // Wave 1 K6: per list word, the row and read headers in place of source.playbackHeaders.
                    const pf = `${af}.playbackHeaders`;
                    const words = Array.isArray(ae.list) ? ae.list : [];
                    if (!isObj(ae.playbackHeaders) || !Object.keys(ae.playbackHeaders).length) c.err(pf, 'an object keyed by list words');
                    else for (const [w, set] of Object.entries(ae.playbackHeaders)) {
                        if (!words.includes(w)) c.err(`${pf}.${w}`, 'not in sources.askEach.list');
                        else playbackSetCheck(`${pf}.${w}`, set, c);
                    }
                }
            }
        }
        if (findHook) c.err(sf, 'not with hooks.find');
    }

    // 2.12 fields.thumbs, lengthProof
    if (isObj(source.fields) && has(source.fields, 'thumbs')) {
        const th = source.fields.thumbs;
        const tf = f('fields.thumbs');
        if (!partial && (source.output !== 'master' || source.fields.list === undefined)) c.err(tf, 'only with output master and fields.list');
        notWithPick(tf);
        if (!isObj(th)) c.err(tf, 'an object { vtt, sprite }');
        else {
            inner(tf, th, ['vtt', 'sprite']);
            if (th.vtt === undefined) c.err(`${tf}.vtt`, 'required'); else path(`${tf}.vtt`, th.vtt);
            if (th.sprite !== undefined) path(`${tf}.sprite`, th.sprite);
        }
    }
    if (lengthProof) {
        const lf = f('lengthProof');
        const pr = lengthProof.pageRuntime;
        if (pr !== undefined && (!Array.isArray(pr) || pr.length < 1 || pr.length > 2 || !pr.every(pathOk))) c.err(`${lf}.pageRuntime`, '1 to 2 dotted paths');
        if (pr !== undefined) notWithPick(`${lf}.pageRuntime`);
        if (lengthProof.perSource !== undefined && typeof lengthProof.perSource !== 'boolean') c.err(`${lf}.perSource`, 'true or false');
        if (lengthProof.rule !== undefined && !LENGTH_RULES.includes(lengthProof.rule)) c.err(`${lf}.rule`, "one of 'oneLevel', 'twoLevel'");
        // Wave 1 K14: false = the device never runs the length check for this record; the server still does.
        if (lengthProof.onDevice !== undefined && typeof lengthProof.onDevice !== 'boolean') c.err(`${lf}.onDevice`, 'true or false');
        // Wave 1 follow-up K17: the length proof is waited for inside the title budget.
        if (lengthProof.waitInBudget !== undefined && typeof lengthProof.waitInBudget !== 'boolean') c.err(`${lf}.waitInBudget`, 'true or false');
        // Wave 1 follow-up K18: a series is checked against the page runtime.
        if (lengthProof.seriesRuntime !== undefined && lengthProof.seriesRuntime !== 'page') c.err(`${lf}.seriesRuntime`, "'page' or absent");
        else if (lengthProof.seriesRuntime === 'page' && pr === undefined) c.err(`${lf}.seriesRuntime`, 'needs lengthProof.pageRuntime');
        // Review 2 F4: a wrong film by length answers "not listed" (the old server code, old catalogue-hls first folder).
        if (lengthProof.wrongFilm !== undefined && lengthProof.wrongFilm !== 'notListed') c.err(`${lf}.wrongFilm`, "'notListed' or absent");
    }

    // 2.13 heal.redirectMove
    if (heal && has(heal, 'redirectMove')) {
        const hf = f('heal.redirectMove');
        if (!isObj(heal.redirectMove) || Object.keys(heal.redirectMove).length) c.err(hf, 'an empty object');
        if (!partial && !(hosts && has(hosts, 'followMove') && sideOf(hosts) !== 'device')) c.err(hf, 'needs hosts.followMove on a side that includes the server');
    }
    if (heal && has(heal, 'startHost')) startHostCheck(heal.startHost, f('heal.startHost'), c);

    // L7 media.readHeaders
    if (media && has(media, 'readHeaders')) {
        const rf = f('media.readHeaders');
        readHeadersCheck(rf, media.readHeaders, c);
        if (!partial && source.output !== 'master') c.err(rf, 'only with output master');
    }
    // Wave 2 keys (W1-W27).
    require('./jsonSourceKeysCheck').checkKeys(source, c, { partial });
    // Wave 3 keys (delegate).
    require('./jsonSourceDelegate').checkKeys(source, c, { partial });
    // Wave 3 keys.
    require('./jsonSourceSearchCheck').checkKeys(source, c, { partial });
    // Wave 4 decision 1: a record may raise its request header cap, up to REQUEST_HEADERS_CEILING.
    if (has(orig, 'requestHeadersMax')) {
        const { HEADERS_MAX, REQUEST_HEADERS_CEILING } = require('./jsonSource2');
        if (!intIn(orig.requestHeadersMax, HEADERS_MAX + 1, REQUEST_HEADERS_CEILING)) c.err(f('requestHeadersMax'), `a whole number ${HEADERS_MAX + 1} to ${REQUEST_HEADERS_CEILING}`);
    }
    // Wave 4: exactHeaders true = every engine read sends only the headers the record names (GET or HEAD).
    if (has(orig, 'exactHeaders') && orig.exactHeaders !== true) c.err(f('exactHeaders'), 'true or absent');
    else if (has(orig, 'exactHeaders') && Array.isArray(orig.requests) && orig.requests.some((r) => isObj(r) && r.method !== undefined && r.method !== 'GET')) c.err(f('exactHeaders'), 'only when every request is a GET');
    // Wave 4: stepRedirects 'answer' = a find step's 3xx is its answer, never followed (not with hosts.followMove).
    if (has(orig, 'stepRedirects') && orig.stepRedirects !== 'answer') c.err(f('stepRedirects'), "'answer' or absent");
    else if (has(orig, 'stepRedirects') && hosts && has(hosts, 'followMove')) c.err(f('stepRedirects'), 'not with hosts.followMove');
    // P0b D7: config fields a request address reads as {config.<field>.<key>}.
    if (has(orig, 'configFields')) configFieldsCheck(orig, c);
    // Private config fields: values that live on this server only ({private.<field>}).
    if (has(orig, 'privateFields')) privateFieldsCheck(orig, c);
    // Wave 4: every step part checks its own keys.
    STEPS().checkAll(orig, c, { partial });
}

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

/** Wave 4 decision 1: the request header cap of a source (default jsonSource2 HEADERS_MAX). */
function requestHeadersMax(source) {
    const { HEADERS_MAX, REQUEST_HEADERS_CEILING } = require('./jsonSource2');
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
        const why = require('./jsonSource2').patternSubsetError(e.match);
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
function engine2View(source) {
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
    if (isObj(source.pick) && Object.keys(source.pick).some((k) => PICK_V3_KEYS.includes(k))) {
        out.pick = Object.fromEntries(Object.entries(source.pick).filter(([k]) => !PICK_V3_KEYS.includes(k)));
        changed = true;
    }
    if (isObj(source.fields) && has(source.fields, 'thumbs')) {
        out.fields = Object.fromEntries(Object.entries(source.fields).filter(([k]) => k !== 'thumbs'));
        changed = true;
    }
    if (require('./jsonSourceKeysCheck').view({ ...source, ...(out.fields ? { fields: out.fields } : {}) }, out)) changed = true;
    const own = (s) => isObj(s) && isObj(s.extract) && (!EXTRACT_V2_FROM.includes(s.extract.from) || has(s.extract, 'unreadable'));
    if (Array.isArray(source.requests) && source.requests.some(own)) {
        out.requests = source.requests.map((s) => {
            if (!own(s)) return s;
            const { extract, ...rest } = s;
            if (!EXTRACT_V2_FROM.includes(extract.from)) return rest;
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
    out.w2 = require('./jsonSourceKeysCheck').settingsOf(s);
    out.w3 = require('./jsonSourceSearchCheck').settingsOf(s, { side });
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
        || Object.keys(w.texts).length || Object.keys(w.unreadable).length || w.fieldsTokens || w.w2 || w.w3 || w.parts);
}

module.exports = {
    checkBlocks, builtBlocks, anyBuilt, engine2View, askEachAt, idOnPageProves, addressProves, titleMatchProves, fieldsTokens, secretsUsed,
    healedNames: (source) => require('./jsonSourceSearchCheck').healedNames(source),
    configNames, privateNames, CONFIG_VALUE_MAX,
    BUILT, DEFAULTS, SIDES, SECRETS_MAX, LENGTH_RULES, MODES, PICK_V3_KEYS, requestHeadersMax,
    valuesBefore: (source) => STEPS().valuesBefore(source),
    queryValues: (source) => STEPS().queryValues(source),
};
