'use strict';
// Engine 3 capability blocks: validation and the normalised settings
// (docs/provider-engine3-spec.md sections 0, 2 and 4).
//
// checkRequestsSource (jsonSourceRequestsCheck.js) calls checkBlocks for a source with
// `engine: 3` or more, then checks the engine 2 keys on requestsView(source):
// the same source without the engine 3 additions, which checkBlocks checks.
// builtBlocks gives the runtime (jsonSourceBlocks.js) one frozen object with every
// default filled. A block or key the record does not write is off (null/false).
// The single-key checks, views and builtBlocks are in jsonSourceBlocksRules.js.

const hooks = require('./jsonSourceHooks');
const R = require('./jsonSourceBlocksRules');

const {
    capabilityBlocks, STEPS, relayHostOk, BUILT, KEPT_NOT_BUILT, EXTRACT_REQUEST_FROM, SIDES, MODES,
    MODES_NOT_BUILT, EXTRACT_TEXT_FROM, SECRETS_MAX, LENGTH_RULES, VALUE_NAME, SCRIPT_NAME, LIST_WORD, DEFAULTS,
    isObj, has, intIn, pathOk, httpsOrigin, stepsOf, stepIndex, takenNames, titleIdOf, configFieldsCheck,
    privateFieldsCheck, readHeadersCheck, startHostCheck, lastStepUrl, playbackSetCheck,
    dropWhenCheck, fallbackCheck,
} = R;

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
        if (EXTRACT_REQUEST_FROM.includes(ex.from)) return;   // engine 2 checks it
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
        const { HEADERS_MAX, REQUEST_HEADERS_CEILING } = require('./jsonSourceRequestsCheck');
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

module.exports = {
    checkBlocks, builtBlocks: R.builtBlocks, anyBuilt: R.anyBuilt, requestsView: R.requestsView, askEachAt: R.askEachAt, idOnPageProves: R.idOnPageProves,
    addressProves: R.addressProves, titleMatchProves: R.titleMatchProves, fieldsTokens: R.fieldsTokens, secretsUsed: R.secretsUsed,
    healedNames: (source) => require('./jsonSourceSearchCheck').healedNames(source),
    configNames: R.configNames, privateNames: R.privateNames, CONFIG_VALUE_MAX: R.CONFIG_VALUE_MAX,
    BUILT: R.BUILT, DEFAULTS: R.DEFAULTS, SIDES: R.SIDES, SECRETS_MAX: R.SECRETS_MAX, LENGTH_RULES: R.LENGTH_RULES, MODES: R.MODES,
    PICK_BLOCK_KEYS: R.PICK_BLOCK_KEYS, requestHeadersMax: R.requestHeadersMax,
    valuesBefore: (source) => STEPS().valuesBefore(source),
    queryValues: (source) => STEPS().queryValues(source),
};
