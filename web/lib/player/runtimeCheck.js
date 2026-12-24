// Compares a stream's duration with the title's runtime.
//
// 'unknown' : the check cannot run yet (runtime not loaded, or no duration).
//             A play must NOT be confirmed as good in this state: a truncated
//             file confirmed before runtimeMin arrived ranked first forever.
// 'mismatch': shorter than 82% of the runtime (wrong title or truncated file).
// 'ok'      : long enough.
export const RUNTIME_MIN_RATIO = 0.82;

export function runtimeVerdict(runtimeMin, durationSec) {
  const expected = Number(runtimeMin);
  const actual = Number(durationSec) / 60;
  if (!expected || !Number.isFinite(actual) || actual <= 0) return 'unknown';
  return actual >= expected * RUNTIME_MIN_RATIO ? 'ok' : 'mismatch';
}

// A film between these and 0.82 of its runtime is a shorter version: it
// plays at once, with a note (APK PlayPolicy.lengthVerdict).
// Leo 949229 (2026-12-24): every Telugu copy is 6407 s against 163 min
// (0.66); the walk rejected eight of them and the play dead-ended.
// Naa Wife Missing 1793054: every copy 99.4 of 138 min (0.72).
// SHORTER_MIN_RATIO 0.6: below it a file misses 2 of every 5 minutes.
// SHORTER_FLOOR_MIN 40: the shortest feature film (AMPAS, BFI), or 0.6 of a
//   known runtime under 67 min, whichever is lower; keeps the
//   NetMirror rate-limit clip (a shared 600 s file), trailers and samples out.
// Episodes (and a call without mediaType) keep one level: under 0.82 is a mismatch.
// `strict`: the server says another film has the same name (sameNameFilm), so
//   a shorter copy may be that film: one level, as for episodes
//   (lib/player/lengthFacts.js strictLength). Leo 949229: the 6407 s copy is
//   Netflix's animated Leo (2023).
export const SHORTER_MIN_RATIO = 0.6;
export const SHORTER_FLOOR_MIN = 40;

export function lengthVerdict(runtimeMin, durationSec, mediaType = null, { strict = false } = {}) {
  const v = runtimeVerdict(runtimeMin, durationSec);
  if (v !== 'mismatch' || mediaType !== 'movie' || strict) return v;
  const min = Number(durationSec) / 60;
  // The floor is min(40 min, 0.6 x runtime) when the runtime is known, so a
  // cut of a film under 40 minutes is a shorter version (server rowLength.js).
  const floor = Math.min(SHORTER_FLOOR_MIN, Number(runtimeMin) * SHORTER_MIN_RATIO);
  return min >= floor && min >= Number(runtimeMin) * SHORTER_MIN_RATIO ? 'shorter' : 'mismatch';
}

/** The note for a shorter version: "Shorter version: 107 of 163 min". */
export function shorterNote(runtimeMin, durationSec) {
  return `Shorter version: ${Math.round(Number(durationSec) / 60)} of ${Math.round(Number(runtimeMin))} min`;
}

// When to send the success report (Player.jsx confirmPlayback).
//
// 'ok'      : report the play as good.
// 'shorter' : a shorter version of a film plays on (lengthVerdict); its
//             play is not reported (Player.jsx confirmPlayback).
// 'mismatch': wrong title or truncated file (rejectRuntimeMismatch handles it).
// 'wait'    : not yet.
//
// A known runtime decides through runtimeVerdict. When the FULL record is in
// and TMDB still has no runtime (tv/262838 has no episode_run_time), the check
// can never run: the play is good after 10 s of real play, as on the APK
// (PlayerVm.checkRuntime, PLAYED_MS). Before the full record is in, a missing
// runtime may only be late, so it waits (Krack 784572).
export function confirmVerdict({ runtimeMin, durationSec, runtimeFinal = false, playedEnough = false, mediaType = null, strict = false } = {}) {
  const v = lengthVerdict(runtimeMin, durationSec, mediaType, { strict });
  if (v !== 'unknown') return v;
  if (runtimeFinal && !(Number(runtimeMin) > 0) && playedEnough) return 'ok';
  return 'wait';
}

// May the length be judged before the first frame (Player.jsx
// rejectRuntimeMismatch, APK PlayPolicy.judgeBeforeFrame)?
//
// Leo 949229 (APK 1.2.97, 2026-12-24): a 106 min copy against 163 min was
// seen and heard before it was rejected. A final length is judged as soon as
// it is known, so a rejected copy never shows or sounds. `growing`: a live
// or not yet ended HLS playlist (no ENDLIST) reports only the length so far;
// it is judged after the first frame, as before. Unknown or infinite: later.
export function judgeBeforeFrame({ durationSec, growing = false } = {}) {
  const d = Number(durationSec);
  return Number.isFinite(d) && d > 0 && !growing;
}
