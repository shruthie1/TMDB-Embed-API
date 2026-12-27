'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LINK_RECHECK_MS } from './linkCheck';
import { noByteLimitMs } from './segmentLimit';
import { createStallClock, STALL_TICK_MS } from './switchRules';

/**
 * The stall ladder. Owns `stallStage`; nothing else writes it.
 *
 *   0-2.5s   silent      — invisible; most stalls end here
 *   2.5s     buffering   — acknowledge it, nothing more
 *   12s      recovering  — nudge hls.js to reload the level in place
 *   25s      switching   — fail over to another source (up to twice)
 *   40s      stuck       — offer the manual escape hatch
 *
 * Tuned down from 20/38/55s on 2026-11-16. Every stage gates on fragment
 * progress (rule 1 below), so a slow-but-moving stream is never cut; a stream
 * with no bytes for 25s is dead, and the alternate is already validated.
 * A source that never started fails over too, flagged `startup: true` so the
 * player switches but does not start a fresh resolve for it.
 *
 * Two rules came from real defects and must not be relaxed:
 *
 * 1. Every stage gates on fragment PROGRESS, not elapsed time. An 8s timer
 *    aborted healthy 6-10s segment fetches, and each abort discarded a partial
 *    transfer - playback could never start. If bytes arrived recently the
 *    stream is slow, not stuck.
 * 2. A stall fires `waiting` repeatedly. Restarting the ladder on each one
 *    meant the later stages never came due and the manual escape hatch never
 *    appeared, stranding the viewer mid-stall.
 * 3. A request START is not progress once a request has FAILED since the last
 *    bytes. hls.js retrying a segment a host resets emits FRAG_LOADING every
 *    ~2 s, and counting that held the ladder on 'buffering' forever: 232 s,
 *    118 requests for one segment, no switch (headless Chrome 2026-12-26,
 *    fcxmb.com reset mid-film; same on d2d06ee).
 *
 * 4. After the row PLAYED (its first `playing`), the app's stall clock applies
 *    (lib/player/switchRules.js, StallSwitch.kt): the time spent waiting while
 *    the viewer wants play counts, and only PLAY_RESET_MS of real play (the
 *    play position) ends a stall. A `playing` or `canplay` event does not
 *    restart it, and recent bytes do not hold the switch: a row trickling
 *    bytes below real time played 100 ms bursts for minutes (pvh s03c). Pause,
 *    a hidden tab and an outage do not count; a seek starts from zero. The
 *    switch reports `bytesCame`, and the player keeps the last row then
 *    (its callback answers false). Before the first play the ladder below
 *    runs as it was, gated on bytes (a server's segment limit, OneTouchTV 35 s).
 *
 * A failure with no HTTP status is either the host or the viewer's own link.
 * `linkUp` (lib/player/linkCheck.js) asks our origin which: link up = the
 * host, switch (at 2.5 s when requests keep failing, else at 25 s); link down
 * = blame no server, hold on 'recovering', check again every LINK_RECHECK_MS,
 * and resume the same server when the link answers.
 */
export const STAGES = { buffering: 2500, recovering: 12000, switching: 25000, stuck: 40000 };

/**
 * The ladder for a row whose server record sets segmentTimeoutMs (OneTouchTV
 * 35 s: its first segment byte comes at about 30 s). The nudge aborts the
 * pending segment, and the switch sends a failure report, so neither comes
 * before that limit: max(base, limit), as the app (PlayPolicy.stallMs). A row
 * without it keeps STAGES.
 */
export function stagesFor(segmentTimeoutMs) {
  const recovering = noByteLimitMs(segmentTimeoutMs, STAGES.recovering);
  const switching = noByteLimitMs(segmentTimeoutMs, STAGES.switching);
  return { buffering: STAGES.buffering, recovering, switching,
    stuck: Math.max(STAGES.stuck, switching + (STAGES.stuck - STAGES.switching)) };
}
const PROGRESS_WINDOW_MS = 6000;
// Failed requests since the last bytes that, with a stall, prove the host is
// failing (hls.js retries a fragment about every 2 s): checked at 'buffering'.
const HOST_FAILURES = 3;

export function useRecovery({ videoRef, hlsRef, stream, onReResolve, online = true, titleKey, linkUp = null, segmentTimeoutMs = null }) {
  const [stallStage, setStallStage] = useState(null);
  // A boolean, not a timestamp: `stallSince` was tested for truthiness, so
  // a Date.now() of 0 read as 'not stalling' and every repeated `waiting`
  // wiped the timers - the ladder restart this guard exists to prevent.
  const stalling = useRef(false);
  // null = no fragment has ever loaded. Distinguishing that from a recent
  // load matters: 0 would read as 'downloading' at startup and pin the
  // ladder on 'buffering' forever.
  const fragProgress = useRef(null);
  // Last request start, and requests failed since the last bytes (rule 3).
  const loadingAt = useRef(null);
  const failsSinceBytes = useRef(0);
  const link = useRef(linkUp);
  link.current = linkUp;
  const segLimit = useRef(segmentTimeoutMs);
  segLimit.current = segmentTimeoutMs;
  const reResolves = useRef(0);
  const cb = useRef(onReResolve);
  cb.current = onReResolve;
  // While offline the ladder holds at 'switching': an outage is not a dead
  // source, and failing over then marked every source dead.
  const onlineRef = useRef(online);
  onlineRef.current = online;
  // Set by the ladder effect: restarts a stall's ladder from zero.
  const restart = useRef(null);
  // The row played on this stream (its first `playing`): the mid-play clock applies (rule 4).
  const playedOnce = useRef(false);

  /** Real bytes arrived (hls.js FRAG_LOADED, FRAG_BUFFERED). */
  const noteProgress = useCallback(() => { fragProgress.current = Date.now(); failsSinceBytes.current = 0; }, []);
  /** A request started (hls.js FRAG_LOADING): progress only while none has failed since the last bytes. */
  const noteLoading = useCallback(() => { loadingAt.current = Date.now(); }, []);
  /** A request failed (hls.js ERROR on a load). */
  const noteLoadError = useCallback(() => { failsSinceBytes.current += 1; }, []);
  /** The viewer's link came back: failures from before it are not the server's. */
  const noteLinkBack = useCallback(() => { failsSinceBytes.current = 0; }, []);

  // A new stream starts a fresh ladder. The stall latch used to survive a
  // stream swap that did not call clearStall (resolve.load(true), a revert),
  // so the next stream's `waiting` returned early, no timer was armed, and a
  // dead re-resolved stream showed the spinner forever.
  //
  // The re-resolve cap is NOT reset here: a re-resolve itself swaps the
  // stream, so a per-stream count never reached 2 and a dead upstream ran a
  // refresh=1 fan-out every 25s forever. It resets on a new title, or when a
  // stream really plays (`playing`).
  useEffect(() => {
    stalling.current = false;
    playedOnce.current = false;
    setStallStage(null);
    failsSinceBytes.current = 0;
    loadingAt.current = null;
  }, [stream]);
  useEffect(() => { reResolves.current = 0; }, [titleKey]);

  // Connection back during a held stall: resume this server in place and run
  // the ladder again from zero.
  useEffect(() => {
    if (!online) return;
    failsSinceBytes.current = 0;             // failed while offline: not the server's
    if (!stalling.current) return;
    try { hlsRef.current?.startLoad(); } catch { /* torn down */ }
    restart.current?.();
  }, [online, hlsRef]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const timers = [];
    const clearAll = () => { timers.forEach(clearTimeout); timers.length = 0; };
    const recent = (t) => t !== null && Date.now() - t < PROGRESS_WINDOW_MS;
    const downloading = () => recent(fragProgress.current)
      || (failsSinceBytes.current === 0 && recent(loadingAt.current));
    // One ladder run; a stale async link check (stream swap, stall over) is dropped.
    let run = 0;
    let holding = false;
    const nudge = () => { try { hlsRef.current?.startLoad(); } catch { /* torn down */ } };

    const switchNow = () => {
      const started = v.currentTime > 0.5;
      if (reResolves.current < 2) {
        reResolves.current += 1;
        setStallStage('switching');
        cb.current?.({ startup: !started });
      } else {
        setStallStage('stuck');
      }
    };
    const askLink = async () => {
      if (!onlineRef.current) return false;
      if (typeof link.current !== 'function') return true;   // no check given: as before
      try { return Boolean(await link.current()); } catch { return false; }
    };
    // The link is down: blame no server. Check again until it answers, then
    // resume this server in place and judge the stall from zero.
    const hold = (mine) => {
      holding = true;
      setStallStage('recovering');
      timers.push(setTimeout(async () => {
        const up = await askLink();
        if (mine !== run) return;
        if (!up) { hold(mine); return; }
        holding = false;
        failsSinceBytes.current = 0;         // failed while the link was down
        nudge();
        restart.current?.();
      }, LINK_RECHECK_MS));
    };
    const decide = (mine, up) => {
      if (mine !== run || !stalling.current) return;
      if (downloading()) { setStallStage('buffering'); return; }
      if (!up) { hold(mine); return; }
      clearAll();
      switchNow();
      timers.push(setTimeout(() => { if (mine === run && !downloading()) setStallStage('stuck'); },
        STAGES.stuck - STAGES.switching));
    };

    // Requests fail and nothing arrives: the host or the link?
    // With no check given the answer is synchronous, as the ladder always was.
    const judge = (mine) => {
      if (typeof link.current !== 'function') { decide(mine, onlineRef.current); return; }
      askLink().then((up) => decide(mine, up));
    };
    const on = () => {
      if (stalling.current) return;            // already climbing
      stalling.current = true;
      clearAll();
      holding = false;
      const mine = ++run;

      // A slow link buffers longer as a matter of course, so wait longer
      // before calling it a failure.
      const kbps = hlsRef.current?.bandwidthEstimate
        ? hlsRef.current.bandwidthEstimate / 1000 : null;
      const patience = kbps && kbps < 2000 ? 1.6 : 1;
      const at = stagesFor(segLimit.current);

      timers.push(setTimeout(() => {
        setStallStage('buffering');
        // Rule 3: requests keep failing and nothing arrives. Ask the link now
        // rather than waiting out the ladder.
        if (failsSinceBytes.current >= HOST_FAILURES && !downloading() && onlineRef.current) judge(mine);
      }, at.buffering * patience));

      // No nudge when it would fall due with the switch (a server limit of
      // 25 s or more): its new request counts as progress and held the switch
      // of a dead row until the 45 s give-up (headless case F, 2026-12-27).
      if (at.recovering < at.switching) timers.push(setTimeout(() => {
        if (holding) return;
        if (downloading()) { setStallStage('buffering'); return; }
        setStallStage('recovering');
        nudge();
      }, at.recovering * patience));

      timers.push(setTimeout(() => {
        if (holding) return;
        if (downloading()) { setStallStage('buffering'); return; }
        if (!onlineRef.current) { setStallStage('switching'); return; }  // hold
        judge(mine);
      }, at.switching * patience));

      timers.push(setTimeout(() => {
        if (holding || !onlineRef.current) return;          // held
        if (!downloading()) setStallStage('stuck');
      }, at.stuck * patience));
    };
    const off = () => { clearAll(); run += 1; holding = false; stalling.current = false; setStallStage(null); };

    // ---- Rule 4: the mid-play stall clock, once the row has played. ----
    const clock = createStallClock();
    let waitingNow = false;
    let tick = null;
    let fired = {};
    let midAt = null;
    const stopTick = () => { if (tick) clearInterval(tick); tick = null; };
    const fromZero = () => { clock.reset(); fired = {}; midAt = null; };
    const midSwitch = () => {
      if (reResolves.current >= 2) { setStallStage('stuck'); return; }
      const kept = cb.current?.({ startup: false, bytesCame: clock.grew }) === false;
      if (kept) { setStallStage('buffering'); fromZero(); return; }
      reResolves.current += 1;
      setStallStage('switching');
    };
    const midJudge = (mine) => {
      const go = (up) => {
        if (mine !== run || !playedOnce.current) return;
        // The link is down: blame no server, judge again from zero when it answers.
        if (!up) { setStallStage('recovering'); fromZero(); return; }
        midSwitch();
      };
      if (typeof link.current !== 'function') { go(onlineRef.current); return; }
      askLink().then(go);
    };
    const midTick = () => {
      const counting = clock.counting;
      const hidden = typeof document !== 'undefined' && document.hidden;
      const stalled = waitingNow && !v.paused && onlineRef.current && !hidden;
      const w = clock.tick({ stalled, positionS: v.currentTime, bytesAt: fragProgress.current, now: Date.now() });
      if (counting && !clock.counting) {           // real play ended the stall
        fired = {}; midAt = null; reResolves.current = 0;
        if (!waitingNow) { stopTick(); return; }
      }
      if (!stalled) return;
      if (!midAt) {
        const kbps = hlsRef.current?.bandwidthEstimate ? hlsRef.current.bandwidthEstimate / 1000 : null;
        const patience = kbps && kbps < 2000 ? 1.6 : 1;
        const at = stagesFor(segLimit.current);
        midAt = { buffering: at.buffering * patience, recovering: at.recovering * patience,
          switching: at.switching * patience, stuck: at.stuck * patience, nudge: at.recovering < at.switching };
      }
      const mine = run;
      if (!fired.buffering && w >= midAt.buffering) {
        fired.buffering = true;
        setStallStage('buffering');
        if (failsSinceBytes.current >= HOST_FAILURES && !downloading()) { fired.switching = true; midJudge(mine); return; }
      }
      // The nudge aborts the pending request: not while bytes still come (rule 1).
      if (midAt.nudge && !fired.recovering && w >= midAt.recovering && !downloading()) {
        fired.recovering = true;
        setStallStage('recovering');
        nudge();
      }
      if (!fired.switching && w >= midAt.switching) { fired.switching = true; midJudge(mine); return; }
      if (fired.switching && !fired.stuck && w >= midAt.stuck) { fired.stuck = true; setStallStage('stuck'); }
    };
    const startTick = () => { if (!tick) tick = setInterval(midTick, STALL_TICK_MS); };
    const midOn = () => { waitingNow = true; startTick(); };

    restart.current = () => {
      if (playedOnce.current) { fromZero(); return; }
      clearAll(); stalling.current = false; on();
    };
    const waiting = () => (playedOnce.current ? midOn() : on());
    const played = () => {
      reResolves.current = playedOnce.current ? reResolves.current : 0;
      if (!playedOnce.current) { playedOnce.current = true; off(); return; }
      waitingNow = false;
      setStallStage(null);
    };
    const canplay = () => { if (!playedOnce.current) off(); };
    const seeking = () => { if (playedOnce.current) { fromZero(); setStallStage(null); } };

    v.addEventListener('waiting', waiting);
    v.addEventListener('stalled', waiting);
    v.addEventListener('playing', played);
    v.addEventListener('canplay', canplay);
    v.addEventListener('seeking', seeking);
    return () => {
      clearAll();
      stopTick();
      run += 1;                                // a link check still out is dropped
      restart.current = null;
      v.removeEventListener('waiting', waiting); v.removeEventListener('stalled', waiting);
      v.removeEventListener('playing', played); v.removeEventListener('canplay', canplay);
      v.removeEventListener('seeking', seeking);
    };
  }, [stream, videoRef, hlsRef]);

  const clearStall = useCallback(() => {
    stalling.current = false;
    setStallStage(null);
  }, []);

  return { stallStage, noteProgress, noteLoading, noteLoadError, noteLinkBack, clearStall, STAGES };
}

// hls.js load errors the ladder counts (rule 3): a request that got no media.
const LOAD_ERRORS = new Set(['fragLoadError', 'fragLoadTimeOut', 'levelLoadError', 'levelLoadTimeOut',
  'manifestLoadError', 'manifestLoadTimeOut', 'audioTrackLoadError', 'audioTrackLoadTimeOut']);

/**
 * Feed the ladder from hls.js load events: bytes (FRAG_LOADED, FRAG_BUFFERED),
 * request starts (FRAG_LOADING) and failed loads (ERROR). Returns the unsubscribe.
 */
export function watchHlsLoads(h, recovery) {
  const bytes = () => recovery.noteProgress();
  const loading = () => recovery.noteLoading?.();
  const failed = (_e, data) => { if (LOAD_ERRORS.has(data?.details)) recovery.noteLoadError?.(); };
  const subs = [['hlsFragLoading', loading], ['hlsFragLoaded', bytes], ['hlsFragBuffered', bytes], ['hlsError', failed]];
  for (const [ev, fn] of subs) h.on(ev, fn);
  return () => { try { for (const [ev, fn] of subs) h.off(ev, fn); } catch { /* torn down */ } };
}
