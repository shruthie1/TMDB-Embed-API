/**
 * A server's own no-byte limit (its record's segmentTimeoutMs, carried on the
 * row's route by lib/routing/providerRoutes.js routeStreams). OneTouchTV: 35 s,
 * its uncached first segment byte comes at about 30 s, then it plays.
 *
 * Every web no-byte cut takes max(its base, the server's limit): the stall
 * ladder's 12 s nudge and 25 s switch (useRecovery), the 20 s switch cap
 * (switchFlow) and the 15 s startup switch (useStartupSwitch). Same rule as
 * the app (PlayPolicy.kt stallMs, hardMs). A server without the setting keeps
 * the base, so a dead server is left as early as before.
 */

/** The record's highest allowed value (lib/providers/schema.js LIMITS). */
export const SEGMENT_LIMIT_CAP_MS = 60000;

/** The row's segmentTimeoutMs (a row or the number itself), or null. */
export function segmentTimeoutOf(rowOrMs) {
  const v = Number(typeof rowOrMs === 'number' ? rowOrMs : rowOrMs?.segmentTimeoutMs);
  return Number.isFinite(v) && v > 0 ? Math.min(SEGMENT_LIMIT_CAP_MS, Math.round(v)) : null;
}

/** max(baseMs, the server's limit); baseMs when it has none. */
export function noByteLimitMs(rowOrMs, baseMs) {
  const s = segmentTimeoutOf(rowOrMs);
  return s == null ? baseMs : Math.max(baseMs, s);
}
