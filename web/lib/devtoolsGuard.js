/**
 * Blocks the browser's developer tools on the live site (user request).
 *
 * The disable-devtool package blocks the shortcuts and the right-click menu,
 * and polls for an open panel. Its own reaction is replaced: by default it
 * closes the tab or sends the visitor, with our host name, to the author's site.
 *
 * Measured in Chrome 159: only the Performance detector sees an open panel, at
 * about 1 s, and then on every 500 ms tick. It is a timing test, so one hit can
 * be a busy laptop. OPEN_HITS hits close together are needed, or a false alarm
 * would end somebody's film.
 */
export const BLOCKED_PAGE = '/devtools.html';
export const OPEN_HITS = 3;
export const HIT_WINDOW_MS = 3000;

/** This machine: development stays open to devtools. */
export function isLocalHost(hostname = '') {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '[::1]';
}

/** True once OPEN_HITS hits land within HIT_WINDOW_MS. */
export function openConfirmer(now = Date.now) {
  let hits = [];
  return () => {
    const t = now();
    hits = [...hits.filter(h => t - h <= HIT_WINDOW_MS), t];
    return hits.length >= OPEN_HITS;
  };
}

export function guardOptions(leave) {
  const confirmed = openConfirmer();
  let left = false;
  return {
    ondevtoolopen: () => {
      if (left || !confirmed()) return;
      left = true;
      leave();
    },
    // 2 (window size) is left out: a browser side panel looks the same to it.
    detectors: [1, 3, 4, 5, 6, 7],
    interval: 500,
    disableMenu: true,
  };
}
