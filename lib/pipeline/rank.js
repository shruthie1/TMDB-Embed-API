'use strict';
// Ranking of the aggregate response, moved out of apiServer.js unchanged.
// createRank({ providerPrior }) takes the provider prior apiServer builds
// (lib/runtime/providerPrior.js createProviderPrior).

const { latencyEwma } = require('../runtime/metrics');
const { getStore, mediaIdentityOf } = require('../../utils/store');
const filmIdentity = require('../media/filmIdentity');
const rowLength = require('../media/rowLength');
const { QUALITIES: STREAM_QUALITIES } = require('../../utils/streamSchema');
const { provenDead } = require('../media/segmentVerify');
const guessRank = require('../media/guessDemotion');
const mmRanking = require('../mmhub/ranking');
const lift = require('../ordering/lift');

function createRank({ providerPrior }) {
  // Deterministic ordering for the aggregate response. The user's standing
  // requirement is Telugu audio: a stream whose canonical `languages` array
  // (utils/streamSchema.js) contains the preferred language ranks above one
  // that does not, tie-broken by quality (2160p > ... > Auto). This only
  // reorders - it never drops or hides a stream.
  const SORT_PREFERRED_LANGUAGE = String(process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu');
  const QUALITY_RANK = new Map(STREAM_QUALITIES.map((q, i) => [q, i]));
  function qualityRank(q) {
    const r = QUALITY_RANK.get(q);
    return r === undefined ? QUALITY_RANK.size : r;
  }
  function hasPreferredLanguage(stream) {
    return Array.isArray(stream && stream.languages) &&
      stream.languages.some(l => String(l).toLowerCase() === SORT_PREFERRED_LANGUAGE.toLowerCase());
  }
  // The quality to rank and display a stream by.
  //
  // A provider's own `quality` is a CLAIM, and several providers read it off the
  // release filename rather than the media. Measured on Irumudi: VaPlayer claims
  // 1080p while its manifest advertises heights [804, 536, 268] - really ~720p.
  // Sorting on the claim put that stream above a genuine 720p, so "best first"
  // was wrong on the surface the viewer actually picks from.
  //
  // When the capability layer has MEASURED the ladder from the manifest, that
  // measurement wins. Otherwise the claim stands, so nothing regresses for
  // streams we have not probed.
  function effectiveQuality(stream) {
    const caps = stream && stream.capabilities;
    if (caps && caps.qualitySource === 'manifest' && caps.quality) return caps.quality;
    return stream && stream.quality;
  }

  // What a real browser saw, applied INSIDE a language group (ott RANK,
  // resolver/index.js). Language stays the primary key; learning only reorders
  // within it and sinks proven-bad rows. Nothing is ever dropped.
  //
  //   1. play_fails >= 2 sinks (it failed again after a success cleared it);
  //      a "runtime mismatch" failure sinks and unconfirms on the first report
  //   2. browser-confirmed (played_ok_at) before unconfirmed
  //   3. score = 1.5*quality + speed + 1.5*startup, each in [0, 1]
  //        quality = min(height, 2160) / 2160
  //        speed   = clamp((30000 - provider latency EWMA) / 27000, 0, 1)
  //        startup = clamp((30000 - startup_ms) / 27000, 0, 1)
  //      an unknown term scores 0, as in ott.
  //      + serverScore in [-0.5, 0.5] + DEVICE_SCORE_WEIGHT * deviceScore
  //      (lib/mmhub/ranking.js). Device outcomes come from an open endpoint
  //      (one per IP + provider per hour), so they are a low-weight signal:
  //      at most +-0.1, below one quality step (review 2 2026-12-19 N5).
  //
  // `learn` names the title ({ tmdbId, type, season, episode }). Without it,
  // rows have no browser history and only quality + speed apply.
  const DEVICE_SCORE_WEIGHT = 0.2;
  // Provider prior (lib/runtime/providerPrior.js), Telugu rows only. 1.0: a
  // measured good provider (castletv 0.71 on the VM copy, 2026-12-19) outranks
  // an unmeasured one by about three quality steps (1080p -> 720p is 0.25).
  const PRIOR_WEIGHT = 1.0;
  function heightOf(q) {
    const m = String(q || '').match(/(\d{3,4})p/);
    return m ? Number(m[1]) : 0;
  }
  function unit(ms) {
    return ms == null ? 0 : Math.max(0, Math.min(1, (30000 - ms) / 27000));
  }
  function learnedIndex(learn) {
    if (!learn || !learn.tmdbId) return null;
    try {
      const idx = new Map();
      for (const r of getStore().sourceStatsFor(learn)) idx.set(`${r.provider}|${r.media_identity}`, r);
      return idx;
    } catch (e) {
      console.warn(`[learn] source_stats read failed: ${e.message}`);
      return null;
    }
  }
  function learnedFacts(s, idx, ewmaCache) {
    const provider = String((s && s.provider) || '').toLowerCase();
    // Exact file first, then the provider-level row for this title (what a
    // client that does not send mediaIdentity reports against).
    const st = idx ? (idx.get(`${provider}|${mediaIdentityOf(s && s.url)}`) || idx.get(`${provider}|`) || null) : null;
    if (!ewmaCache.has(provider)) ewmaCache.set(provider, latencyEwma(provider));
    // A runtime mismatch is proof on the first report: a truncated or wrong
    // file never changes length, so it sinks and loses any earlier
    // confirmation at once (Krack 784572: 102.5m Castle Telugu vs 154m).
    const runtimeBad = Boolean(st && st.play_fails > 0
      && /^runtime mismatch/i.test(String(st.play_fail_reason || '')));
    const startup = st && st.played_ok_at && !st.play_fails ? st.startup_ms : null;
    return {
      // For lib/media/guessDemotion.js: failures since the last success, and a
      // play with no failure since.
      fails: st ? (st.play_fails || 0) : 0,
      failedAt: st && !runtimeBad ? (st.play_failed_at ?? null) : null,
      runtimeBad,
      playedOk: Boolean(st && st.played_ok_at && !st.play_fails),
      sink: st && (st.play_fails >= 2 || runtimeBad) ? 1 : 0,
      degraded: mmRanking.isDegraded(provider) ? 1 : 0,
      unconfirmed: st && st.played_ok_at && !runtimeBad ? 0 : 1,
      // serverScore: playback outcomes of this MultiMovies server across every
      // title, in [-0.5, 0.5]; 0 for any other provider. deviceScore: device
      // provider outcomes (device_provider_stats), same shape and bound; 0
      // below its minimum sample or when stale (lib/mmhub/ranking.js).
      // priorScore: measured startup and failure rate of this provider's
      // preferred-language plays across titles, in [-1, 1]; 0 below its
      // minimum sample and for any row without the preferred language.
      score: 1.5 * (Math.min(heightOf(effectiveQuality(s)), 2160) / 2160)
        + unit(ewmaCache.get(provider)) + 1.5 * unit(startup) + mmRanking.serverScore(provider)
        + DEVICE_SCORE_WEIGHT * mmRanking.deviceScore(provider)
        + (hasPreferredLanguage(s) ? PRIOR_WEIGHT * providerPrior.score(provider) : 0),
    };
  }

  const lengthLogged = new Map();
  function logLengthSuspects(learn, rows, suspect) {
    if (!learn || !suspect.includes(true)) return;
    const line = rows.filter((_, i) => suspect[i]).map((r) => `${r.provider}:${r.durationSec ? `${r.durationSec}s` : 'report'}`).join(',');
    const k = `${learn.type}:${learn.tmdbId}`;
    if (lengthLogged.get(k) === line) return;
    if (lengthLogged.size >= 2000) lengthLogged.delete(lengthLogged.keys().next().value);
    lengthLogged.set(k, line);
    console.log(`[rank] length-suspect tmdbId=${learn.tmdbId} rows=${line} - another film of the same name, sorted last`);
  }
  // Admin order as a weight on top of today's order (lib/ordering/lift.js). Each
  // row carries `rankFacts`, so web and APK weigh favourites and direct play with
  // the same costs. The server never receives a viewer's favourites.
  function rankFactsOf(e, tier) {
    const wrongFile = e.l.runtimeBad || tier === rowLength.TIER.SHORT || tier === rowLength.TIER.CUT || provenDead(e.s && e.s.byteCheck);
    const bad = lift.badPoints({ permanent: wrongFile, failing: e.l.fails > 0, failedAt: e.l.failedAt });
    const height = heightOf(effectiveQuality(e.s));
    const learned = e.l.score - 1.5 * (Math.min(height, 2160) / 2160) + (e.l.unconfirmed ? 0 : 0.5);
    return { bad: Math.max(bad, e.l.degraded ? 1.5 : 0), learned: Math.round(learned * 100) / 100, step: lift.qualityStep(height) };
  }
  function weightedOrder(entries, group, tierOf) {
    const { cfg } = require('../selfheal/config');
    const weights = lift.weightsOf(Object.fromEntries(Object.keys(lift.DEFAULTS).map((k) => [k, cfg('ordering', k)])));
    const recs = require('../providers/records');
    const admin = lift.adminLifts(recs.all(), weights);
    // Admin favourite (owner 2026-12-26): the server adds the favourite weight,
    // so installed apps that know nothing of favourites get it too.
    const liftOf = (id) => (admin.get(id) || 0) + ((recs.get(id) || {}).favourite === true ? weights.favourite : 0);
    const items = entries.map((e) => ({ group: group(e), facts: rankFactsOf(e, tierOf(e)),
      lift: liftOf(String((e.s && e.s.provider) || '').toLowerCase()) }));
    return lift.order(items, weights).map((i) => ({ ...entries[i], s: { ...entries[i].s, rankFacts: items[i].facts } }));
  }
  function sortStreamsCanonically(streams, learn = null) {
    const idx = learnedIndex(learn);
    const ewmaCache = new Map();
    const info = learn && learn.tmdbId ? filmIdentity.peek(learn.type, learn.tmdbId) : undefined;
    let store = null;
    try { store = getStore(); } catch { store = null; }
    const marked = rowLength.annotate(streams, learn, { store, info,
      reportOf: (s) => (idx ? idx.get(`${String((s && s.provider) || '').toLowerCase()}|${mediaIdentityOf(s && s.url)}`) || null : null) });
    streams = marked.rows;
    logLengthSuspects(learn, streams, marked.suspect);
    const entries = streams.map((s, i) => ({ s, i, l: learnedFacts(s, idx, ewmaCache) }));
    // Measured length inside a language group, films only (lib/media/rowLength.js lengthTiers).
    const tiers = rowLength.lengthTiers(streams, info, learn && learn.type);
    const rt = info && info.runtimeSec > 0 ? info.runtimeSec : 0;
    const knownFull = (e) => rt > 0 && Number(e.s && e.s.durationSec) >= filmIdentity.LENGTH_RATIO * rt;
    // A failed Telugu GUESS goes below a working untagged row, above every
    // other language (lib/media/guessDemotion.js). Groups: Telugu 0,
    // untagged-ok 1, guess-failed 2, the rest 3. No label: as before.
    const ranks = guessRank.guessDemotion(entries.map((e) => e.s), entries.map((e) => e.l), SORT_PREFERRED_LANGUAGE);
    const group = (e) => (marked.suspect[e.i] ? 4 : ranks[e.i] === guessRank.UNTAGGED_OK ? 1 : ranks[e.i] === guessRank.GUESS_FAILED ? 2
      : hasPreferredLanguage(e.s) ? 0 : 3);
    if (ranks.includes(guessRank.GUESS_FAILED) && learn) {
      const names = (k) => entries.filter((e) => ranks[e.i] === k).map((e) => e.s.provider).join(',');
      console.log(`[rank] guess-failed tmdbId=${learn.tmdbId} rows=${names(guessRank.GUESS_FAILED)} below untagged-ok=${names(guessRank.UNTAGGED_OK)}`);
    }
    const sorted = entries
      .sort((a, b) => {
        const pa = group(a);
        const pb = group(b);
        if (pa !== pb) return pa - pb;
        // A known fragment (under 0.6 of the runtime, or 40 min) sinks inside its group.
        const sa = tiers[a.i] === rowLength.TIER.SHORT ? 1 : 0;
        const sb = tiers[b.i] === rowLength.TIER.SHORT ? 1 : 0;
        if (sa !== sb) return sa - sb;
        // Proven dead bytes (lib/media/segmentVerify.js provenDead) sink inside
        // their language group. Never across it, and never out of the list.
        // A timeout or 5xx is slow, not dead: it keeps its place.
        const da = a.s && provenDead(a.s.byteCheck) ? 1 : 0;
        const db = b.s && provenDead(b.s.byteCheck) ? 1 : 0;
        if (da !== db) return da - db;
        if (a.l.sink !== b.l.sink) return a.l.sink - b.l.sink;
        // A MultiMovies server the hub canary marks degraded (lib/mmhub).
        if (a.l.degraded !== b.l.degraded) return a.l.degraded - b.l.degraded;
        if (a.l.unconfirmed !== b.l.unconfirmed) return a.l.unconfirmed - b.l.unconfirmed;
        if (Math.abs(a.l.score - b.l.score) > 1e-9) return b.l.score - a.l.score;
        const qa = qualityRank(effectiveQuality(a.s));
        const qb = qualityRank(effectiveQuality(b.s));
        if (qa !== qb) return qa - qb;
        return a.i - b.i; // stable tie-break: preserve original arrival order
      });
    // A known shorter copy (0.6-0.82 of the runtime) goes below the rows of its
    // group KNOWN to be full length; unknown rows keep their place.
    const base = rowLength.sinkCuts(sorted, group, (e) => tiers[e.i], knownFull);
    return weightedOrder(base, group, (e) => tiers[e.i])
      // langRank tells the web and the APK (their tiers); an old one is removed.
      .map(({ s, i }) => guessRank.withLangRank(s, ranks[i]));
  }

  return { sortStreamsCanonically, hasPreferredLanguage, effectiveQuality, qualityRank, SORT_PREFERRED_LANGUAGE };
}

module.exports = { createRank };
