'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
// Points at lib/backend.js, the adapter for this repo's API. Same
// signature as Chitram's resolveStreamLive, so this file is otherwise
// unchanged from the original.
import { resolveLive as resolveStreamLive, sinkLengthSuspect } from '../backend';
import { freezeForTitle } from './weightedOrder';
import { getLastProvider } from '../lastProvider';
import { oneTouchRowsCached } from '../clientPrewarm';
import { keepPlayingRow } from './refreshModel';
import { sameUpstream } from './switchRules';
import { streamFromRow } from './directRoute';
import { clearSegments } from './segmentCache';
import { hedgeRows, runHedge, raceMark, clearRaceMarks, latePlan, lateDueAt } from './startRace';
import { requestKeyOf, keepRequest, playableFor } from './seekPreviewRules';
import { nextSameNameFilm } from './lengthFacts';

// The VM failed or found nothing: OneTouchTV resolved in this browser. Rows a
// details-page prewarm already kept (30 min) cost no request; a prewarm still
// running is joined.
const browserFallback = (type, tmdbId, { season, episode, signal }) =>
  oneTouchRowsCached({ type, tmdbId, season, episode, signal });

/** Best rung a source offers, as a short label — the reason to switch to it. */
export function bestLabel(variants, quality) {
  const res = variants?.[0]?.resolution || quality;
  if (!res) return '';
  const h = Number(String(res).split('x')[1]);
  return Number.isFinite(h) ? `${h}p` : String(res);
}

/**
 * Owns the resolve: the SSE stream and everything it produces.
 *
 * Nothing outside this hook writes `stream`, `sources` or `error`.
 */
/**
 * Identity of a source row.
 *
 * This used to be the provider NAME alone, which was right for the backend
 * Chitram shipped against: that one returned at most one entry per provider.
 * This backend does not. Measured on movie/1440735: 7 streams arrive as
 * NetMirror x3, CastleTV x2, VaPlayer, OneTouchTV - so keying on the name
 * collapsed 7 rows into 4, and the survivor was whichever arrived FIRST, not
 * the best one. The NetMirror master carrying the Kannada and Telugu audio
 * renditions lost to a plain single-rung NetMirror variant, so those tracks
 * were unreachable and the audio menu never appeared at all.
 *
 * The URL is the real identity, so two rows from one provider stay distinct.
 * But a row can arrive WITHOUT a url: `done` carries bare {provider} entries
 * meant to merge into the richer entry an earlier validate-ok already added.
 * So matching is two-way - identical urls are the same row, and when EITHER
 * side has no url the provider name is all we have to go on, which restores
 * the original merge behaviour for those.
 */
const srcUrl = (s) => s.url || s.masterUrl || '';
const sameSource = (a, b) => {
  if (a.provider !== b.provider) return false;
  const ua = srcUrl(a), ub = srcUrl(b);
  if (!ua || !ub) return true;          // one side is a bare stub: merge it
  return ua === ub && (a.quality || '') === (b.quality || '');
};

/**
 * A full row with no languages or audio tracks never wipes the ones a row
 * already had: an unlabelled row is invisible to the Telugu-first order.
 */
function keptTags(prev, entry) {
  const out = {};
  if (!entry.languages?.length && prev.languages?.length) out.languages = prev.languages;
  if (!entry.audioTracks?.length && prev.audioTracks?.length) out.audioTracks = prev.audioTracks;
  return out;
}

// `raceRef.current` (Player.jsx): { enabled, dead, picked, runtimeMin,
// mediaType, onSwitch, hedge? }. With it the first list starts the start
// hedge (startRace.js runHedge, RACE-SPEC-V2.md) beside the head, which plays
// at once. `onSwitch(row)` moves the player (Player.jsx switchSource).
// `hedge` is for tests.
export function useResolve({ mediaType, tmdbId, season = 0, episode = 0, runtimeRef = null, raceRef = null }) {
  // The request the player is on now: the scrub binds to it, and borrowed
  // thumbnails come only from rows labelled with it. Rows from a later job
  // (refresh, Servers list, NetMirror) are accepted only for this request.
  const requestKey = requestKeyOf(mediaType, tmdbId, season, episode);
  const requestRef = useRef(requestKey);
  requestRef.current = requestKey;
  // Favourites and order weights are read once per title (weightedOrder.js).
  freezeForTitle(requestKey);
  const loadedFor = useRef(null);   // the request the last load() ran for
  const [stream, setStream] = useState(null);
  // The server says another film has this name, or its lookup has not
  // answered (answer sameNameFilm / sameNameState). It may come only with the
  // ?full=1 answer; a later 'none' clears it (lib/player/lengthFacts.js
  // nextSameNameFilm, strictLength).
  const [sameNameFilm, setSameNameFilm] = useState(false);
  const [sources, setSources] = useState([]);
  // The newest list for a late plan's due-time check (lateHedge).
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const [currentSource, setCurrentSource] = useState(null);
  // The provider NAME is ambiguous once a provider returns several streams, so
  // the id identifies the exact row that is playing. The name stays because
  // recovery and the dead-source set are keyed by provider.
  const [currentSourceId, setCurrentSourceId] = useState(null);
  const [sourcesPending, setSourcesPending] = useState(true);
  // True while the ?full=1 follow-up of a partial answer runs. Unlike
  // sourcesPending it always ends (rows, no rows or a failure), so the
  // failover can wait on it (lib/player/fullWait.js).
  const [morePending, setMorePending] = useState(false);
  const [error, setError] = useState(null);
  // /api/health failed while the source list was on its way (lib/backend.js
  // SERVICE_PROBE). The loading screen says so instead of "Finding sources".
  const [serviceDown, setServiceDown] = useState(false);
  const cancelRef = useRef(null);
  // The start hedge in flight: { token, cancel, hedge, headId }. A new load,
  // a pick or an unmount cancels it, and its late result is ignored by token.
  // headAt, seen, late: the head's start, the rows raced on it, a pending late plan (latePlan).
  const raceRun = useRef({ token: 0, cancel: null, hedge: null, headId: null, headAt: 0, seen: new Set(), late: null });
  const raceResults = useRef(new Map());
  // RACE-SPEC-V2.md rule 7: the hedge moves the player at most once per
  // title; a reload of the same title does not hedge again.
  const hedgeUsed = useRef(false);
  const cancelRace = useCallback(() => {
    raceRun.current.token += 1;
    try { raceRun.current.cancel?.(); } catch { /* already over */ }
    raceRun.current.cancel = null;
    raceRun.current.hedge = null;
    raceRun.current.headId = null;
    clearTimeout(raceRun.current.late);
    raceRun.current.late = null;
    raceRun.current.seen = new Set();
  }, []);

  // A hedge on the head (startRace.js runHedge): the start hedge, or a late one
  // whose delays count from `startedAt`, the head's start. Refs and setters only.
  const startHedge = (head, rows, ctx, startedAt, play) => {
    const r = raceRun.current;
    const token = r.token;
    const live = () => raceRun.current.token === token;
    const mark = (results) => { raceResults.current = results; setSources((prev) => raceMark(prev, results)); };
    const say = (line) => { try { console.info(line); } catch { /* log only */ } };
    for (const row of rows) r.seen.add(row.id);
    const h = (ctx.hedge || runHedge)({ head, rows, runtimeMin: ctx.runtimeMin ?? null,
      mediaType: ctx.mediaType ?? mediaType, strict: Boolean(head.sameNameFilm), startedAt,
      onResult: (results) => { if (live()) mark(new Map(results)); },
      onSwitch: ({ winner, results, line }) => {
        if (!live() || !winner) return;
        hedgeUsed.current = true;
        mark(new Map(results));
        say(line);
        raceRun.current.hedge = null;
        if (ctx.onSwitch) ctx.onSwitch(winner);
        else play(winner);
      },
      onEnd: ({ results, line }) => {
        if (!live()) return;
        mark(new Map(results));
        say(line);
        raceRun.current.hedge = null;
      },
    });
    r.cancel = h.cancel;
    r.hedge = h;
  };

  // A tv resolve needs to know WHICH episode. The effect below fires as soon as
  // the player mounts, and for a series `season`/`episode` are still 0 at that
  // moment - so a meaningless s0e0 resolve went out, queued three Chromium
  // extractions, and the real s1e1 request two seconds later queued behind
  // them. Measured on tmdb 60550: vidking extracted in 4.2s but the resolve
  // took 54.6s, almost all of it waiting for a slot.
  const ready = mediaType !== 'tv' || (season > 0 && episode > 0);

  // Set on every load(), including a refresh and a source switch, so each is
  // timed as its own fresh wait rather than against the original press.
  const requestedAt = useRef(null);

  // `skipUrls`: an automatic reload after a row failed (Player autoReload). A
  // row whose url already failed is not played again; with no other row,
  // `onNothing()` runs instead. A viewer's Retry passes
  // none, so it may always play the same url again.
  // A reload whose partial answer held only failed urls: the rest of the
  // answer (onMore) may still bring a new one. Set until it plays or ends.
  const awaitingFresh = useRef(null);

  const load = useCallback((refresh = false, { prefetched = null, skipUrls = null, onNothing = null } = {}) => {
    if (!ready) return;
    awaitingFresh.current = null;
    // The moment the viewer is actually waiting from.
    //
    // startupMs used to be measured from the arrival of the stream URL, which
    // excludes the entire resolve - and the resolve is most of the wait:
    // measured over 7 days on the live VM, p50 was 1.3s on a cache hit but
    // 14.4s on a cold browser resolve (p90 59.7s). So every startup number we
    // had understated the real press-Play-to-picture time by 1.3-14s, and a
    // change that moved resolve time would not have shown up at all.
    requestedAt.current = Date.now();
    // The mixed-content pre-check that stood here is gone: the resolve now
    // goes to same-origin `/api/resolve/...`, so the browser can no longer be
    // blocked by scheme mismatch and a misconfigured resolver surfaces as the
    // relay's 502 through onFail instead. See the note in lib/api.js.
    setError(null); setServiceDown(false);
    setSourcesPending(true);
    setMorePending(false);
    // Every row this load adds is labelled with the request it was loaded for,
    // so a row list that still holds the last episode's rows can never lend
    // them to this one (seekPreviewRules thumbCandidates).
    const request = requestKeyOf(mediaType, tmdbId, season, episode);
    // "Refresh sources" after a failure: its answer replaces the old rows.
    if (prefetched) setSources([]);
    // Next episode (the player is not remounted): the last request's rows
    // leave at once, so the Servers menu shows its loading state and no tap,
    // failover or start race can play the previous episode. A reload of the
    // same request keeps every row, labelled or not.
    else if (loadedFor.current !== request) setSources((prev) => keepRequest(prev, request));
    loadedFor.current = request;
    cancelRef.current?.();
    cancelRace();
    cancelRef.current = resolveStreamLive(mediaType, tmdbId, {
      season, episode,
      provider: getLastProvider(mediaType, tmdbId, season, episode),
      refresh,
      prefetched,
      clientFallback: browserFallback,
      // The film's runtime (Player.jsx firstPickRuntimeRef), read at load time.
      runtimeMin: runtimeRef?.current ?? null,
      onEvent: (e) => {
        // Every validated provider is switchable: the event carries its own
        // masterUrl, so switching never costs a re-resolve.
        if (e.type === 'validate-ok' && e.masterUrl) {
          setSources(prev => {
            const entry = {
              provider: e.provider, masterUrl: e.masterUrl, referer: e.referer ?? null,
              variants: e.variants ?? [], best: bestLabel(e.variants, e.quality),
              audioTracks: e.audioTracks ?? [], codecs: e.codecs ?? null,
              // A plain mp4 rather than a playlist: useHls must attach it to
              // the video element directly, so the flag has to survive here.
              progressive: e.progressive ?? false,
              request,
            };
            const at = prev.findIndex(x => x.provider === e.provider);
            if (at === -1) return [...prev, entry];
            // A refresh can mint a new signed URL for a provider already in
            // the picker. Keep the picker in sync with the active resolve;
            // retaining the old row makes a later manual switch jump back to
            // an expired URL.
            const out = prev.slice();
            out[at] = { ...out[at], ...entry };
            return out;
          });
        }
        if (e.type === 'resolved') { setSourcesPending(false); return; }
        if (e.type === 'service-down') setServiceDown(true);
        if (e.type === 'service-up') setServiceDown(false);
      },
      onDone: (d) => {
        setServiceDown(false);
        const play = (row) => {
          setStream(streamFromRow(row) ?? row);
          setCurrentSource(row.provider ?? null);
          setCurrentSourceId(row.id ?? null);
        };
        // The head plays at once (RACE-SPEC-V2.md). The start hedge watches
        // it: with no media bytes at HEDGE_START_MS the next rows of its
        // language are probed, and the player moves once to a proven row.
        const ctx = raceRef?.current;
        const list = Array.isArray(d.sources) ? d.sources : [];
        cancelRace();
        raceResults.current = new Map();
        const failedUrl = (row) => (skipUrls || []).some((u) => sameUpstream(u, row?.masterUrl));
        const head = skipUrls?.length ? [d, ...list].find((r) => r?.masterUrl && !failedUrl(r)) : d;
        if (!head && (d.partial || d.providerErrors?.length)) {
          // Slower servers still run (backend wantsFull): wait for their rows.
          awaitingFresh.current = { failedUrl, onNothing, play };
          try { console.info(`[failover] reload gave back only failed urls so far; waiting for the full list`); } catch { /* log only */ }
        } else if (!head) {
          try { console.info(`[failover] reload gave back only failed urls; nothing new to play`); } catch { /* log only */ }
          onNothing?.();
        } else {
          play(head);
          const plan = ctx?.enabled && !hedgeUsed.current
            ? hedgeRows(list, { head, dead: ctx.dead || new Set(), picked: Boolean(ctx.picked) }) : null;
          if (ctx?.enabled) { raceRun.current.headId = head.id ?? null; raceRun.current.headAt = Date.now(); raceRun.current.play = play; }
          if (plan?.rows?.length) {
            startHedge(head, plan.rows, ctx, raceRun.current.headAt, play);
          } else if (plan?.why && ctx?.enabled) {
            try { console.info(`[race] hedge none why=${plan.why}`); } catch { /* log only */ }
          }
        }
        setSameNameFilm((prev) => nextSameNameFilm(prev, d));
        // `done` carries everything validated so far, including on a cache hit
        // where no per-provider events fire at all. Merge, do not replace.
        if (Array.isArray(d.sources) && d.sources.length) {
          setSources(prev => {
            const merged = [...prev];
            for (const src of d.sources) {
              const at = merged.findIndex(m => sameSource(m, src));
              const entry = { ...src, best: bestLabel(src.variants, null),
                audioTracks: src.audioTracks ?? [], codecs: src.codecs ?? null, request };
              if (at === -1) merged.push(entry);
              else merged[at] = { ...merged[at], ...entry };
            }
            return sinkLengthSuspect(clearRaceMarks(merged));
          });
        }
        if (d.cached) setSourcesPending(false);
      },
      // The rest of a partial answer, merged under the same identity rule as
      // onDone. Never touches `stream` here. A Telugu row that lands while a
      // non-Telugu row plays is switched to once by the player
      // (lib/player/lateTelugu.js, Player.jsx), not by this hook.
      onMore: (more, facts = {}) => {
        const wait = awaitingFresh.current;
        if (wait) {
          // The id the merge below gives each row, so the one played is the listed one.
          const held = sourcesRef.current || [];
          const taken = new Set(held.map((m) => m.id));
          for (const src of more || []) {
            const known = held.find((m) => sameSource(m, src));
            let id = known ? (known.id ?? src.id) : src.id;
            if (!known) { for (let n = 2; id != null && taken.has(id); n++) id = `${src.id}~${n}`; taken.add(id); }
            if (src?.masterUrl && !wait.failedUrl(src)) { awaitingFresh.current = null; wait.play({ ...src, id }); break; }
          }
        }
        setSameNameFilm((prev) => nextSameNameFilm(prev, facts));
        setSources(prev => {
          const merged = [...prev];
          // toSource mints ids by index in EACH answer, so the full list
          // re-numbers rows we already hold. A known row keeps its id (it may
          // be playing: currentSourceId points at it), and a new row never
          // takes an id another row already has.
          const taken = new Set(merged.map(m => m.id));
          for (const src of more) {
            const at = merged.findIndex(m => sameSource(m, src));
            const entry = { ...src, best: bestLabel(src.variants, null),
              audioTracks: src.audioTracks ?? [], codecs: src.codecs ?? null, request };
            if (at === -1) {
              let id = entry.id;
              for (let n = 2; id != null && taken.has(id); n++) id = `${src.id}~${n}`;
              taken.add(id);
              merged.push({ ...entry, id });
            } else merged[at] = { ...merged[at], ...entry, ...keptTags(merged[at], entry), id: merged[at].id ?? entry.id };
          }
          // Rows appended here land after a lengthSuspect row: sink it again.
          return sinkLengthSuspect(merged);
        });
        setSourcesPending(false);
      },
      onMorePending: (on) => {
        setMorePending(Boolean(on));
        const wait = awaitingFresh.current;
        if (on || !wait) return;
        awaitingFresh.current = null;
        try { console.info(`[failover] full list gave back only failed urls; nothing new to play`); } catch { /* log only */ }
        wait.onNothing?.();
      },
      onFail: (d) => setError({
        message: d.reason || 'No source available right now.',
        tried: d.tried || [], providers: d.providers || [],
      }),
    });
  }, [mediaType, tmdbId, season, episode, ready]);

  // Depends on the INPUTS, not on `load`'s identity. `load` is a useCallback,
  // so any re-render produced a new one, re-running this effect - and its
  // cleanup then closed the EventSource the re-run had just opened, so no
  // message ever arrived and the progress log stayed empty.
  useEffect(() => {
    setSameNameFilm(false);
    hedgeUsed.current = false;
    load();
    // A new title or leaving the player frees the hedge's kept segments.
    return () => { cancelRef.current?.(); cancelRef.current = null; cancelRace(); clearSegments(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaType, tmdbId, season, episode, ready]);


  /** Switch to an already-validated source. No re-resolve: we hold the url. */
  const switchSource = useCallback((src) => {
    if (!src?.masterUrl) return null;
    if (!playableFor(src, requestRef.current)) return null;   // a row of another episode
    // A pick (or any switch) ends a start race; its late result is ignored.
    cancelRace();
    // A switch carries an ALREADY-resolved url, so there is no resolve leg to
    // count - but it is still a fresh wait for the viewer. Stamping here keeps
    // a switch from being measured against the original press, which would
    // otherwise report a several-minute "startup" mid-film.
    requestedAt.current = Date.now();
    setCurrentSource(src.provider);
    setCurrentSourceId(src.id ?? null);
    setError(null);
    // One builder for every path (lib/player/directRoute.js): the row's
    // shape (progressive, audio, codecs) and its web route (webDirectUrl,
    // webReferrer) survive the switch. Dropping progressive once fed an mp4
    // to hls.js; dropping webDirectUrl sent direct rows through the proxy.
    setStream(streamFromRow(src));
    return src;
  }, []);


  /**
   * Fold in sources fetched on demand, without disturbing what is playing.
   *
   * `sources` has one writer - this hook - so the settings sheet asks for a
   * refresh rather than setting state itself. Existing entries are updated in
   * place instead of replaced, so switching source does not reset the picker
   * under the viewer's finger.
   */
  const mergeSources = useCallback((found, request) => {
    if (!found?.length) return;
    // Rows join under the request their job was started for. A job of an
    // older title or episode must not add rows to this list.
    if (request == null || request !== requestRef.current) return;
    setSources(prev => {
      const merged = [...prev];
      for (const src of found) {
        // Same identity rule as onDone (provider + url + quality). Matching on
        // the provider NAME alone kept one row per provider, but NetMirror
        // ships a film as several rows - one per audio language / platform -
        // so a later row overwrote the earlier one and its language vanished.
        const at = merged.findIndex(m => sameSource(m, src));
        const entry = { ...src, best: bestLabel(src.variants, src.bestResolution), request };
        if (at === -1) merged.push(entry);
        else merged[at] = { ...merged[at], ...entry };
      }
      return merged;
    });
    setSourcesPending(false);
  }, []);

  /**
   * Put a fresh signed url on an EXISTING row, keeping its id and position.
   *
   * mergeSources matches rows by url, so a renewed url would land as a second
   * copy of the same server. See lib/player/staleRefresh.js.
   */
  const replaceSource = useCallback((id, fresh) => {
    if (id == null || !fresh?.masterUrl) return;
    setSources(prev => prev.map(s => (s.id === id ? { ...s, ...fresh, id: s.id } : s)));
  }, []);

  /**
   * "Refresh sources" while a source plays: the new rows replace the list in
   * one update, in their ranked (Telugu-first) order. The playing row is never
   * touched: when the new answer lacks it, it stays in the list so the menu
   * still ticks it. `stream` is not changed, so playback goes on.
   */
  const replaceSources = useCallback((fresh, keepId = null, request = null) => {
    if (!fresh?.length) return;
    if (request == null || request !== requestRef.current) return;   // an older request's refresh
    setSources((prev) => {
      const next = fresh.map((src) => ({ ...src, best: bestLabel(src.variants, null),
        audioTracks: src.audioTracks ?? [], codecs: src.codecs ?? null, request }));
      return keepPlayingRow(prev, next, keepId);
    });
    setSourcesPending(false);
  }, []);

  /** This play's start-race verdict for a row: 'proven', 'refused', 'unknown', 'slow', or null. */
  const raceVerdict = useCallback((id) => {
    const r = raceResults.current.get(id);
    if (!r) return null;
    return r.verdict === 'proven' && r.length === 'mismatch' ? 'refused' : r.verdict;
  }, []);

  /**
   * F2 (phone 1.2.108, 2026-12-26; APK PlayerVm.lateHedge). Rows joined after
   * the start (or the start had no hedge) while the head shows no sign of
   * life. From the head's start + HEDGE_START_MS a never-probed row of the
   * head's language on another host plays (its normal play only), or
   * probeable ones race with today's hedge. Never while a hedge runs, after
   * the title's one move, for a hand pick. `ctx`: { currentId(), alive(),
   * picked, dead }; both functions are read again at the due time.
   */
  const lateHedge = useCallback((ctx = {}) => {
    const r = raceRun.current;
    const race = raceRef?.current;
    // Review 1.2.110: a hand pick made after the plan was set still wins (read at the due time).
    const picked = () => (typeof ctx.picked === 'function' ? ctx.picked() : Boolean(ctx.picked));
    const ready = () => {
      const q = raceRun.current;
      return race?.enabled && q.headId != null && !q.hedge && !hedgeUsed.current && !picked()
        && ctx.currentId?.() === q.headId;
    };
    const plan = (list) => {
      const head = list.find((s) => s.id === raceRun.current.headId);
      return head ? { head, ...latePlan(list, { head, alive: Boolean(ctx.alive?.()), dead: ctx.dead || new Set(), seen: raceRun.current.seen }) } : null;
    };
    if (!ready() || r.late) return;
    const first = plan(sourcesRef.current);
    if (!first || (!first.direct && !first.probe.length)) return;
    const token = r.token;
    const now = Date.now();
    const due = lateDueAt(r.headAt, now);
    try { console.info(`[race] late: ${first.direct ? first.direct.provider : first.probe.map((s) => s.provider).join(',')} beside ${first.head.provider}, due in ${due - now}ms`); } catch { /* log only */ }
    r.late = setTimeout(() => {
      const q = raceRun.current;
      if (q.token !== token) return;
      q.late = null;
      if (!ready()) return;
      const p = plan(sourcesRef.current);
      if (!p) return;
      if (p.direct) {
        // Rule 6: the head is slow, not dead: not marked, not reported.
        hedgeUsed.current = true;
        try { console.info(`[race] late ${p.direct.provider}: ${p.head.provider} shows no sign of life ${Date.now() - q.headAt}ms after its start`); } catch { /* log only */ }
        // The move names its head: if the row fails before a frame, the head plays again (lateReturn).
        if (race.onSwitch) race.onSwitch(p.direct, { lateFrom: p.head }); else q.play?.(p.direct);
        return;
      }
      if (!p.probe.length) { try { console.info(`[race] late none why=${p.why}`); } catch { /* log only */ } return; }
      startHedge(p.head, p.probe, race, q.headAt, q.play);
    }, Math.max(0, due - now));
  }, [raceRef]);

  /** The playing row got real media (useHls onMediaBytes): the hedge stands down for the head. */
  const hedgeHeadBytes = useCallback((id) => {
    const r = raceRun.current;
    if (r.hedge && id != null && id === r.headId) r.hedge.headBytes();
  }, []);

  /**
   * The playing row failed outright. The head's hedge takes it when it can:
   * `cont(row | null)` is called with the best proven row (at once, or on the
   * first proof) or null after RACE_MAX_MS, for the caller's failover. False:
   * not the hedge's, fail over now.
   */
  const hedgeHeadFailed = useCallback((id, cont) => {
    const r = raceRun.current;
    if (!r.hedge || id == null || id !== r.headId) return false;
    const token = r.token;
    return r.hedge.headFailed((winner, out = {}) => {
      if (raceRun.current.token !== token) return;
      raceRun.current.hedge = null;
      if (out.results) { raceResults.current = new Map(out.results); setSources((prev) => raceMark(prev, out.results)); }
      if (out.line) { try { console.info(out.line); } catch { /* log only */ } }
      if (winner) hedgeUsed.current = true;
      cont?.(winner || null);
    }) === true;
  }, []);

  /** The search gave up (45 s, no rows): drop the request so a late answer
   *  cannot start playback under the end card. Try again calls load(). */
  const stop = useCallback((reason) => {
    awaitingFresh.current = null;
    cancelRef.current?.(); cancelRef.current = null; cancelRace();
    setSourcesPending(false);
    setError(reason);
  }, []);

  return { requestKey, stream, sources, currentSource, currentSourceId, sourcesPending, morePending, error, serviceDown,
           sameNameFilm,
           mergeSources, replaceSource, replaceSources, requestedAt,
           load, switchSource, setError, stop, raceVerdict, hedgeHeadBytes, hedgeHeadFailed, lateHedge };
}
