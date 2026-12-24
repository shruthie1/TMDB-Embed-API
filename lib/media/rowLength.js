'use strict';
// Row length and the same-name verdict, applied by apiServer
// sortStreamsCanonically on every answer (fresh, memo hit, late merge).
//
// A row's length, strongest first, all already held by the server (no
// request is made here):
//   1. row.durationSec   set by the provider or the byte check (mp4 mvhd,
//                        MPD, finished HLS playlist, Castle catalogue)
//   2. noted             a playlist the warm-up fetched (proxy warmPlaylists)
//   3. stored            media_length (lib/media/lengthStore.js), per file,
//                        30 days; ignored once a client played the file
//                        fine after it was measured (upstream replaced it:
//                        the clients confirm a play only past their own
//                        runtime check)
// 1-3 are server measurements: they become `durationSec` on the row.
//   4. a client's "runtime mismatch (Nm vs Mm)" report on this file
//      (source_stats). Weak: the endpoint is public, and a client may report
//      rows it skipped by length (Leo 949229, 2026-12-24: one phone reported
//      ten rows "107m" in one second). Never copied to durationSec. It may
//      flag a row only when it fits a namesake that a server-measured file of
//      the same answer also fits (that namesake's copies are in circulation
//      for this title).
//
// lengthSuspect: lib/media/filmIdentity.js lengthVerdict. A namesake of
// another year counts only when a file of the answer fits our runtime.

const filmIdentity = require('./filmIdentity');
const { mediaIdentityOf } = require('../../utils/store');
const { canonicalLanguage } = require('../../utils/streamSchema');

const NOTED_MAX = 5000;
const noted = new Map(); // media identity -> seconds (a warmed playlist)
const written = new Map(); // `${provider}|${identity}` -> seconds, already stored
const WRITTEN_MAX = 20000;

function capSet(map, k, v, max) {
    if (map.has(k)) map.delete(k);
    else if (map.size >= max) map.delete(map.keys().next().value);
    map.set(k, v);
}
function round1(x) { return Math.round(Number(x) * 10) / 10; }

/** A playlist the server read anyway (warm-up) states this length. */
function note(url, seconds) {
    const id = mediaIdentityOf(url);
    if (id && seconds > 0) capSet(noted, id, round1(seconds), NOTED_MAX);
}

// A catalogue's stated original language per file (Castle firstLanguage),
// kept by media identity like `noted` so a memo hit or late merge still has it.
const catalogueLang = new Map();
const SAME_FILE_SEC = 1.5; // two providers' copies of one file (Kalki: 8342.2 s on Castle, vidrock, VidBolt)
function noteCatalogueLanguage(url, language) {
    const id = mediaIdentityOf(url);
    if (id && language) capSet(catalogueLang, id, String(language), NOTED_MAX);
}
function catalogueLanguageOf(s) {
    const id = mediaIdentityOf(s && s.url);
    return id ? catalogueLang.get(id) || null : null;
}
const sameLang = (a, b) => Boolean(a && b) && String(canonicalLanguage(a) || '').toLowerCase() === String(canonicalLanguage(b) || '').toLowerCase();
/** Catalogue says this file is a same-title namesake (filmIdentity.namesakeLanguage). */
function languageSuspect(s, info) {
    if (!info || !info.language) return false;
    return filmIdentity.namesakeLanguage(catalogueLanguageOf(s), canonicalLanguage(info.language), info, canonicalLanguage);
}

function providerOf(s) { return String((s && s.provider) || '').toLowerCase(); }

/** { sec, source } from the server's own evidence, or null. `report`: the file's source_stats row. */
// The source of an answered row's durationSec. A symbol key: `{ ...row }`
// copies it (memo re-sort, late rows, byte check), JSON never sends it.
// A 'stored:' source is an echo of the store, not a new measurement: it is
// read from the store again (played-fine rule) and never written back.
const LENGTH_SOURCE = Symbol('lengthSource');
function serverLength(s, store, report = null) {
    const echoed = s && s[LENGTH_SOURCE];
    const stored = typeof echoed === 'string' && echoed.startsWith('stored:');
    if (s && !stored && Number(s.durationSec) > 0) return { sec: Number(s.durationSec), source: echoed || s.durationSource || 'row' };
    const id = mediaIdentityOf(s && s.url);
    if (!id) return null;
    if (noted.has(id)) return { sec: noted.get(id), source: 'hls-warm' };
    if (store && store.lengthHistory) {
        try {
            const r = store.lengthGet(providerOf(s), id);
            const replaced = r && report && report.played_ok_at > r.measured_at && !(report.play_fails > 0);
            if (r && r.duration_sec > 0 && !replaced) return { sec: r.duration_sec, source: `stored:${r.source || '?'}` };
        } catch (e) { console.warn(`[length] read failed: ${e.message}`); }
    }
    return null;
}

function remember(s, len, learn, verdict, store) {
    if (!store || !store.lengthHistory || !len || String(len.source).startsWith('stored:')) return;
    const id = mediaIdentityOf(s.url);
    if (!id) return;
    const k = `${providerOf(s)}|${id}|${verdict}`;
    if (written.get(k) === len.sec) return;
    try {
        store.lengthPut({ provider: providerOf(s), media_identity: id, duration_sec: len.sec, source: String(len.source),
            tmdb_id: Number(learn && learn.tmdbId) || null, type: (learn && learn.type) || null, verdict });
        capSet(written, k, len.sec, WRITTEN_MAX);
    } catch (e) { console.warn(`[length] write failed: ${e.message}`); }
}

/**
 * Rows with `durationSec` filled from server evidence and `lengthSuspect`
 * set or cleared. `reportOf(s)` -> the file's source_stats row or null.
 * Returns { rows, suspect: boolean[] }. Never drops or reorders.
 */
function annotate(streams, learn, { store = null, info, reportOf = () => null } = {}) {
    const suspect = [];
    const isRow = (s) => s && typeof s === 'object';
    const lens = streams.map((s) => (isRow(s) ? serverLength(s, store, reportOf(s)) : null));
    // A file of this answer is known to be our full film: then a namesake of
    // another year may mark a short row (filmIdentity.lengthVerdict).
    const fullSeen = Boolean(info && info.runtimeSec > 0 && lens.some((len) => len && filmIdentity.fitsRuntime(len.sec, info.runtimeSec)));
    const verdicts = lens.map((len) => (len ? filmIdentity.lengthVerdict(len.sec, info, { fullSeen }) : null));
    // Catalogue language: the file is the namesake. Its measured length then
    // marks the same file served by other providers (within SAME_FILE_SEC),
    // unless a file of that length is catalogued in OUR language. A file
    // without a measured length carries nothing over (no guess).
    const byLang = streams.map((s) => isRow(s) && languageSuspect(s, info));
    const ours = lens.filter((len, i) => len && info && sameLang(catalogueLanguageOf(streams[i]), info.language)).map((len) => len.sec);
    const wrongLens = lens.filter((len, i) => len && byLang[i]).map((len) => len.sec)
        .filter((sec) => !ours.some((o) => Math.abs(o - sec) <= SAME_FILE_SEC));
    const sameFile = lens.map((len) => Boolean(len) && wrongLens.some((w) => Math.abs(w - len.sec) <= SAME_FILE_SEC));
    byLang.forEach((b, i) => {
        if (b || sameFile[i]) verdicts[i] = { suspect: true, namesake: 'catalogue-language' };
    });
    // Namesakes a server-measured file of this answer fits.
    const fitIds = (sec) => (info && info.namesakes ? info.namesakes.filter((n) => filmIdentity.fitsRuntime(sec, n.runtimeSec)).map((n) => n.id) : []);
    const seen = new Set(lens.flatMap((len, i) => (len && verdicts[i] && verdicts[i].suspect ? fitIds(len.sec) : [])));
    const rows = streams.map((s, i) => {
        suspect[i] = false;
        if (!isRow(s)) return s;
        const len = lens[i];
        let v = verdicts[i];
        if (!len && info && info.sameNameFilm && seen.size) {
            const st = reportOf(s);
            const reported = st ? filmIdentity.reportedSeconds(st.play_fail_reason) : null;
            // Weak evidence: backed only by a server measurement of the same namesake.
            const weak = reported ? filmIdentity.lengthVerdict(reported, info) : null;
            if (weak && weak.suspect && fitIds(reported).some((id) => seen.has(id))) v = weak;
        }
        if (len) remember(s, len, learn, v && v.suspect ? 'suspect' : v && v.cut ? 'cut' : '', store);
        const out = { ...s };
        delete out.durationSource;
        delete out[LENGTH_SOURCE];
        if (len) { out.durationSec = round1(len.sec); out[LENGTH_SOURCE] = String(len.source); } else delete out.durationSec;
        if (v && v.suspect) { out.lengthSuspect = true; suspect[i] = true; } else delete out.lengthSuspect;
        return out;
    });
    return { rows, suspect };
}

/** True when this row is known now to be another film (route-level gates). */
function knownSuspect(s, info, store = null) {
    if (!info || !s) return false;
    if (s.lengthSuspect === true) return true;
    if (!info.sameNameFilm) return false;
    if (languageSuspect(s, info)) return true;
    const len = serverLength(s, store);
    const v = len ? filmIdentity.lengthVerdict(len.sec, info) : null;
    return Boolean(v && v.suspect);
}

// Length order inside one language group (films only; apiServer
// sortStreamsCanonically). Krack 784572: Castle's Telugu file is 6150 s of
// 154 min and led the list; Maharaja 1118224: a 600.7 s fragment was #1.
//   SHORT  known under SHORT_RATIO of our runtime, or under 40 min (under
//          0.6 x runtime for a film shorter than that): below every other
//          row of its group.
//   CUT    known at SHORT_RATIO..LENGTH_RATIO: below the rows of its group
//          KNOWN to be at least LENGTH_RATIO (a post-pass, not a sort key, so
//          unknown rows keep their place).
// Ratios apply only when some row of the answer is known full length: a
// title whose every copy is short (1793054) keeps its order. Unknown length:
// FULL tier, no move. Returns one tier per row.
const SHORT_RATIO = 0.6;
const TIER = { FULL: 0, CUT: 1, SHORT: 2 };
function lengthTiers(rows, info, type) {
    const tiers = rows.map(() => TIER.FULL);
    if (type !== 'movie') return tiers;
    const sec = rows.map((s) => Number(s && s.durationSec) || 0);
    const rt = info && info.runtimeSec > 0 ? info.runtimeSec : 0;
    const anyFull = rt > 0 && sec.some((x) => x >= filmIdentity.LENGTH_RATIO * rt);
    // A film under 40 min: its full copy is not short (floor 0.6 x runtime).
    const floor = rt > 0 ? Math.min(filmIdentity.FEATURE_MIN_SEC, SHORT_RATIO * rt) : filmIdentity.FEATURE_MIN_SEC;
    return sec.map((x) => {
        if (!(x > 0)) return TIER.FULL;
        if (x < floor) return TIER.SHORT;
        if (!anyFull) return TIER.FULL;
        if (x < SHORT_RATIO * rt) return TIER.SHORT;
        if (x < filmIdentity.LENGTH_RATIO * rt) return TIER.CUT;
        return TIER.FULL;
    });
}

// Post-pass for CUT: within each group, a CUT row with a KNOWN full-length row
// of its group below it moves to just after the last such row. Order among
// the moved rows, and every other row, is kept.
function sinkCuts(sorted, groupOf, tierOf, knownFull) {
    const out = [];
    let i = 0;
    while (i < sorted.length) {
        let j = i;
        while (j < sorted.length && groupOf(sorted[j]) === groupOf(sorted[i])) j++;
        const g = sorted.slice(i, j);
        let lastFull = -1;
        g.forEach((e, k) => { if (knownFull(e)) lastFull = k; });
        const moved = g.filter((e, k) => tierOf(e) === TIER.CUT && k < lastFull);
        if (!moved.length) { out.push(...g); i = j; continue; }
        const rest = g.filter((e) => !moved.includes(e));
        const at = rest.indexOf(g[lastFull]) + 1;
        out.push(...rest.slice(0, at), ...moved, ...rest.slice(at));
        i = j;
    }
    return out;
}

function _reset() { noted.clear(); written.clear(); catalogueLang.clear(); }

module.exports = { annotate, knownSuspect, note, noteCatalogueLanguage, catalogueLanguageOf, languageSuspect, SAME_FILE_SEC, serverLength, lengthTiers, sinkCuts, TIER, SHORT_RATIO, _reset };
