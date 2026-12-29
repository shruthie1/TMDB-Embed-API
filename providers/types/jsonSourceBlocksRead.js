'use strict';
// json-source capability blocks, part 2: decode, answerOk, pageProof, thumbs, titleSearch,
// relays and master reads, sources and their join, heal.redirectMove.
// jsonSourceBlocks.js gives both parts as one module; part 1 is jsonSourceBlocksStart.js.

const hooks = require('./jsonSourceHooks');
const P = require('./jsonSourceParts');
const relayHosts = require('../../lib/media/relayHosts');
const { scriptValues } = require('../../lib/media/pageScript');
const { lengthVerdict } = require('../../lib/media/masterRow');
const { COOL_MAX_SEC, has, originOf, bodyThrottle, throttleError, ownOrigins, throttleWait } = require('./jsonSourceBlocksStart');

const { isObj, blank, notListed } = P;

// ---- 2.7 script extract, 2.8 decode, 2.9 answerOk ---------------------------------------

function scriptRoot(s, text, extract) {
    try { return scriptValues(text, extract.names, extract.assign === 'any' ? { assign: 'any' } : {}); } catch (e) {
        if (e && e.code === 'SCRIPT_DEPTH') throw P.shapeError(s.label);
        throw e;
    }
}

/** The context a decode block hook gets (data in, data out). */
function hookCtx(s, ids, st, extra = {}) {
    return { source: s.source, title: s.title, ids, values: st.values, now: s.now, label: s.label,
        request: st.ctxRequest, secret: st.secretOf, runPattern: s.runPattern, ...extra };
}

async function decodeRoot(s, ids, st, root) {
    const spec = s.run.blocks.decode;
    // decode.field (wave 2 W2): the hook runs per link in pick, not on the root.
    // decode.body (wave 3): the hook ran on each find answer (jsonSourceSearch.stepAnswer).
    if (!spec || spec.field || (s.run.blocks.searchKeys && s.run.blocks.searchKeys.bodyDecode)) return root;
    const fn = hooks.getBlock('decode', spec.hook);
    if (!fn) throw new Error(`${s.rec.id}: decode hook "${spec.hook}" is not registered`);
    if (!isObj(root) || has(root, spec.into)) throw P.shapeError(s.label);
    const ctx = hookCtx(s, ids, st, {
        // deadline is wall clock, like the budget timer.
        deadline: s.startedAt + (s.budgetMs || 12000), signal: s.signal, maxIterations: spec.maxIterations, secretNames: spec.secrets.slice(),
        secret: (name) => {
            if (!spec.secrets.includes(name)) throw new Error(`${s.label} secret ${name} is not listed in decode.secrets`);
            return st.secretOf(name);
        },
    });
    let out;
    try { out = await Promise.resolve().then(() => fn(root, ctx)); } catch (e) {
        throw Object.assign(new Error(`${s.label} hook decode "${spec.hook}" failed: ${P.clean(s.rec, String(e && e.message), s.d).slice(0, 80)}`), { hookCrash: true });
    }
    if (!isObj(out) || !isObj(out.value)) throw P.shapeError(s.label);
    if (out.partial === true) s.run.partial = true;
    root[spec.into] = out.value;
    return root;
}

/**
 * decode.field (wave 2 W2): the value hook runs once per link on the raw url value.
 * A link whose hook throws is dropped; every present link failing throws (the key heal sees it).
 */
async function decodeLinks(s, ids, st, links, base) {
    const spec = s.run.blocks.decode;
    if (!spec || !spec.field) return links;
    const fn = hooks.getBlock('decode', spec.hook);
    if (!fn) throw new Error(`${s.rec.id}: decode hook "${spec.hook}" is not registered`);
    const ctx = hookCtx(s, ids, st, {
        deadline: s.startedAt + (s.budgetMs || 12000), signal: s.signal, secretNames: spec.secrets.slice(),
        secret: (name) => {
            if (!spec.secrets.includes(name)) throw new Error(`${s.label} secret ${name} is not listed in decode.secrets`);
            return st.secretOf(name);
        },
    });
    let tried = 0; let failed = 0; let last = '';
    const out = [];
    for (const [i, l] of links.entries()) {
        if (P.blank(l.raw)) { out.push(l); continue; }
        tried++;
        try {
            const v = await Promise.resolve().then(() => fn(String(l.raw), ctx));
            const url = typeof v === 'string' ? P.resolveLink(v.trim(), base) : null;
            if (!url) console.log(`${s.tag} link ${i} decoded value is not a URL, dropped`);
            out.push({ ...l, raw: url ? v : null, url });
        } catch (e) {
            failed++;
            last = P.clean(s.rec, String(e && e.message), s.d).slice(0, 80);
            console.log(`${s.tag} link ${i} decode failed: ${last}`);
            out.push({ ...l, raw: null, url: null });
        }
    }
    if (tried && failed === tried) throw Object.assign(new Error(`${s.label} hook decode "${spec.hook}" failed on every link: ${last}`), { hookCrash: true });
    return out;
}

function answerOk(s, root) {
    const p = s.run.blocks.answerOk;
    if (!p) return;
    if (P.at(root, p) !== true) throw P.shapeError(s.label);
}

/** SPEC 7.2: a fields.list path whose first segment is decode.into is read on the root. */
function listRoot(s, root, item, listPath) {
    const d = s.run.blocks.decode;
    return d && typeof listPath === 'string' && listPath.split('.')[0] === d.into ? root : item;
}

// ---- 2.10 pageProof ------------------------------------------------------------------------

function pageProof(s, ids, st, item, answerUrl) {
    const C = P;
    const { str } = P;
    st.pageItem = item;
    const b = s.run.blocks;
    // pageProof.mismatch 'error' (K19, the old server code): a page for another title is an error with the
    // old text (not cached, asked again), never "not listed".
    const miss = (why, text) => {
        if (!b.mismatchError) return notListed(why);
        throw new Error(`${s.label} ${text}`);
    };
    let proof = null;
    if (b.idOnPage) {
        const want = String(ids[(s.source.accepts || {}).id] || ids.tmdb);
        const id = str(C.at(item, b.idOnPage.path));
        if (id == null) {
            if (b.idOnPage.required === true) return miss('page has no id', 'title identity mismatch');
        } else {
            if (id !== want) return miss(`page is for ${id}`, 'title identity mismatch');
            const others = (b.idOnPage.whenPresent || []).map((p) => str(C.at(item, p))).filter((v) => v != null);
            const bad = others.find((v) => v !== want);
            if (bad !== undefined) return miss(`page is for ${bad}`, 'contradictory title identity');
            proof = 'id';
        }
    }
    if (b.episodeOnPage) {
        const e = b.episodeOnPage;
        const season = C.at(item, e.season); const episode = C.at(item, e.episode);
        const counted = (v) => /^\d+$/.test(String(v == null ? '' : v).trim()) && Number(String(v).trim()) > 0;
        if (s.title.type === 'tv') {
            if (!sameNumber(season, s.title.season) || !sameNumber(episode, s.title.episode)) {
                // K19: the site sent us to another real episode (the final address ends in its
                // numbers, no host move): this episode is not listed, as the old server code sentElsewhere.
                // Own key (review 2): pageProof.otherEpisodeInPath, only with mismatch 'error'.
                if (b.otherEpisodeInPath && b.mismatchError && counted(season) && counted(episode) && !st.move && !s.run.moved && sentElsewhere(answerUrl, s.title)) return notListed('page is for another episode');
                return miss('page is for another episode', 'episode identity mismatch');
            }
        } else {
            if (counted(season) || counted(episode)) return miss('page is not a film', 'media type mismatch');
            if (e.kind) {
                const kind = str(C.at(item, e.kind));
                if (kind != null && kind.trim().toLowerCase() !== String(e.filmKind).trim().toLowerCase()) return miss('page is not a film', 'media type mismatch');
            }
        }
    }
    return { proof };
}

/** K19: the final address path ends in two numbers (season, episode) that are not this title's. */
function sentElsewhere(url, title) {
    let path = '';
    try { path = new URL(url).pathname; } catch { return false; }
    const at = /(\d+)\D+(\d+)\/?$/.exec(path);
    return Boolean(at) && (Number(at[1]) !== Number(title.season) || Number(at[2]) !== Number(title.episode));
}

const sameNumber = (a, b) => {
    const x = String(a == null ? '' : a).trim(); const y = String(b == null ? '' : b).trim();
    return /^\d+$/.test(x) && /^\d+$/.test(y) && Number(x) === Number(y);
};

// ---- 2.12 thumbs, pageRuntime -------------------------------------------------------------

function withThumbs(s, link, item) {
    const spec = s.run.blocks.thumbs;
    if (!spec) return link;
    const C = P;
    const vtt = C.httpsLink(C.at(item, spec.vtt));
    if (!vtt) return link;
    const sprite = spec.sprite ? C.httpsLink(C.at(item, spec.sprite)) : null;
    return { ...link, thumbs: { vtt, ...(sprite ? { sprite } : {}) } };
}

function pageRuntimeOf(s, item) {
    const C = P;
    for (const p of s.run.blocks.pageRuntime || []) {
        const v = C.at(item, p);
        if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1440) return v;
    }
    return null;
}

// ---- 2.6 titleSearch + sameTitle -----------------------------------------------------------

/** find.titleSearch: the step once per spelling; the same-title match picks the item. runStep is the flow's step reader. */
async function titleSearchStep(s, ids, st, step, last, runStep) {
    const ts = s.run.blocks.titleSearch;
    // find.titleSearch.match 'closest' (wave 3).
    if (s.run.blocks.searchKeys && s.run.blocks.searchKeys.match) return require('./jsonSourceSearch').titleSearch(s, ids, st, step, last, runStep);
    const C = P;
    const tm = require('../../utils/titleMatch');
    const spellings = isObj(ts.spellings)
        ? tm.searchSpellings(ids.title, ts.spellings.withYear === true ? { year: ids.year } : {})
        : [ids.title];
    const year = ids.year ? Number(ids.year) : null;
    const tmdbTitle = ids.title;
    for (const spelling of spellings) {
        const choose = (root) => {
            const list = C.at(root, ts.list);
            if (list == null || (Array.isArray(list) && !list.length)) return { empty: true };
            if (!Array.isArray(list)) throw C.shapeError(s.label);
            const hits = tm.matchCatalogueRows(list.filter(isObj), tmdbTitle, {
                year, yearSlack: ts.yearSlack,
                getTitle: (r) => { const t = C.at(r, ts.title); return typeof t === 'string' ? t : (t == null ? '' : String(t)); },
                getYear: ts.year ? (r) => tm.catalogueYear(C.at(r, ts.year), s.now) : null,
            });
            if (!hits.length) return notListed(`no same title in ${step.name}`);
            const first = list.find((r) => hits.includes(r));
            console.log(`${s.tag} same title "${String(C.at(first, ts.title)).slice(0, 60)}" by pass ${hits.pass}`);
            return { item: first };
        };
        // {title} is the spelling for this request only (the title state reads ids).
        let r;
        ids.title = spelling;
        try { r = await runStep(s, ids, st, step, { last, choose }); } finally { ids.title = tmdbTitle; }
        if (r.empty) continue;
        return r;
    }
    return notListed('no search results');
}

function relaysOf(s, root) {
    const r = s.run.blocks.relays;
    if (!r) return null;
    if (r.list) return r.list.filter((h) => relayHosts.publicHost(h) === h);
    return relayHosts.relayOrigins(P.at(root, r.from), r.max);
}

// ---- 2.5 relays, master reads ----------------------------------------------------------------

/** Reads one master over its hosts: { r, url } of the host that answered a playlist. Throws the last host's error. */
async function relayRead(s, url, relays, headers, readOpts = {}) {
    const R = relayHosts;
    const st = s.run.state.relay;
    const badMs = s.run.blocks.badHostMs;
    const own = ownOrigins(s);
    // Wave 1 K7: the hosts that answered a literal 429 in this title. A master
    // whose every host is in the set is skipped with no request.
    const host429 = s.run.host429 || (s.run.host429 = new Set());
    const primary = new URL(url).origin;
    const hosts = [primary, ...(relays || []).filter((h) => h !== primary)];
    if (hosts.every((h) => host429.has(h))) throw Object.assign(new Error(`${s.label} master skipped: host 429`), { hostSkip: true });
    let last = null;
    for (const host of R.hostOrder(st, url, relays, s.now)) {
        const at = R.onHost(host, url);
        let res;
        // hosts.relays.perHostHeaders (wave 2 W26): headers is a function of the host read.
        try { res = await s.read(at, { headers: typeof headers === 'function' ? headers(host) : headers, ...readOpts }); } catch (e) {
            // SPEC 10 R7: our own abort, budget end or time limit never marks a host.
            // hosts.timeoutMarksBad (wave 1 gate 2): the step time limit does (the budget end still not).
            // Review 3 G1: the reader marks its own step timer e.stepTimeout (node-fetch names it AbortError).
            if (s.signal && s.signal.aborted) throw e;
            if (!isOwnStop(e) || (s.run.blocks.timeoutMarksBad && e && e.stepTimeout === true)) R.markBad(st, host, badMs, s.now);
            last = e;
            continue;
        }
        if (own.has(host)) { const t = throttleError(s, 'master', res); if (t) throw t; }
        // SPEC 10 R17: another host's answer is a throttle only on a literal 429, or with
        // gate.coolDown.fromBody a quota or rate-limit body (old quotaError: host quota, status 429).
        // gate.throttle 'plainError': no host throttle; the answer fails like any other.
        if (!own.has(host) && !s.run.blocks.plainThrottle && (res.status === 429 || bodyThrottle(s, res))) {
            const retryAfter = throttleWait(s, res);
            R.markBad(st, host, Math.min(retryAfter, COOL_MAX_SEC) * 1000, s.now);
            host429.add(host);
            throw Object.assign(new Error(`${s.label} master HTTP ${res.status}`), { status: 429, retryAfter, host, hostThrottle: true,
                ...(res.status !== 429 ? { upstreamStatus: res.status } : {}) });
        }
        if (res.status !== 200) { last = Object.assign(new Error(`${s.label} master HTTP ${res.status}`), { status: res.status }); R.markBad(st, host, badMs, s.now); continue; }
        if (!R.isPlaylist(res.text)) { last = new Error(`${s.label} master is not a playlist`); R.markBad(st, host, badMs, s.now); continue; }
        const final = res.url || at;
        R.markGood(st, host, final);
        return { r: res, url: final };
    }
    throw last || new Error(`${s.label} master unreachable`);
}

/** 2.14 serverLabel, providerGroup, and 2.12 thumbnails (never fetched). */
function rowFields(s, row, link, headers) {
    row.serverLabel = link && !blank(link.label) ? `${s.label} / ${String(link.label).trim()}` : s.label;
    row.providerGroup = s.rec.group || s.label;
    if (link && link.thumbs) row.thumbnails = { vtt: link.thumbs.vtt, ...(link.thumbs.sprite ? { sprite: link.thumbs.sprite } : {}), headers: { ...headers } };
    return row;
}

/**
 * L7 media.readHeaders: the headers of master, variant and length reads (direct and relay).
 * playbackHeaders, then readHeaders over them (a name compared without case). Rows keep
 * playbackHeaders only. Off: the row headers themselves.
 */
function readHeadersOf(s, st, headers) {
    const rh = s.run.blocks.readHeaders;
    if (!rh) return headers;
    const add = P.fillHeaders(s, st, rh, true);
    const names = new Set(Object.keys(add).map((k) => k.toLowerCase()));
    const out = {};
    for (const [k, v] of Object.entries(headers)) if (!names.has(k.toLowerCase())) out[k] = v;
    return Object.assign(out, add);
}

/** Wanted runtime (step 10): TMDB, else pageRuntime. */
async function wantedRuntime(s, found) {
    const tmdb = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
    if (tmdb) return tmdb;
    return found.pageRuntime || tmdb;
}

/**
 * lengthProof.waitInBudget (K17): `promise`, or the title signal's reason once the budget is spent
 * (the old server code bounded(): the runtime wait never outlives the budget).
 */
async function inBudget(s, promise) {
    if (!s.signal) return promise;
    if (s.signal.aborted) throw s.signal.reason;
    let stop;
    const abort = new Promise((_, reject) => { stop = () => reject(s.signal.reason); s.signal.addEventListener('abort', stop, { once: true }); });
    try { return await Promise.race([promise, abort]); } finally { s.signal.removeEventListener('abort', stop); }
}

/** perSource: one master's length; 'mismatch' drops it, 'shorter' marks it. */
async function lengthOf(s, item, want, headers) {   // headers: the read headers (L7)
    const rc = await require('../../lib/media/masterRow').runtimeCheck(item.text, item.url, want, (u) => s.read(u, { headers, playlist: true }));
    const verdict = rc.verdict === 'mismatch' ? lengthVerdict(s.lengthRule, rc.seconds, want) : rc.verdict;
    if (verdict === 'ok') { s.run.lengthOk = true; if (s.ev) s.ev.lengthOk = true; }
    if (verdict === 'shorter') markShorter(s, item.row, rc.seconds, want);
    if (verdict === 'mismatch') console.log(`${s.tag} wrong film master ${s.title.tmdbId}: ${Math.round(rc.seconds / 60)}m vs TMDB ${want}m; dropped`);
    return verdict;
}

// Spec 6 length rule, two levels: a shorter copy (0.6 to 0.82 of the TMDB
// runtime) is kept and marked with its measured length. The answer's
// sameNameFilm and lengthSuspect (lib/media/rowLength.js) and the players'
// strict rule then decide; the engine never drops it.
function markShorter(s, row, seconds, want) {
    row.durationSec = Math.round(seconds * 10) / 10;
    console.log(`${s.tag} ${s.desc} shorter copy ${Math.round(seconds / 60)}m vs TMDB ${want}m: kept with durationSec`);
}

const isThrottle = (e) => Boolean(e && e.throttleScope === 'provider');
const isOwnStop = (e) => Boolean(e && (e.name === 'TimeoutError' || e.name === 'AbortError'));
const isBudget = (s, e) => Boolean((s.signal && s.signal.aborted) || (e && (e.name === 'TimeoutError' || e.name === 'AbortError')));

// ---- 2.11 sources ---------------------------------------------------------------------------

/** Runs sources (functions giving a rows array or throwing) by mode; joins as SPEC 2.11 "Always". */
// Wave 1 K12 sources.firstErrorStops: an error from the first source (not a
// not-listed answer, not dropped links, not the title's own stop) ends the list:
// no other source is asked and the title fails with that error.
// Review fault 7: a wrong film from the first source stops too (the title answers wrongFilm), and so
// does its own step timeout; only the title's own deadline or abort does not.
// P0b A9: firstErrorStops 'find' stops on the first source's find error only; a failed read of its
// links (master or file read, markRead) lets the next source run. true keeps its meaning.
async function runSources(s, mode, afterMs, runs, { firstErrorStops = false } = {}) {
    const firstStops = firstErrorStops === true || firstErrorStops === 'find';
    const titleStopped = () => Boolean(s.signal && s.signal.aborted);
    const readOnly = (e) => firstErrorStops === 'find' && readErrors.has(e);
    // A dead first segment (verify.firstSegment nextSource) drops that source only: the next source is asked.
    const firstStop = (x) => Boolean((x.e && !x.e.deadSegment && !(isOwnStop(x.e) && titleStopped()) && !readOnly(x.e)) || (x.rows && x.rows.titleMiss));
    const results = await require('../../lib/media/sourcesHedge').runSources(mode, afterMs, runs,
        { isWinner: hasRows,
            isStop: (x, i) => Boolean(x && ((x.e && isThrottle(x.e)) || (firstStops && i === 0 && firstStop(x)))) });
    return join(s, results);
}

// P0b A9: errors thrown while a source read its links (not while it found them).
const readErrors = new WeakSet();
const markRead = (e) => { if (e && typeof e === 'object') readErrors.add(e); return e; };

const hasRows = (x) => Boolean(x && x.rows && !x.rows.notListed && !x.rows.titleMiss && x.rows.length);
// A wrong film may also carry notListed (lengthProof.wrongFilm, review 2 F4); inside the join it is still a wrong film.
const listedNot = (x) => Boolean(x.rows && x.rows.notListed && !x.rows.titleMiss);

function join(s, results) {
    const done = results.filter(Boolean);
    const rows = [];
    for (const x of done) {
        if (!hasRows(x)) continue;
        for (const r of x.rows) if (!rows.some((y) => y.url === r.url)) rows.push(r);
    }
    // A source dropped for dead segments is not a failure of the title (verify.firstSegment nextSource).
    const errors = done.filter((x) => x.e && !x.e.deadSegment).map((x) => x.e);
    if (rows.length) {
        // Partial: a source that failed. A hedge source cancelled after a win is not a failure.
        if (errors.length) {
            s.run.partial = true;
            if (errors.length && errors.every((e) => isBudget(s, e))) s.run.incomplete = true;
        }
        const firstRows = done.find(hasRows).rows;
        rows.proof = firstRows.proof;
        rows.evidence = done.filter(hasRows).flatMap((x) => x.rows.evidence || []);
        return rows;
    }
    // A source whose answer changed shape (hostsFailed shapeChanged) and no rows: the title fails with its error.
    const shape = done.find((x) => x.rows && x.rows.shapeChanged instanceof Error);
    if (shape) throw shape.rows.shapeChanged;
    // Wave 1 K11: a source whose links were all dropped gave no rows and no error.
    // Every source not listed or dropped, one at least dropped: [] with every drop.
    const dropped = (x) => Boolean(x.rows && !x.rows.length && !x.rows.notListed && !x.rows.titleMiss && x.rows.droppedBy);
    if (!errors.length && done.some(dropped) && done.every((x) => dropped(x) || listedNot(x))) {
        return Object.assign([], { droppedBy: done.filter(dropped).flatMap((x) => x.rows.droppedBy) });
    }
    // A source whose answer held no link (a part's plain no rows), the rest not listed: [] (counted, cached empty).
    const plain = (x) => Boolean(x.rows && !x.rows.length && !x.rows.notListed && !x.rows.titleMiss && !x.rows.droppedBy);
    if (!errors.length && done.some(plain) && done.every((x) => plain(x) || listedNot(x))) return [];
    if (!errors.length && done.every(listedNot)) {
        const why = (done.find((x) => x.rows && x.rows.why) || {}).rows;
        return Object.assign([], { notListed: true, ...(why && why.why ? { why: why.why } : {}) });
    }
    if (!errors.length) {
        const miss = done.find((x) => x.rows && x.rows.titleMiss);
        if (miss) return miss.rows;
    }
    const noRows = s.run && s.run.blocks && s.run.blocks.sources ? s.run.blocks.sources.noRowsError : undefined;
    // P0b A11: sources.noRowsError 'countLast': one error that counts the failed sources and gives the last one's
    // text and status (the class a reader of the text gets), in place of the first source's error.
    if (noRows === 'countLast') {
        const last = errors[errors.length - 1];
        throw Object.assign(new Error(`${errors.length} call(s) failed, none returned a stream: ${last && last.message ? last.message : String(last)}`),
            last && last.status ? { status: last.status } : {});
    }
    // P0b A8: sources.noRowsError 'firstSource': only the first source's error (or a provider throttle) fails
    // the title; a later source's error is logged. Then [], not listed only when every other source said so.
    if (noRows === 'firstSource' && !(results[0] && results[0].e && !results[0].e.deadSegment) && !errors.some(isThrottle)) {
        for (const e of errors) console.log(`${s.tag} ${s.desc} a source failed, no source gave a row: ${P.clean(s.rec, String(e && e.message), s.d).slice(0, 120)}`);
        const rest = done.filter((x) => !x.e);
        if (rest.some(dropped) && rest.every((x) => dropped(x) || listedNot(x))) return Object.assign([], { droppedBy: rest.filter(dropped).flatMap((x) => x.rows.droppedBy) });
        const miss = rest.find((x) => x.rows && x.rows.titleMiss);
        if (miss) return miss.rows;
        return [];
    }
    if (!errors.length && done.some((x) => x.e && x.e.deadSegment)) return [];
    throw errors[0];
}

/**
 * The title state for one hedge source (SPEC 10 R9): the same state with a read
 * that joins the source's abort to the title's and asks nothing once it fired.
 */
function forSource(s, cancel) {
    if (!cancel) return s;
    const cancelled = () => Object.assign(new Error(`${s.label} source cancelled`), { name: 'AbortError' });
    return { ...s, signal: s.signal ? AbortSignal.any([s.signal, cancel]) : cancel,
        read: (url, o = {}) => (cancel.aborted ? Promise.reject(cancelled()) : s.read(url, { ...o, cancel })) };
}

// ---- 2.13 heal.redirectMove ------------------------------------------------------------------

function keepMove(s, rows) {
    const run = s.run;
    if (!Array.isArray(rows) || !rows.length || rows.notListed || rows.titleMiss) return;
    const deps = s.d;
    if (run.moved) {
        // SPEC 10 R6: kept or stored only when this title proved itself by id or by a
        // known full length (0.82 or more); else the move served this title only.
        // R6-a: only proof from rows that came through this move counts (per source, not per title).
        const proved = (rows.evidence || []).some((ev) => ev.moved === run.moved.to && (ev.id || ev.lengthOk));
        if (!proved) {
            console.log(`${s.tag} move to ${new URL(run.moved.to).hostname} not kept: no id or full-length proof`);
            return;
        }
        if (run.blocks.healMove) {
            const store = deps.storeBase || ((...a) => require('../../lib/selfheal/redirectMove').store(...a));
            let ok;
            try { ok = store(s.rec.id, 'base', run.moved.to, { redirect: `${run.moved.from} -> ${run.moved.to}`, tmdbId: s.title.tmdbId, previous: run.moved.from }); } catch (e) {
                console.log(`${s.tag} move store failed: ${String(e && e.message).slice(0, 80)}`);
                return;
            }
            // SPEC 10 R5: an admin undo clears the move in memory at once.
            if (ok === false) {
                run.state.moved = null;
                throw new Error(`${s.label} move to ${new URL(run.moved.to).hostname} refused: the value was undone by an admin`);
            }
        }
        run.state.moved = { from: originOf(s.source.base), to: run.moved.to };
        return;
    }
    if (!run.blocks.healMove) return;
    const renew = deps.renewBase || ((...a) => require('../../lib/selfheal/redirectMove').renew(...a));
    try { renew(s.rec.id, 'base', run.base); } catch (e) { console.log(`${s.tag} move renew failed: ${String(e && e.message).slice(0, 80)}`); }
}

module.exports = {
    scriptRoot, decodeRoot, decodeLinks, answerOk, pageProof, listRoot, withThumbs, pageRuntimeOf, titleSearchStep, relaysOf, relayRead, rowFields,
    readHeadersOf, wantedRuntime, inBudget, lengthOf, markShorter, isThrottle, isOwnStop, isBudget, runSources, forSource, keepMove,
    joinSources: join, markRead,
};
