/**
 * What to do with a FATAL hls.js error.
 *
 * Every dead-source case fails over to the next validated source first. That
 * source is already in memory, so switching costs no network round trip. Only
 * when nothing is left does the player show an error (or re-resolve, for a
 * stale signed url). Before this, an unreachable manifest, an undecodable
 * codec or any other fatal error went straight to the error screen while
 * working sources sat unused in the list.
 *
 * Pure so it can be tested without mounting the player.
 */
export function fatalAction(data) {
  const code = data?.response?.code;
  // The reason names the status (2026-12-21): the server counts 403/404/410
  // toward the row's host (lib/media/deadHosts.js). Prod reports said only
  // "switch: stale" (13 MultiMovies VidBolt failures).
  if (code === 403 || code === 410) return { kind: 'stale', failover: true, reason: `http ${code}` };
  const d = data?.details;
  if (d === 'manifestIncompatibleCodecsError') {
    return { kind: 'codecs', failover: true, reason: 'incompatible codecs',
      message: 'This browser cannot decode this stream.' };
  }
  // Raised by useNoPictureGuard, not hls.js: audio plays, no frame decodes.
  if (d === 'noVideoFrames') {
    return { kind: 'novideo', failover: true, reason: 'no video frames',
      message: 'This device cannot show the picture for this stream.' };
  }
  if (d === 'badSegments') {
    return { kind: 'badsegments', failover: true, reason: data.reason || 'bad segments',
      message: 'This server sent no video.' };
  }
  if (d === 'audioSegments') {
    return { kind: 'noaudio', failover: true, reason: data.reason || 'audio segments failed',
      message: 'This server sent no sound.' };
  }
  if (d === 'manifestLoadError' || d === 'manifestLoadTimeOut' || d === 'manifestParsingError') {
    return { kind: 'unreachable', failover: true, reason: code ? `${d} http ${code}` : d };
  }
  if (data?.message) return { kind: 'error', failover: true, reason: data.message, message: data.message };
  return { kind: 'nudge', failover: false };
}

/**
 * Bad segment guard (APK 1.2.55, PlayPolicy.BadSegments). 2026-11-24 ShowsSt
 * movie/1359490: every fragment is a 70 B 1x1 PNG, HTTP 200, so hls.js never
 * raises a fatal error and loads them forever. Three fragments under 1 KB in a
 * row before the first frame fail the row. Subtitle fragments and unknown
 * sizes do not count; a real fragment ends the run. Fires once.
 */
/**
 * A fatal from a stream that is no longer the current row (the start hedge
 * switched rows; the old hls instance lives until teardown). It must not blame
 * the new row, so the player drops it. Unknown on either side: not old.
 */
export function fatalFromOldSource(src, currentId) {
  return Boolean(src?.id != null && currentId != null && src.id !== currentId);
}

export const BAD_SEGMENT_BYTES = 1024;
export const BAD_SEGMENT_COUNT = 3;

export function badSegmentCounter(count = BAD_SEGMENT_COUNT) {
  let run = 0;
  let largest = 0;
  let fired = false;
  return {
    onFragment(bytes, type) {
      if (fired || type === 'subtitle' || !Number.isFinite(bytes) || bytes < 0) return null;
      if (bytes >= BAD_SEGMENT_BYTES) { run = 0; largest = 0; return null; }
      run += 1;
      largest = Math.max(largest, bytes);
      if (run < count) return null;
      fired = true;
      return `${run}x${largest}B`;
    },
  };
}

/**
 * Audio segment guard. 2026-12-25 CastleTV demux, Vikram (743563): the video
 * rendition's segment 0 was 200, the Telugu rendition's segment 0 was 502
 * "demux failed" on every retry. hls.js reports those as NON-fatal
 * fragLoadErrors, so no onFatal came, readyState stayed 0 for over 60 s and the
 * player never left the row.
 *
 * Counts failed loads of the SAME audio fragment in a row (any status, or a
 * timeout). An audio fragment that loads, or a failure on another fragment,
 * starts the count again, so one blip on a healthy row never fires. With the
 * player's config (hls.js retry delays 1 s then 2 s, fragLoadingRetryDelay
 * default 1000 ms, exponential) the third failure lands about 3 s plus three
 * response times after the first. Video and subtitle errors do not count:
 * hls.js and the bad-segment guard handle those. Fires once.
 */
export const AUDIO_SEGMENT_FAILS = 3;

export function audioSegmentFailCounter(count = AUDIO_SEGMENT_FAILS) {
  let run = 0;
  let key = null;
  let fired = false;
  return {
    onError(data) {
      if (fired || data?.fatal) return null;
      const d = data?.details;
      if (d !== 'fragLoadError' && d !== 'fragLoadTimeOut') return null;
      const frag = data?.frag;
      if (frag?.type !== 'audio') return null;
      const k = `${frag.level ?? ''}/${frag.sn ?? ''}`;
      run = k === key ? run + 1 : 1;
      key = k;
      if (run < count) return null;
      fired = true;
      const code = Number(data?.response?.code) || 0;
      return `${run}x ${code ? `http ${code}` : d} audio/${frag.sn}`;
    },
    onLoaded(frag) {
      if (frag?.type === 'audio') { run = 0; key = null; }
    },
  };
}
