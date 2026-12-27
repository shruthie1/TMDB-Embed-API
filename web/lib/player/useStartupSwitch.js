'use client';
import { useEffect, useRef } from 'react';
import { canFailOver } from './offlineRecovery';
import { bytesFlowing, SWITCH_FLOWING_MAX_MS, SWITCH_TICK_MS } from './switchFlow';
import { PROVEN_NO_FRAME_MS } from './startRace';
import { deadKey } from './deadSources';
import { noByteLimitMs } from './segmentLimit';

// A server-side validation only proves that bytes exist from the VM. On a
// user's device the first frame can still take 14-19s, especially when a
// provider's CDN route is slow. Once another validated source is already in
// hand, switch at startup instead of waiting for the mid-playback recovery
// ladder (which intentionally waits much longer for ordinary stalls).
//
// This is scoped to one stream and fires once. It never interrupts a source
// that has reached a playable readyState, and it does not start a new
// resolve; the alternate URL is already validated and in memory.
// Give the selected source enough time to receive its first media
// fragment on high-latency mobile/TV networks. Switching at 8s looked
// like provider flapping even when playback was about to start.
export const STARTUP_SWITCH_MS = 15000;
/** No picture and no other row to switch to: the start ends on the player's
 *  end card at this point instead of "Starting <server>" forever (owner
 *  2026-11-24). Rows that land before it are still switched to. */
export const STARTUP_GIVE_UP_MS = 45000;

/**
 * `restartKey` re-arms the window when the caller changes it. The player no
 * longer passes one: a direct row has no proxy retry to re-arm for (owner
 * decision 2026-12-26).
 *
 * Bytes still arriving at 15 s (a video `progress` event within
 * SWITCH_FLOW_GAP_MS) hold the switch, up to SWITCH_FLOWING_MAX_MS from the
 * start: a NetMirror mp4 has a 7.3 MB moov at the front and shows no metadata
 * on 4g until all of it is in. Same rule as the in-player switch (switchFlow).
 */
/**
 * Another row to switch to: any alive row but the one playing. A row is its id
 * (deadSources.deadKey), not its provider name: RRR 579974 (2026-12-26) had
 * MultiMovies rows only, and two more Telugu rows of that server never counted,
 * so this clock never fired and the stall ladder moved at 25 s. With no
 * `currentSourceIdRef` (older callers) a row of another provider counts, as before.
 */
export function startupAlternate(list, { currentId = null, currentProvider = null, dead = null } = {}) {
  return (list || []).find((s) => s?.masterUrl
    && (currentId != null ? deadKey(s) !== currentId : s.provider !== currentProvider)
    && !dead?.has(deadKey(s))) || null;
}

export default function useStartupSwitch({ stream, restartKey = 0, videoRef, usedRef, startedRef,
  sourceListRef, currentSourceRef, currentSourceIdRef = null, deadRef = null, recoverBySwitchingRef, giveUpRef = null, isProven = null, isHeld = null,
  segmentTimeoutMs = null }) {
  // Read at each check: the row's value can land after the stream does.
  const segLimit = useRef(segmentTimeoutMs);
  segLimit.current = segmentTimeoutMs;
  useEffect(() => {
    if (!stream) return undefined;
    const startedAt = Date.now();
    // A server whose record sets segmentTimeoutMs (OneTouchTV 35 s) is not
    // switched away before that limit: max(base, limit), as the app's hardMs.
    const switchMs = () => noByteLimitMs(segLimit.current, STARTUP_SWITCH_MS);
    const giveUpMs = () => noByteLimitMs(segLimit.current, STARTUP_GIVE_UP_MS);
    // RACE-SPEC.md: a row PROVEN in the start race that shows no frame within
    // PROVEN_NO_FRAME_MS is left, bytes or not. With no other row to go to it
    // keeps today's patience (the checks below, give-up at 45 s).
    const proven = Boolean(isProven?.());
    let lastProgressAt = 0;
    const v0 = videoRef.current;
    const onProgress = () => { lastProgressAt = Date.now(); };
    v0?.addEventListener('progress', onProgress);
    let timer = null;
    const check = () => {
      const v = videoRef.current;
      if (usedRef.current || startedRef.current || !v
          || v.readyState >= 3 || !sourceListRef.current.length) return;
      const now = Date.now();
      const alt = () => startupAlternate(sourceListRef.current, {
        currentId: currentSourceIdRef?.current ?? null,
        currentProvider: currentSourceRef.current,
        dead: deadRef?.current || null,
      });
      const other = alt();
      // Held (viewer paused, play() refused): no frame is expected, so the
      // proven rule waits; the checks below are unchanged.
      if (proven && other && !isHeld?.() && canFailOver(globalThis.navigator?.onLine)) {
        usedRef.current = true;
        recoverBySwitchingRef.current?.('startup: proven, no frame');
        return;
      }
      if (now - startedAt < switchMs()) { timer = setTimeout(check, switchMs() - (now - startedAt)); return; }
      if (now - startedAt < SWITCH_FLOWING_MAX_MS && bytesFlowing({ since: startedAt, lastProgressAt, now })) {
        timer = setTimeout(check, SWITCH_TICK_MS);
        return;
      }
      const alternate = alt();
      if (!canFailOver(globalThis.navigator?.onLine)) return;
      if (!alternate) {
        // Nothing to switch to yet: keep watching for a late row, and end the
        // start at STARTUP_GIVE_UP_MS (bytes still flowing or not).
        if (!giveUpRef) return;
        if (now - startedAt < giveUpMs()) { timer = setTimeout(check, SWITCH_TICK_MS); return; }
        usedRef.current = true;
        giveUpRef.current?.('startup give-up');
        return;
      }
      usedRef.current = true;
      recoverBySwitchingRef.current?.('startup timeout');
    };
    timer = setTimeout(check, proven ? PROVEN_NO_FRAME_MS : STARTUP_SWITCH_MS);
    return () => { clearTimeout(timer); v0?.removeEventListener('progress', onProgress); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, restartKey]);
}
