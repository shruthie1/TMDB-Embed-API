import { useCallback, useMemo, useRef } from 'react';
import { PLAY_RESET_MS } from './switchRules';

/**
 * A viewer's server pick either lands or goes back to what was playing.
 *
 * Before this, a pick that failed (a 403 on the new master, a manifest that
 * never loaded, a provider that never produced a frame) went to the generic
 * paths: onFatal's 403 branch jumped to whichever source came FIRST in the
 * list, and the others raised the full-screen error. Either way the viewer
 * lost the server they were watching, and the menu's tick no longer matched
 * anything they had chosen.
 *
 * Usage, from Player.jsx:
 *   begin(prev, label)  just before a MANUAL switch. `prev` is a playable
 *                       snapshot of what is on screen now ({ id, provider,
 *                       masterUrl, ... , at: seconds }).
 *   landed()            the new stream decoded its first frame. The way back
 *                       stays: one frame is not play (the app's manualFallback).
 *   played(ms)          real play on the pick so far. At PLAY_RESET_MS the
 *                       pick stands and the way back ends.
 *   drop()              an automatic advance replaces the way back.
 *   fail()              any failure signal. Returns true when it reverted, so
 *                       the caller skips its generic handling.
 *
 * `revert(prev, target)` re-plays the snapshot (`target`: the row picked); `onRevert(message)` shows the short
 * inline notice. Both are read through a ref so the returned callbacks stay
 * stable and can be listed in dependency arrays without re-runs.
 */
export function useSwitchGuard({ revert, onRevert }) {
  const pending = useRef(null);
  const cb = useRef({ revert, onRevert });
  cb.current = { revert, onRevert };

  // `target`: the row picked, handed back to revert so the caller can note it.
  const begin = useCallback((prev, label, target = null) => {
    // Nothing playable to go back to (first load): nothing to guard.
    pending.current = prev?.masterUrl ? { prev, label: label || 'That server', target } : null;
  }, []);

  const landed = useCallback(() => { if (pending.current) pending.current.framed = true; }, []);
  // Counted only once the pick has a frame: play of the old stream before the switch is not the pick's.
  const played = useCallback((ms) => { if (pending.current?.framed && ms >= PLAY_RESET_MS) pending.current = null; }, []);
  const drop = useCallback(() => { pending.current = null; }, []);

  const fail = useCallback(() => {
    const p = pending.current;
    if (!p) return false;
    pending.current = null;
    cb.current.revert?.(p.prev, p.target);
    const back = p.prev.label || p.prev.provider || 'the previous server';
    cb.current.onRevert?.(`${p.label} ${p.framed ? 'stopped' : 'did not load'}. Back on ${back}.`);
    return true;
  }, []);

  const isPending = useCallback(() => pending.current != null, []);

  // One stable object, so callers can list it as a dependency.
  return useMemo(() => ({ begin, landed, played, drop, fail, isPending }),
    [begin, landed, played, drop, fail, isPending]);
}

export default useSwitchGuard;
