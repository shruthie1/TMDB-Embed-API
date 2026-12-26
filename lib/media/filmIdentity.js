'use strict';
// Is this file the film the viewer asked for? The one server-side place that
// decides it from evidence, and remembers the evidence per file.
//
// Leo (TMDB 949229, Vijay, 163 min) shares its name and year with Netflix's
// animated Leo (TMDB 1075794, 102 min). Measured 2026-12-24: CastleTV's
// title search took the animated one (first of two "Leo" rows), and VidBolt
// (keyed by the TMDB id) listed the animated film's Telugu dub as 949229.
// Both are 6407 s; the right film is 9686.8-9694.7 s. Frames checked by eye.
//
// Rules (docs/api/streams.md):
//   sameNameFilm   TMDB lists another FEATURE (known runtime >= 40 min) whose
//                  normalised title or original title equals ours, released
//                  within YEAR_WINDOW years. Shorts and entries without a
//                  runtime are no namesake: BRO 1090486 (133 min) would
//                  otherwise be "same name" through a 3-minute short (2024),
//                  and the clients turn strict on sameNameFilm.
//   lengthSuspect  the file is known to be under LENGTH_RATIO of our TMDB
//                  runtime AND fits a namesake's runtime (within
//                  namesakeTolerance): a namesake within YEAR_WINDOW, or a
//                  LATER feature namesake (farNamesakes) when another
//                  server-measured file of the same answer fits our own
//                  runtime (fullSeen).
//                  sameNameFilm stays the within-window rule. A short file
//                  that fits no namesake is a possible cut of our film, not
//                  another film: no flag.
//   No length, no TMDB answer (any search or namesake details call failed:
//   unknown, retried after FAIL_TTL_MS), no namesake: no verdict. Nothing is
//   dropped.
//
// Tolerance, from measured files against TMDB runtimes:
//   animated Leo 6407.4 s vs 102 min (6120 s): +287 s, +4.7 %
//   Leo (Vijay)  9686.8-9694.7 s vs 163 min (9780 s): -85..-93 s, -1.0 %
//   (RRR, Naa Wife Missing: see test/filmIdentity.test.js)
// so a file fits a runtime within max(5 min, 8 %): covers credits, PAL
// speed-up (+4.2 %) and TMDB's whole-minute rounding with room to spare.

const LENGTH_RATIO = 0.82; // same rule as the clients (PlayPolicy.runtimeVerdict, canary RUNTIME_MIN_RATIO)
const YEAR_WINDOW = 1;
const TOL_RATIO = 0.08;
const TOL_MIN_SEC = 300;
const MAX_CANDIDATES = 10; // same-name TMDB entries whose details are read
const FEATURE_MIN_SEC = 40 * 60; // AMPAS / BFI feature length
const TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 2000;

let deps = null;
function tmdb() {
    if (deps) return deps;
    // Under node --test with nothing injected, never call TMDB (the route
    // tests stub utils/tmdb with the real getDetails): no verdict, as when
    // TMDB is down. Same rule as utils/store.js storePathFromEnv.
    if (process.env.NODE_TEST_CONTEXT) return null;
    const t = require('../../utils/tmdb');
    return { details: (type, id) => t.getDetails(type, id), search: (q, year) => t.searchMovies(q, { year }) };
}
function _setDeps(d) { deps = d; cache.clear(); }

// Unicode-aware normal form: Latin accents dropped, case folded, punctuation
// to spaces. Non-Latin scripts are kept (an original title in Tamil compares
// with itself), unlike utils/titleMatch normalizeTitle which keeps a-z0-9 only.
function normTitle(value) {
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}
function yearOf(d) { const y = parseInt(String((d && (d.release_date || d.first_air_date)) || '').slice(0, 4), 10); return Number.isFinite(y) ? y : null; }
function runtimeSecOf(d) { const m = Number(d && d.runtime); return m > 0 ? m * 60 : null; }

// One film can have two TMDB entries (a Telugu and a Tamil entry, same
// title and year). Directors come with the details call already made
// (utils/tmdb.js appends credits, keeps director ids). Review 2026-12-24.
const TWIN_RUNTIME_SEC = 120;
function directorsOf(d) {
    const crew = d && d.credits && Array.isArray(d.credits.crew) ? d.credits.crew : null;
    const ids = crew ? [...new Set(crew.filter((c) => c && c.job === 'Director' && c.id != null).map((c) => Number(c.id)))] : [];
    return ids.length ? ids : null;
}
const sharesDirector = (a, b) => Array.isArray(a) && Array.isArray(b) && a.some((x) => b.includes(x));
const apart = (a, b) => a > 0 && b > 0 && Math.abs(a - b) > TWIN_RUNTIME_SEC;
/** Proven the same film listed twice: runtime within 2 min, or a shared director. */
function twinEntry(n, ours) {
    return (n.runtimeSec > 0 && ours.runtimeSec > 0 && !apart(n.runtimeSec, ours.runtimeSec)) || sharesDirector(n.directors, ours.directors);
}
/** Proven another film: runtimes known and apart, directors known on both sides and none shared. */
function distinctFilm(n, ours) {
    return apart(n.runtimeSec, ours.runtimeSec) && Boolean(n.directors && n.directors.length && ours.directors && ours.directors.length)
        && !sharesDirector(n.directors, ours.directors);
}

function namesakeTolerance(runtimeSec) { return Math.max(TOL_MIN_SEC, TOL_RATIO * runtimeSec); }
function fitsRuntime(sec, runtimeSec) { return sec > 0 && runtimeSec > 0 && Math.abs(sec - runtimeSec) <= namesakeTolerance(runtimeSec); }

const cache = new Map(); // `${type}:${id}` -> { at, ttl, value|null, p }
function key(type, id) { return `${type === 'movie' ? 'movie' : 'tv'}:${String(id)}`; }

async function lookup(type, tmdbId, t) {
    const me = await t.details('movie', tmdbId);
    const year = yearOf(me);
    const want = new Set([normTitle(me && me.title), normTitle(me && me.original_title)].filter(Boolean));
    // No title, or no release year: no film can be placed near or later than ours.
    const mine = { runtimeSec: runtimeSecOf(me), directors: directorsOf(me) };
    if (!want.size || !year) return { sameNameFilm: false, ...mine, language: (me && me.original_language) || null, namesakes: [], farNamesakes: [] };
    const queries = [...new Set([me.title, me.original_title].filter(Boolean))];
    // The year searches find the namesakes near our year; the one search
    // without a year finds later ones (Beast 800383, 2022: the
    // Russell Crowe Beast, 2026, 115 min, was served as its Telugu rows).
    const years = [year - 1, year, year + 1, null];
    // A failed search rejects the lookup: unknown, never a cached "no namesake".
    const lists = await Promise.all(queries.flatMap((q) => years.map((y) => t.search(q, y))));
    const near = new Map();
    const far = new Map();
    for (const r of lists.flat()) {
        if (!r || String(r.id) === String(tmdbId)) continue;
        if (!(want.has(normTitle(r.title)) || want.has(normTitle(r.original_title)))) continue;
        const y = yearOf(r);
        if (y != null && Math.abs(y - year) <= YEAR_WINDOW) near.set(String(r.id), r);
        // Of the other years, only LATER films. Checked 2026-12-24 on 26
        // titles (docs/api/streams.md): older namesakes would cover up to 84 %
        // of the short-copy band (Custody 2023: six 1985-2018 films of 90-118
        // min) with no confusion measured; later ones added risk on none but
        // Beast, where the later film is the one served.
        else if (y != null && y > year + YEAR_WINDOW) far.set(String(r.id), r);
    }
    for (const id of near.keys()) far.delete(id);
    // A failed details call rejects the lookup too (unknown, not "runtime unknown").
    const withRuntime = (list) => Promise.all(list.slice(0, MAX_CANDIDATES).map(async (r) => {
        // Search results carry no runtime or credits: the details call gives both.
        const d = await t.details('movie', r.id);
        const rt = runtimeSecOf(d) || runtimeSecOf(r);
        return { id: Number(r.id), title: r.title || r.original_title || '', year: yearOf(r), runtimeSec: rt, language: r.original_language || null, directors: directorsOf(d) };
    }));
    const [all, allFar] = await Promise.all([withRuntime([...near.values()]), withRuntime([...far.values()])]);
    // A twin entry of our own film is no namesake: not for sameNameFilm, the
    // length verdict or the catalogue language.
    const twins = all.filter((n) => twinEntry(n, mine));
    if (twins.length) console.log(`[same-name] tmdbId=${tmdbId} twin entries ignored: ${twins.map((n) => n.id).join(',')}`);
    const namesakes = all.filter((n) => n.runtimeSec >= FEATURE_MIN_SEC && !twins.includes(n));
    const farNamesakes = allFar.filter((n) => n.runtimeSec >= FEATURE_MIN_SEC);
    return { sameNameFilm: namesakes.length > 0, ...mine, language: me.original_language || null, namesakes, farNamesakes };
}

/**
 * Start (or join) the same-name lookup for a title. Resolves to
 * { sameNameFilm, runtimeSec, namesakes[] } or null (unknown: TMDB failed,
 * not a movie, or no TMDB access). Never rejects.
 */
function start(type, tmdbId) {
    if (type !== 'movie' || !tmdbId) return Promise.resolve(null);
    const k = key(type, tmdbId);
    const hit = cache.get(k);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.p;
    const t = tmdb();
    if (!t) return Promise.resolve(null);
    // `prev`: the last good answer stays visible while it is refreshed, so a
    // memo hit after 6 h does not lose its flags to the refresh.
    const entry = { at: Date.now(), ttl: TTL_MS, value: undefined, prev: hit && hit.value ? hit.value : (hit && hit.prev) || undefined, p: null };
    entry.p = lookup(type, tmdbId, t).then((v) => { entry.value = v; return v; }, (e) => {
        entry.value = null;
        entry.ttl = FAIL_TTL_MS;
        console.log(`[same-name] tmdb lookup failed for ${k}: ${(e && e.message) || e} - flag omitted`);
        return null;
    });
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(k, entry);
    return entry.p;
}

/** The settled answer, or undefined while unknown/running. Synchronous. */
function peek(type, tmdbId) {
    const hit = cache.get(key(type, tmdbId));
    if (!hit || Date.now() - hit.at >= hit.ttl) return undefined;
    return hit.value === undefined ? hit.prev : hit.value;
}

/** True while a lookup for the title is running (started, not settled). */
function pending(type, tmdbId) {
    const hit = cache.get(key(type, tmdbId));
    return Boolean(hit && hit.value === undefined && Date.now() - hit.at < hit.ttl);
}

/**
 * What is known now about another film with this name:
 *   'found'    TMDB lists one (sameNameFilm)
 *   'none'     the lookup finished: no such film
 *   'pending'  not known yet (not started, or running)
 *   'failed'   the lookup failed (retried after FAIL_TTL_MS)
 *   null       no question: not a movie, or no TMDB access (node --test
 *              with nothing injected)
 * Only 'none' lets a shorter copy (0.6 to 0.82) play as a shorter version.
 */
function state(type, tmdbId) {
    if (type !== 'movie' || !tmdbId) return null;
    const info = peek(type, tmdbId);
    if (info === null) return 'failed';
    if (info) return info.sameNameFilm ? 'found' : 'none';
    const hit = cache.get(key(type, tmdbId));
    if (!hit && !tmdb()) return null;
    return 'pending';
}

/**
 * Starts (or joins) the lookup and waits for it, at most `ms`. Returns
 * { state, waitedMs }. The caller decides the limit (the request budget);
 * a lookup still running after it stays 'pending', never 'none'. Once one
 * answer has waited the whole limit for a run, later answers do not wait for
 * that run again (a hung TMDB call ends only at its own 15 s timeout per
 * step): they go out 'pending' at once, which every client treats as strict.
 */
async function settle(type, tmdbId, ms) {
    const p = start(type, tmdbId);
    const t0 = Date.now();
    const entry = cache.get(key(type, tmdbId));
    if (state(type, tmdbId) !== 'pending' || !(ms > 0) || (entry && entry.waitedOut)) return { state: state(type, tmdbId), waitedMs: 0 };
    let timer;
    const out = await Promise.race([p.then(() => false), new Promise((r) => { timer = setTimeout(() => r(true), ms); })]);
    clearTimeout(timer);
    if (out && entry) entry.waitedOut = true;
    return { state: state(type, tmdbId), waitedMs: Date.now() - t0 };
}

/**
 * Verdict for one known length against a title's identity info.
 * Returns { suspect: true, namesake } | { cut: true } | null (no verdict).
 */
// `fullSeen`: a server-measured file of the same answer fits OUR runtime.
// Only then may a namesake of another year mark a row: a title whose every
// copy is short (a real shorter cut) is never flagged through an old film.
function lengthVerdict(durationSec, info, { fullSeen = false } = {}) {
    const sec = Number(durationSec);
    if (!(sec > 0) || !info || !(info.runtimeSec > 0)) return null;
    const far = fullSeen ? (info.farNamesakes || []) : [];
    if (!info.sameNameFilm && !far.length) return null;
    if (sec >= LENGTH_RATIO * info.runtimeSec) return null;
    // Only a namesake's KNOWN runtime is evidence (lookup keeps no others).
    const fits = (info.sameNameFilm ? info.namesakes : []).find((n) => n.runtimeSec > 0 && fitsRuntime(sec, n.runtimeSec))
        || far.find((n) => n.runtimeSec > 0 && fitsRuntime(sec, n.runtimeSec));
    return fits ? { suspect: true, namesake: fits.id } : { cut: true };
}

// "runtime mismatch (106m vs 163m)": a client's measured length, in seconds.
// Weak evidence: the report endpoint is public, and a client may report rows
// it skipped by length. rowLength.annotate lets it flag a row only when a
// server-measured file of the same answer fits the same namesake.
function reportedSeconds(reason) {
    const m = /runtime mismatch\D*?(\d+(?:\.\d+)?)\s*m\b/i.exec(String(reason || ''));
    return m ? Number(m[1]) * 60 : null;
}

/**
 * A client's "runtime mismatch (Nm vs Mm)" report that is no proof against the
 * file: a film copy in the shorter band (0.6 to 0.82 of the runtime the client
 * used, 40 min or more) refused while no namesake is known ('none', 'pending',
 * 'failed'). Clients refuse such a copy only while the lookup is unsettled
 * (sameNameFilm true on 'pending' and 'failed'); apps 1.2.107/1.2.108 send the
 * same text. Stored, it would sink the row for every viewer
 * (lib/pipeline/rank.js runtimeBad). On 'found' it stays proof (the namesake);
 * below 0.6, and for episodes, it is a wrong or broken file in any state.
 */
const SHORTER_MIN_RATIO = 0.6; // web runtimeCheck SHORTER_MIN_RATIO, APK PlayPolicy
const SHORTER_FLOOR_MIN = 40;
function unsettledRefusal(r) {
    if (!r || r.ok !== false || r.type !== 'movie') return false;
    const m = /^runtime mismatch\s*\((\d+(?:\.\d+)?)m vs (\d+(?:\.\d+)?)m\)/i.exec(String(r.reason || ''));
    if (!m) return false;
    const got = Number(m[1]);
    const want = Number(m[2]);
    if (!(got > 0 && want > 0)) return false;
    const shorter = got < LENGTH_RATIO * want && got >= SHORTER_MIN_RATIO * want && got >= Math.min(SHORTER_FLOOR_MIN, SHORTER_MIN_RATIO * want);
    // null: no lookup at all (no TMDB access, node --test): the report stands as before.
    const st = state('movie', r.tmdbId);
    return shorter && st !== null && st !== 'found';
}

// --- choosing among same-named catalogue rows (title-searching providers) ---
//
// candidate: { durationSec?, countries?: string[], language?: string }
// want: TMDB details of our film (runtime, production_countries, origin_country,
// original_language). Score: our runtime fits +3, a namesake's runtime fits
// and ours does not -3, a shared country +1 / disjoint -1, the original
// language +1, a same-title namesake's language (not ours) -3 (namesakeLanguage).
// Returns { best, scores, tie } - tie: the top score is shared
// (the caller logs it and keeps its own order).
function scoreCandidate(c, want, info, canonicalLanguage) {
    let s = 0;
    const why = [];
    const ours = runtimeSecOf(want);
    if (c.durationSec > 0 && ours) {
        if (fitsRuntime(c.durationSec, ours)) { s += 3; why.push('runtime'); }
        else if (info && info.namesakes.some((n) => fitsRuntime(c.durationSec, n.runtimeSec))) { s -= 3; why.push('namesake-runtime'); }
        else if (c.durationSec < LENGTH_RATIO * ours) { s -= 1; why.push('short'); }
    }
    const names = new Set((want && want.production_countries || []).map((p) => String(p.name || '').toLowerCase()).filter(Boolean));
    const cc = (c.countries || []).map((x) => String(x).toLowerCase()).filter(Boolean);
    if (names.size && cc.length) {
        if (cc.some((x) => names.has(x))) { s += 1; why.push('country'); } else { s -= 1; why.push('other-country'); }
    }
    const lang = want && want.original_language && canonicalLanguage ? canonicalLanguage(want.original_language) : null;
    if (lang && c.language && String(c.language).toLowerCase() === String(lang).toLowerCase()) { s += 1; why.push('language'); }
    else if (namesakeLanguage(c.language, lang, info, canonicalLanguage)) { s -= 3; why.push('namesake-language'); }
    return { score: s, why };
}
// Catalogue language evidence (Kalki 610096, Telugu 2019: Castle's only
// "Kalki" of 2019 says firstLanguage Malayalam; it is the Malayalam Kalki
// 619593, frames checked 2026-12-24). A catalogue entry whose original
// language differs from ours AND equals the original language of a
// same-title feature namesake within YEAR_WINDOW is that namesake. Measured
// on 26 titles: Castle's firstLanguage differed from TMDB's for 2 of 23
// right entries (Major: Hindi, Kushi: Tamil), neither a namesake's language.
// Kalki: 142 vs 152 min, directors Prasanth Varma vs Praveen Prabharam.
function namesakeLanguage(catalogueLanguage, ours, info, canonicalLanguage) {
    if (!catalogueLanguage || !ours || !info || !info.sameNameFilm || !canonicalLanguage) return false;
    const c = canonicalLanguage(catalogueLanguage);
    if (!c || String(c).toLowerCase() === String(ours).toLowerCase()) return false;
    // Only a namesake proven another film (distinctFilm): missing runtime or credits is no evidence.
    return (info.namesakes || []).some((n) => n.language && distinctFilm(n, info)
        && String(canonicalLanguage(n.language) || '').toLowerCase() === String(c).toLowerCase());
}

function pickCandidate(cands, want, info = null, canonicalLanguage = null) {
    const scored = cands.map((c, i) => ({ i, ...scoreCandidate(c, want, info, canonicalLanguage) }));
    const top = Math.max(...scored.map((x) => x.score));
    const best = scored.filter((x) => x.score === top);
    return { best: best[0].i, scores: scored, tie: best.length > 1 };
}

module.exports = {
    start, peek, pending, state, settle, unsettledRefusal, lengthVerdict, reportedSeconds, pickCandidate, scoreCandidate, namesakeLanguage,
    fitsRuntime, namesakeTolerance, normTitle, directorsOf, twinEntry, distinctFilm, TWIN_RUNTIME_SEC,
    LENGTH_RATIO, YEAR_WINDOW, TOL_RATIO, TOL_MIN_SEC, FEATURE_MIN_SEC, _setDeps, _deps: () => deps,
};
