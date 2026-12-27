/**
 * The switch rules the web shares with the app (StallSwitch.kt,
 * FailPolicy.kt). One set of constants for the web
 * player; test/switchRules.test.js compares them with the Kotlin source.
 */

/** Real play that ends a stall, and that a hand pick must reach before its way back is dropped (StallSwitch.PLAY_RESET_MS). */
export const PLAY_RESET_MS = 5000;
/** Time spent waiting, after the row played, that leaves it (PlayerVm.STALL_SWITCH_MS; useRecovery STAGES.switching). */
export const STALL_SWITCH_MS = 25000;
/** The mid-play stall clock ticks this often. */
export const STALL_TICK_MS = 500;
/** A tick gap (busy main thread, throttled tab) counts at most this much (StallSwitch coerceIn(0, 1_000)). */
export const STALL_TICK_CAP_MS = 1000;

/**
 * The mid-play stall clock (StallSwitch): it counts time spent waiting while
 * the viewer wants play. Only real play ends a stall: the play position moving
 * PLAY_RESET_MS past where the stall began. A `playing` or `canplay` event is
 * not progress, and neither are bytes: a row that trickles bytes below real
 * time plays 50-160 ms bursts for minutes (pvh s03c, s03e). `grew`: bytes came
 * during the stall being counted (the last row is kept then).
 */
export function createStallClock({ playResetMs = PLAY_RESET_MS } = {}) {
  let waitingMs = 0;
  let lastAt = 0;
  let posAtStart = null;
  let bytesAtStart = null;
  let grew = false;
  const reset = () => { waitingMs = 0; lastAt = 0; posAtStart = null; bytesAtStart = null; grew = false; };
  return {
    /** One tick; returns the time spent waiting in this stall. */
    tick({ stalled, positionS, bytesAt, now }) {
      if (posAtStart != null && Number(positionS) - posAtStart >= playResetMs / 1000) reset();
      if (!stalled) { lastAt = 0; return waitingMs; }
      if (posAtStart == null) { posAtStart = Number(positionS) || 0; bytesAtStart = bytesAt ?? 0; grew = false; }
      if ((bytesAt ?? 0) > bytesAtStart) grew = true;
      if (lastAt > 0) waitingMs += Math.min(Math.max(now - lastAt, 0), STALL_TICK_CAP_MS);
      lastAt = now;
      return waitingMs;
    },
    /** A seek, a new stream, or the link back: judge from zero. */
    reset,
    get waitingMs() { return waitingMs; },
    get grew() { return grew; },
    get counting() { return posAtStart != null; },
  };
}

/**
 * What a stall that ran out does (PlayerVm stall branch):
 *   'back'    a hand pick that has not really played goes back to what played;
 *   'keep'    the last playable row stays while bytes still come (a slow film
 *             beats "Every source failed");
 *   'switch'  anything else moves on.
 */
export function stallAction({ guardPending = false, startup = false, bytesCame = false, otherAlive = true } = {}) {
  if (guardPending) return 'back';
  if (!startup && bytesCame && !otherAlive) return 'keep';
  return 'switch';
}

// The upstream url of a row, direct or through /m3u8-proxy?url=.
function upstreamOf(url) {
  const raw = String(url || '');
  try {
    const u = new URL(raw, 'http://local/');
    if (/\/(m3u8|ts)-proxy$/.test(u.pathname) && u.searchParams.get('url')) return u.searchParams.get('url');
  } catch { /* not a url */ }
  return raw;
}

/** Two urls name the same upstream (a direct url and its /m3u8-proxy form match). */
export function sameUpstream(a, b) {
  return Boolean(a) && Boolean(b) && upstreamOf(a) === upstreamOf(b);
}

/**
 * A re-resolve gave back the very target that failed: same upstream url (a
 * direct row compared in its proxied form) and same referer (FailPolicy.
 * unchangedTarget). It is not played again; a new signed url still gets its try.
 */
export function unchangedTarget(previous, fresh) {
  if (!previous?.masterUrl || !fresh?.masterUrl) return false;
  return upstreamOf(previous.masterUrl) === upstreamOf(fresh.masterUrl)
    && (previous.referer ?? null) === (fresh.referer ?? null);
}
