/**
 * Caption geometry, matched to the HubCloud player study
 * (docs/diagnostics/2026-12-19-hubcloud-player-study.md, section 3).
 *
 * Size and offset are fractions of the PICTURE height, so a caption keeps its
 * proportion in a small window, in fullscreen and on a TV. The picture box is
 * what .cue-layer is sized to (see pictureBox in useCueOverlay.js).
 */

/** Text height as a fraction of picture height. */
export const CUE_SIZE = { desktop: 0.0266, phone: 0.042 };
/** px floor per device class, and one shared ceiling. */
const FLOOR = { desktop: 11, phone: 13 };
const CEIL = 96;
/** Resting gap under the caption, as a fraction of picture height. */
export const CUE_BOTTOM = 0.08;
/** Clearance above the control bar while it is shown. */
export const CUE_BAR_GAP = 12;
/** A cue never paints more than this many lines. */
export const CUE_MAX_LINES = 2;

/** A touch device whose short side is 600px or less. A TV is never a phone. */
export function isPhoneCaptions({ coarse, viewW, viewH, tv = false }) {
  if (tv || !coarse) return false;
  return Math.min(viewW, viewH) <= 600;
}

/** Same test, read from the live window. */
export function isPhoneCaptionsNow(tv = false) {
  if (typeof window === 'undefined') return false;
  const coarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  return isPhoneCaptions({ coarse, viewW: window.innerWidth, viewH: window.innerHeight, tv });
}

/** Base caption size in px for a picture this tall, before the viewer's preset. */
export function cueFontPx(height, { phone }) {
  const kind = phone ? 'phone' : 'desktop';
  return Math.min(CEIL, Math.max(FLOOR[kind], height * CUE_SIZE[kind]));
}

/**
 * How much of the control bar covers the picture. 0 when the bar is hidden or
 * does not reach the picture. Capped at 40% so a short picture never pushes
 * the caption out of frame.
 */
export function cueLiftPx({ layer, bar, visible }) {
  if (!visible) return 0;
  const overlap = Math.max(0, layer.bottom - bar.top);
  return Math.min(overlap, layer.height * 0.4);
}

/** Gap under the caption: 8% of the picture, or clear of the bar when it covers more. */
export function cueBottomPx(height, lift) {
  const rest = height * CUE_BOTTOM;
  return lift > 0 ? Math.max(rest, lift + CUE_BAR_GAP) : rest;
}

/**
 * Fold any line past the cap into the last kept line. Text and italics stay:
 * a caption must never lose words to fit the cap.
 */
export function capCueLines(lines, max = CUE_MAX_LINES) {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max - 1);
  const tail = [];
  for (const line of lines.slice(max - 1)) {
    if (tail.length && line.length) {
      const last = tail[tail.length - 1];
      tail[tail.length - 1] = { ...last, text: `${last.text} ` };
    }
    tail.push(...line);
  }
  return [...kept, tail];
}
