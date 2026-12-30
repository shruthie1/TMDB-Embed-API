'use strict';
// The streams engine: provider runs, row caches, the answer memo, ranking and
// the two /api/streams routes (lib/pipeline/streamsRoutes.js), moved out of
// apiServer.js unchanged (review F5, 2026-12-29). apiServer.js and the web's
// own host (lib/web/ownHost.js) both require this one module: one engine,
// nothing copied.
//
// Loading it has no side effect on the process: no process.exit override, no
// console patch, no Express app, no timer. It registers in-process listeners
// only (record, heal and file-tag changes drop the cached rows they make
// stale). The prune timer starts when a host calls startPrune(). Admin
// changes reach the records from the host: apiServer syncs the provider store,
// the web host reads the served config (lib/web/hostConfig.js).

const { config } = require('../../utils/config');
const { metrics, recordProviderOutcome, recordProviderThrottle, throttled, throttledUntil, breakerOpen, budgetFor } = require('../runtime/metrics');
const { throttleSeconds, isTitleMiss } = require('../mmhub/upstreamFailure');
const { getStore } = require('../../utils/store');
const filmIdentity = require('../media/filmIdentity');
const rowLength = require('../media/rowLength');
const { listProviders, getProvider, PROVIDER_DEADLINE_MS } = require('../../providers/registry');
const { normaliseStream, normaliseStreams } = require('../../utils/streamSchema');
const { resolveMany } = require('../media/capabilities');
const streamHeaders = require('../media/streamHeaders');
const { verifyTopStreams, prewarmTopStreams, verifiable: verifiableRow } = require('../media/segmentVerify');
const deadHosts = require('../media/deadHosts');
const { processStreamsForProxy, warmPlaylists } = require('../../proxy/proxyServer');
const { routeStreams, routeFor, surfaceAllows, surfaceOf, surfaceOnDevice } = require('../routing/providerRoutes');
const canaryMod = require('../selfheal/canary');
const mmHub = require('../mmhub/hub');
const mmRanking = require('../mmhub/ranking');
const lastKnownGood = require('../mmhub/lastKnownGood');
const { resolveImdbId } = require('../../utils/tmdb');
const { applyFilters } = require('../../utils/streamFilters');
const { publicBase } = require('../runtime/publicBase');
const { buildCastleDemuxEntry } = require('../media/republish');
const hybridStream = require('../../utils/hybridStream');
const { putJob: putHybridJob } = require('../media/hybridRoutes');
// Seek-bar thumbnails (docs/api/thumbnails.md): routeStreamsForBrowser
// remembers the urls a row names; apiServer.js serves them (seekThumbs.register).
const seekThumbs = require('../media/seekThumbs').createSeekThumbs();

// Aggregate streams across all enabled providers.
//
// Deadline model (one of each):
// - Per provider: PROVIDER_DEADLINE_MS in providers/registry.js (20s). An
//   overrun yields [] marked `timedOut`, recorded as a 'timeout' outcome.
//   This replaces a second 45s race here that could never fire before the
//   registry's 20s one.
// - Per request: a Telugu row in hand answers after FIRST_ANSWER_GRACE_MS
//   (floor EARLY_ANSWER_FLOOR_MS). Without one, the response waits for the
//   data-picked wait set (teluguWait below), then for a Telugu row or for
//   every provider that can still bring one, up to REQUEST_BUDGET_MS. Only
//   providers the data shows never return Telugu get SECONDARY_GRACE_MS.
//   656908 (2026-12-19): the old 1.5 s cut after castletv+netmirror sent
//   Russian and Hindi at +2.5 s; MultiMovies Telugu came at +3.35 s.
//   A provider still running keeps going in the background and fills
//   providerHitCache, so the next request for the title gets it at once.
// Off by default: with PRIMARY_PROVIDERS unset every provider counts as
// primary and the response waits for all of them (each still capped by the
// 20s deadline). Set PRIMARY_PROVIDERS=castletv,netmirror to turn the early
// answer on.
const PRIMARY_LIST = (process.env.PRIMARY_PROVIDERS || '')
  .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const isPrimary = (name) => PRIMARY_LIST.length === 0 || PRIMARY_LIST.includes(name);
const SECONDARY_GRACE_MS = Number(process.env.SECONDARY_GRACE_MS) || 1500;
// The wait set is picked from measured data (lib/runtime/teluguWait.js):
// providers that delivered Telugu fast in the last 7 days, plus any provider
// that gave this title Telugu before. PRIMARY_PROVIDERS is the cold-start
// seed. TELUGU_WAIT=static keeps the PRIMARY_PROVIDERS list as the wait set.
const TELUGU_WAIT_ON = String(process.env.TELUGU_WAIT || '').toLowerCase() !== 'static';
const teluguWait = require('../../lib/runtime/teluguWait').createTeluguWait({
  readRows: (from, to) => require('../../lib/metrics/history').history().minuteRows(from, to),
  lkgFor: (title) => getStore().lkgFor(title),
  seed: PRIMARY_LIST,
});
const { answerGraceMs } = require('../../lib/runtime/teluguWait');
// Measured playback per provider for preferred-language rows (source_stats,
// 7 days, 5+ reports): ranks fast, reliable Telugu rows first and lets their
// Telugu row skip EARLY_ANSWER_FLOOR_MS (lib/runtime/providerPrior.js).
const providerPrior = require('../../lib/runtime/providerPrior').createProviderPrior({
  readRows: (since) => getStore().playbackSince(since),
  language: process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu',
});
// Once a preferred-language stream exists, how long the rest get before the
// answer goes out without them. Short: they keep running in the background.
const FIRST_ANSWER_GRACE_MS = Number(process.env.FIRST_ANSWER_GRACE_MS) || 400;
// An early answer never goes out before this long after the request started.
// The grace used to start after the castle gate, so a provider with a short
// settle cap (multimovies, 2 s) missed the first answer by tens of ms on every
// request (RRR 579974, 2026-11-21).
const EARLY_ANSWER_FLOOR_MS = Number(process.env.EARLY_ANSWER_FLOOR_MS) || 2500;
// Whole-request budget, from request start. Providers still running at the
// budget go out as late (partial, no-store); ?full=1 waits for them. Without
// it the castle gate, NetMirror and the breaker retry ran in series, each up
// to the 20 s registry deadline, past the APK's 22 s call timeout.
const REQUEST_BUDGET_MS = Number(process.env.REQUEST_BUDGET_MS) || 12000;
// How long NetMirror waits for the castle gate before it starts anyway.
const CASTLE_GATE_MAX_MS = Number(process.env.CASTLE_GATE_MAX_MS) || 3000;

// Per-provider result caches, keyed provider|title. Separate from the breaker:
// the breaker is about a provider's health, these are about one title.
// - hits: a provider's raw streams for 10 min (signed URLs outlive that).
// - empties: a provider that had nothing for a title is not asked again for
//   PROVIDER_EMPTY_TTL_MS. Kept short because an empty can be a transient
//   upstream failure (NetMirror reports resets as empty). ?refresh=1 skips both.
const { createTtlCache } = require('../../lib/runtime/ttlCache');
// Config/verified-heal changes must invalidate CDN rows too, not just URLs
// containing the old API host. This also covers expiry and offline restores.
function providerRevision(name = null) {
  const all = require('../../utils/upstreamBase').allFields();
  const config = require('../../lib/selfheal/config').shared.snapshot();
  // Include server-only heals too; exclude verification timestamps so a
  // successful request renewing a heal does not invalidate itself.
  const heals = Object.fromEntries(Object.entries(all).filter(([key]) => !name || key === name).map(([key, entry]) => [key, {
    base: entry.base && { base: entry.base.base, player: entry.base.player, seed: entry.base.seed },
    fields: Object.fromEntries(Object.entries(entry.fields || {}).map(([field, h]) => [field, h.value])),
  }]));
  // The provider's content epoch (lib/providers/contentVersion.js): an admin
  // change of what finds the stream, or a turn off or on, retires its cached
  // rows; a label, group, order or favourite edit does not.
  const cv = require('../../lib/providers/contentVersion');
  const content = name ? cv.epochOf(name) : cv.epochs();
  return require('crypto').createHash('sha256').update(JSON.stringify([name ? config[name] || {} : config, heals, content])).digest('hex');
}
const PROVIDER_HIT_TTL_MS = Number(process.env.PROVIDER_HIT_TTL_MS) || 30 * 60 * 1000;
const providerHitCache = createTtlCache({ ttlMs: PROVIDER_HIT_TTL_MS, maxEntries: 2000, version: (key) => providerRevision(key.split('|')[0]) });
// Signed URLs carry their own expiry (e=, expire=, internal_token). A cache
// entry lives at most until its first row's URL dies, and a read that finds an
// expired row drops the whole entry so the provider is asked again: serving
// the surviving rows alone could hide the expired one (often the Telugu row).
const urlExpiry = require('../../lib/urlExpiry');
// A partial answer (part of the provider's upstream failed: a VidBolt server
// cut or paused, a master dropped) is cached for 5 min, the APK's TTL for an
// incomplete row: long enough that the next request does not rerun the
// provider from scratch (MultiMovies ~9.5 s, re-asking every VidBolt server),
// short enough that a missing row comes back soon. The entry carries
// `partialError`, so a hit is still reported and kept out of the memo.
const PROVIDER_PARTIAL_TTL_MS = 5 * 60 * 1000;
function providerHitSet(ck, rows, maxTtl = PROVIDER_HIT_TTL_MS) {
  const ttl = urlExpiry.cappedTtlMs(maxTtl, rows);
  if (ttl <= 0) return;
  // A partial entry says when it ends: until then a rebuild of the title
  // serves these same rows, so an answer built on them may be memoised that
  // long (memoUntilFor).
  if (rows && rows.partialError) rows.partialUntil = Date.now() + ttl;
  providerHitCache.set(ck, rows, ttl);
}
function providerHitGet(ck) {
  const rows = providerHitCache.get(ck);
  if (rows && urlExpiry.anyStreamExpired(rows)) {
    providerHitCache.delete(ck);
    console.log(`[api] url-expired cache=provider key=${ck} - re-resolving`);
    return undefined;
  }
  return rows;
}
const providerEmptyCache = createTtlCache({ version: (key) => providerRevision(key.split('|')[0]),
  ttlMs: Number(process.env.PROVIDER_EMPTY_TTL_MS) || 3 * 60 * 1000, maxEntries: 5000 });

// One upstream call per provider+title at a time. Without this, a second
// request for a title that arrived while the first was still fetching (the
// title-page warm-up then Play, a reload, the web's own NetMirror call after
// playback starts, or the follow-up for a partial answer) started the same
// provider again: two NetMirror probes in seconds, and NetMirror throttles per
// IP. Joiners get the same outcome; only the caller that started the fetch
// records it in the breaker and the caches.
// Fast start (2026-11-24): the playlists a player reads first for the top
// Telugu rows served through /m3u8-proxy are fetched into the proxy's
// playlist cache while the answer travels, so the open reads them from VM
// memory (proxy/proxyServer.js warmPlaylists). Background only, two rows max.
const WARM_ROWS = 2;
function warmTeluguPlaylists(streams, tmdbId) {
  if (process.env.NODE_TEST_CONTEXT) return;
  const rows = (streams || []).filter((s) => s && typeof s.url === 'string' && s.url.includes('/m3u8-proxy?')
    && lastKnownGood.isTelugu(s)).slice(0, WARM_ROWS);
  for (const s of rows) {
    const t0 = Date.now();
    warmPlaylists(s.url).then((n) => { if (n) console.log(`[warm] ${s.provider} ${tmdbId} playlists=${n} in ${Date.now() - t0}ms`); },
      () => {});
  }
}

const providerInflight = new Map();
/** A not-listed rows array as one short line: its why, then what the answer was (rows.seen), or null. */
function notListedText(rows) {
  if (!rows || rows.notListed !== true) return null;
  const parts = [rows.why, rows.seen].filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
  return parts.length ? parts.join('; ').slice(0, 160) : 'not listed';
}

function fetchProviderShared(prov, ck, ctx, { titleIsResolvable, titleKey }) {
  const name = prov.name;
  const revision = providerRevision(name);
  const running = providerInflight.get(ck);
  if (running && running.configRevision === revision) return running;
  const changed = () => ({ outcome: 'error', ms: null, streams: [], error: 'provider configuration changed during lookup' });
  // The child a linked provider named as the cause of its failure, or null.
  const childOf = (x) => (x && typeof x.failedProvider === 'string' && x.failedProvider && x.failedProvider !== name ? x.failedProvider : null);
  // How a run ended: counted, cached and logged. Also used for a run that ends
  // after its probation cut.
  // `late` also names the cache entry seen when the run began: a full entry
  // written since then is newer than a late partial or empty end and stays.
  const settle = (r, t0, late = null) => {
    if (providerRevision(name) !== revision) return changed();
    if (r && r.timedOut) {
      // Unknown, not empty: never cached, and the caller keeps the whole
      // response out of the memo and the browser cache.
      recordProviderOutcome(name, 'timeout', Date.now()-t0, 0);
      console.log(`[api] provider-unknown ${name} tmdbId=${ctx.tmdbId} reason=timeout`);
      if (titleIsResolvable) rememberLateMiss(r.settled, { name, ck, revision, tmdbId: ctx.tmdbId });
      return { outcome: 'timeout', ms: null, streams: [], error: `timeout after ${Date.now()-t0}ms` };
    }
    const ms = Date.now()-t0;
    const n = Array.isArray(r) ? r.length : 0;
    const cachedNow = late ? providerHitCache.get(ck) : null;
    const superseded = Boolean(cachedNow && cachedNow !== late.entryAtStart && !cachedNow.partialError && (n === 0 || (r && r.upstreamError)));
    // Part of the provider's upstream failed (one language track, one
    // platform). Serve the rows it got and cache them for
    // PROVIDER_PARTIAL_TTL_MS only: the full TTL would hide the missing row
    // (often the Telugu one) for 30 min after a blip that lasted seconds.
    if (r && r.upstreamError) {
      // A failing child (gdmirror/cineverse running vidrift, review
      // 2026-12-26 F2) was already counted by the child's own run: no
      // breaker miss for the parent.
      const child = childOf(r);
      const upErr = require('../../lib/providers/secretScrub').scrubText(String(r.upstreamError), [], { provider: name });
      recordProviderOutcome(name, n > 0 ? 'hit' : 'error', ms, n, titleIsResolvable && !(child && n === 0), titleKey);
      console.log(`[api] provider-partial ${name} tmdbId=${ctx.tmdbId} rows=${n} reason=${upErr.slice(0, 120)}${child && !n ? ` child=${child} not counted toward breaker` : ''}`);
      if (n > 0 && !superseded) {
        providerHitSet(ck, Object.assign([...r], { partialError: upErr.slice(0, 200) }),
          PROVIDER_PARTIAL_TTL_MS);
        console.log(`[api] provider-partial-cached ${name} tmdbId=${ctx.tmdbId} rows=${n} ttl=5min`);
      }
      return { outcome: 'partial', ms, streams: Array.isArray(r) ? r : [], error: upErr.slice(0, 200) };
    }
    // A provider's own "not in my catalogue" (r.notListed) is no evidence
    // about its health: it must not count toward the breaker.
    const notListed = n === 0 && r && r.notListed === true;
    // Dropped-all (lib/selfheal/dropAccount.js): the upstream listed
    // candidates, our filter kept none. Our side, not the provider's health
    // and not "this title has no streams": no breaker count, no empty cache.
    const droppedAll = n === 0 && r && r.droppedAll === true;
    recordProviderOutcome(name, n > 0 ? 'hit' : 'empty', ms, n, titleIsResolvable && !notListed && !droppedAll, titleKey);
    if (n > 0) providerHitSet(ck, r);
    else if (titleIsResolvable && !droppedAll && !superseded) providerEmptyCache.set(ck, true);
    if (droppedAll) console.log(`[api] provider-dropped-all ${name} tmdbId=${ctx.tmdbId}: not counted toward breaker, not cached empty`);
    // A not-listed answer says why (the shared why and what the answer was): in the log and the answer.
    const emptyWhy = notListed ? require('../../lib/providers/secretScrub').scrubText(notListedText(r), [], { provider: name }) : null;
    console.log(`[api] provider ${name} returned ${n} streams${emptyWhy ? `: not listed, ${emptyWhy}` : ''}`);
    return { outcome: n > 0 ? 'hit' : 'empty', ms, streams: Array.isArray(r) ? r : [], ...(emptyWhy ? { notListed: emptyWhy } : {}) };
  };
  const failed = (e, t0) => {
    if (providerRevision(name) !== revision) return changed();
    // Known secret values (env PROVIDER_SECRET_*) never reach a log, lastErr
    // or an answer (engine 2 review B1). Scrubbed once, here, for every use below,
    // with this provider's own secrets only (fix brief R3).
    require('../../lib/providers/secretScrub').scrubError(e, [], { provider: name });
    console.error(`[api] provider ${name} failed:`, e.message);
    // Never cached in providerEmptyCache: an error says the provider is
    // down right now, not that the title is missing. titleKey keeps one
    // title's repeated failures from tripping the breaker for all titles.
    // An error marked titleEmpty (vidrift "orionStreams null", a multimovies
    // 429 back-off with no rows) is about this title, not the provider's
    // health: 11-24 it made 99 vidrift misses and both vidrift trips.
    // A provider's own empty request budget (NetMirror 'netmirror-budget',
    // e.selfImposed) is not health evidence: no breaker miss, no error count,
    // no lastErr (APK twin: SelfImposedSkip in OnDevice.countFailure). The
    // answer stays unknown, so it is still returned as an error outcome.
    if (e && e.selfImposed === true) {
      console.log(`[api] provider ${name} held back tmdbId=${ctx.tmdbId}: ${e.message}, not counted toward breaker`);
      return { outcome: 'error', ms: null, streams: [], error: String(e.message || e).slice(0, 200) };
    }
    // A linked provider whose child failed (e.failedProvider, set by
    // providers/types/linked.js): the child's own run already counted it.
    // No breaker miss, no throttle, no lastErr for the parent; its own page
    // and link-finder faults carry no failedProvider and still count.
    const child = childOf(e);
    if (child) {
      recordProviderOutcome(name, 'error', Date.now()-t0, 0, false, titleKey);
      console.log(`[api] provider ${name} child ${child} failed tmdbId=${ctx.tmdbId}: counted against ${child}, not toward ${name}'s breaker`);
      return { outcome: 'error', ms: null, streams: [], error: String(e.message || e).slice(0, 200) };
    }
    const titleEmpty = !!(e && e.titleEmpty === true);
    // A provider-wide 429 with a window (Nexus, HubCloud) is back-off, not
    // a miss: skip the provider for Retry-After (lib/runtime/metrics.js).
    // titleEmpty wins: a MultiMovies per-server 429 is about one title.
    const throttleS = titleEmpty ? null : throttleSeconds(e);
    if (throttleS) recordProviderThrottle(name, throttleS, String(e.message || e));
    else recordProviderOutcome(name, isTitleMiss(e) ? 'empty' : 'error', Date.now()-t0, 0, titleIsResolvable && !titleEmpty, titleKey);
    if (titleEmpty) console.log(`[api] provider ${name} error is title-empty tmdbId=${ctx.tmdbId}: not counted toward breaker`);
    const h = metrics.providerHealth[name];
    if (h && !isTitleMiss(e)) h.lastErr = String(e.message || e).slice(0, 200);
    return { outcome: 'error', ms: null, streams: [], error: String(e && e.message || e).slice(0, 200) };
  };
  const p = (async () => {
    // Yield first so the map entry below exists before the finally can run,
    // even if prov.fetch throws synchronously.
    await null;
    metrics.providerCalls[name] = (metrics.providerCalls[name]||0)+1;
    const t0 = Date.now();
    const entryAtStart = providerHitCache.get(ck);
    try {
      console.log(`[api] invoking provider ${name} for tmdbId=${ctx.tmdbId}`);
      // Probation (ott budgetFor): a provider judged on >= 5 attempts that has
      // never once succeeded gets 8s, not the full deadline. Healthy and
      // unknown providers keep PROVIDER_DEADLINE_MS untouched.
      const budget = budgetFor(name, PROVIDER_DEADLINE_MS);
      let r;
      if (budget < PROVIDER_DEADLINE_MS) {
        let timer;
        const run = require('../../lib/mmhub/resolveContext').run(name,ctx,()=>prov.fetch(ctx));
        run.catch(() => {});
        r = await Promise.race([run, new Promise((resolve) => {
          timer = setTimeout(() => { const out = []; out.timedOut = true; out.settled = run; out.probation = true; resolve(out); }, budget);
        })]).finally(() => clearTimeout(timer));
        if (r && r.probation) {
          // The run goes on to its own deadline and its end is the outcome:
          // counted once (a late hit ends probation), its rows cached for the
          // next open. Prod 2026-12-24 [80ec579d]: Nexus cut at 8000 ms, done
          // at 10331 ms with 7 rows (1 Telugu), all thrown away, and 171
          // attempts with 0 successes kept it on probation.
          console.log(`[api] provider-probation ${name} cut at ${budget}ms (never succeeded); its late end is counted and cached`);
          console.log(`[api] provider-unknown ${name} tmdbId=${ctx.tmdbId} reason=probation-cut`);
          r.settled.then((late) => settle(late, t0, { entryAtStart }), (e) => failed(e, t0)).then((o) => {
            console.log(`[api] probation-late ${name} tmdbId=${ctx.tmdbId} outcome=${o.outcome} rows=${o.streams.length} after ${Date.now()-t0}ms`);
          }, () => {});
          return { outcome: 'timeout', ms: null, streams: [], error: `probation cut after ${Date.now()-t0}ms` };
        }
      } else {
        r = await require('../../lib/mmhub/resolveContext').run(name,ctx,()=>prov.fetch(ctx));
      }
      return settle(r, t0);
    } catch (e) {
      return failed(e, t0);
    } finally {
      if (providerInflight.get(ck) === p) providerInflight.delete(ck);
    }
  })();
  p.configRevision = revision;
  providerInflight.set(ck, p);
  return p;
}

// A provider cut at its deadline still finishes. Only its explicit "not in my
// catalogue" (notListed) is kept, as a normal per-title miss: 1619638
// (2026-12-22) ShowsSt said so 1 to 12 s after the deadline, it was thrown
// away, and every retry waited the full budget again. Rows, a plain [] or an
// error stay unknown, so the title is asked again.
function rememberLateMiss(settled, at) {
  if (!settled) return;
  Promise.resolve(settled).then((rows) => {
    if (rows && rows.settled) return rememberLateMiss(rows.settled, at);
    if (!Array.isArray(rows) || rows.length || rows.notListed !== true || rows.obsolete) return;
    if (providerRevision(at.name) !== at.revision) return;
    providerEmptyCache.set(at.ck, true);
    console.log(`[api] late-miss ${at.name} tmdbId=${at.tmdbId}: not in its catalogue, cached empty`);
  }, () => {});
}

// How long a browser may reuse an /api/streams response. Short enough that a
// title's streams stay fresh and signed URLs stay valid, long enough to absorb
// reloads and back-navigation during normal browsing.
const STREAMS_CACHE_SECONDS = Number(process.env.STREAMS_CACHE_SECONDS) || 300;

// Server-side result cache. The Cache-Control header below already stops ONE
// browser re-requesting, but it does nothing for a second client, a reload with
// devtools open, or the player asking again after a restart - each of those
// replayed the whole provider fan-out. Measured 2026-09-21: a cold aggregate
// call is 2.8-6.3s, almost all of it upstream wait.
//
// TTL is deliberately far under the upstream signature lifetime. Castle's
// `expire=` sits 180 min out, so a 10 min entry cannot outlive the URLs it
// holds. Keyed per title+episode; the payload carries signed per-session URLs,
// so this Map must stay process-local and never be shared between users.
const STREAMS_MEMO_MS = Number(process.env.STREAMS_MEMO_MS) || 30 * 60 * 1000;
// Capped: an unbounded Map grew with every distinct title+episode requested.
const streamsMemo = createTtlCache({
  version: () => providerRevision(), ttlMs: STREAMS_MEMO_MS, maxEntries: Number(process.env.STREAMS_MEMO_MAX) || 500 });

// `withCaps` is part of the key: the two variants return different payloads for
// the same title, so sharing one entry would serve a capabilities response to a
// plain caller (and, worse, a plain one to a UI that needs the ladders).
// The surface is part of it too: a web answer has no APK-only rows.
function memoKey(type, tmdbId, season, episode, withCaps, surface = null) {
  return `${type}:${tmdbId}:${season ?? ''}:${episode ?? ''}:${withCaps ? 'caps' : 'plain'}${surface ? `:${surface}` : ''}`;
}
function memoGet(key) {
  const payload = streamsMemo.get(key) || null;
  // An expired URL in the memo means the whole answer is stale: drop it so
  // the route rebuilds (and re-resolves) instead of serving a dead link.
  if (payload && urlExpiry.anyStreamExpired(payload.streams)) {
    streamsMemo.delete(key);
    console.log(`[api] url-expired cache=memo key=${key} - re-resolving`);
    return null;
  }
  // A short memo answer (memoUntilFor) lives only while a rebuild would give
  // it again: a provider whose breaker closed early (a hit elsewhere) or
  // whose partial entry healed or went is asked now, not at the memo's end.
  const back = payload && (payload[MEMO_UNKNOWN] || []).find(([name, partialUntil]) => {
    const u = memoUntilFor(name, key.split(':').slice(0, 4).join(':'), Date.now(), Boolean(partialUntil));
    // Another end time is another partial entry: newer rows than this memo's.
    return !u || (partialUntil && u.until !== partialUntil);
  });
  if (back) {
    streamsMemo.delete(key);
    console.log(`[api] memo-drop key=${key} why=${back[0]}-back - re-resolving`);
    return null;
  }
  return payload;
}
// A background file-tag probe relabelled rows of a title (lib/media/
// languagesLater.js): the memo answer was built without them. Drop it so the
// ?full=1 follow-up or the next request rebuilds from the provider cache,
// where languagesLater.apply() puts the tags on.
const languagesLater = require('../../lib/media/languagesLater');
languagesLater.onChanged(({ provider, tmdbId }) => {
  const n = streamsMemo.deleteWhere((k) => k.split(':')[1] === tmdbId);
  console.log(`[lang-later] ${provider} ${tmdbId} languages landed: memo answers dropped=${n}`);
});
// A MultiMovies partial answer whose unheard VidBolt servers all answered in
// the background (lib/mmhub/partialHeal.js) is complete: the cached entry of
// that answer (it holds one of the heal's anchor urls) loses its partial
// label in place, so it keeps its 5 min expiry. A 0-row partial run is not
// cached; its late rows are cached for the same 5 min. A 429, a timeout or a
// master blip never heals, so those answers stay partial.
require('../../lib/mmhub/partialHeal').onHealed((h) => {
  // Only a record with late.lateRows (or its legacy file) reports a heal; h.provider is its id.
  if (!h || typeof h.provider !== 'string' || !h.provider) return;
  const name = h.provider;
  const types = h.type === 'tv' ? ['tv', 'series'] : [h.type];
  for (const t of types) {
    const ck = `${name}|${t}:${h.tmdbId}:${h.season ?? ''}:${h.episode ?? ''}`;
    const hit = providerHitGet(ck);
    const anchors = new Set(h.anchors || []);
    if (hit && hit.partialError && hit.some((r) => r && anchors.has(r.url))) {
      console.log(`[api] provider-partial-healed ${name} key=${ck} rows=${hit.length} was=${String(hit.partialError).slice(0, 120)}`);
      delete hit.partialError;
    } else if (!hit && anchors.size === 0 && h.rows && h.rows.length && !providerInflight.has(ck)) {
      const rows = normaliseStreams(h.rows.map((s) => ({ ...s, provider: s.provider || name })));
      if (!rows.length) continue;
      providerHitSet(ck, rows, PROVIDER_PARTIAL_TTL_MS);
      console.log(`[api] provider-partial-healed ${name} key=${ck} 0-row run, late rows cached=${rows.length} ttl=5min`);
    }
  }
});
// An answer without a breaker-skipped provider: short, so that provider's rows
// are back soon after its breaker closes.
const SKIPPED_MEMO_MS = Math.min(STREAMS_MEMO_MS, 5 * 60 * 1000);
// Until when a rebuild of the title would give the same answer for a provider
// that is unknown in it, or null when it might not. A breaker or Retry-After
// skips the provider until it reopens; a cached partial is served as is until
// its entry ends. Prod VM1 2026-12-23 19:56 to 12-24 04:56 UTC: 0 memo hits
// in 23 lookups, 15 of them repeats; insertunit (HTTP 422 on every title,
// breaker open) blocked 14, a cached cineverse/gdmirror partial 2 more.
// usedPartial: the answer holds this provider's cached partial rows. Any
// other unknown provider gave the answer no rows, so cached rows of it (a late
// end that landed after its cut) make a rebuild differ: no memo. VM copy
// 2026-12-24 05:26: Nexus cut at 2 s, its 7 rows (1 Telugu) cached at 4.5 s,
// the answer without them memoised at 9.3 s and served on the next open.
function memoUntilFor(name, titleKey, now = Date.now(), usedPartial = false) {
  const hit = providerHitCache.get(`${name}|${titleKey}`);
  if (usedPartial) return hit && hit.partialError && hit.partialUntil > now ? { until: hit.partialUntil, why: 'partial' } : null;
  if (hit) return null;
  const h = metrics.providerHealth[name];
  const until = Math.max(h && h.trippedUntil > now ? h.trippedUntil : 0, throttledUntil(name) || 0);
  return until > now ? { until, why: 'breaker' } : null;
}
// The unknown providers of a short memo answer. Not enumerable: never sent.
const MEMO_UNKNOWN = Symbol('memoUnknown');
function memoSet(key, payload, ttlMs = STREAMS_MEMO_MS, unknown = []) {
  if (payload && unknown.length) Object.defineProperty(payload, MEMO_UNKNOWN, { value: [...unknown], enumerable: false });
  // Never cache an empty result: a transient upstream failure would otherwise
  // be pinned for the full TTL, turning one bad moment into ten dead minutes.
  if (!payload || !Array.isArray(payload.streams) || payload.streams.length === 0) return;
  const ttl = urlExpiry.cappedTtlMs(ttlMs, payload.streams);
  if (ttl > 0) streamsMemo.set(key, payload, ttl);
}
// Gap 11.8: a client reports a row failed. Drop that provider's kept rows for
// the title and every memo answer of the title, so the next request (any
// client) asks that provider again instead of serving the dead row for up to
// 30 min. Other providers' rows stay in providerHitCache: a rebuild is cheap.
// Nothing is dropped from an answer: an evicted provider is re-resolved.
function evictReportedRow(r) {
  // A failure that names HTTP 403/404/410 counts toward its host (lib/media/deadHosts).
  deadHosts.noteReport(r);
  // The streams routes key a show as `series`; a report says `tv`.
  const titleKey = `${r.type === 'tv' ? 'series' : r.type}:${r.tmdbId}:${r.season || ''}:${r.episode || ''}`;
  const hit = providerHitCache.delete(`${r.provider}|${titleKey}`);
  const memo = streamsMemo.deleteWhere((k) => k.startsWith(`${titleKey}:`));
  console.log(`[cache] playback-report fail ${r.provider} ${titleKey}: provider rows ${hit ? 'dropped' : 'none'}, memo answers dropped=${memo}`);
}
// A3: a heal that moves a provider's host drops the rows cached on the old
// one, and a master 404 the proxy sees on a provider's own host counts toward
// that provider's heal (providers/registry.js noteProxyStatus).
{
  const { evictHostRows } = require('../../lib/selfheal/evictOnHeal');
  require('../../utils/upstreamBase').onHostApplied((name, applied, previous) => {
    const n = evictHostRows({ providerHitCache, providerEmptyCache, streamsMemo }, name, previous);
    console.log(`[cache] heal ${name} ${previous} -> ${applied}: dropped rows=${n.hits} empties=${n.empties} memo=${n.memo}`);
  });
  require('../../proxy/proxyServer').onUpstreamStatus((url, status) => require('../../providers/registry').noteProxyStatus(url, status));
}
// Drops expired entries every 5 min. Started by the host (apiServer.js at
// load, as before), never by loading this module. unref'd: never holds the
// process open. Returns the one timer.
let pruneTimer = null;
function startPrune() {
  if (pruneTimer) return pruneTimer;
  pruneTimer = setInterval(() => {
    streamsMemo.prune(); providerHitCache.prune(); providerEmptyCache.prune();
  }, 5 * 60 * 1000);
  pruneTimer.unref();
  return pruneTimer;
}

// Ranking of the aggregate response: lib/pipeline/rank.js.
const { sortStreamsCanonically, hasPreferredLanguage } = require('../../lib/pipeline/rank').createRank({ providerPrior });

// vidrock serves Castle CDN files (hscow/fcxmb). A single-variant one with no
// PMT tag read yet carries languages: [] while Castle's row for the SAME file
// knows them (27205 Solara/Altair, review 2026-12-20). Same file = same
// registrable domain + path; subdomain and query (signature) differ. Only a
// vidrock row with no languages takes them; nothing else changes.
function fileKeyOf(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.split('.').slice(-2).join('.')}${u.pathname}`;
  } catch { return null; }
}
// Which rows give and take: the record field languages.shareBySameFile ('give' | 'take', wave 2 W10).
function shareRoleOf(s) {
  const r = require('../../lib/providers/records').get(String((s && s.provider) || '').toLowerCase());
  return r && r.languages && typeof r.languages === 'object' ? r.languages.shareBySameFile || null : null;
}
function languagesFromSameFile(streams, tmdbId) {
  const castle = new Map();
  for (const s of streams) {
    if (!s || shareRoleOf(s) !== 'give') continue;
    if (!Array.isArray(s.languages) || !s.languages.length) continue;
    const k = fileKeyOf(s.url);
    if (k && !castle.has(k)) castle.set(k, s);
  }
  if (!castle.size) return streams;
  return streams.map((s) => {
    if (!s || shareRoleOf(s) !== 'take') return s;
    if (Array.isArray(s.languages) && s.languages.length) return s;
    const c = castle.get(fileKeyOf(s.url));
    if (!c) return s;
    console.log(`[api] ${String(s.provider).toLowerCase()} languages from ${String(c.provider).toLowerCase()} tmdbId=${tmdbId} file=${fileKeyOf(s.url)} langs=${c.languages.join('/')}`);
    return { ...s, languages: [...c.languages], ...(c.languageSource ? { languageSource: c.languageSource } : {}) };
  });
}

// Same-name films (lib/media/filmIdentity.js, docs/api/streams.md): a row
// known to be another film of the same name (lengthSuspect) goes below every
// row not known to be wrong, across language groups. Its Telugu label is
// worth nothing here. Never dropped. Otherwise durationSec orders rows only
// inside their language group (rowLength.lengthTiers, films only).
//
// Films carry `sameNameState` (filmIdentity.state): 'found', 'none',
// 'pending' (still running when the answer left) or 'failed'. A shorter copy
// (0.6 to 0.82) may play as a shorter version only on 'none'. Apps 1.2.107
// and 1.2.108 read only `sameNameFilm`, so it is true on every state but
// 'none': strict until no namesake is known (review 2026-12-26, engine2c F1:
// a late lookup sent no flag, and both clients played Leo's 6407 s namesake
// file as "Shorter version"). The answer waits for the lookup inside the
// request budget (settleSameName).
function sameNameField(type, tmdbId, { log = false } = {}) {
  const state = filmIdentity.state(type, tmdbId);
  if (!state) return {};
  if (log && (state === 'pending' || state === 'failed')) {
    console.log(`[same-name] ${state} tmdbId=${tmdbId} - answer marked ${state}, strict for every client`);
  }
  return state === 'none' ? { sameNameState: state } : { sameNameFilm: true, sameNameState: state };
}
// Waits for the same-name lookup, at most until REQUEST_BUDGET_MS from the
// request start. Logs the added wait.
// A memo answer is ready at once: it waits for a lookup that has to run
// again (a failed entry expired, an evicted one) at most this long, then goes
// out 'pending' (strict). Fresh answers wait up to the request budget.
const SAME_NAME_MEMO_WAIT_MS = Number(process.env.SAME_NAME_MEMO_WAIT_MS) || 300;
async function settleSameName(type, tmdbId, reqT0, cap = Infinity) {
  const left = Math.min(cap, REQUEST_BUDGET_MS - (Date.now() - reqT0));
  const { state, waitedMs } = await filmIdentity.settle(type, tmdbId, left);
  if (waitedMs > 0) console.log(`[same-name] waited ${waitedMs}ms tmdbId=${tmdbId} state=${state} at=+${Date.now() - reqT0}ms`);
  return state;
}
// Only `on` reaches viewers (lib/providers/records.js): a row of a provider
// that is off or testing is never served, from the memo, a late answer or
// last-known-good either. Rows named after no record are kept as before.
function servedByRecord(s) {
  const r = require('../../lib/providers/records').get(String((s && s.provider) || '').toLowerCase());
  return !r || r.state === 'on';
}

// The absolute base a player should call back on. Child URLs inside a hybrid
// master must be absolute, because hls.js resolves them against the master's
// own origin and these masters are assembled, not fetched from one.
function serverUrlFor(req) {
  return publicBase(req);
}

// Make a provider's streams playable: remember each url's request headers
// (for /hybrid/pair), proxy the rows that need it, and say per row whether a
// client may skip the proxy. Shared by the aggregate and the per-provider
// route - the per-provider route used to skip it and returned NetMirror's raw
// mp4, which its CDN refuses without a Referer (429 / ERR_BLOCKED_BY_ORB).
//
// Whether a client NEEDS the proxy is per-provider config, not "the row has
// headers" (owner 2026-11-21, routing-matrix.md): that rule sent CastleTV and
// the multimovies bridge through the VM for nothing. `url` stays proxied for
// old clients; see lib/routing/providerRoutes.js for the contract.
function routeStreamsForBrowser(streams, serverUrl) {
  // Allow /api/thumbs to serve the thumbnails these rows name (URLs only, no fetch).
  try { seekThumbs.remember(streams); } catch (e) { console.warn(`[thumbs] remember failed: ${e.message}`); }
  return routeStreams(streams, serverUrl, {
    enableProxy: config.enableProxy,
    processStreamsForProxy,
    rememberStreams: (s) => streamHeaders.rememberStreams(s),
  });
}

// Request checks shared by both streams routes: lib/pipeline/request.js.
const { parseSeasonEpisode, validType, validTmdbId } = require('../../lib/pipeline/request');

const streamsRoutes = require('./streamsRoutes').createStreamsRoutes({
  answerGraceMs, applyFilters, breakerOpen, buildCastleDemuxEntry, canaryMod, CASTLE_GATE_MAX_MS, config,
  deadHosts, EARLY_ANSWER_FLOOR_MS, fetchProviderShared, filmIdentity, FIRST_ANSWER_GRACE_MS, getProvider,
  getStore, hasPreferredLanguage, hybridStream, isPrimary, languagesFromSameFile, languagesLater,
  lastKnownGood, listProviders, memoGet, memoKey, memoSet, memoUntilFor, metrics, mmHub, mmRanking,
  normaliseStream, normaliseStreams, parseSeasonEpisode, prewarmTopStreams, PRIMARY_LIST,
  processStreamsForProxy, providerEmptyCache, providerHitGet, providerInflight, providerPrior,
  providerRevision, publicBase, putHybridJob, REQUEST_BUDGET_MS, resolveImdbId, resolveMany, routeFor,
  routeStreamsForBrowser, rowLength, SAME_NAME_MEMO_WAIT_MS, sameNameField, SECONDARY_GRACE_MS, servedByRecord,
  serverUrlFor, settleSameName, SKIPPED_MEMO_MS, sortStreamsCanonically, STREAMS_CACHE_SECONDS,
  STREAMS_MEMO_MS, surfaceAllows, surfaceOf, surfaceOnDevice, TELUGU_WAIT_ON, teluguWait, throttled, urlExpiry,
  validTmdbId, validType, verifiableRow, verifyTopStreams, warmTeluguPlaylists
});

module.exports = { streamsRoutes, seekThumbs, evictReportedRow, startPrune, providerHitCache, providerEmptyCache, streamsMemo };
