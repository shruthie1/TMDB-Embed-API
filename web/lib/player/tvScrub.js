// TV remote scrub, one controller for every TV key that moves the film:
// Left/Right on the seek bar, Left/Right with the bar hidden, the media
// Rewind and FastForward keys, and the arrows on the native-controls path.
//
// User rule (2026-12-25): while a seek key is held the film keeps playing.
// No pause, no seek, no buffering, no mute until the key is released. Only
// the marker, the time label and the preview move. The seek happens once,
// SCRUB_SETTLE_MS after the last keyup, so quick taps join into one seek.
// The settle timer starts on keyup only: a remote that sends slow repeats,
// or none at all, can never let it run out while the key is down.
//
// OK during a scrub commits after OK's own keyup. Back cancels and leaves the
// film where it is. A lost keyup (blur, hidden page) while a key is down
// cancels without a seek. APK mirror: PlayerRemote TvScrub (same rules).

import { SEEK_REPEAT_MS, seekStepSecs } from '../tvKeys';

/** Remote scrub: ms after the last keyup before the seek happens. */
export const SCRUB_SETTLE_MS = 700;

const LEFT = { ArrowLeft: true, MediaRewind: true };
const RIGHT = { ArrowRight: true, MediaFastForward: true };
const CODES = { 412: 'left', 417: 'right' };

/** 'left' | 'right' for a key that scrubs (arrows, media Rewind/FastForward), else null. */
export function scrubDir(e) {
  if (!e) return null;
  if (LEFT[e.key]) return 'left';
  if (RIGHT[e.key]) return 'right';
  return CODES[e.keyCode] || null;
}

/** 1:02:03 or 4:05, the bar's clock format. */
export function clockText(sec) {
  const t = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}

/** OK commits a scrub only with no overlay: on the next-episode card or an open menu, OK is theirs (APK okTakesScrub). */
export function okTakesScrub(active, overlay) { return Boolean(active) && !overlay; }

const isOk = (e) => e && (e.key === 'Enter' || e.keyCode === 13);

/**
 * @param {{ getTime: () => number, getDuration: () => number, seek: (t: number) => void,
 *           now?: () => number, setTimer?: Function, clearTimer?: Function }} deps
 */
export function createTvScrub(deps) {
  const now = deps.now || (() => Date.now());
  const setTimer = deps.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer || ((id) => clearTimeout(id));
  const listeners = new Set();
  let s = { active: false, target: 0 };
  let held = null;       // the dir whose key is down
  let okHeld = false;    // OK pressed during a scrub, waiting for its keyup
  let start = 0, last = 0;
  let timer = null;
  let blind = false;     // length unknown: one plain 10 s step per press, seek on keyup
  let bound;             // the request (title/season/episode) the scrub belongs to

  const emit = () => { for (const fn of listeners) fn(s); };
  const stopTimer = () => { if (timer != null) clearTimer(timer); timer = null; };
  const end = () => { stopTimer(); held = null; okHeld = false; blind = false; s = { active: false, target: s.target }; emit(); };

  const api = {
    get active() { return s.active; },
    get target() { return s.target; },
    get held() { return held; },
    state: () => s,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** A scrub key went down. Returns true when the target moved. */
    press(dir, { repeat = false } = {}) {
      if (dir !== 'left' && dir !== 'right') return false;
      const dur = deps.getDuration();
      stopTimer();                           // a new keydown cancels the pending seek
      const t = now();
      if (!s.active) { s = { active: true, target: deps.getTime() }; start = t; last = 0; }
      if (!(dur > 0)) {
        // Length unknown (APK scrubStep): the viewer cannot see where a hold
        // would land, so each press is one 10 s step, repeats add nothing,
        // and the seek happens on keyup with no settle wait.
        blind = true;
        const fresh = !repeat || held !== dir;
        held = dir;
        if (!fresh) return false;
        s = { active: true, target: Math.max(0, s.target + seekStepSecs(0) * (dir === 'right' ? 1 : -1)) };
        emit();
        return true;
      }
      blind = false;
      if (!repeat || held !== dir) start = t;  // a fresh press restarts the hold clock
      else if (t - last < SEEK_REPEAT_MS) { held = dir; return false; }
      held = dir;
      last = t;
      const d = seekStepSecs(t - start) * (dir === 'right' ? 1 : -1);
      s = { active: true, target: Math.max(0, Math.min(dur - 1, s.target + d)) };
      emit();
      return true;
    },

    /** A key came up. Only the held scrub key starts the settle; OK's keyup commits. */
    release(e) {
      if (!s.active) return false;
      if (okHeld && isOk(e)) { api.commit(); return true; }
      const dir = scrubDir(e);
      if (!dir || dir !== held) return false;
      held = null;
      stopTimer();
      if (okHeld) return true;
      if (blind) { api.commit(); return true; }
      timer = setTimer(() => { timer = null; api.commit(); }, SCRUB_SETTLE_MS);
      return true;
    },

    /** OK went down. During a scrub (and no overlay) it is consumed and commits on its keyup. */
    ok({ overlay = false } = {}) {
      if (!okTakesScrub(s.active, overlay)) return false;
      stopTimer();
      okHeld = true;
      return true;
    },

    /** Seek to the target now and end the scrub. */
    commit() {
      if (!s.active) return false;
      const t = s.target;
      end();
      deps.seek(t);
      return true;
    },

    /** Back: end the scrub, the film stays where it is. */
    cancel() {
      if (!s.active) return false;
      end();
      return true;
    },

    /**
     * Focus or the page went away. A key still down will never send its keyup,
     * so cancel without a seek. A released scrub waiting on its settle commits.
     */
    lost() {
      if (!s.active) return false;
      if (held || okHeld) return api.cancel();
      return api.commit();
    },

    /**
     * The film (title, season, episode) the scrub belongs to (APK TvScrub.bind).
     * A new one cancels a pending scrub, so episode 2 never jumps to a time
     * picked on episode 1. True when one was cancelled.
     */
    bind(request) {
      if (request === bound) return false;
      bound = request;
      return api.cancel();
    },

    dispose() { stopTimer(); listeners.clear(); },
  };
  return api;
}
