'use client';
import { useCallback, useRef } from 'react';
import { isTv } from './dpad';

/**
 * Play/Resume holds focus on the title page (owner 2026-11-24: "focus on play
 * and resume buttons on loading").
 *
 * The skeleton, the loaded hero and the route's loading boundary each render
 * their own Play button, so React swaps the node when the record lands and
 * focus fell to <body>: measured on chtrm2 with the title API held 4 s, the
 * TV page sat on BODY for the whole skeleton and Dpad.jsx's 3 s poll only
 * caught the loaded Play afterwards; desktop never focused it.
 *
 * Each Play claims focus from its ref callback, in the same commit that
 * removed the old one, so no frame paints without it. It only takes focus that nobody
 * holds (body) or another Play holds: a viewer who moved to Back stays there.
 * Never on a touch phone: a coarse pointer gets no programmatic focus.
 */
export const PLAY_ATTR = 'data-play-focus';

export function mayAutoFocus() {
  if (typeof window === 'undefined') return false;
  if (isTv()) return true;
  try { return !window.matchMedia('(pointer: coarse)').matches; } catch { return true; }
}

/**
 * Places a viewer chose on purpose, which Play never takes focus from: the
 * side menu, an open dialog, a text field.
 */
function heldOnPurpose(a) {
  if (!a || a === document.body) return false;
  if (a.closest?.('[data-nav]')) return true;
  if (a.closest?.('[role="dialog"]')) return true;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || !!a.isContentEditable;
}

/**
 * Focus `el` when focus is free (body) or on another Play. A viewer who moved
 * anywhere real (Back, a card below, a field) keeps it (review 2026-12-25; APK
 * DetailFocus.focusOnLoad).
 *
 * `landing`: the first Play of this title, attaching as the title lands. On a
 * TV it takes focus from anything the viewer could only have reached BEFORE
 * the title landed (a key pressed during the skeleton), except the side menu,
 * a dialog or a text field (coordinator 2026-12-25, same rule as the APK).
 *
 * Off a TV it never scrolls. A viewer who scrolled while the page loaded is
 * reading: Play takes no focus then, on screen or not, because Space (scroll
 * down) would start the film (measured: 2 of 3 titles, Play still on screen).
 * On a page nobody scrolled, Play may sit below the fold while the layout
 * settles, and still takes focus. On a TV Play is brought into view.
 */
export function claimPlay(el, { landing = false } = {}) {
  if (!el || !el.isConnected || !mayAutoFocus()) return false;
  const a = document.activeElement;
  const tv = isTv();
  const free = !a || a === document.body || a === el || a.hasAttribute?.(PLAY_ATTR);
  if (!free && !(landing && tv && !heldOnPurpose(a))) return false;
  // Only while the page is in front: the player dialog owns focus.
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false;
  if (a !== el) {
    const r = el.getBoundingClientRect();
    const off = r.top < 0 || r.bottom > window.innerHeight;
    if (!tv && window.scrollY > 0 && (landing || off)) return false;
    el.focus({ preventScroll: true });
    if (tv && off) el.scrollIntoView?.({ block: 'nearest' });
  }
  return document.activeElement === el;
}

/**
 * A ref callback for a Play button: claims focus each time a new node
 * attaches. The first node for a title (`key`) claims as the landing; once
 * Play has held focus for that title, later nodes only take free focus, so a
 * viewer who moved on is never pulled back. `ref.node.current` holds the
 * node, for a later claimPlay().
 */
export function usePlayFocus(key) {
  const node = useRef(null);
  const landed = useRef(null);
  const ref = useCallback((el) => {
    node.current = el;
    if (!el) return;
    const landing = landed.current !== key;
    landed.current = key;
    claimPlay(el, { landing });
  }, [key]);
  ref.node = node;
  return ref;
}
