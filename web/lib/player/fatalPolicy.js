import { languageKey } from '../subtitles';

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
  // A media segment refused before the first frame (segmentRefusalGuard): the row ends
  // now, as the APK's FailPolicy.onSegmentRefused. Not a stale link: no refresh.
  if (data?.details === 'segmentsRefused') {
    return { kind: 'refused', failover: true, reason: data.reason || 'segments refused',
      message: 'This server refused to play.' };
  }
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

/**
 * Refused segment guard (APK PlayPolicy.segmentRefused, FailPolicy.onSegmentRefused).
 * 1322273 (2026-12-29, live web): media segments answered 403 from +1.7 s after a pick.
 * hls.js 1.7 does not retry a 4xx video fragment: it raises a NON-fatal fragLoadError and
 * moves to another level. A refused audio fragment it retries on the SAME track (20:16 run:
 * the one Telugu fragment 403 at +3.6, +7.2 and +12.7 s, the other Telugu track never asked),
 * and the last failure is fatal.
 *
 * Counts only fragLoadError with HTTP 403, 404 or 410 on a video ('main') or audio fragment
 * before the first frame. Playlists, captions, timeouts, network errors (no status), 429 and
 * 5xx never count. Answers:
 *   { end: label }      the row ends now: every video level refused (`row.levels`, 1 when
 *                       unknown), every audio track of the wanted language refused (`row.want`,
 *                       Telugu first; all tracks when none carries it; one rendition when
 *                       `row.audioTracks` is empty), or a refusal hls.js made fatal (it tries
 *                       nothing more).
 *   { audioTrack: id }  the refused track was playing and another track of the wanted language
 *                       is not refused yet: try that one now instead of hls.js's retries.
 *   null                keep the row: one level of several, or a track that is not playing.
 * Ends once.
 */
export const SEGMENT_REFUSED_CODES = new Set([403, 404, 410]);

export function segmentRefusalGuard() {
  const main = new Set();
  const audio = new Set();
  let fired = false;
  const trackKey = (t) => languageKey(t?.lang) || languageKey(t?.name);
  const neededTracks = (tracks, want) => {
    for (const w of (Array.isArray(want) ? want : [want]).map(languageKey).filter(Boolean)) {
      const hit = tracks.filter((t) => { const k = trackKey(t); return k === w || k.startsWith(`${w} `); });
      if (hit.length) return hit;
    }
    return tracks;
  };
  return {
    onError(data, row = {}) {
      if (fired || row.framed || data?.details !== 'fragLoadError') return null;
      const code = Number(data?.response?.code) || 0;
      if (!SEGMENT_REFUSED_CODES.has(code)) return null;
      const frag = data?.frag;
      if (frag?.type !== 'main' && frag?.type !== 'audio') return null;
      const level = frag.level ?? 0;
      let done = Boolean(data.fatal);
      if (frag.type === 'main') {
        main.add(level);
        done = done || main.size >= Math.max(1, Number(row.levels) || 1);
      } else {
        audio.add(level);
        const tracks = (Array.isArray(row.audioTracks) ? row.audioTracks : []).map((t, i) => ({ ...t, id: t?.id ?? i }));
        if (!tracks.length) done = true;
        else if (!done) {
          const needed = neededTracks(tracks, row.want);
          const playing = row.audioTrack ?? null;
          if (!needed.some((t) => t.id === level) && level !== playing) return null;
          const next = needed.find((t) => !audio.has(t.id));
          if (next) return level === playing || playing == null ? { audioTrack: next.id } : null;
          done = true;
        }
      }
      if (!done) return null;
      fired = true;
      return { end: `http ${code} ${frag.type}/${level}` };
    },
  };
}
