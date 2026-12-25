// Seek preview rules, pure so web and APK can share them (APK mirror:
// SeekPreviewRules.kt, guarded against this file).
//
// Where the preview picture comes from, best first:
//   1. the playing row's own thumbnails (a sprite VTT, HubCloud today);
//   2. thumbnails borrowed from another row of the same title and episode,
//      accepted only when the VTT's length matches the film (THUMB_MATCH_S);
//   3. frames grabbed on the device from the playing row's own stream,
//      direct rows only, so the VM never carries preview bytes (frameGrab.js);
//   4. the time alone.
// A grabbed frame may replace a borrowed tile once it lands: it is exact,
// a borrowed tile is up to one cue (30 or 60 s) early.
//
// Main playback always wins: nothing loads before the first frame, grabbing
// pauses while the main buffer ahead is short or the main video is waiting.

import { planPlayUrl } from './directRoute';
import { rowThumbnails } from './seekThumbs';

/** Grab buckets: one frame per this many seconds (or per segment, if longer). */
export const PREVIEW_BUCKET_S = 10;
/** Pointer previews: grab once the pointer has rested this long. */
export const PREVIEW_REST_MS = 120;
/** Grab only while the main video has at least this much buffered ahead. */
export const PREVIEW_MIN_AHEAD_S = 10;
/** Grabbed frames kept (JPEG blobs, LRU). */
export const PREVIEW_CACHE = 120;
/** A borrowed VTT must end within this many seconds of the film's length. */
export const THUMB_MATCH_S = 90;
/** At most one grab start per this many ms; one in flight, the newest target wins. */
export const GRAB_GAP_MS = 500;
/** A TV with less memory than this (GB, navigator.deviceMemory) runs no hidden player. */
export const HIDDEN_PLAYER_MIN_GB = 4;

/** The request a row list was loaded for: title, season and episode. */
export function requestKeyOf(mediaType, tmdbId, season = 0, episode = 0) {
  return `${mediaType || ''}/${tmdbId ?? ''}/${Number(season) || 0}/${Number(episode) || 0}`;
}

/**
 * The rows that stay when the player moves to `request` (Next episode):
 * only rows labelled for it. Rows of another request, and unlabelled rows
 * (which a new request cannot claim), leave the list.
 */
export function keepRequest(rows, request) {
  return Array.isArray(rows) ? rows.filter((r) => r?.request != null && r.request === request) : [];
}

/** A row labelled for another request never plays. An unlabelled row (a built stream) may. */
export function playableFor(row, request) {
  return Boolean(row) && (row.request == null || row.request === request);
}

/**
 * Wait before starting a grab (APK grabWaitMs): the pointer rest (a TV step:
 * none), and at least GRAB_GAP_MS since the last start.
 */
export function grabWaitMs(immediate, now, lastStart) {
  const rest = immediate ? 0 : PREVIEW_REST_MS;
  return Math.max(rest, lastStart == null || lastStart < 0 ? 0 : lastStart + GRAB_GAP_MS - now);
}

/**
 * May this device run the hidden preview player? Off a TV (neither TV mode
 * nor a TV device), yes. On a TV only
 * with navigator.deviceMemory of HIDDEN_PLAYER_MIN_GB or more: the browser
 * rounds 1.75 GB up to 2, so 2 says nothing, and unknown counts as small.
 * Free main-video frames, own and borrowed tiles work everywhere.
 */
export function hiddenPlayerAllowed({ tv, device = false, deviceMemory }) {
  // TV mode honours ?tv=0, so the device check (onTvDevice) counts on its own.
  if (!tv && !device) return true;
  return Number.isFinite(deviceMemory) && deviceMemory >= HIDDEN_PLAYER_MIN_GB;
}

/** Bucket length: PREVIEW_BUCKET_S, or the segment length when that is longer. */
export function bucketSize(segmentS) {
  return Math.max(PREVIEW_BUCKET_S, Number.isFinite(segmentS) && segmentS > 0 ? segmentS : 0);
}

/** Start of the bucket holding `t`. */
export function bucketOf(t, size = PREVIEW_BUCKET_S) {
  if (!(t > 0) || !(size > 0)) return 0;
  return Math.floor(t / size) * size;
}

/**
 * Can frames be grabbed from this row? HLS only (MP4 needs range reads, out of
 * the first cut), not a hybrid pair, and only when the player itself goes to
 * the CDN directly for it: a proxied row would put preview bytes on the VM.
 */
export function canGrab(row) {
  if (!row || row.progressive || row.hybrid || !row.webDirectUrl) return false;
  return planPlayUrl(row).mode === 'direct';
}

/** Seconds buffered ahead of the playhead. */
export function bufferAhead(video) {
  const b = video?.buffered;
  const t = video?.currentTime || 0;
  if (!b) return 0;
  for (let i = 0; i < b.length; i++) {
    if (b.start(i) <= t + 0.5 && b.end(i) > t) return b.end(i) - t;
  }
  return 0;
}

/**
 * May the hidden grabber fetch now? Never before the first frame, never while
 * the main video waits or the page is hidden, and only with PREVIEW_MIN_AHEAD_S buffered ahead (less
 * near the end, where the film itself is shorter than that).
 */
export function grabAllowed({ started, waiting = false, aheadS = 0, remainingS = Infinity, pageHidden = false }) {
  if (!started || waiting || pageHidden) return false;
  const need = Math.min(PREVIEW_MIN_AHEAD_S, Math.max(0, remainingS - 0.5));
  return aheadS >= need;
}

/**
 * Same title and episode? Rows that carry tmdbId/season/episode must agree.
 * thumbCandidates also checks the request label each row got at load time.
 */
export function sameEpisode(a, b) {
  for (const k of ['tmdbId', 'season', 'episode']) {
    if (a?.[k] != null && b?.[k] != null && String(a[k]) !== String(b[k])) return false;
  }
  return true;
}

/**
 * The rows whose thumbnails the preview may use, best first: the playing
 * row's own, else other rows of the same title and episode that carry them.
 * Each still has to pass vttMatches once its VTT is read (borrowed only).
 */
export function thumbCandidates(playing, rows, request = null) {
  if (!playing) return [];
  if (rowThumbnails(playing.thumbnails)) return [{ row: playing, own: true }];
  const seen = new Set();
  const out = [];
  for (const r of rows || []) {
    const th = r && r !== playing && rowThumbnails(r.thumbnails);
    // A borrowed row must be labelled with the playing request: an unlabelled
    // row, or one loaded for another title or episode, is refused.
    if (!th || seen.has(th.vtt) || !sameEpisode(playing, r)) continue;
    if (request == null || r.request !== request) continue;
    seen.add(th.vtt);
    out.push({ row: r, own: false });
  }
  return out;
}

/**
 * Does a borrowed VTT fit the playing film? Its last cue must end within
 * THUMB_MATCH_S of the film's length: another cut or another film is refused.
 * The film's length is the player's own duration (CastleTV series rows and
 * many HubCloud rows carry none). Unknown length: refused.
 */
export function vttMatches(cues, durationS) {
  if (!Array.isArray(cues) || !cues.length || !(durationS > 0)) return false;
  const end = cues.reduce((m, c) => Math.max(m, c.end || 0), 0);
  return Math.abs(end - durationS) <= THUMB_MATCH_S;
}

/**
 * Least-recently-used frame cache. `onEvict(value)` runs for each value that
 * leaves (eviction or clear), so blob URLs are revoked exactly once.
 */
export function createFrameCache(max = PREVIEW_CACHE, onEvict = () => {}) {
  const map = new Map();
  return {
    get(k) {
      if (!map.has(k)) return undefined;
      const v = map.get(k);
      map.delete(k); map.set(k, v);
      return v;
    },
    peek(k) { return map.get(k); },
    has(k) { return map.has(k); },
    set(k, v) {
      if (map.has(k)) { const old = map.get(k); map.delete(k); if (old !== v) onEvict(old); }
      map.set(k, v);
      while (map.size > max) {
        const [ok, ov] = map.entries().next().value;
        map.delete(ok);
        onEvict(ov);
      }
    },
    clear() { for (const v of map.values()) onEvict(v); map.clear(); },
    get size() { return map.size; },
  };
}

/**
 * What the preview box shows for one position.
 * - own:      the row's own sprite tile (always wins)
 * - frame:    a grabbed frame for this bucket
 * - borrowed: a borrowed sprite tile
 * - stale:    the last frame shown, held while the new one is on its way (no flicker)
 * - pending:  a sized dark box: a picture is expected but none is ready yet
 * - time:     no picture source at all: the time alone
 */
export function pickPicture({ ownTile = null, frame = null, borrowedTile = null, lastFrame = null, expectPicture = false }) {
  if (ownTile) return { kind: 'own', tile: ownTile };
  if (frame) return { kind: 'frame', frame };
  if (borrowedTile) return { kind: 'borrowed', tile: borrowedTile };
  if (lastFrame) return { kind: 'stale', frame: lastFrame };
  if (expectPicture) return { kind: 'pending' };
  return { kind: 'time' };
}

/** Box height for a `width` px tile: the cue's shape, else the video's, else 16:9. */
export function boxHeight(width, { cue = null, aspect = 0 } = {}) {
  if (cue?.xywh?.w > 0 && cue.xywh.h > 0) return Math.round(cue.xywh.h * (width / cue.xywh.w));
  const a = aspect > 0.5 && aspect < 4 ? aspect : 16 / 9;
  return Math.round(width / a);
}
