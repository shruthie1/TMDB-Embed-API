// Compares a stream's duration with the title's runtime.
//
// 'unknown' : the check cannot run yet (runtime not loaded, or no duration).
//             A play must NOT be confirmed as good in this state: a truncated
//             file confirmed before runtimeMin arrived ranked first forever.
// 'mismatch': shorter than 82% of the runtime (wrong title or truncated file).
// 'ok'      : long enough.
//
// `agreedSec`: a shorter length two independent sources agreed on, accepted
// once every row had failed (lib/player/agreedLength.js, films only). A file
// within AGREE_TOLERANCE_SEC of it is 'ok'; any other short file is not.
export const RUNTIME_MIN_RATIO = 0.82;
export const AGREE_TOLERANCE_SEC = 60;

export function runtimeVerdict(runtimeMin, durationSec, agreedSec = null) {
  const expected = Number(runtimeMin);
  const actual = Number(durationSec) / 60;
  if (!expected || !Number.isFinite(actual) || actual <= 0) return 'unknown';
  if (actual >= expected * RUNTIME_MIN_RATIO) return 'ok';
  const agreed = Number(agreedSec);
  return agreed > 0 && Math.abs(Number(durationSec) - agreed) <= AGREE_TOLERANCE_SEC ? 'ok' : 'mismatch';
}

// When to send the success report (Player.jsx confirmPlayback).
//
// 'ok'      : report the play as good.
// 'mismatch': wrong title or truncated file (rejectRuntimeMismatch handles it).
// 'wait'    : not yet.
//
// A known runtime decides through runtimeVerdict. When the FULL record is in
// and TMDB still has no runtime (tv/262838 has no episode_run_time), the check
// can never run: the play is good after 10 s of real play, as on the APK
// (PlayerVm.checkRuntime, PLAYED_MS). Before the full record is in, a missing
// runtime may only be late, so it waits (Krack 784572).
export function confirmVerdict({ runtimeMin, durationSec, runtimeFinal = false, playedEnough = false, agreedSec = null } = {}) {
  const v = runtimeVerdict(runtimeMin, durationSec, agreedSec);
  if (v !== 'unknown') return v;
  if (runtimeFinal && !(Number(runtimeMin) > 0) && playedEnough) return 'ok';
  return 'wait';
}
