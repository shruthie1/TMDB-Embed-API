'use strict';
// json-source: the one flow for every source.engine (1, 2 and 3).
//
// source.engine stays the stored and served key. profileOf(engine) gives the
// settings the flow reads; resolveTitle is the one title start:
//   accepts gate -> setup (limits, reader, block state) -> gate.coolDown
//   -> ids (IMDb, title, year) -> find -> proof -> subtitles -> secret screen
//   -> read (files: one head read; masters) -> length rule -> rows
// Profile settings:
//   lengthRule  'oneLevel' | 'twoLevel' (lib/media/masterRow.lengthVerdict)
//   find        'oneRequest' (engine 1: requestUrls, one read, the engine 1 pick)
//               | 'requests' (engine 2 and 3: steps, choose, take, the engine 2 pick)
//   limits      'source' (engine 1 source.budgetMs/stepTimeoutMs, then limits) | 'record' (limits, clamped)
//   secrets     engine 2 and 3: {secret.*}, scrubbed errors, secret screens
//   blocks      engine 3: capability blocks (jsonSourceBlocks.js), each a step the
//               flow calls when the record turns it on. With none on, the run
//               is the engine 2 run (lead decision L4).
// Validation lives in json-source.js (engine 1), jsonSourceRequestsCheck.js (engine 2) and
// jsonSourceBlocksCheck.js (blocks). Point hooks are gone; the decode block names
// its hook (jsonSourceHooks.getBlock).
//
// Files of the flow. create() below holds the title start (setup, ids, resolveTitle) and
// installs the parts on one resolver context, `flow`, through which they call each other:
//   jsonSourceOneRequest.js  engine 1 find and read (profile find 'oneRequest')
//   jsonSourceFind.js        request steps, the pick, drop rules, early subtitles
//   jsonSourceRead.js        host walk, subtitle requests, file and master reads, secret screen
//   jsonSourceTitleSteps.js  the title run after the ids, and askOnce
//   jsonSourceFlowShared.js  profiles and the pieces every part shares

const P = require('./jsonSourceParts');
const B = require('./jsonSourceBlocks');
const tagged = require('../../lib/media/masterRow');
const D = require('./jsonSourceDelegate');
const STEPS = require('./jsonSourceSteps');
const Search = () => require('./jsonSourceSearch');
const { fromLegacy } = require('../../lib/providers/contract');
const { scrubError } = require('../../lib/providers/secretScrub');
const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');
const { TITLE_END, PROFILES, profileOf, rowsNotListed } = require('./jsonSourceFlowShared');
const PARTS = [require('./jsonSourceOneRequest'), require('./jsonSourceFind'), require('./jsonSourceRead'), require('./jsonSourceTitleSteps')];

const { isObj, blank, httpsUrl } = P;

// A read's size limit: bytes as asked; text TEXT_MAX; a playlist read (playlist: true) PLAYLIST_MAX, cut past it.
const textLimit = (bytes, maxBytes, playlist) => (bytes ? { bytes: true, maxBytes } : playlist ? { maxBytes: P.PLAYLIST_MAX, cut: true } : { maxBytes: P.TEXT_MAX });
// A cut playlist keeps its row but gives no length: no ENDLIST line stays in it (every length read needs one).
const playlistRead = (res) => (res && res.cut === true && typeof res.text === 'string' ? { ...res, text: res.text.replace(/^#EXT-X-ENDLIST[^\n]*\n?/gm, '') } : res);


// ---- the resolver -----------------------------------------------------------------------------

/**
 * The resolver for one record: { resolve, resolveTitle, find, readHost, setup }.
 * env.assertRunnable: json-source.js's check (passed in: no require cycle).
 * opts.deps (merged over the defaults), opts.current() (the live record, read
 * on each call), opts.sandbox (patterns run in the pattern worker), opts.trial,
 * opts.limits, opts.maxEngine.
 */
function create(record, opts, env) {
    const { assertRunnable } = env;
    const maxEngine = opts.maxEngine || P.ENGINE_VERSION;
    assertRunnable(record, { maxEngine });
    const current = () => (typeof opts.current === 'function' && opts.current()) || record;
    const deps = () => ({ ...P.defaultDeps(), ...(opts.deps || {}) });
    const patternKey = { key: opts.trial ? `${record.id}:trial` : record.id };
    // The resolver context: the parts (jsonSourceOneRequest, jsonSourceFind, jsonSourceRead,
    // jsonSourceTitleSteps) read it and call each other's functions through it.
    const flow = { record, opts, current, deps, patternKey, maxEngine };
    const findOne = (...a) => flow.findOne(...a);
    const readHost = (...a) => flow.readHost(...a);
    const titleSteps = (...a) => flow.titleSteps(...a);

    function limitsOf(profile, rec) {
        const source = rec.source;
        const runLimits = require('../../lib/providers/records').runLimits(rec);
        if (profile.limits === 'source') {
            // Engine 1 keeps source.budgetMs / stepTimeoutMs, clamped like limits (docs/provider-engine-spec.md section 1).
            return { ...P.ENGINE_DEFAULTS, ...(Number.isFinite(source.budgetMs) ? { budgetMs: P.clampLimit('budgetMs', source.budgetMs) } : {}),
                ...(Number.isFinite(source.stepTimeoutMs) ? { stepTimeoutMs: P.clampLimit('stepTimeoutMs', source.stepTimeoutMs) } : {}),
                ...runLimits, ...(opts.limits || {}) };
        }
        const lim = { ...P.ENGINE_DEFAULTS };
        for (const k of ['budgetMs', 'stepTimeoutMs']) if (Number.isFinite(runLimits[k])) lim[k] = P.clampLimit(k, runLimits[k]);
        return Object.assign(lim, opts.limits || {});
    }

    /** fn runs when the title signal aborts; one listener per signal however many sources wait. Gives the undo. */
    function onTitleEnd(signal, fn) {
        let w = TITLE_END.get(signal);
        if (!w) {
            const fns = new Set();
            const on = () => { TITLE_END.delete(signal); for (const f of [...fns]) f(); };
            w = { fns, on };
            TITLE_END.set(signal, w);
            signal.addEventListener('abort', on, { once: true });
        }
        w.fns.add(fn);
        return () => {
            w.fns.delete(fn);
            if (!w.fns.size && TITLE_END.get(signal) === w) { TITLE_END.delete(signal); signal.removeEventListener('abort', w.on); }
        };
    }

    /**
     * P0b A6: the title state of a source that may read on its own time limit. Until the phase cuts it, the
     * title budget still ends its reads (A12: a source done before the phase end must not hold the call past
     * the budget); once cut, only its own limit (ms from its start) does. The title signal carries one listener
     * for all its sources (onTitleEnd): a title asks every source at once, and one listener each went past
     * the limit of 10 (MaxListenersExceededWarning; a record with 11 sources passed it). release() drops this source when it ends.
     */
    function outlived(s, ms, wasCut) {
        const ctl = new AbortController();
        const own = AbortSignal.timeout(ms);
        own.addEventListener('abort', () => ctl.abort(own.reason), { once: true });
        let release = () => {};
        if (s.signal) {
            const onTitle = () => { if (!ctl.signal.aborted && !wasCut()) ctl.abort(s.signal.reason); };
            if (s.signal.aborted) onTitle(); else release = onTitleEnd(s.signal, onTitle);
        }
        // A read with no limit of its own (a step read, not a master read) may take the source's own limit: a slow
        // answer is what the source outlives the phase for.
        return { s: { ...s, signal: ctl.signal, read: (url, o = {}) => s.read(url, { ...o, ownSignal: ctl.signal, ...(Number.isInteger(o.timeoutMs) ? {} : { timeoutMs: ms }) }) }, release };
    }

    /**
     * A part's endsAtDeadline: the title budget runs one step time past the server's provider deadline (registry
     * PROVIDER_DEADLINE_MS), so a slow title ends as that deadline's timeout and each read keeps its own step time.
     */
    const pastDeadline = (ms, stepMs) => Math.max(ms, Number(process.env.PROVIDER_DEADLINE_MS) || 20000) + stepMs;

    /** The title state: record, profile, reader, block state (s.run). */
    function setup(type, season, episode, tmdbId) {
        const rec = current();
        if (rec !== record) assertRunnable(rec, { maxEngine });
        const source = rec.source;
        const profile = profileOf(source.engine);
        const lim = limitsOf(profile, rec);
        if (profile.blocks && STEPS.endsAtDeadline(source)) lim.budgetMs = pastDeadline(lim.budgetMs, lim.stepTimeoutMs);
        const d = deps();
        const signal = AbortSignal.timeout(lim.budgetMs);
        const label = rec.label || rec.id;
        // The values of the secrets this title filled in, for the reader's
        // cross-origin rule (review I1) and the scrub of its errors (B1).
        const secretValues = new Set();
        const runPattern = async (src, text) => {
            if (opts.sandbox) return require('../../lib/providers/patternSandbox').call('fns', 'firstGroup', [src, 'i', require('../../lib/providers/patternSandbox').cut(text)], patternKey);
            return require('../../lib/providers/patternFns').firstGroup(src, 'i', text);
        };
        // pick.dropWhen (wave 1 K5): true when the pattern matches, flag i.
        const testPattern = async (src, text) => {
            if (opts.sandbox) return Boolean(await require('../../lib/providers/patternSandbox').call('fns', 'test', [src, 'i', require('../../lib/providers/patternSandbox').cut(text)], patternKey));
            return require('../../lib/providers/patternFns').test(src, 'i', text);
        };
        const blocks = profile.blocks && require('./jsonSourceBlocksCheck').anyBuilt(source, { side: 'server' }) ? B.blocksOf(source) : null;
        const s = { rec, source, profile, d, label, statuses: { ...P.DEFAULT_STATUSES, ...(source.statuses || {}) },
            title: { type, season, episode, tmdbId: String(tmdbId) }, runPattern, testPattern, secretValues, now: d.now(), tag: `[${rec.id}]`,
            signal, budgetMs: lim.budgetMs, startedAt: Date.now(), desc: `${type} ${tmdbId}${type === 'tv' ? ` S${season}E${episode}` : ''}` };
        // The length rule: lengthProof.rule (engine 3) or the engine's own (wave 1 K2).
        s.lengthRule = profile.version >= 3 && source.lengthProof && tagged.LENGTH_RULES.includes(source.lengthProof.rule) ? source.lengthProof.rule : profile.lengthRule;
        s.run = B.runState(rec, blocks, d);
        s.run.on = Boolean(blocks);
        if (!profile.secrets) {
            s.read = async (url, { headers = {}, bytes = false, maxBytes, timeoutMs, playlist = false } = {}) => {
                if (!httpsUrl(url)) throw Object.assign(new Error(`refused address: https only (${label})`), { code: 'EBADSCHEME' });
                return playlistRead(await d.read(url, { signal, headers, timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : lim.stepTimeoutMs, ...textLimit(bytes, maxBytes, playlist) }));
            };
            return s;
        }
        // followRedirects false: hosts.followMove only. cancel: the sources hedge only,
        // a loser's own abort signal joined to the title's (engine3 SPEC 10 R9).
        // timeoutMs: one read's own limit (media.timeoutMs for a master read); else limits.stepTimeoutMs.
        // ownSignal: a part mode's source that may outlive the title budget (P0b A6) reads on its own limit.
        // Wave 4 source.exactHeaders: a read carries only the headers the record names (deps.readExact).
        const readWith = source.exactHeaders === true && typeof d.readExact === 'function' ? d.readExact : d.read;
        const readOnce = async (url, { method = 'GET', headers = {}, body, bytes = false, maxBytes, followRedirects, cancel, timeoutMs, ownSignal, playlist = false } = {}) => {
            if (!httpsUrl(url)) throw Object.assign(new Error(`refused address: https only (${label})`), { code: 'EBADSCHEME' });
            const limit = ownSignal || signal;
            try {
                return playlistRead(await readWith(url, { signal: cancel ? AbortSignal.any([limit, cancel]) : limit, headers, timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : lim.stepTimeoutMs, ...(method !== 'GET' ? { method, body } : {}),
                    ...textLimit(bytes, maxBytes, playlist), ...(secretValues.size ? { secretValues: [...secretValues] } : {}),
                    ...(followRedirects === false ? { followRedirects: false } : {}) }));
            } catch (e) {
                // An engine error never holds the request address (review B1): a reader may copy it in.
                throw scrubError(P.withoutAddress(e, url), [...secretValues], { record: rec });
            }
        };
        // gate.coolDown watches every answer of the title (no-op when off).
        s.read = (url, o) => readOnce(url, o).then((res) => { B.watchThrottle(s, url, res); return res; });
        return s;
    }

    // A wrong film (the length rule): every row it found is a `policy` drop,
    // as catalogue-hls counts one. The contract then says not_listed with
    // "our filter kept none of N", and the drop account says dropped-all
    // (no breaker miss). The titleMiss mark stays for older readers.
    // lengthProof.wrongFilm 'notListed' (review 2 F4, the old server code and the old catalogue-hls first
    // folder): the answer is also notListed, with no drop account, so the route, the breaker and the
    // late-miss cache read it as "not in its catalogue". A later askEach source (index > 0) and a
    // title where another master failed (`failed`) keep the drop account, as the old code did not
    // call those not listed.
    function wrongFilm(s, n, { failed = false } = {}) {
        if (s.run && s.run.on && s.run.blocks.wrongFilmNotListed && !failed && !(s.sourceIndex > 0)) {
            console.log(`${s.tag} not listed ${s.desc}: wrong film by length`);
            return Object.assign([], { notListed: true, titleMiss: true, why: 'wrong film by length' });
        }
        const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
        acct.found(n, 'runtime');
        acct.drop('policy', 'runtime', n);
        const summary = acct.summary([]);
        return attach(Object.assign([], { titleMiss: true }), opts.trial ? summary : recordDrops(summary));
    }

    const runtimeOn = (s) => s.title.type === 'movie' && !(s.rec.checks && s.rec.checks.runtime === false);
    const clean = (s, text) => P.clean(s.rec, text, s.d);

    // ---- title start (one for every profile) ----

    /**
     * The ids the record needs: { ids } or { rows } (not listed). Engine 1 never
     * uses {title} or {year}; ids.imdb (engine 3 block) waits at most waitMs.
     */
    async function titleIds(s) {
        const { type, tmdbId } = s.title;
        const accepts = s.source.accepts || {};
        const b = s.run.blocks;
        const used = s.profile.find === 'requests' ? require('./jsonSourceRequestsCheck').namesUsed(s.source) : new Set();
        const ids = { tmdb: String(tmdbId), imdb: null, ...(s.profile.find === 'requests' ? { title: null, year: null } : {}) };
        // An optional IMDb id is asked only when this title's type uses {imdb} (review 2: the old server code
        // never asked it for a series; a second TMDB ask cost 1.5 s when the first hung).
        if (b.imdb) {
            if (b.imdb.required === true || accepts.id === 'imdb' || namesFor(s.source, type).has('imdb')) {
                const r = await B.imdbFor(s, ids);
                if (r.notListed) return { rows: quietNotListed(s, r.why) };
                ids.imdb = r.imdb;
                if (r.fallback) ids.imdbFallback = true;
            }
        } else if (accepts.id === 'imdb' || used.has('imdb')) {
            ids.imdb = await s.d.imdbOf(type, tmdbId).catch(() => null);
            if (!ids.imdb) { console.log(`${s.tag} no IMDb id for ${s.desc}`); return { rows: rowsNotListed() }; }
        }
        if (used.has('title') || used.has('year') || b.titleSearch) {
            // Wave 3: a failed lookup throws (deps.titleInfo); null is TMDB's answer that it has no such title.
            const info = s.d.titleInfo ? await s.d.titleInfo(type, tmdbId) : null;
            ids.title = info && !blank(info.title) ? String(info.title) : null;
            ids.year = info && /^\d{4}$/.test(String(info.year || '')) ? String(info.year) : null;
            if ((used.has('title') || b.titleSearch) && !ids.title) return { rows: quietNotListed(s, 'no title') };
            if (used.has('year') && !ids.year) return { rows: quietNotListed(s, 'no year') };
        }
        return { ids };
    }
    /** The {names} the templates use for one title type: a { movie, tv } split counts only its own side. */
    function namesFor(source, type) {
        const other = type === 'movie' ? 'tv' : 'movie';
        const names = new Set();
        for (const { where, t } of require('./jsonSourceRequestsCheck').templatesOf(source)) {
            if (new RegExp(`\\.${other}$`).test(where)) continue;
            for (const m of t.matchAll(/\{([^{}]*)\}/g)) names.add(m[1]);
        }
        return names;
    }
    // seen: what the answer was (jsonSourceFind emptySeen), for the log and the answer; `why` stays the shared text.
    function quietNotListed(s, why, seen = null) {
        console.log(`${s.tag} not listed ${s.desc}: ${why}${seen ? ` (${seen})` : ''}`);
        const rows = rowsNotListed(why || undefined);
        if (seen) rows.seen = String(seen);
        return rows;
    }

    /** The one title start. Every error of a profile with secrets is scrubbed of the record's secret values (review B1). */
    async function resolveTitle(tmdbId, mediaType = 'movie', season = null, episode = null) {
        // delegate (wave 3): the embed page's listed services find the rows (jsonSourceDelegate.js).
        if (D.on(current().source)) return delegateRunner().resolveTitle(tmdbId, mediaType, season, episode);
        // late.lastGood (wave 3): around the whole title; off = one plain run.
        const rec = current();
        const lg = profileOf(rec.source.engine).blocks ? require('./jsonSourceSearchCheck').lastGoodSetting(rec) : null;
        if (!lg) return resolveTitleOnce(tmdbId, mediaType, season, episode);
        return Search().withLastGood(rec, deps(), lg, [tmdbId, mediaType, season, episode], () => resolveTitleOnce(tmdbId, mediaType, season, episode));
    }
    async function resolveTitleOnce(tmdbId, mediaType, season, episode) {
        if (!profileOf(current().source.engine).secrets) return titleRun(tmdbId, mediaType, season, episode);
        try {
            return await titleRun(tmdbId, mediaType, season, episode);
        } catch (e) {
            throw scrubError(e, P.secretValuesOf(current(), deps()), { record: current() });
        }
    }

    async function titleRun(tmdbId, mediaType, season, episode) {
        const type = mediaType === 'movie' ? 'movie' : 'tv';
        const accepts = current().source.accepts || {};
        if (!accepts[type]) return rowsNotListed();
        if (type === 'tv' && !(season && episode)) {
            // gate.episodeRequired (wave 2 W17): no request, plain no rows (as the old server code).
            const g = current().source.gate;
            if (isObj(g) && isObj(g.episodeRequired)) { console.log(`[${current().id}] tv ${tmdbId}: no season or episode`); return []; }
            return rowsNotListed();
        }
        const s = setup(type, season, episode, tmdbId);
        B.coolDownCheck(s);
        const start = await titleIds(s);
        if (start.rows) return start.rows;
        const { ids } = start;
        if (s.profile.find === 'oneRequest') {
            const found = await findOne(s, ids);
            if (found.notListed) {
                if (found.why) console.log(`${s.tag} not listed ${s.desc}: ${found.why}`);
                return rowsNotListed();
            }
            return readHost(s, found, () => findOne(s, ids));
        }
        // P0b D5: with step parts on, the urls the title returns reach ctx.returnedUrls().
        return STEPS.on(s) ? STEPS.returning(s, titleSteps(s, ids)) : titleSteps(s, ids);
    }

    // delegate (wave 3): one runner per resolver, built on first use; a failing child is named.
    let delegated = null;
    function delegateRunner() {
        if (!delegated) delegated = D.runner(current(), { current, sandbox: Boolean(opts.sandbox), trial: Boolean(opts.trial), deps: opts.deps && opts.deps.delegate });
        return delegated;
    }
    Object.assign(flow, { wrongFilm, runtimeOn, clean, outlived, setup, titleIds, quietNotListed });
    for (const install of PARTS) Object.assign(flow, install(flow));
    const resolve = async (ctx) => D.blameChild(current(), await fromLegacy(resolveTitle)(ctx));
    // find and readHost: the engine 1 finder and host read (find(s, ids), readHost(s, found, refind)).
    // askOnce (P0b B5): one ask of one title, for the inline playlist reload.
    return { resolve, resolveTitle, find: flow.findOne, readHost: flow.readHost, setup, askOnce: flow.askOnce };
}

module.exports = { create, profileOf, PROFILES };
