'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createTvScrub } from './tvScrub';

/** Focus is on a card or dialog over the film (Next episode, an error): OK is its. */
function inDialog() {
  const el = typeof document === 'undefined' ? null : document.activeElement;
  // Not [role="dialog"]: the whole player is one. Its cards are .overlay.
  return Boolean(el?.closest?.('.overlay, [role="alertdialog"], [role="menu"]'));
}

/** Remote Back on every TV this app knows (Player.jsx isBack, the same list). */
export function isRemoteBack(e) {
  return !!e && (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'BrowserBack'
    || e.key === 'GoBack' || e.key === 'MediaStop' || e.keyCode === 461 || e.keyCode === 10009
    || e.keyCode === 8 || e.keyCode === 413);
}

/**
 * The player's one TV scrub (lib/player/tvScrub.js) and the window wiring
 * every path shares: keyup settles it, OK during a scrub waits for its own
 * keyup, Back cancels it, and a lost keyup (window blur, hidden page) while
 * a key is down cancels it without a seek.
 *
 * Call it before the player's own keydown effect: both listen on window in
 * the capture phase, and this one must see Back and OK first so a scrub's
 * Back does not also hide the bar or leave the film.
 *
 * `request` names the film (title, season, episode): a new one cancels a
 * pending scrub, so it never lands on the next episode (the player is not
 * remounted). A source switch in the same film keeps it. `overlay()` says a
 * card or menu is open: OK is then theirs, never a commit.
 */
export function useTvScrub({ videoRef, onCommit, request = null, overlay = null }) {
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const scrub = useMemo(() => createTvScrub({
    getTime: () => videoRef.current?.currentTime || 0,
    getDuration: () => videoRef.current?.duration || 0,
    seek: (t) => {
      const v = videoRef.current;
      if (!v) return;
      v.currentTime = t;
      v.play?.()?.catch?.(() => {});
      commitRef.current?.(t);
    },
  }), [videoRef]);

  useEffect(() => {
    const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const down = (e) => {
      if (!scrub.active) return;
      if (isRemoteBack(e)) { scrub.cancel(); stop(e); return; }
      if ((e.key === 'Enter' || e.keyCode === 13) && scrub.ok({ overlay: Boolean(overlayRef.current?.()) || inDialog() })) stop(e);
    };
    const up = (e) => { if (scrub.release(e)) e.preventDefault(); };
    const lost = () => scrub.lost();
    const vis = () => { if (document.hidden) scrub.lost(); };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', lost);
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', lost);
      document.removeEventListener('visibilitychange', vis);
      scrub.cancel();
    };
  }, [scrub]);
  // A new title or episode ends a pending scrub, visibly (the marker goes) and logged.
  useEffect(() => {
    if (scrub.bind(request)) { try { console.info(`[scrub] cancelled: new request ${request}`); } catch { /* log only */ } }
  }, [scrub, request]);
  useEffect(() => () => scrub.dispose(), [scrub]);
  return scrub;
}

/** The scrub's { active, target }, re-rendered on change. */
export function useTvScrubState(scrub) {
  const [st, setSt] = useState(() => scrub.state());
  useEffect(() => scrub.subscribe(setSt), [scrub]);
  return st;
}
