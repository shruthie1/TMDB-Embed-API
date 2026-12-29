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
//   blocks      engine 3: capability blocks (jsonSource3.js), each a step the
//               flow calls when the record turns it on. With none on, the run
//               is the engine 2 run (lead decision L4).
// Validation lives in json-source.js (engine 1), jsonSource2.js (engine 2) and
// jsonSource3Check.js (blocks). Point hooks are gone; the decode block names
// its hook (jsonSourceHooks.getBlock).

const template = require('./template');
const P = require('./jsonSourceParts');
const B = require('./jsonSource3');
const tagged = require('../../lib/media/masterRow');
const { knownLanguage } = require('../../utils/streamSchema');
const K = require('./jsonSourceKeys');
const D = require('./jsonSourceDelegate');
// Wave 4: step parts and their call points (moves/w4-design/INTERFACE.md).
const STEPS = require('./jsonSourceSteps');
// Wave 3 steps (catalogue search API, sealed bodies, last good rows).
const W3 = () => require('./jsonSourceSearch');
// Title signal -> { fns, on }: the one abort listener all the title's outliving sources share (onTitleEnd).
const TITLE_END = new WeakMap();
const hls = require('../../lib/media/hlsManifest');
const { fromLegacy } = require('../../lib/providers/contract');
const { scrubError } = require('../../lib/providers/secretScrub');
const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');

const { isObj, blank, notListed, at, pathFor, httpsUrl, httpsLink, str, sameText, shapeError } = P;
const HOOK_CALLS_MAX = 6;
// P0b B2: link.entry, the raw object a master or file link came from, for step parts only (STEPS.on).
// Inside the pick it rides on this symbol key, which the engine's link copies keep and JSON never shows.
// The link a part sees gets a frozen copy as `entry`, not enumerable: a spread, JSON (rows, logs, the
// find cache) and Object.keys leave it out.
const ENTRY = Symbol('link entry');
function frozenCopy(v) {
    let c;
    try { c = structuredClone(v); } catch { c = JSON.parse(JSON.stringify(v)); }
    const freeze = (x) => { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); for (const k of Object.keys(x)) freeze(x[k]); } };
    freeze(c);
    return c;
}
// P0b C3: the answer item (the object pick read the links from, after decode.body) for onAnswer, the same way:
// a symbol key inside the find, then `found.item`, a frozen copy made on first read, not enumerable.
const ITEM = Symbol('answer item');
function giveItem(found, from) {
    const raw = from && from[ITEM];
    if (!raw || typeof raw !== 'object') return found;
    let copy = null;
    Object.defineProperty(found, 'item', { get: () => (copy || (copy = frozenCopy(raw))), enumerable: false });
    return found;
}
function giveEntry(link, from) {
    if (from && from[ENTRY] && typeof from[ENTRY] === 'object') Object.defineProperty(link, 'entry', { value: frozenCopy(from[ENTRY]), enumerable: false });
    return link;
}
// P0b D9: the masters a source dropped on a failed read ([{ status, transient }]), keyed by the rows it gave
// or the error it threw; askRound passes them to the step parts (ctx.masterDrops, the late sourceDone).
const MASTER_DROPS = new WeakMap();
// P0b A6: the longest a part mode's source may read past the title budget.
const OUTLIVE_MAX_MS = 60000;

const PROFILES = Object.freeze({
    1: Object.freeze({ version: 1, lengthRule: 'oneLevel', find: 'oneRequest', limits: 'source', secrets: false, blocks: false }),
    2: Object.freeze({ version: 2, lengthRule: 'twoLevel', find: 'requests', limits: 'record', secrets: true, blocks: false }),
    3: Object.freeze({ version: 3, lengthRule: 'twoLevel', find: 'requests', limits: 'record', secrets: true, blocks: true }),
});
/** The settings profile of a source.engine value (3 and above: engine 3, as ENGINE_VERSION is the newest). */
function profileOf(version) {
    const v = Number.isInteger(version) ? version : 1;
    return v >= 3 ? PROFILES[3] : v === 2 ? PROFILES[2] : PROFILES[1];
}

const rowsNotListed = (why) => Object.assign([], { notListed: true, ...(why !== undefined ? { why } : {}) });

// ---- engine 1 steps (profile find 'oneRequest') ------------------------------------------------

// json-source.js DEFAULTS: the engine 1 buildRequest, decode, extract, pick and label.
// Engine 2 and 3 use its extract for a json, pattern or next-rsc answer.
const ONE = () => require('./json-source').DEFAULTS;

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
     * the limit of 10 (MaxListenersExceededWarning, VidBolt 11 sources). release() drops this source when it ends.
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
        const blocks = profile.blocks && require('./jsonSource3Check').anyBuilt(source, { side: 'server' }) ? B.blocksOf(source) : null;
        const s = { rec, source, profile, d, label, statuses: { ...P.DEFAULT_STATUSES, ...(source.statuses || {}) },
            title: { type, season, episode, tmdbId: String(tmdbId) }, runPattern, testPattern, secretValues, now: d.now(), tag: `[${rec.id}]`,
            signal, budgetMs: lim.budgetMs, startedAt: Date.now(), desc: `${type} ${tmdbId}${type === 'tv' ? ` S${season}E${episode}` : ''}` };
        // The length rule: lengthProof.rule (engine 3) or the engine's own (wave 1 K2).
        s.lengthRule = profile.version >= 3 && source.lengthProof && tagged.LENGTH_RULES.includes(source.lengthProof.rule) ? source.lengthProof.rule : profile.lengthRule;
        s.run = B.runState(rec, blocks, d);
        s.run.on = Boolean(blocks);
        if (!profile.secrets) {
            s.read = async (url, { headers = {}, bytes = false, maxBytes, timeoutMs } = {}) => {
                if (!httpsUrl(url)) throw Object.assign(new Error(`refused address: https only (${label})`), { code: 'EBADSCHEME' });
                return d.read(url, { signal, headers, timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : lim.stepTimeoutMs, ...(bytes ? { bytes: true, maxBytes } : { maxBytes: P.TEXT_MAX }) });
            };
            return s;
        }
        // followRedirects false: hosts.followMove only. cancel: the sources hedge only,
        // a loser's own abort signal joined to the title's (engine3 SPEC 10 R9).
        // timeoutMs: one read's own limit (media.timeoutMs for a master read); else limits.stepTimeoutMs.
        // ownSignal: a part mode's source that may outlive the title budget (P0b A6) reads on its own limit.
        // Wave 4 source.exactHeaders: a read carries only the headers the record names (deps.readExact).
        const readWith = source.exactHeaders === true && typeof d.readExact === 'function' ? d.readExact : d.read;
        const readOnce = async (url, { method = 'GET', headers = {}, body, bytes = false, maxBytes, followRedirects, cancel, timeoutMs, ownSignal } = {}) => {
            if (!httpsUrl(url)) throw Object.assign(new Error(`refused address: https only (${label})`), { code: 'EBADSCHEME' });
            const limit = ownSignal || signal;
            try {
                return await readWith(url, { signal: cancel ? AbortSignal.any([limit, cancel]) : limit, headers, timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : lim.stepTimeoutMs, ...(method !== 'GET' ? { method, body } : {}),
                    ...(bytes ? { bytes: true, maxBytes } : { maxBytes: P.TEXT_MAX }), ...(secretValues.size ? { secretValues: [...secretValues] } : {}),
                    ...(followRedirects === false ? { followRedirects: false } : {}) });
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
        const used = s.profile.find === 'requests' ? require('./jsonSource2').namesUsed(s.source) : new Set();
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
        for (const { where, t } of require('./jsonSource2').templatesOf(source)) {
            if (new RegExp(`\\.${other}$`).test(where)) continue;
            for (const m of t.matchAll(/\{([^{}]*)\}/g)) names.add(m[1]);
        }
        return names;
    }
    function quietNotListed(s, why) {
        console.log(`${s.tag} not listed ${s.desc}: ${why}`);
        return rowsNotListed(why || undefined);
    }

    /** The one title start. Every error of a profile with secrets is scrubbed of the record's secret values (review B1). */
    async function resolveTitle(tmdbId, mediaType = 'movie', season = null, episode = null) {
        // delegate (wave 3): the embed page's listed services find the rows (jsonSourceDelegate.js).
        if (D.on(current().source)) return delegateRunner().resolveTitle(tmdbId, mediaType, season, episode);
        // late.lastGood (wave 3): around the whole title; off = one plain run.
        const rec = current();
        const lg = profileOf(rec.source.engine).blocks ? require('./jsonSourceSearchCheck').lastGoodSetting(rec) : null;
        if (!lg) return resolveTitleOnce(tmdbId, mediaType, season, episode);
        return W3().withLastGood(rec, deps(), lg, [tmdbId, mediaType, season, episode], () => resolveTitleOnce(tmdbId, mediaType, season, episode));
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

    // ---- engine 1 find and read (profile find 'oneRequest') ----

    /** The engine 1 finder: { kind, links, subtitles } or { notListed, why }. Throws on a broken or throttled answer. */
    async function findOne(s, ids) {
        const ctx = { source: s.source, title: s.title, ids, now: s.d.now(), label: s.label, runPattern: s.runPattern };
        const req = await ONE().buildRequest(ctx);
        if (!req || typeof req.url !== 'string') throw new Error(`${s.label} request could not be built`);
        const res = await s.read(req.url, { headers: req.headers || {} });
        // A throttle answer first (old quotaError ran before any status rule).
        { const t = B.throttleError(s, 'request', res); if (t) throw t; }
        if (s.statuses.notListed.includes(res.status)) return { notListed: true };
        if (res.status !== 200) throw Object.assign(new Error(`${s.label} request HTTP ${res.status}`), { status: res.status });
        const text = await ONE().decode(String(res.text == null ? '' : res.text), ctx);
        if (typeof text !== 'string') throw shapeError(s.label);
        const root = await ONE().extract(text, ctx);
        if (root == null) return { notListed: true };
        const found = await ONE().pick(root, ctx);
        if (!found || found.notListed) return { notListed: true, why: found && found.why };
        if (!['files', 'master'].includes(found.kind) || !Array.isArray(found.links)) throw shapeError(s.label);
        const links = found.links.filter((l) => l && httpsLink(l.url));
        if (!links.length) return { notListed: true };
        return { kind: found.kind, links, subtitles: Array.isArray(found.subtitles) ? found.subtitles : [] };
    }

    /** The engine 1 host read for a finder's answer. `refind` gives a fresh answer once on an expired link. */
    function readHost(s, found, refind) {
        return found.kind === 'master' ? readMasterOne(s, found, refind) : readFilesOne(s, found);
    }

    /** One head read proves the files are there and, for a film, the right one: the best Telugu file first, else the best file. */
    async function headRead(s, rows, headers) {
        const best = [...rows].sort((a, b) => Number(b.languages.includes('Telugu')) - Number(a.languages.includes('Telugu')) || P.heightOf(b) - P.heightOf(a))[0];
        let head;
        try {
            head = await s.read(best.url, { bytes: true, maxBytes: P.HEAD_BYTES + 1, headers: { ...headers, Range: `bytes=0-${P.HEAD_BYTES}` } });
        } catch (e) {
            const said = s.profile.secrets ? clean(s, String(e && e.message)) : String(e && e.message);
            throw new Error(`${s.label} file unreachable (${said.slice(0, 60)})`);
        }
        { const t = B.throttleError(s, 'file', head); if (t) throw t; }
        if (head.status !== 200 && head.status !== 206) throw new Error(`${s.label} file HTTP ${head.status}`);
        const bytes = Buffer.isBuffer(head.bytes) ? head.bytes : Buffer.from(head.bytes || []);
        if (!/ftyp/.test(bytes.subarray(0, 64).toString('latin1'))) throw new Error(`${s.label} file not mp4`);
        return { best, bytes };
    }

    /** The file's length under the record's length rule: 'ok' | 'shorter' | 'mismatch' | 'unknown', with seconds and want. */
    async function fileLength(s, bytes) {
        const { mp4Seconds } = require('../../lib/selfheal/proof');
        const seconds = mp4Seconds(bytes);
        const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
        return { verdict: tagged.lengthVerdict(s.lengthRule, seconds, want), seconds, want };
    }

    async function readFilesOne(s, found) {
        const headers = { ...(s.source.playbackHeaders || {}) };
        const ctx = { source: s.source, title: s.title, label: s.label };
        const originalTags = (link, said) => (said.original ? P.shapeTags(s.d.cachedTags(link.url)) : null);
        const said = (await Promise.all(found.links.map((l) => ONE().label(l, ctx)))).map((x) => ({
            original: Boolean(x && x.original),
            audioName: String((x && x.audioName) || 'Unknown').slice(0, 40),
            language: x && typeof x.language === 'string' ? x.language : null,
        }));
        const rows = found.links.map((l, i) => P.fileRow(s.rec, l, said[i], found.subtitles, originalTags(l, said[i]), headers));
        if (!rows.length) return rowsNotListed();
        const { best, bytes } = await headRead(s, rows, headers);
        if (runtimeOn(s)) {
            const { verdict, seconds, want } = await fileLength(s, bytes);
            if (verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds / 60)}m vs TMDB ${want}m; rows dropped`);
                return wrongFilm(s, rows.length);
            }
            if (verdict === 'shorter') B.markShorter(s, best, seconds, want);
        }
        await probeCold(s, rows, found, said);
        return rows;
    }

    // On a host that finishes tags in the call (lib/media/tagHost), the probe is waited for here.
    async function probeCold(s, rows, found, said) {
        const cold = rows.map((row, i) => ({ row, url: found.links[i].url })).filter((x, i) => said[i].original && s.d.cachedTags(found.links[i].url) === undefined);
        const tagHost = require('../../lib/media/tagHost');
        const waited = cold.length ? await tagHost.awaitInCall(s, s.d.probeLater(s.rec.id, s.title.tmdbId, cold)) : null;
        // Every Original row (cold now or read before): a JS read that ended unknown marks it for the fallback host.
        tagHost.markUnread(s, rows.map((row, i) => ({ row, url: found.links[i].url })).filter((x, i) => said[i].original), waited);
        console.log(`${s.tag} ${s.desc}: ${rows.length} file(s) ` + rows.map((r) => `${r.quality}:${r.languages.join('/') || 'und'}`).join(','));
    }

    /** A master's length under the record's length rule (the smallest variant, one read). */
    async function masterLength(s, text, url, want, headers) {
        const rc = await tagged.runtimeCheck(text, url, want, (u) => s.read(u, { headers }));
        return { ...rc, oneLevel: rc.verdict, verdict: rc.verdict === 'mismatch' ? tagged.lengthVerdict(s.lengthRule, rc.seconds, want) : rc.verdict };
    }

    async function readMasterOne(s, found, refind) {
        const headers = { ...(s.source.playbackHeaders || {}) };
        const hosts = (s.rec.hostRoutes || []).map((h) => h.host).filter(Boolean);
        let master = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            const url = found.links[0].url;
            const host = new URL(url).hostname;
            if (hosts.length && !hosts.includes(host)) console.log(`${s.tag} master on a new host ${host} for ${s.desc}`);
            master = await s.read(url, { headers });
            // An expired link from the finder: one fresh finder answer, then stop.
            if (!s.statuses.expired.includes(master.status) || attempt === 1) break;
            console.log(`${s.tag} master ${master.status} for ${s.desc}: finder read again for a fresh link`);
            found = await refind();
            if (found.notListed) return rowsNotListed();
        }
        { const t = B.throttleError(s, 'master', master); if (t) throw t; }
        if (master.status !== 200) throw Object.assign(new Error(`${s.label} master HTTP ${master.status}`), { status: master.status });
        const masterUrl = found.links[0].url;
        const row = tagged.rowFromMaster(master.text, masterUrl, { provider: s.rec.id, display: s.label, headers, subtitles: found.subtitles });
        if (!row) throw new Error(`${s.label} master has no variants`);
        if (runtimeOn(s)) {
            const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
            const rc = await masterLength(s, master.text, masterUrl, want, headers);
            if (rc.verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(rc.seconds / 60)}m vs TMDB ${want}m; row dropped`);
                return wrongFilm(s, 1);
            }
            if (rc.verdict === 'shorter') B.markShorter(s, row, rc.seconds, want);
            if (rc.seconds) console.log(`${s.tag} ${s.desc} runtime ${Math.round(rc.seconds / 60)}m vs TMDB ${want || '-'}m (${rc.oneLevel})`);
        }
        console.log(`${s.tag} ${s.desc}: 1 master ${row.quality} audio=${row.languages.join('/') || 'und'}`);
        return [row];
    }

    // ---- engine 2 and 3 (profile find 'requests') ----

    /** Per-title state: values taken, the decode hook's request count, secrets. */
    function titleState(s, ids) {
        const values = {};
        const secrets = s.source.secrets || {};
        let secretUses = 0;
        const secretOf = (name) => {
            if (!Object.prototype.hasOwnProperty.call(secrets, name)) throw new Error(`${s.label} secret ${name} is not named in source.secrets`);
            const v = P.secretValue(s.rec, secrets[name], s.d);
            if (blank(v)) throw Object.assign(new Error(`${s.label} missing secret ${name}`), { code: 'MISSING_SECRET' });
            // Fix brief R3: a short value would make the scrub damage normal text. Named by its variable only.
            if (String(v).length < require('../../lib/providers/secretScrub').MIN_LENGTH) {
                const ref = require('./jsonSource2').secretRefOf(secrets[name]);
                throw Object.assign(new Error(`${s.label} secret ${name}: env PROVIDER_SECRET_${ref} is under ${require('../../lib/providers/secretScrub').MIN_LENGTH} characters; refused`), { code: 'SHORT_SECRET' });
            }
            s.secretValues.add(String(v));
            secretUses++;
            return String(v);
        };
        // A private config field (source.privateFields): the server's own value, guarded and scrubbed as a secret.
        const privateOf = (name) => {
            const PC = require('../../lib/providers/privateConfig');
            const v = PC.namesOf(s.rec).includes(name) ? PC.valueOf(s.rec.id, name) : null;
            if (blank(v)) throw Object.assign(new Error(`${s.label} private field ${name} has no value on this server`), { code: 'MISSING_PRIVATE' });
            s.secretValues.add(String(v));
            secretUses++;
            return String(v);
        };
        const lookup = (name) => {
            if (name.startsWith('v.')) return values[name.slice(2)];
            if (name.startsWith('secret.')) return secretOf(name.slice(7));
            if (name.startsWith('heal.')) return W3().healedField(s, name.slice(5));
            if (name.startsWith('config.')) return W3().configValue(s, name.slice(7));
            if (name.startsWith('private.')) return privateOf(name.slice(8));
            switch (name) {
                case 'base': return B.hostOf(s);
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
        // ctx.request of the decode block hook.
        const ctxRequest = async (req) => {
            if (++hookCalls > HOOK_CALLS_MAX) throw new Error(`${s.label} hook made more than ${HOOK_CALLS_MAX} requests`);
            if (!isObj(req) || typeof req.url !== 'string') throw shapeError(s.label);
            const method = req.method || 'GET';
            if (!['GET', 'POST'].includes(method)) throw shapeError(s.label);
            const headers = P.checkedHeaders(s, req.headers || {});
            if (req.body !== undefined && typeof req.body !== 'string') throw shapeError(s.label);
            // Fix brief R2: a hook request that carries a secret goes only to an origin the record lists.
            if (P.carriesSecret(s, { url: req.url, headers, body: req.body })) P.secretHostOk(s, { name: 'hook request' }, req.url);
            const res = await s.read(req.url, { method, headers, body: req.body });
            { const t = B.throttleError(s, 'hook request', res); if (t) throw t; }
            lastUrl = res.url || req.url;
            return { status: res.status, text: String(res.text == null ? '' : res.text), url: lastUrl };
        };
        return { values, lookup, secretOf, ctxRequest, lastUrl: () => lastUrl, secretUses: () => secretUses };
    }

    // P0b: {v.<name>?} in a request address is query text a step part gave (queryValues): blank = nothing,
    // else put in as it is, and only when it is query text (no host, path or fragment can come from it).
    const QUERY_TEXT = /^(?:[?&][A-Za-z0-9._~%-]+(?:=[A-Za-z0-9._~%+-]*)?)*$/;
    function queryText(s, urlT, st) {
        if (!urlT.includes('?}')) return urlT;
        return urlT.replace(/\{v\.([^{}?]*)\?\}/g, (_m, name) => {
            const v = st.values[name];
            if (v === undefined || v === null || v === '') return '';
            if (!STEPS.queryValues(s.source).includes(name) || typeof v !== 'string' || v.length > 200 || !QUERY_TEXT.test(v)) {
                throw Object.assign(new Error(`${s.label} {v.${name}?} is not query text`), { code: 'TEMPLATE_VALUE', placeholder: `v.${name}` });
            }
            return v;
        });
    }

    /** One request step (or the subtitle request): { root, url } or { notListed, why }. Throws on a broken answer. */
    async function runStep(s, ids, st, step, { last = false, choose = null, retry = true, rootOnly = false } = {}) {
        const type = s.title.type;
        const urlT = pathFor(step.url, type);
        if (!urlT) return notListed(`${step.name} has no ${type} address`);
        const method = step.method || 'GET';
        const usesBefore = st.secretUses();
        const headers = P.fillHeaders(s, st, step.headers);
        let body;
        if (step.body) {
            // With a part on, a field written as one {v.<name>} whose value a part set to null is left out.
            const entries = Object.entries(step.body.fields).filter(([, v]) => !(STEPS.on(s) && leftOut(v, st)))
                .map(([k, v]) => [k, typeof v === 'string' ? template.fillV2(v, st.lookup, 'raw') : v]);
            if (step.body.type === 'json') { body = JSON.stringify(Object.fromEntries(entries)); headers['Content-Type'] = 'application/json'; }
            else { body = new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
        }
        const req = { method, url: template.fillV2(STEPS.on(s) ? queryText(s, urlT, st) : urlT, st.lookup, 'url'), headers, body };
        // Fix brief C2: a step that filled a secret (url, header or body) goes only to a host
        // the record lists; a host taken from an answer ({v.*}) never gets one.
        if (st.secretUses() > usesBefore || P.carriesSecret(s, req)) P.secretHostOk(s, step, req.url);
        // A reply a step part's findTitle already read for this very request in this title (handed once).
        const handed = !rootOnly ? takeHanded(st, step, req) : null;
        // find.retry and hosts.followMove (blocks); off, one plain read.
        const res = handed || (s.run.blocks.w3 && retry
            ? await W3().stepAnswer(s, st, step, req, () => B.stepRead(s, st, step, req, { retry }))
            : await B.stepRead(s, st, step, req, { retry }));
        // A throttle answer first (old quotaError ran before any status rule).
        { const t = B.throttleError(s, step.name, res); if (t) throw t; }
        // P0b: onReply sees the raw reply first; a part may label it blocked (never answered or passed).
        if (STEPS.on(s) && !handed) {
            const r = await STEPS.onReply(s, s.stepCtx, { step: step.name, status: res.status, text: String(res.text == null ? '' : res.text), url: res.url || req.url,
                header: (n) => (typeof res.header === 'function' ? res.header(n) : null) });
            if (r) throw Object.assign(new Error(`${s.label} ${step.name} HTTP ${res.status} challenge page (${r.blocked})`), { status: res.status, blocked: true });
        }
        if (s.statuses.notListed.includes(res.status)) return notListed(step.name === 'request' ? null : `${step.name} HTTP ${res.status}`);
        if (res.status !== 200) throw Object.assign(new Error(`${s.label} ${step.name} HTTP ${res.status}`), { status: res.status });
        const text = String(res.text == null ? '' : res.text);
        const script = s.run.on && step.extract && step.extract.from === 'script';
        // extract.from 'text' or { movie, tv } (wave 1 K3): the trimmed body is the root's `text`.
        const kindOf = step.extract && isObj(step.extract.from) ? step.extract.from[type] : step.extract && step.extract.from;
        const extract = step.extract && isObj(step.extract.from) ? { ...step.extract, from: kindOf } : step.extract;
        const ctx = { source: { ...s.source, extract: extract || { from: 'json' } }, title: s.title, label: s.label, runPattern: s.runPattern };
        // extract.unreadable 'notListed' (wave 1 review fault 4): a JSON answer that does not parse
        // to an object is "not listed" at this step, not a changed answer.
        // 'dropped' (wave 2 F3): a parse drop instead (reason shape, no breaker miss, not cached), as old code that
        // read the body with .json().catch(() => null).
        const unreadable = s.run.on && step.extract && ['notListed', 'dropped'].includes(step.extract.unreadable) && kindOf !== 'text' && !script
            ? step.extract.unreadable : null;
        let root;
        try { root = script ? B.scriptRoot(s, text, step.extract) : kindOf === 'text' ? { text: text.trim() } : await ONE().extract(text, ctx); }
        catch (e) {
            if (unreadable && /answer shape changed$/.test(String(e && e.message))) {
                if (unreadable === 'dropped') return { dropped: { shape: 1 } };
                return notListed(`${step.name} answer unreadable`);
            }
            throw e;
        }
        if (root == null) return notListed(last ? null : `${step.name} has no data`);
        if (typeof root !== 'object') throw shapeError(s.label);
        // P0b D4: a step part's ask (findTitle api.ask) takes the answer as it is: no choose, no take.
        if (rootOnly) { keepHanded(st, step, req, res); return { root, url: res.url || req.url }; }
        let from = root;
        if (choose) {
            // find.titleSearch: the same-title match picks the item in place of choose.
            const c = choose(root);
            if (c.empty || c.notListed) return c;
            from = c.item;
        } else if (W3().picksEpisode(s, step)) {
            // ids.absoluteEpisode (wave 3): the episode item of this step's list.
            const c = await W3().pickEpisode(s, ids, st, root);
            if (c.notListed) return c;
            from = c.item;
        } else if (step.choose) {
            const list = at(root, step.choose.list);
            if (!Array.isArray(list)) throw shapeError(s.label);
            const want = step.choose.where.map((w) => ({ path: w.path, value: template.fillV2(w.equals, st.lookup, 'raw') }));
            from = list.find((it) => want.every((w) => sameText(str(at(it, w.path)), w.value)));
            if (from === undefined) return notListed(`no match in ${step.name}`);
        }
        for (const [n, p] of Object.entries(step.take || {})) {
            const v = str(at(from, p));
            if (v == null) return notListed(`${step.name} has no ${n}`);
            st.values[n] = v;
        }
        return { root, url: res.url || req.url };
    }

    const ONE_VALUE = /^\{v\.([a-z][a-zA-Z0-9]{0,19})\}$/;
    const leftOut = (v, st) => { const m = typeof v === 'string' && ONE_VALUE.exec(v); return Boolean(m) && st.values[m[1]] === null; };

    // The handed replies of one title: keyed by step and request, kept in the title state only (never across calls).
    const handedKey = (step, req) => JSON.stringify([step.name, req.method, req.url, req.body || null]);
    function keepHanded(st, step, req, res) { if (st.handed) st.handed.set(handedKey(step, req), res); }
    function takeHanded(st, step, req) {
        if (!st.handed) return null;
        const k = handedKey(step, req);
        const res = st.handed.get(k) || null;
        st.handed.delete(k);
        return res;
    }

    const stepsOf = (source) => (Array.isArray(source.requests) ? source.requests
        : [{ name: 'request', method: 'GET', url: source.requestUrls, headers: source.requestHeaders, extract: source.extract }]);
    const chooseProves = (source) => require('./jsonSource2').chooseProves(source);

    /** Runs steps [from, to), the decode block, then pick: { kind, links, subtitles, proof, ... } or { notListed }. */
    async function findSteps(s, ids, st, steps, { from = 0, root: root0 = null, answerUrl: url0 = null } = {}) {
        let root = root0; let answerUrl = url0;
        for (let i = from; i < steps.length; i++) {
            const r = await stepAt(s, ids, st, steps[i], i === steps.length - 1);
            if (r.notListed) return r;
            if (r.dropped) return { dropped: r.dropped };
            root = r.root; answerUrl = r.url;
        }
        root = await B.decodeRoot(s, ids, st, root);
        // media.noRead (wave 3): the listed links are the rows; no pick, no read.
        if (s.run.blocks.w3 && s.run.blocks.w3.noRead) return W3().listedFound(s, st, root, answerUrl);
        const found = await pick(s, ids, st, root, answerUrl);
        // pick.notHereWhen (wave 2 W13): the not-here mark goes up to hosts.walk.
        if (!found || found.notListed) return found && found.notHere ? { ...notListed(found.why), notHere: true } : notListed(found && found.why);
        if (found.dropped) return { dropped: found.dropped };
        if (!['files', 'master'].includes(found.kind) || !Array.isArray(found.links)) throw shapeError(s.label);
        // Spec 2.6: links present but none usable is a changed answer, not "not listed".
        const usable = found.links.filter((l) => l && httpsLink(l.url));
        if (!found.links.length && !(found[ITEM] && STEPS.on(s) && STEPS.seesEmptyAnswer(s.source))) return notListed();
        if (found.links.length && !usable.length) throw shapeError(s.label);
        let proof = found.proof || null;
        if (!proof && chooseProves(s.source)) proof = 'id';
        // A step part's own title match that proves the title (STEPS.provesTitle) counts as the proof.
        if (!proof && st.titleProof) proof = st.titleProof;
        // hosts.followMove: the move is adopted once pick passed on the candidate's page.
        if (st.move && !s.run.moved) { s.run.moved = st.move; s.run.base = st.move.to; if (s.hostBase !== undefined) s.hostBase = st.move.to; }
        // R6-a: the move this source's own rows came through.
        if (st.move && s.ev) s.ev.moved = st.move.to;
        return giveItem({ kind: found.kind, links: usable, subtitles: Array.isArray(found.subtitles) ? found.subtitles : [], proof, answerUrl,
            relays: B.relaysOf(s, root), pageRuntime: st.pageItem !== undefined ? B.pageRuntimeOf(s, st.pageItem) : null }, found);
    }
    const stepAt = (s, ids, st, step, last) => (s.run.blocks.titleSearch && step.name === s.run.blocks.titleSearch.step
        ? (STEPS.on(s) && STEPS.runs(s, 'findTitle') ? partTitleSearch(s, ids, st, step, last) : B.titleSearchStep(s, ids, st, step, last, runStep))
        : runStep(s, ids, st, step, { last }));

    /**
     * P0b D4: findTitle at the titleSearch step. api.ask(step, values) runs one record step with these
     * extra values through the engine's own read (template, headers, find.retry, decode.body, find.cacheMs,
     * onReply) and gives its root, or null when the answer is "not listed"; HTTP errors throw as the
     * engine's own. api.titleDetails() is TMDB's whole details answer. The chosen item feeds the step's
     * take as a search row does; null from every part runs the engine's own titleSearch.
     */
    async function partTitleSearch(s, ids, st, step, last) {
        const steps = stepsOf(s.source);
        let answerUrl = null;
        const api = Object.freeze({
            ask: async (name, values = {}) => {
                // Each answer is handed to the same request of this title's later step (once, never across calls).
                if (!st.handed) st.handed = new Map();
                const named = steps.find((x) => x.name === name);
                if (!named) throw new Error(`${s.label} findTitle: no step ${String(name).slice(0, 40)}`);
                if (!isObj(values) || !Object.keys(values).every((k) => /^[a-z][a-zA-Z0-9]{0,19}$/.test(k))) throw new Error(`${s.label} findTitle: values are { <value name>: value }`);
                const merged = { ...st.values, ...values };
                const sx = { ...st, values: merged, lookup: (n) => (n.startsWith('v.') ? merged[n.slice(2)] : st.lookup(n)) };
                const r = await runStep(s, ids, sx, named, { rootOnly: true });
                if (r.notListed || r.dropped) return null;
                answerUrl = r.url;
                return r.root;
            },
            titleDetails: () => s.d.titleDetails(s.title.type, s.title.tmdbId),
        });
        const r = await STEPS.findTitle(s, s.stepCtx, api);
        if (!r) return B.titleSearchStep(s, ids, st, step, last, runStep);
        if (r.notListed) return notListed(r.notListed);
        Object.assign(st.values, r.values);
        st.searchItem = r.item;
        if (r.proof) st.titleProof = r.proof;
        for (const [n, p] of Object.entries(step.take || {})) {
            const v = str(at(r.item, p));
            if (v == null) return notListed(`${step.name} has no ${n}`);
            st.values[n] = v;
        }
        return { root: r.item, url: answerUrl };
    }

    function fillPath(p, ids, s) {
        if (!p || !p.includes('{')) return p;
        const vals = { tmdb: ids.tmdb, imdb: ids.imdb, season: s.title.season == null ? null : String(s.title.season), episode: s.title.episode == null ? null : String(s.title.episode) };
        return template.fillV2(p, (n) => vals[n], 'path');
    }

    function urlBaseOf(spec, st, answerUrl) {
        if (spec === undefined) return null;
        if (spec === 'answer') return answerUrl && httpsUrl(answerUrl) ? answerUrl : null;
        let u;
        try { u = template.fillV2(spec, st.lookup, 'url'); } catch { return null; }
        return httpsUrl(u) ? u : null;
    }

    /** The engine 2 pick, with the engine 3 pick steps (answerOk, pageProof, thumbs, decode list root) when on. */
    async function pick(s, ids, st, root, answerUrl) {
        const { source, title } = s;
        const type = title.type;
        const p = source.pick || {};
        const fields = source.fields || {};
        // {season} and {episode} in fields paths (wave 1 K4).
        const F = (k) => { const f = pathFor(fields[k], type); return f && f.includes('{') ? fillPath(f, ids, s) : f; };
        B.answerOk(s, root);
        const w2 = s.run.blocks.w2 || null;
        // pick.notHereWhen, pick.answerHasOne (wave 2 W13).
        if (w2 && w2.notHereWhen && K.saysNotHere(root, w2.notHereWhen, at)) return { ...notListed('the answer says not here'), notHere: true };
        if (w2 && w2.answerHasOne && !K.hasOne(root, w2.answerHasOne, at)) throw shapeError(s.label);
        let item;
        try { item = at(root, fillPath(pathFor(p.item, type) || '', ids, s)); } catch { return notListed('a path value holds a dot'); }
        // pageProof.idOnPage / episodeOnPage, read on the picked item.
        const page = B.pageProof(s, ids, st, item, answerUrl);
        if (page.notListed) return page;
        const idPath = pathFor(p.titleId, type);
        const want = String(ids[(source.accepts || {}).id] || ids.tmdb);
        let proof = null;
        const compareId = (o) => {
            const id = idPath ? str(at(o, idPath)) : null;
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
            const seasons = at(item, e.seasons);
            if (!item || !Array.isArray(seasons)) return notListed();
            const r = compareId(item);
            if (r && r !== 'id') return notListed(r);
            proof = r;
            const se = seasons.find((x) => P.sameNumber(at(x, e.seasonNumber), title.season));
            const list = se ? at(se, e.list) : null;
            item = Array.isArray(list) ? list.find((x) => P.sameNumber(at(x, e.episodeNumber), title.episode)) : null;
            if (!item || (e.ready && at(item, e.ready) === false)) return notListed();
        } else if (idPath) {
            if (item && typeof item === 'object') {
                const r = compareId(item);
                if (r && r !== 'id') return notListed(r);
                proof = r;
            }
        }
        if (page.proof && !proof) proof = page.proof;
        if (!item || typeof item !== 'object') return notListed();
        const base = urlBaseOf(fields.urlBase, st, answerUrl);
        const subSpec = source.subtitles || {};
        const subtitles = P.subtitlesOf2(at(item, pathFor(subSpec.list, type)), subSpec, urlBaseOf(subSpec.urlBase, st, answerUrl));
        const entryOn = STEPS.on(s);
        const linkOf = (o, parent) => {
            const own = (k) => {
                // fields.url as a list (wave 2 W25): the first non-blank value wins.
                if (k === 'url' && w2 && w2.urlPaths) { for (const p of w2.urlPaths) { const v = at(o, p); if (!blank(v)) return v; } return undefined; }
                return F(k) ? at(o, F(k)) : undefined;
            };
            const up = (k) => (parent && fields.parent && pathFor(fields.parent[k], type) ? at(parent, pathFor(fields.parent[k], type)) : undefined);
            const pickV = (k) => { const v = own(k); return blank(v) && parent ? up(k) : v; };
            const l = { raw: own('url'), url: P.resolveLink(own('url'), base), quality: pickV('quality'), language: pickV('language'), codec: pickV('codec'), mode: pickV('mode'),
                kind: fields.kind ? own('kind') : null, label: F('label') ? own('label') : undefined };
            // P0b B2: the entry rides on a symbol key through the engine's copies of the link (parts only).
            if (entryOn) l[ENTRY] = o;
            return l;
        };
        if (source.output === 'master') {
            let links;
            if (fields.list !== undefined) {
                const list = at(B.listRoot(s, root, item, F('list')), F('list'));
                if (list != null && !Array.isArray(list)) throw shapeError(s.label);
                links = (list || []).filter((t) => t && typeof t === 'object').map((t) => B.withThumbs(s, linkOf(t, null), t));
            } else if (w2 && w2.entries) {
                // fields.entries (wave 2 W1): each object under a key is a link; the key is a field.
                const ents = K.entriesOf(w2.entries.at ? at(item, w2.entries.at) : item, w2.entries.keyAs);
                // noneIs 'dropped' (wave 2 C5, F3): a root that is no keyed object (an array) is a parse drop too.
                if (!ents && w2.entries.noneIs === 'dropped') return { kind: 'master', links: [], dropped: { shape: 1 }, subtitles, proof };
                if (!ents) throw shapeError(s.label);
                // fields.entries.noneIs 'dropped' (wave 2 C5): an answer with no entry is a parse drop
                // (reason shape, no breaker miss, not cached), not "not listed".
                if (!ents.length && w2.entries.noneIs === 'dropped') return { kind: 'master', links: [], dropped: { shape: 1 }, subtitles, proof };
                links = ents.map((t) => B.withThumbs(s, linkOf(t, null), t));
            } else {
                links = [linkOf(item, null)];
            }
            links = await B.decodeLinks(s, ids, st, links, base);
            const drops = await dropWhen(s, st, links);
            links = drops.links;
            // fields.kind for masters (wave 2 W25): a blank kind counts as wanted.
            // P0b B7: a kind a step part makes rows of itself (keepsKinds) also passes, and its link keeps the kind.
            const partKinds = w2 && w2.kind && STEPS.on(s) ? STEPS.keptKinds(s.source) : [];
            const partKind = (l) => !blank(l.kind) && partKinds.includes(String(l.kind).toLowerCase());
            if (w2 && w2.kind) links = links.filter((l) => blank(l.kind) || String(l.kind).toLowerCase() === w2.kind.want || partKind(l));
            // languages.statedText, aliases, oneClaimWins (wave 2 W15, W14).
            // statedRaw: the answer's own word, kept for the row text (fields.rowText words.stated) when the rule reads it as no language.
            if (w2 && w2.statedText) links = links.map((l) => ({ ...l, statedRaw: l.language == null ? null : l.language, language: K.statedName(l.language, w2) }));
            if (w2 && w2.oneClaimWins) links = K.oneClaimWins(links, w2.oneClaimWins, (m) => console.log(`${s.tag} ${m}`));
            // fields.alsoLink (wave 2 W24): one more master after the list, never relayed.
            let also = null;
            if (w2 && w2.alsoLink) {
                const a = w2.alsoLink;
                const urls = [a.url, a.fallback].filter(Boolean).map((p) => at(item, p)).filter((v) => typeof v === 'string' && /^https:\/\//i.test(v.trim())).map((v) => v.trim());
                if (urls.length) {
                    also = { url: urls[0], fallback: urls[1] || null, language: null, label: a.label || null, codec: a.codec ? str(at(item, a.codec)) : null, also: true,
                        subtitles: a.subtitles ? P.subtitlesOf2(at(item, a.subtitles), { ...subSpec, idPrefix: `${subSpec.idPrefix || 'sub'}-also` }, base) : [] };
                }
            }
            const present = links.filter((l) => !blank(l.raw));
            if (!present.length && !also && drops.count) return { kind: 'master', links: [], dropped: drops.reasons, subtitles, proof };
            // Spec 4: at most MASTERS_MAX (fields.mastersMax, wave 2 W20); Telugu first, then one per language, as for files.
            const ok = P.keepFiles(present.filter((l) => l.url).filter((l, i, a) => a.findIndex((x) => x.url === l.url) === i),
                (w2 && w2.mastersMax) || P.MASTERS_MAX, (m) => console.log(`${s.tag} ${m}`), 'masters');
            // A part that sees empty answers (seesEmptyAnswer) decides what an answer with no link means.
            if (!present.length && !also) return entryOn && STEPS.seesEmptyAnswer(source) ? { kind: 'master', links: [], subtitles, proof, [ITEM]: item } : notListed();
            if (!ok.length && !also) throw shapeError(s.label);
            const out = ok.map((l) => giveEntry({ url: l.url, language: str(l.language), label: str(l.label), ...(l.thumbs ? { thumbs: l.thumbs } : {}),
                ...(typeof l.statedRaw === 'string' ? { statedRaw: l.statedRaw } : {}),
                ...(w2 && l.codec != null ? { codec: str(l.codec) } : {}), ...(partKinds.length && partKind(l) ? { kind: String(l.kind).toLowerCase() } : {}) }, l));
            if (also && !out.some((l) => l.url === also.url)) out.push(also);
            return { kind: 'master', links: out, subtitles, proof, ...(entryOn ? { [ITEM]: item } : {}) };
        }
        const list = at(item, F('list'));
        if (list != null && !Array.isArray(list)) throw shapeError(s.label);
        const entries = [];
        for (const t of list || []) {
            if (!t || typeof t !== 'object') continue;
            if (fields.each !== undefined) {
                const inner = at(t, pathFor(fields.each, type));
                if (inner == null) continue;
                if (!Array.isArray(inner)) throw shapeError(s.label);
                for (const x of inner) if (x && typeof x === 'object') entries.push(linkOf(x, t));
            } else entries.push(linkOf(t, null));
        }
        // Same rule as engine 1 (86b1840): items there but none usable (no https
        // link of the wanted kind) is a changed answer; none at all is not listed.
        const kindWanted = String(source.fileKind || 'mp4').toLowerCase();
        const fd = await dropWhen(s, st, entries);
        if (!fd.links.length && fd.count) return { kind: 'files', links: [], dropped: fd.reasons, subtitles, proof };
        const anyItem = fd.links.length > 0;
        const links = fd.links.filter((t) => t.url && String(t.kind || kindWanted).toLowerCase() === kindWanted)
            .filter((t, i, a) => a.findIndex((x) => x.url === t.url) === i)
            .map((t) => giveEntry({ url: t.url, quality: P.QUALITY_WORD.test(String(str(t.quality) || '')) ? `${String(t.quality)}p` : t.quality,
                language: t.language, codec: t.codec, mode: t.mode, kind: t.kind }, t));
        if (!links.length) { if (anyItem) throw shapeError(s.label); return notListed(); }
        return { kind: 'files', links: P.keepFiles(links, P.FILES_MAX, (m) => console.log(`${s.tag} ${m}`)), subtitles, proof, ...(entryOn ? { [ITEM]: item } : {}) };
    }

    /** True when `id` is one whole path segment (percent-decoded) or one whole query value of `url`. */
    function addressHolds(url, id) {
        let u;
        try { u = new URL(url); } catch { return false; }
        const seg = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
        return u.pathname.split('/').some((x) => seg(x) === id) || [...u.searchParams.values()].some((v) => v === id);
    }

    /** Every link was dropped (pick.dropWhen): [] with one drop account for the title. */
    function droppedAll(s, droppedBy) {
        const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
        for (const { stage, reasons } of droppedBy) {
            const n = Object.values(reasons).reduce((a, b) => a + b, 0);
            acct.found(n, stage || undefined);
            for (const [why, k] of Object.entries(reasons)) acct.drop(why, stage || undefined, k);
        }
        const summary = acct.summary([]);
        return attach([], opts.trial ? summary : recordDrops(summary));
    }

    /**
     * pick.dropWhen (wave 1 K5): each picked link, in entry order; the first entry
     * that applies decides. skip: the link is absent. drop: removed and counted
     * by reason. path and query apply only to a value that is a URL.
     */
    async function dropWhen(s, st, links) {
        const list = s.run.blocks.dropWhen;
        const reasons = {};
        let count = 0;
        if (!list) return { links, reasons, count };
        const ask = s.run.blocks.sources && s.run.blocks.sources.askEach;
        const word = ask ? st.values[ask.as] : undefined;
        const kept = [];
        for (const l of links) {
            const raw = typeof l.raw === 'string' ? l.raw : null;
            let then = null;
            for (const e of raw == null ? [] : list) {
                if (e.onlyFor && !e.onlyFor.includes(word)) continue;
                let part = raw;
                if (e.in !== 'link') {
                    let u;
                    try { u = new URL(raw); } catch { continue; }
                    part = e.in === 'path' ? u.pathname : u.search;
                }
                const hit = await s.testPattern(e.match, part);
                if (hit === (e.when !== 'notMatches')) { then = e; break; }
            }
            if (!then) { kept.push(l); continue; }
            if (then.then === 'drop') { reasons[then.reason] = (reasons[then.reason] || 0) + 1; count++; }
        }
        return { links: kept, reasons, count };
    }

    /** finish.subtitles (wave 2 W8): { key, answer } where answer never rejects (a failure is no subtitles). */
    // A part's askSubtitles: one subtitle request per title and host, shared by the sources that answer there.
    // It runs on the title's signal (the caller passes a title-scoped state), never on one source's cancel.
    const subsOnceBook = new WeakMap();
    function subtitlesOnce(s, st, ask) {
        if (!subsOnceBook.has(s.title)) subsOnceBook.set(s.title, new Map());
        const byHost = subsOnceBook.get(s.title);
        const host = String(st.lookup('base') || '');
        if (!byHost.has(host)) byHost.set(host, ask());
        return byHost.get(host);
    }

    function subtitlesEarly(s, ids, st) {
        const spec = s.source.subtitles;
        const t = s.title;
        const key = `${s.rec.id}:${t.type}:${t.tmdbId}:${t.season || ''}:${t.episode || ''}`;
        const answer = Promise.resolve().then(async () => {
            const r = await runStep(s, ids, st, { name: 'subtitles', ...spec.request }, { last: true, retry: false });
            if (r.notListed) throw new Error(r.why || 'not listed');
            const list = spec.rootList ? r.root : at(r.root, pathFor(spec.list, t.type));
            return P.subtitlesOf2(list, spec, urlBaseOf(spec.urlBase, st, r.url));
        }).catch((e) => { console.log(`${s.tag} subtitles failed: ${clean(s, String(e && e.message)).slice(0, 80)}`); return []; });
        return { key, answer };
    }

    async function subtitlesFinish(s, spec, early, rows) {
        const t = s.title;
        let got;
        if (spec.keepLate) {
            got = await s.d.subtitlesWithin({ provider: s.rec.id, tmdbId: t.tmdbId, title: { type: t.type, tmdbId: t.tmdbId, season: t.season, episode: t.episode },
                key: early.key, answer: early.answer, waitMs: spec.waitMs, rows });
        } else {
            got = await Promise.race([early.answer, new Promise((ok) => setTimeout(() => ok(null), spec.waitMs))]);
        }
        if (got === null) { console.log(`${s.tag} ${s.desc} subtitles: not answered within ${spec.waitMs} ms`); return; }
        if (!got || !got.length) return;
        for (const r of rows) r.subtitles = [...(r.subtitles || []), ...got.filter((x) => !(r.subtitles || []).some((y) => y.url === x.url)).map((x) => ({ ...x }))];
    }

    /**
     * hosts.walk (wave 2 W12): the find steps on each host in turn. A failure or a not-here answer
     * moves on; the first host with links wins and stays the base. End: every host not here = not
     * listed; a not-here mixed with a failure = the joined error marked titleEmpty.
     */
    /** A promise that ends once (p, end): the turn of the next source in readInTurn. */
    function settled() {
        let end = null;
        const p = new Promise((ok) => { end = ok; });
        return { p, end };
    }

    /** readInTurn: source i ended without rows, so the next may read. A source with rows keeps its turn: the hedge cancels the rest. */
    function endTurn(turns, i, rows) {
        const won = Array.isArray(rows) && rows.length > 0 && !rows.notListed && !rows.titleMiss;
        if (turns && turns[i] && !won) turns[i].end();
    }

    /** readInTurn: wait until the sources before this one ended without rows; a cancel meanwhile stops it. */
    async function waitTurn(s, value, turn, cancel) {
        const signals = [cancel, s.signal].filter(Boolean);
        const stop = () => Object.assign(new Error(`${s.label} source ${value} not read: a source before it answered`), { name: 'AbortError' });
        if (signals.some((x) => x.aborted)) throw stop();
        let off = () => {};
        const aborted = new Promise((ok, fail) => {
            const on = () => fail(stop());
            for (const x of signals) x.addEventListener('abort', on, { once: true });
            off = () => { for (const x of signals) x.removeEventListener('abort', on); };
        });
        try { await Promise.race([turn, aborted]); } finally { off(); }
    }

    async function walkHosts(s, ids, st, steps, list) {
        // heal.startHost (B.startOf): the start host over the config field's seed, then the field's other hosts
        // before the list, and an envFirst address before all. A verify pin alone, as before.
        const startHost = s.run.blocks.startHost;
        const start = B.startOf(s.rec, s.run.blocks, s.d);
        const pin = s.d.pinnedBase ? s.d.pinnedBase(s.rec.id) : null;
        const env = pin ? null : B.envHost(startHost);
        let order = K.walkOrder(pin, env || start, [start, ...B.fieldHosts(s.rec, s.d, startHost), ...list]);
        // Wave 4: hostOrder may reorder the hosts, onHost gives values for one host, hostsFailed picks the error.
        const stepsOn = STEPS.on(s);
        if (stepsOn) order = await STEPS.hostOrder(s, s.stepCtx, order);
        const fails = []; const errors = []; let notHere = 0; let skipped = null;
        for (const host of order) {
            if (s.signal && s.signal.aborted) break;
            if (stepsOn) {
                // P0b A1: a part may skip a host; it is not asked and counts as neither a failure nor not here.
                const v = await STEPS.onHost(s, s.stepCtx, host);
                if (v.skip) { skipped = v.skip; continue; }
                Object.assign(st.values, v.values);
            }
            // P0b A3: the source's own host, so walks that run at once never share one.
            s.run.base = host; s.hostBase = host;
            let f;
            try { f = await findSteps(s, ids, st, steps, {}); } catch (e) {
                if (B.isThrottle(e) || (e && e.code === 'TEMPLATE_VALUE')) throw e;
                fails.push(`${host}: ${clean(s, String(e && e.message)).slice(0, 80)}`);
                errors.push({ host, error: e });
                continue;
            }
            if (f.notListed && f.notHere) { notHere++; continue; }
            if (f.notListed) { fails.push(`${host}: ${f.why || 'not listed'}`); continue; }
            return f;
        }
        if (!fails.length) return notListed(notHere || !skipped ? 'the answer says not here' : `every host skipped: ${skipped}`);
        const e = new Error(`${s.label}: every host failed for ${s.title.tmdbId}: ${fails.join('; ')}`.slice(0, 300));
        if (notHere) e.titleEmpty = true;
        if (!stepsOn) throw e;
        // P0b A2: with a host that said not here, a part may end the walk as not listed.
        const out = await STEPS.hostsFailed(s, s.stepCtx, { error: e, errors, notHere });
        if (out instanceof Error) throw out;
        // shapeChanged: the answer had no usable link; the title fails with this error when no source gives a row.
        return { ...notListed(out.notListed), notHere: true, ...(out.shapeChanged ? { shapeChanged: e } : {}) };
    }

    /**
     * P0b B3: the value table the subtitle request of this answer fills from (a part's askSubtitles: {base}
     * is the host it names), or null when a part says not to ask it. Without the point: st, as before.
     */
    async function subtitleState(s, st, found) {
        if (!STEPS.on(s) || !STEPS.runs(s, 'askSubtitles')) return st;
        const r = await STEPS.askSubtitles(s, s.stepCtx, found);
        if (r === false) { console.log(`${s.tag} ${s.desc} subtitles: not asked (step part)`); return null; }
        return r ? { ...st, lookup: (name) => (name === 'base' ? r.base : st.lookup(name)) } : st;
    }

    /** Spec 2.5: the subtitle request. Never fails the title. */
    async function subtitleRequest(s, ids, st, found) {
        const spec = s.source.subtitles;
        if (!spec || !spec.request) return found.subtitles;
        const sx = await subtitleState(s, st, found);
        if (!sx) return found.subtitles;
        try {
            // find.retry never repeats the subtitle request (engine3 SPEC 10 R10).
            const r = await runStep(s, ids, sx, { name: 'subtitles', ...spec.request }, { last: true, retry: false });
            if (r.notListed) throw new Error(r.why || 'not listed');
            const list = at(r.root, pathFor(spec.list, s.title.type));
            return P.subtitlesOf2(list, spec, urlBaseOf(spec.urlBase, sx, r.url), found.subtitles);
        } catch (e) {
            console.log(`${s.tag} subtitles failed: ${clean(s, String(e && e.message)).slice(0, 80)}`);
            return found.subtitles;
        }
    }

    /** P0b B1: link.rowWait (a promise of a row or null), taken once. A rejection fails that master as a failed read. */
    async function rowWaitOf(link) {
        const r = await link.rowWait;
        delete link.rowWait;
        if (r === null || r === undefined) return null;
        if (!isObj(r) || typeof r.url !== 'string') throw new Error('step part: link.rowWait must give a row or null');
        return r;
    }

    /** P0b: link.planWait (a promise of { language, drop, reason } or null) becomes link.plan. */
    async function planOf(link) {
        if (!link || !link.planWait) return;
        const p = await link.planWait;
        delete link.planWait;
        if (p !== null && p !== undefined) {
            if (!isObj(p)) throw new Error('step part: link.planWait must give a plan or null');
            link.plan = p;
        }
    }

    /** Spec 5: the whole-list label. The record's originalAudio always wins. */
    function labels(s, links) {
        const originals = (s.source.originalAudio || []).map((v) => String(v).trim().toLowerCase());
        const isOriginal = (l) => originals.length > 0 && [l.mode, l.language].some((v) => originals.includes(String(v || '').trim().toLowerCase()));
        const fixed = s.source.fields && s.source.fields.languageValue ? knownLanguage(s.source.fields.languageValue) : null;
        return links.map((l) => {
            // Wave 4: a step part's language plan (link.plan) decides the label.
            if (l.plan) {
                const planned = l.plan.drop ? null : knownLanguage(l.plan.language);
                return { original: false, audioName: String(planned || l.language || 'Unknown').trim().slice(0, 40) || 'Unknown', language: planned };
            }
            const stated = String(l.language || '').trim();
            const name = stated || fixed || 'Unknown';
            const original = isOriginal(l);
            return { original, audioName: original ? 'Original' : name.slice(0, 40), language: original ? null : knownLanguage(name) };
        });
    }

    async function readFiles(s, found, headers) {
        const said = labels(s, found.links);
        const originalTags = (link, x) => (x.original ? P.shapeTags(s.d.cachedTags(link.url)) : null);
        const rows = found.links.map((l, i) => P.fileRow(s.rec, l, said[i], found.subtitles, originalTags(l, said[i]), headers));
        if (!rows.length) return rowsNotListed();
        const { best, bytes } = await headRead(s, rows, headers);
        if (runtimeOn(s)) {
            const { verdict, seconds, want } = await fileLength(s, bytes);
            // A move is kept only with a full length (engine3 SPEC 10 R6).
            if (s.run.on && verdict === 'ok') { s.run.lengthOk = true; if (s.ev) s.ev.lengthOk = true; }
            if (verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds / 60)}m vs TMDB ${want}m; rows dropped`);
                return wrongFilm(s, rows.length);
            }
            if (verdict === 'shorter') B.markShorter(s, best, seconds, want);
        }
        await probeCold(s, rows, found, said);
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

    /** One master read into a row (hosts.relays, media.readHeaders and the 2.14 fields when on): { row, text, url } or throws. */
    async function masterRow(s, found, link, headers) {
        const w2 = s.run.blocks.w2 || null;
        let r; let url = link.url;
        let rowHeaders = headers;
        // media.timeoutMs (wave 2 C7): the master read's own time limit.
        const mt = w2 && w2.mediaTimeoutMs ? { timeoutMs: w2.mediaTimeoutMs } : {};
        const baseOrigin = (() => { try { return new URL(B.hostOf(s)).origin; } catch { return null; } })();
        // hosts.relays.onlyListedOrigins (wave 2 W26): a master off the page host and the relays is read directly.
        const listed = () => { try { const o = new URL(link.url).origin; return o === baseOrigin || (found.relays || []).includes(o); } catch { return false; } };
        if (found.relays && !link.also && !(w2 && w2.onlyListedOrigins && !listed())) {
            const h = found.readHeaders || headers;
            const per = w2 && w2.perHostHeaders;
            ({ r, url } = await B.relayRead(s, link.url, found.relays, per ? (host) => K.headersFor(h, baseOrigin, host) : h, mt));
            if (per) rowHeaders = K.headersFor(headers, baseOrigin, new URL(url).origin);
        } else {
            // media.retry (wave 2 W5): a listed status is read again after delayMs, up to times.
            const readOnce = async (u) => {
                let res = await s.read(u, { headers: found.readHeaders || headers, ...mt });
                for (let n = 0; w2 && w2.retry && w2.retry.on.includes(res.status) && n < w2.retry.times; n++) {
                    console.log(`${s.tag} master ${res.status}, read again`);
                    await new Promise((ok) => setTimeout(ok, w2.retry.delayMs));
                    res = await s.read(u, { headers: found.readHeaders || headers, ...mt });
                }
                { const t = B.throttleError(s, 'master', res); if (t) throw t; }
                if (res.status !== 200) throw Object.assign(new Error(`${s.label} master HTTP ${res.status}`), { status: res.status });
                return res;
            };
            // fields.alsoLink fallback: the second address with the same headers, after a failed read
            // or a 200 whose body is no master (no variants), as the old servers and the app do.
            const noVariants = (res) => !hls.parseLevels(String(res.text == null ? '' : res.text), link.url).length
                && !(w2 && w2.mediaPlaylistRow && hls.isMedia(String(res.text == null ? '' : res.text)));
            let first = null;
            try { r = await readOnce(link.url); } catch (e) { first = e; }
            if (link.fallback && (first || noVariants(r))) {
                if (!first) console.log(`${s.tag} master has no variants, second address`);
                r = await readOnce(link.fallback); url = link.fallback;
            } else if (first) throw first;
            // The row keeps the address the record gave, not a redirect's (as 3d3058a and the old servers).
        }
        const display = link.label ? `${s.label} ${String(link.label).slice(0, 30)}` : s.label;
        const subSpec = s.source.subtitles || {};
        let row = tagged.rowFromMaster(r.text, url, { provider: s.rec.id, display, headers: rowHeaders,
            subtitles: link.also ? [...found.subtitles, ...(link.subtitles || []).filter((x) => !found.subtitles.some((y) => y.url === x.url))] : found.subtitles,
            ...(w2 ? { qualityRule: w2.qualityRule, mediaPlaylistRow: w2.mediaPlaylistRow, trackName: w2.trackName,
                masterSubtitles: w2.fromMaster ? { idPrefix: subSpec.idPrefix } : null } : {}) });
        if (!row) throw Object.assign(new Error(`${s.label} master has no variants`), { notPlayable: true });
        const fixed = s.source.fields && s.source.fields.languageValue ? knownLanguage(s.source.fields.languageValue) : null;
        // Wave 4: the master text is in hand; a step part may start its reads of it before the plan wait.
        if (STEPS.on(s)) STEPS.masterText(s, s.stepCtx, { link, text: r.text, url, headers: rowHeaders });
        // P0b: a plan still being made (link.planWait) is waited for after the read, never before it.
        if (link.planWait) await planOf(link);
        // Wave 4: a step part's language plan (link.plan) replaces the stated language.
        const lang = link.plan ? (link.plan.drop ? null : knownLanguage(link.plan.language))
            : (link.language && (w2 && w2.statedText ? link.language : knownLanguage(link.language))) || fixed;
        // languages.stated (wave 2 W4): 'hint' needs a rendition to name it; 'oneRendition' only for one untagged rendition.
        if (w2 && w2.stated === 'hint') row = K.statedHint(row, link.language);
        else if (w2 && w2.stated === 'oneRendition') row = K.statedOneRendition(row, lang, (m) => console.log(`${s.tag} ${m}`));
        else row = stateLanguage(row, lang, link.label);
        // fields.codec (wave 2 W16): only when the master states no CODECS.
        if (w2 && (w2.codec || link.also) && !row.videoCodec) row.videoCodec = K.codecOf(link.url, link.codec);
        if (s.run.on) B.rowFields(s, row, link, headers);
        return { row, text: r.text, url, link };
    }

    /**
     * Reads masters (SPEC 3 steps 9 and 10). Every master at once and a failed one
     * is dropped. With the sources block (no askEach) each master is a source:
     * mode all or inTurn, partial when one fails and another gives rows.
     */
    async function readMasters(s, found, headers, asSources, refind) {
        const b = s.run.blocks;
        // lengthProof.seriesRuntime 'page' (K18): a series is checked against the page runtime alone.
        const series = Boolean(s.run.on && b && b.seriesRuntime === 'page' && s.title.type !== 'movie' && !(s.rec.checks && s.rec.checks.runtime === false));
        const runtime = runtimeOn(s) || series;
        // lengthProof.waitInBudget (K17): the length proof finishes inside the title budget or gives no row.
        const waitIn = Boolean(s.run.on && b && b.waitInBudget);
        const cut = () => { if (waitIn && s.signal && s.signal.aborted) throw s.signal.reason; };
        let wantAt = null;
        const want = () => (wantAt = wantAt || (series ? Promise.resolve(found.pageRuntime || null) : B.wantedRuntime(s, found)));
        const w2 = b.w2 || null;
        // Wave 1 review fault 3: the TMDB runtime is asked now but never waited for before the
        // masters (old engine 1 and catalogue-hls read the master first). A slow runtime costs no row.
        // With waitInBudget it is waited for first, never past the budget (the old server code).
        // lengthProof.fromAnswerOnly (wave 2 W19): the runtime is read only when a finished media playlist needs it.
        if (runtime && s.run.on && !(w2 && w2.fromAnswerOnly)) {
            if (waitIn) await B.inBudget(s, want());
            else want().catch(() => {});
        }
        const per = runtime && b.perSource;
        const answerLength = async (m) => {
            const seconds = hls.parseDuration(m.text);
            if (s.title.type !== 'movie' || !(seconds > 0) || !/^#EXT-X-ENDLIST\s*$/m.test(m.text)) return null;
            const minutes = await want();
            if (require('../../lib/selfheal/canary').runtimeVerdict(seconds, minutes) !== 'mismatch') return 'ok';
            console.log(`${s.tag} runtime mismatch ${s.title.tmdbId}: ${Math.round(seconds / 60)}m vs ${minutes}m - row dropped`);
            return 'mismatch';
        };
        // verify.firstSegment (wave 2 W6): the byte check runs beside the master read.
        const fs = w2 && w2.firstSegment;
        const sv = fs ? require('../../lib/media/segmentVerify') : null;
        const verifyOf = (url) => Promise.resolve().then(() => s.d.verifyBytes({ url, headers, container: 'hls', provider: s.rec.id })).catch(() => null);
        const settle = async (p) => { let v = await p; if (v && v.later) v = await v.later.catch(() => v); return v; };
        const verify = async (m, started) => {
            let v = await settle(started || verifyOf(m.url));
            if (fs.secondLook && v && sv.inconclusive(v)) {
                const left = (Number(process.env.PROVIDER_DEADLINE_MS) || 20000) - (Date.now() - s.startedAt);
                const room = sv.ATTEMPT_MS + ((w2.finishSubtitles && w2.finishSubtitles.waitMs) || 0) + 1000;
                if (left < room) console.log(`${s.tag} byte check ${v.reason}, no second look (${left} ms left)`);
                else {
                    const first = v.reason;
                    s.d.forgetBytes(m.url);
                    v = await settle(verifyOf(m.url));
                    console.log(`${s.tag} byte check ${first}, second look: ${v ? (v.ok ? 'ok' : v.reason) : 'no verdict'}`);
                }
            }
            const kind = K.segmentKind(v, sv.provenDead);
            const act = kind ? fs[kind] : null;
            if (act === 'drop') { console.log(`${s.tag} placeholder bytes (${v.reason}), dropped`); m.placeholder = true; }
            else if (act === 'mark') { m.row.byteCheck = { ok: false, reason: v.reason }; console.log(`${s.tag} ${v.reason}, kept and sinks`); }
        };
        const mode = asSources ? b.sources.mode : 'all';
        const hosts = s.run.on ? [] : (s.rec.hostRoutes || []).map((h) => h.host).filter(Boolean);
        const one = async (link) => {
            if (hosts.length && !hosts.includes(new URL(link.url).hostname)) console.log(`${s.tag} master on a new host ${new URL(link.url).hostname} for ${s.desc}`);
            // P0b B1: a row a step part built from evidence it already holds (link.rowWait): no master read,
            // byte check, masterRead or length read for it. Null: the normal read.
            if (link.rowWait && STEPS.on(s)) {
                const own = await rowWaitOf(link);
                if (own) return { row: own, text: null, url: link.url, link, own: true };
            }
            const started = fs && !found.relays && !link.also ? verifyOf(link.url) : null;
            const m = await masterRow(s, found, link, headers);
            // Wave 4: masterRead, with the master text in hand (a throw fails this master).
            if (STEPS.on(s)) m.row = await STEPS.masterRead(s, s.stepCtx, m);
            if (per && asSources) { m.verdict = w2 && w2.fromAnswerOnly ? await answerLength(m) : await B.lengthOf(s, m, await want(), found.readHeaders || headers); cut(); }
            if (fs && m.verdict !== 'mismatch') await verify(m, started);
            return m;
        };
        const readAll = async () => {
            const out = [];
            if (mode === 'inTurn') {
                for (const link of found.links) {
                    const x = await one(link).then((m) => ({ m }), (e) => ({ e }));
                    out.push(x);
                    if (x.e && B.isThrottle(x.e)) break;
                }
            } else {
                out.push(...await Promise.all(found.links.map((l) => one(l).then((m) => ({ m }), (e) => ({ e })))));
            }
            return out;
        };
        let results = await readAll();
        // An expired master status reads the finder once more for a fresh link.
        if (refind && results.some((x) => x.e && s.statuses.expired.includes(x.e.status))) {
            console.log(`${s.tag} master expired for ${s.desc}: finder read again for a fresh link`);
            found = await refind();
            if (found.notListed) return rowsNotListed();
            results = await readAll();
        }
        if (per && !asSources) {
            for (const x of results) {
                if (!x.m || x.m.own) continue;
                x.m.verdict = await B.lengthOf(s, x.m, await want(), found.readHeaders || headers);
                if (waitIn && s.signal && s.signal.aborted) { x.e = s.signal.reason; delete x.m; }
            }
        }
        const failures = results.filter((x) => x.e).map((x) => x.e);
        // P0b D9: each master this source dropped on a failed read, with its status, for the step parts.
        const drops = STEPS.on(s) ? failures.map((e) => ({ status: e && Number.isInteger(e.status) ? e.status : null, transient: K.isTransient(e) })) : null;
        const withDrops = (x) => { if (drops && x && typeof x === 'object') MASTER_DROPS.set(x, drops); return x; };
        // The log names a failed master by its link index (engine 2) or its failure index (blocks on).
        if (found.links.length > 1) {
            const named = s.run.on ? failures.map((e, i) => [i, e]) : results.map((x, i) => [i, x.e]).filter(([, e]) => e);
            for (const [i, e] of named) console.log(`${s.tag} master ${i} failed: ${clean(s, String(e.message)).slice(0, 80)}`);
        }
        const read = results.filter((x) => x.m).map((x) => x.m);
        const good = read.filter((m) => !m.placeholder);
        // verify.firstSegment drop: every row dropped is no rows with the drop account, never not listed.
        if (read.length && !good.length) {
            console.log(`${s.tag} ${s.desc}: every master is placeholder bytes - dropped`);
            return Object.assign([], { droppedBy: [{ stage: null, reasons: { placeholder: read.length } }] });
        }
        // Wave 1 K7: no row and a master ended on a host 429: the last host 429 wins.
        // sources.failedError 'generic' (wave 1 gate 2, the old server code): else a provider throttle,
        // else the title's own stop, else "<label> has no verified playable source" with no status.
        if (!good.length && s.run.on && b.failedGeneric) {
            const stop = failures.filter((e) => e && e.hostThrottle).pop() || failures.find((e) => B.isThrottle(e));
            if (stop) throw withDrops(stop);
            if (s.signal && s.signal.aborted) throw s.signal.reason;
            throw withDrops(new Error(`${s.label} has no verified playable source`));
        }
        if (!good.length) throw withDrops(failures.filter((e) => e && e.hostThrottle).pop() || failures.find((e) => !(e && e.hostSkip)) || failures[0]);
        let kept = good;
        if (per) {
            kept = good.filter((m) => m.verdict !== 'mismatch');
            // fromAnswerOnly: every link a length mismatch is not listed (the old rule for this check).
            if (!kept.length && w2 && w2.fromAnswerOnly && !failures.length && good.length === found.links.length) return rowsNotListed('every master is another length');
            if (!kept.length) {
                // lengthProof.wrongFilm 'notListed' (review 2 F4, the old server code): no row, a wrong film and a
                // failed master is an error, never "not listed": the host 429 when a master ended on one,
                // the title's own stop when it fired, else "no verified playable source".
                if (failures.length && s.run.on && b.wrongFilmNotListed) {
                    const host = failures.filter((e) => e && e.hostThrottle).pop();
                    if (host) throw host;
                    if (s.signal && s.signal.aborted) throw s.signal.reason;
                    throw new Error(`${s.label} has no verified playable source`);
                }
                return wrongFilm(s, good.length, { failed: failures.length > 0 });
            }
        } else if (runtime && good.some((m) => !m.own)) {
            // P0b B1: a step part's own row has no master text to measure.
            const read2 = good.filter((m) => !m.own);
            const rows = read2.map((m) => m.row);
            const iTel = rows.findIndex((r) => r.languages.includes('Telugu'));
            const t = read2[iTel >= 0 ? iTel : 0];
            const wanted = await want();
            const rc = await masterLength(s, t.text, t.url, wanted, found.readHeaders || headers);
            cut();
            if (rc.verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(rc.seconds / 60)}m vs TMDB ${wanted}m; rows dropped`);
                return wrongFilm(s, good.length);
            }
            if (rc.verdict === 'ok') { s.run.lengthOk = true; if (s.ev) s.ev.lengthOk = true; }
            if (rc.verdict === 'shorter') B.markShorter(s, t.row, rc.seconds, wanted);
            if (rc.seconds && !s.run.on) console.log(`${s.tag} ${s.desc} runtime ${Math.round(rc.seconds / 60)}m vs TMDB ${wanted || '-'}m (${rc.oneLevel})`);
        }
        const rows = kept.map((m) => m.row);
        // finish.fileLanguages (wave 2 W7): a row with no levels and no languages reads its file's own tags.
        if (w2 && w2.fileLanguages) await fileLanguages(s, w2.fileLanguages, kept.some((m) => m.own) ? kept.filter((m) => !m.own) : kept);
        // sources.partialOn 'transient' (wave 2 W21): only a 5xx, timeout or network error makes the answer partial.
        const counted = w2 && w2.partialOn === 'transient' ? failures.filter(K.isTransient) : failures;
        // An asked item's master dropped this way makes the answer partial too, when the record says partialOn.
        if ((asSources || (w2 && w2.partialOn === 'transient')) && counted.length) {
            s.run.partial = true;
            if (counted.some((e) => B.isBudget(s, e)) && !counted.some((e) => !B.isBudget(s, e))) s.run.incomplete = true;
        }
        console.log(`${s.tag} ${s.desc}: ${rows.length} master(s) ` + rows.map((r) => `${r.quality}:${r.languages.join('/') || 'und'}`).join(','));
        return withDrops(rows);
    }

    async function fileLanguages(s, spec, kept) {
        const tag = (row, f) => { if (f && Array.isArray(f.languages) && f.languages.length) { Object.assign(row, { languages: f.languages, languageSource: 'ts-pmt' }); return true; } return false; };
        const cold = [];
        for (const m of kept) {
            const row = m.row;
            if (row.levels.length || row.languages.length) continue;
            if (spec.when === 'now') { tag(row, await Promise.resolve().then(() => s.d.tsProbe(m.text, m.url, row.headers)).catch(() => null)); continue; }
            const f = s.d.tsCached(m.text, m.url);
            if (f === undefined) cold.push(m); else tag(row, f);
        }
        if (!cold.length) return;
        console.log(`${s.tag} ${s.desc}: ${cold.length} file tag probe(s) in background`);
        // On a host that finishes tags in the call (lib/media/tagHost), the probes are waited for here.
        await require('../../lib/media/tagHost').awaitInCall(s, s.d.later(s.rec.id, s.title.tmdbId, async () => {
            const changed = [];
            await Promise.all(cold.map(async (m) => {
                if (tag(m.row, await Promise.resolve().then(() => s.d.tsProbe(m.text, m.url, m.row.headers)).catch(() => null))) changed.push(m.row);
            }));
            return changed;
        }));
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
        if (!Array.isArray(rows) || !P.ownSecrets(s).length) return rows;
        for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i];
            if (row && Array.isArray(row.subtitles)) {
                const keep = row.subtitles.filter((x) => !P.itemHolds(s, x));
                dropped.subs += row.subtitles.length - keep.length;
                if (keep.length !== row.subtitles.length) rows[i] = { ...row, subtitles: keep };
            }
            if (P.itemHolds(s, rows[i])) { rows.splice(i, 1); dropped.rows++; }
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

    /**
     * Engine 2 and 3 after the ids (SPEC section 3): steps, proof, subtitles, the
     * secret screen, the read. sources.askEach runs the steps from fromStep once
     * per value (runSources); else one run.
     */
    async function titleSteps(s0, ids) {
        const b = s0.run.blocks;
        const st = titleState(s0, ids);
        // Wave 4: step parts run only when this record uses one (STEPS.on); else nothing below changes.
        const stepsOn = STEPS.on(s0);
        if (stepsOn) {
            if (!opts.trial) STEPS.configCheck(s0);
            s0.stepCtx = Object.freeze({ ids, trial: Boolean(opts.trial), value: null, as: null, values: st.values, fillHeaders: (h) => P.fillHeaders(s0, st, h, true) });
            const sess = await STEPS.session(s0, s0.stepCtx);
            if (sess && sess.notListed) return quietNotListed(s0, sess.notListed);
            if (sess && sess.values) Object.assign(st.values, sess.values);
        }
        let askList = null;
        const steps = stepsOf(s0.source);
        const ask = b.sources && isObj(b.sources.askEach) ? b.sources.askEach : null;
        const split = ask ? Math.max(0, steps.findIndex((x) => x.name === ask.fromStep)) : steps.length;
        const dropped = { rows: 0, subs: 0 };
        const tagValue = (e) => {
            if (e && e.code === 'TEMPLATE_VALUE') return notListed(`no ${String(e.placeholder || 'value').replace(/^v\./, '')}`);
            throw e;
        };

        // Steps before askEach.fromStep run once (all steps without askEach run in the tail).
        let common = { root: null, answerUrl: null };
        if (ask && split > 0) {
            for (let i = 0; i < split; i++) {
                let r;
                try { r = await stepAt(s0, ids, st, steps[i], false); } catch (e) { r = tagValue(e); }
                if (r.notListed) return quietNotListed(s0, r.why || 'not in its answer');
                if (r.dropped) return droppedAll(s0, [{ stage: null, reasons: r.dropped }]);
                common = { root: r.root, answerUrl: r.url };
            }
        }

        const screen = (s, f) => {
            const before = { links: f.links.length, subs: f.subtitles.length };
            f.links = f.links.filter((l) => !P.itemHolds(s, l));
            f.subtitles = f.subtitles.filter((x) => !P.itemHolds(s, x));
            return { links: before.links - f.links.length, subs: before.subs - f.subtitles.length };
        };

        // sources.askEach.playbackHeaders (wave 1 K6): a source's own set replaces source.playbackHeaders.
        const pageSetOf = (value) => (ask && ask.playbackHeaders && isObj(ask.playbackHeaders[value]) ? ask.playbackHeaders[value] : s0.source.playbackHeaders);
        // more (part modes only): { at } the place of a source a part added (A5); { outliveMs } its own time limit (A6).
        const tail = async (value, cancel, done = null, more = null) => {
            if (!(more && more.outliveMs)) return sourceTail(s0, value, cancel, done, more);
            const own = outlived(s0, more.outliveMs, more.wasCut || (() => false));
            try { return await sourceTail(own.s, value, cancel, done, more); } finally { own.release(); }
        };
        const sourceTail = async (base, value, cancel, done, more) => {
            const sv = B.forSource(base, cancel);
            const s = sv === s0 ? { ...s0 } : sv;
            s.ev = { moved: null, id: false, lengthOk: false };   // R6-a: this source's proof
            // Its place in the askEach list (lengthProof.wrongFilm reads it).
            s.sourceIndex = more && more.at != null ? more.at : ask ? (askList || ask.list).indexOf(value) : 0;
            let stx = st;
            if (ask) {
                stx = titleState(s, ids);
                Object.assign(stx.values, st.values, { [ask.as]: value });
                // A move reached by the steps before askEach is adopted by each source at its pick (as the app).
                if (st.move) stx.move = st.move;
                if (st.titleProof) stx.titleProof = st.titleProof;
            }
            const w2 = b.w2 || null;
            // C5: pageHeaders() is the filled page set this source's reads start from (askEach.playbackHeaders, else playbackHeaders).
            if (stepsOn) s.stepCtx = Object.freeze({ ids, trial: Boolean(opts.trial), value: ask ? value : null, as: ask ? ask.as : null, values: stx.values,
                fillHeaders: (h) => P.fillHeaders(s, stx, h, true), pageHeaders: () => ({ ...P.fillHeaders(s, stx, pageSetOf(value), true) }) });
            // P0b: askValues gives this ask's own values before its first request.
            if (stepsOn && ask) Object.assign(stx.values, await STEPS.askValues(s, s.stepCtx, value));
            const findPlain = async () => {
                try {
                    if (w2 && w2.walk) return await walkHosts(s, ids, stx, steps, w2.walk);
                    return await findSteps(s, ids, stx, steps, ask ? { from: split, ...common } : {});
                } catch (e) { return tagValue(e); }
            };
            // Wave 4: onAnswer sees each answer that holds links, before the engine's checks of it.
            const findOnce = async () => {
                const f = await findPlain();
                // P0b: sourceDone once per source, when its find ends and before its onAnswer and reads.
                if (done) await done(f);
                return stepsOn && f && Array.isArray(f.links) && !f.notListed && !f.plainEmpty && !f.dropped ? STEPS.onAnswer(s, s.stepCtx, f) : f;
            };
            // finish.subtitles (wave 2 W8): the subtitle request starts beside the find steps.
            const earlyOn = Boolean(w2 && w2.finishSubtitles && s.source.subtitles && s.source.subtitles.request);
            // P0b B3: with a part's askSubtitles it starts after the find, so the part may skip it or name its host.
            const subsAsked = earlyOn && stepsOn && STEPS.runs(s, 'askSubtitles');
            let early = earlyOn && !subsAsked ? subtitlesEarly(s, ids, stx) : null;
            const found = await findOnce();
            // plan.readInTurn: wait for the sources before this one; one of them won = this one stops here.
            if (more && more.turn) await waitTurn(s, value, more.turn, cancel);
            if (found.notListed) return Object.assign(quietNotListed(s, found.why || 'not in its answer'), found.shapeChanged ? { shapeChanged: found.shapeChanged } : {});
            if (found.plainEmpty) { console.log(`${s.tag} no links in the answer for ${s.desc}`); return []; }
            // pick.dropWhen dropped every link: no rows, no error (wave 1 K11 joins these).
            if (found.dropped) {
                const stage = ask ? stx.values[ask.as] : null;
                console.log(`${s.tag} ${stage ? `${stage} ` : ''}link not playable for ${s.desc} (${Object.keys(found.dropped).join(', ')}) - dropped`);
                return Object.assign([], { droppedBy: [{ stage, reasons: found.dropped }] });
            }
            // Spec 6: no id and no runtime check = no proof; not listed.
            // pageProof.idInAddress (wave 1 K1): the last step's final address holds the id.
            if (!found.proof && b.idInAddress && addressHolds(found.answerUrl, String(ids[(s.source.accepts || {}).id] || ids.tmdb))) found.proof = 'address';
            if (!found.proof) {
                if (runtimeOn(s)) found.proof = 'runtime';
                else return quietNotListed(s, 'no id to prove the title');
            }
            // The shared request belongs to the title, not to the source that starts it: it reads on the title's
            // signal and reader (its budget), so the hedge cancelling this source does not abort a later winner's subtitles.
            if (subsAsked) { const sx = await subtitleState(s, stx, found); if (sx) early = subtitlesOnce(s, sx, () => subtitlesEarly({ ...s, signal: s0.signal, read: s0.read }, ids, sx)); }
            if (!earlyOn) found.subtitles = await subtitleRequest(s, ids, stx, found);
            // P0b: file and listed rows are labelled at once, so a plan still being made is waited for here.
            if (stepsOn && found.kind !== 'master') for (const l of found.links) await planOf(l);
            // Fix brief R1: a link or subtitle that holds a secret is dropped before any read.
            const first = screen(s, found);
            dropped.rows += first.links; dropped.subs += first.subs;
            if (!found.links.length) throw secretDropError(s, dropped);
            // sources.askEach.playbackHeaders (wave 1 K6): this source's own set replaces source.playbackHeaders.
            let headers = P.fillHeaders(s, stx, pageSetOf(value), true);
            // P0b C1: onAnswer may give this source's own header set (found.headers): it replaces the page playback
            // headers for every read of its links (head read, master read, length read, byte check) and its rows.
            if (stepsOn && found.headers !== undefined) headers = STEPS.partHeaders(found.headers);
            const readHeaders = B.readHeadersOf(s, stx, headers);
            let rows;
            if (found.kind === 'master') {
                found.readHeaders = readHeaders;
                const refind = async () => {
                    const f2 = await findOnce();
                    if (f2.notListed) return f2;
                    f2.readHeaders = readHeaders;
                    f2.subtitles = await subtitleRequest(s, ids, stx, f2);
                    const again = screen(s, f2);
                    // The fresh find's drop counts replace this run's first counts.
                    dropped.rows += again.links - first.links;
                    dropped.subs += again.subs - first.subs;
                    if (!f2.links.length) throw secretDropError(s, dropped);
                    return f2;
                };
                // P0b A9: an error while reading the links is a read error (firstErrorStops 'find' moves on).
                rows = await readMasters(s, found, headers, Boolean(b.sources && !ask), refind).catch((e) => { throw B.markRead(e); });
            } else {
                rows = found.listed ? W3().listedRows(s, found, headers) : await readFiles(s, found, headers).catch((e) => { throw B.markRead(e); });
                if (s.run.on && Array.isArray(rows) && !rows.notListed && !rows.titleMiss) rows.forEach((r) => B.rowFields(s, r, null, headers));
            }
            // Wave 4: rowOf then checkRow on this source's rows (same list back).
            if (stepsOn && Array.isArray(rows) && rows.length && !rows.titleMiss && !rows.notListed) await STEPS.sourceRows(s, s.stepCtx, rows);
            if (early && Array.isArray(rows) && rows.length && !rows.titleMiss && !rows.notListed) await subtitlesFinish(s, w2.finishSubtitles, early, rows);
            if (!rows.titleMiss && !rows.notListed) {
                rows.proof = found.proof;
                s.ev.id = found.proof === 'id';
                if (s.run.on) rows.evidence = [s.ev];
            }
            return rows;
        };

        const runAsks = async () => {
            let plan = { mode: b.sources.mode, afterMs: b.sources.afterMs, as: ask.as, list: [...ask.list], firstErrorStops: b.sources.firstErrorStops === 'find' ? 'find' : Boolean(b.sources.firstErrorStops) };
            // P0b: askPlan also sees the answer of the steps before askEach.fromStep (null when none).
            if (stepsOn) plan.answer = common.root;
            // Wave 4: askPlan may change the plan; a part's own mode runs the sources itself.
            if (stepsOn) plan = await STEPS.askPlan(s0, s0.stepCtx, plan);
            askList = plan.list;
            if (!stepsOn) {
                const runs = plan.list.map((v) => (cancel) => tail(v, cancel));
                return B.runSources(s0, plan.mode, plan.afterMs, runs, { firstErrorStops: plan.firstErrorStops });
            }
            // P0b: a list given at run time may be empty: nothing to ask.
            if (!plan.list.length) return Object.assign([], { notListed: true, why: 'no source to ask' });
            // plan.whenEmpty: values asked (all at once) only when the first round gives no row.
            const later = Array.isArray(plan.whenEmpty) ? plan.whenEmpty.filter((v) => !plan.list.includes(v)) : [];
            askList = [...plan.list, ...later];
            const first = await askRound(plan, plan.list, plan.mode).then((rows) => ({ rows }), (e) => ({ e }));
            if (!later.length || (first.rows && first.rows.length) || (first.e && B.isThrottle(first.e))) {
                if (first.e) throw first.e;
                return first.rows;
            }
            const partialBefore = s0.run.partial;
            const second = await askRound(plan, later, 'all').then((rows) => ({ rows }), (e) => ({ e }));
            if (second.rows && second.rows.length) {
                // The first round failed somewhere: the answer is partial (as a failed source in one round).
                if (first.e || partialBefore) s0.run.partial = true;
                return second.rows;
            }
            if (first.e) throw first.e;
            if (second.e) throw second.e;
            return first.rows;
        };

        // A6: { outlive: ms } of a part mode's run, checked; `at`: the place of a source a part added (A5).
        const runMore = (o, own, at, wasCut) => {
            if (o === undefined || o === null) return at == null ? null : { at };
            const ms = o && o.outlive;
            if (!own || !isObj(o) || Object.keys(o).some((k) => k !== 'outlive') || !Number.isInteger(ms) || ms < 1 || ms > OUTLIVE_MAX_MS) {
                throw new Error(`${s0.label}: step part: a run takes null or { outlive: whole ms 1 to ${OUTLIVE_MAX_MS} } (part modes only)`);
            }
            return { at, outliveMs: ms, wasCut };
        };

        // P0b: one round of asks with step parts on: the ask phase, sourceDone per source, the mode.
        const askRound = async (plan, list, mode) => {
            const own = STEPS.modeRunner(s0, s0.stepCtx, mode);
            const parallel = own ? plan.parallel !== false : !['inTurn', 'hedge'].includes(mode);
            const ph = STEPS.startPhase(s0, list, parallel);
            const ctxOf = (v) => Object.freeze({ ids, trial: Boolean(opts.trial), value: v, as: ask.as, values: st.values, fillHeaders: (h) => P.fillHeaders(s0, st, h, true),
                pageHeaders: () => ({ ...P.fillHeaders(s0, st, pageSetOf(v), true) }) });
            const infoOf = (i, f) => {
                const ok = Boolean(f && !f.error && Array.isArray(f.links) && f.links.length && !f.notListed && !f.plainEmpty && !f.dropped);
                // heard: the source answered (2xx, no error, not cut), with or without a usable link.
                const heard = Boolean(f && !f.error && !f.cut);
                return { value: list[i], ok, heard, links: ok ? f.links : [], error: f && f.error ? f.error : null, ...(f && f.shapeChanged ? { shape: true } : {}) };
            };
            // The find of source i ended (or the phase cut it).
            const lateFind = new Map();
            const doneOf = (i) => async (f) => {
                if (ph.done.has(i)) {
                    // R7: a cut source's own find end is kept for its one late call (endOf).
                    if (ph.done.get(i).cut && !(f && f.cut) && !lateFind.has(i)) lateFind.set(i, infoOf(i, f));
                    return;
                }
                const info = { ...infoOf(i, f), ...(f && f.cut ? { cut: true } : {}) };
                ph.done.set(i, info);
                await STEPS.sourceDone(s0, ctxOf(list[i]), info);
                if (ph.done.size === list.length) ph.phase.end('all done');
            };
            // Source i ended (rows or a throw). R7 + D5: a source the phase cut gets one more sourceDone, marked
            // late, with what its find gave and the rows it built (onAnswer, reads, rowOf, checkRow ran with the
            // same ctx.title), whether the title has returned or not.
            const lateSeen = new Set();
            const endOf = async (i, rows, e) => {
                if (!ph.done.has(i)) return doneOf(i)(e ? { error: e } : { links: [] });
                if (!ph.done.get(i).cut || lateSeen.has(i)) return undefined;
                lateSeen.add(i);
                // No find end kept: nothing says the source answered (not heard).
                const found = lateFind.get(i) || { ...infoOf(i, { error: e || null }), heard: false };
                // Nothing waits for a cut source any more: a part's throw here is logged, never lost silently.
                return STEPS.sourceDone(s0, ctxOf(list[i]), { ...found, error: found.error || e || null, rows: !e && Array.isArray(rows) ? [...rows] : [], drops: [...(lateDrops.get(i) || [])], late: true })
                    .catch((x) => console.log(`${s0.tag} late source ${list[i]}: step part sourceDone failed: ${clean(s0, String(x && x.message)).slice(0, 120)}`));
            };
            // A source still open when the phase ends is done as cut (it may answer later: a late answer).
            ph.phase.ended.then(() => {
                list.forEach((v, i) => {
                    if (!ph.done.has(i)) doneOf(i)({ cut: true, error: Object.assign(new Error(`${s0.label} source ${v} cut by the phase end`), { name: 'AbortError' }) }).catch(() => {});
                });
            });
            // throttleScope 'item' (a part asks for it): a throttle answer fails that source only; else one throttle for the provider.
            const scoped = (e) => (plan.throttleScope === 'item' && B.isThrottle(e)
                ? Object.assign(new Error(e.message), { status: e.status, retryAfter: e.retryAfter, itemThrottle: true }) : e);
            // A part mode may give a run { outlive: ms } (A6): the source then reads on its own limit, not the
            // title's; what it finds after the title returned comes back through the late sourceDone.
            const cutAt = (i) => () => Boolean(ph.done.has(i) && ph.done.get(i).cut);
            // P0b D9: master drops of a source read on time count for the call (ctx.masterDrops); a cut source's
            // go on its late sourceDone.
            const lateDrops = new Map();
            const noteDrops = (i, x) => {
                const d = x && typeof x === 'object' ? MASTER_DROPS.get(x) : null;
                if (!d) return;
                if (cutAt(i)()) lateDrops.set(i, d); else STEPS.noteDrops(s0, d);
            };
            // plan.readInTurn (hedge): source i reads its links once sources 0 to i-1 ended.
            const turns = plan.readInTurn && mode === 'hedge' ? list.map(() => settled()) : null;
            const moreOf = (o, i, at) => {
                const m = runMore(o, own, at, cutAt(i));
                return turns && i > 0 ? { ...(m || {}), turn: Promise.all(turns.slice(0, i).map((t) => t.p)) } : m;
            };
            const runOf = (v, i, at = null) => (cancel, o) => tail(v, cancel, doneOf(i), moreOf(o, i, at)).then((rows) => { endTurn(turns, i, rows); return rows; }, (e) => { endTurn(turns, i, null); throw e; }).then(async (rows) => {
                noteDrops(i, rows);
                await endOf(i, rows, null);
                return rows;
            }, async (e) => {
                noteDrops(i, e);
                await endOf(i, null, e);
                throw scoped(e);
            });
            list = [...list];
            const runs = list.map((v, i) => runOf(v, i));
            // A5: a part mode may add a source while the phase runs (an answer named one not in the list).
            let open = true;
            if (own) {
                runs.add = (v) => {
                    if (typeof v !== 'string' || !v || v.length > 200) throw new Error(`${s0.label}: step part: runs.add takes a value`);
                    if (list.includes(v)) return null;
                    if (!open) throw new Error(`${s0.label}: step part: runs.add after the mode returned`);
                    list.push(v);
                    ph.addName(v);
                    const run = runOf(v, list.length - 1, (askList || ask.list).length + list.length - 1);
                    runs.push(run);
                    return run;
                };
            }
            try {
                return own ? await own(runs, { ...plan, list, mode }) : await B.runSources(s0, mode, plan.afterMs, runs, { firstErrorStops: plan.firstErrorStops });
            } finally { open = false; ph.phase.end('sources done'); }
        };
        const rows = ask ? await runAsks() : await tail(null);
        if (Array.isArray(rows) && rows.notListed && !rows.length && rows.why === 'no source to ask') return quietNotListed(s0, rows.why);
        if (Array.isArray(rows) && !rows.length && rows.droppedBy) return droppedAll(s0, rows.droppedBy);
        // With blocks on, a not-listed or wrong-film answer leaves as it is (engine 3); with none on,
        // it passes the secret screen as in engine 2.
        if (s0.run.on && (rows.notListed || rows.titleMiss)) return rows;
        B.keepMove(s0, rows);
        const out = withoutSecretItems(s0, rows, dropped);
        if (Array.isArray(out) && out.length && s0.run.partial) {
            out.upstreamError = s0.run.incomplete ? `${s0.label}: lookup incomplete` : `${s0.label}: some sources were unavailable`;
        }
        // Wave 4: finishRows sees the title's rows after the engine's partial text.
        return stepsOn && Array.isArray(out) ? STEPS.finishRows(s0, s0.stepCtx, out) : out;
    }

    /**
     * P0b B5 reload: one ask of one title. The steps for one askEach value (or the record's one ask when it
     * has no askEach), on the record's host walk, with the record's limits: no other source, no plan, no read,
     * no row, no sourceDone, no cool-down check. Step parts see session, askValues, hostOrder, onHost,
     * onReply and hostsFailed as in a title; the phase holds this one value. Gives { item, links, answerUrl }
     * (item: the answer item, frozen, only with step parts on; else null) or { notListed, why }. Throws as
     * a find does (a throttle, every host failed).
     */
    async function askOnce(tmdbId, mediaType = 'movie', season = null, episode = null, value = null) {
        const rec = current();
        if (D.on(rec.source) || profileOf(rec.source.engine).find !== 'requests') throw new Error(`${rec.label || rec.id}: one ask needs a record with request steps`);
        try { return await askOnceRun(String(tmdbId), mediaType === 'movie' ? 'movie' : 'tv', season, episode, value); } catch (e) {
            throw scrubError(e, P.secretValuesOf(current(), deps()), { record: current() });
        }
    }
    async function askOnceRun(tmdbId, type, season, episode, value) {
        const accepts = current().source.accepts || {};
        if (!accepts[type] || (type === 'tv' && !(season && episode))) return notListed(`no ${type} ask`);
        const s = setup(type, season, episode, tmdbId);
        const start = await titleIds(s);
        if (start.rows) return notListed(start.rows.why || 'no title ids');
        const { ids } = start;
        const st = titleState(s, ids);
        const b = s.run.blocks || {};
        const ask = b.sources && isObj(b.sources.askEach) ? b.sources.askEach : null;
        if (ask ? (typeof value !== 'string' || !value) : value != null) return notListed('not an ask of this record');
        const stepsOn = STEPS.on(s);
        const ctxOf = (state, v) => Object.freeze({ ids, trial: Boolean(opts.trial), value: v, as: ask && v != null ? ask.as : null, values: state.values,
            fillHeaders: (h) => P.fillHeaders(s, state, h, true) });
        if (stepsOn) {
            s.stepCtx = ctxOf(st, null);
            const sess = await STEPS.session(s, s.stepCtx);
            if (sess && sess.notListed) return notListed(sess.notListed);
            if (sess && sess.values) Object.assign(st.values, sess.values);
        }
        const steps = stepsOf(s.source);
        const split = ask ? Math.max(0, steps.findIndex((x) => x.name === ask.fromStep)) : 0;
        let common = {};
        let stx = st;
        let ph = null;
        try {
            for (let i = 0; i < split; i++) {
                const r = await stepAt(s, ids, st, steps[i], false);
                if (r.notListed) return r;
                if (r.dropped) return notListed(`${steps[i].name} dropped`);
                common = { root: r.root, answerUrl: r.url };
            }
            if (ask) {
                stx = titleState(s, ids);
                Object.assign(stx.values, st.values, { [ask.as]: value });
                if (st.move) stx.move = st.move;
                if (stepsOn) {
                    ph = STEPS.startPhase(s, [value], false);
                    s.stepCtx = ctxOf(stx, value);
                    Object.assign(stx.values, await STEPS.askValues(s, s.stepCtx, value));
                }
            }
            const w2 = b.w2 || null;
            const f = w2 && w2.walk ? await walkHosts(s, ids, stx, steps, w2.walk) : await findSteps(s, ids, stx, steps, ask ? { from: split, ...common } : {});
            if (f.notListed) return notListed(f.why || 'not in its answer');
            if (f.dropped || f.plainEmpty || !Array.isArray(f.links)) return notListed('no usable answer');
            return { item: f.item || null, links: f.links, answerUrl: f.answerUrl || null };
        } catch (e) {
            if (e && e.code === 'TEMPLATE_VALUE') return notListed(`no ${String(e.placeholder || 'value').replace(/^v\./, '')}`);
            throw e;
        } finally { if (ph) ph.phase.end('one ask'); }
    }

    // delegate (wave 3): one runner per resolver, built on first use; a failing child is named.
    let delegated = null;
    function delegateRunner() {
        if (!delegated) delegated = D.runner(current(), { current, sandbox: Boolean(opts.sandbox), trial: Boolean(opts.trial), deps: opts.deps && opts.deps.delegate });
        return delegated;
    }
    const resolve = async (ctx) => D.blameChild(current(), await fromLegacy(resolveTitle)(ctx));
    // find and readHost: the engine 1 finder and host read (find(s, ids), readHost(s, found, refind)).
    // askOnce (P0b B5): one ask of one title, for the inline playlist reload.
    return { resolve, resolveTitle, find: findOne, readHost, setup, askOnce };
}

module.exports = { create, profileOf, PROFILES };
