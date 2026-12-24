'use client';

/**
 * First segments fetched by the start race (startRace.js), kept so hls.js
 * does not download them again (RACE-SPEC.md "Reuse").
 *
 * Keyed by absolute url. A segment answers ONE load and is then dropped:
 * hls.js transfers the buffer to its worker, so a second use would read a
 * detached buffer. Bounded by count, bytes and age; a byte-range request is
 * never answered from here.
 */
export const SEGMENT_CACHE_MAX = 6;
export const SEGMENT_CACHE_MAX_BYTES = 24 * 1024 * 1024;
export const SEGMENT_CACHE_TTL_MS = 10 * 60 * 1000;
/** Kept segments are freed this long after the first frame: the start is
 *  over and playback is steady (useHls). Also freed on a new title and on
 *  leaving the player (useResolve). */
export const SEGMENT_STEADY_MS = 30 * 1000;

const store = new Map(); // url -> { data, ms, ttfbMs, until }
let bytes = 0;
let hits = 0;

function log(line) { try { console.info(line); } catch { /* never breaks play */ } }
function hostOf(u) { try { return new URL(u).hostname; } catch { return '?'; } }
function drop(url) {
  const e = store.get(url);
  if (!e) return;
  bytes -= e.data.byteLength;
  store.delete(url);
}

export function putSegment(url, data, { ms = 0, ttfbMs = 0 } = {}, now = Date.now()) {
  if (!url || !(data instanceof ArrayBuffer) || !data.byteLength) return false;
  if (data.byteLength > SEGMENT_CACHE_MAX_BYTES) return false;
  drop(url);
  store.set(url, { data, ms: Math.max(0, ms), ttfbMs: Math.max(0, Math.min(ttfbMs, ms)), until: now + SEGMENT_CACHE_TTL_MS });
  bytes += data.byteLength;
  while (store.size > SEGMENT_CACHE_MAX || bytes > SEGMENT_CACHE_MAX_BYTES) drop(store.keys().next().value);
  return true;
}

export function hasSegment(url, now = Date.now()) {
  const e = store.get(url);
  if (!e) return false;
  if (!(now < e.until)) { drop(url); return false; }
  return true;
}

/** The kept segment, removed from the cache; null when none. */
export function takeSegment(url, now = Date.now()) {
  if (!hasSegment(url, now)) return null;
  const e = store.get(url);
  drop(url);
  return e;
}

export function clearSegments() { store.clear(); bytes = 0; }
export function segmentCacheBytes() { return bytes; }
/** Loads answered from this cache since the page opened. */
export function segmentCacheHits() { return hits; }

/**
 * hls.js fragment loader that answers a kept first segment once. The stats
 * carry the race's real timings, ending now, so ABR sees the bandwidth the
 * fetch really had and not a 0 ms load.
 */
export function cachedSegmentLoader(Base) {
  return class CachedSegmentLoader extends Base {
    abort() {
      if (this.hitTimer) { clearTimeout(this.hitTimer); this.hitTimer = null; this.context = null; return; }
      super.abort();
    }
    destroy() {
      if (this.hitTimer) { clearTimeout(this.hitTimer); this.hitTimer = null; }
      super.destroy();
    }
    load(context, config, callbacks) {
      const url = context?.url;
      const ranged = context && (Number(context.rangeStart) > 0 || Number(context.rangeEnd) > 0);
      const hit = url && !ranged ? takeSegment(url) : null;
      if (!hit) { super.load(context, config, callbacks); return; }
      hits += 1;
      log(`[cache] hit segment ${hostOf(url)} bytes=${hit.data.byteLength} savedMs=${Math.round(hit.ms)}`);
      this.context = context;
      const s = this.stats;
      const t = (globalThis.performance?.now?.() ?? Date.now());
      if (s) {
        s.loaded = s.total = hit.data.byteLength;
        if (s.loading) {
          s.loading.start = t - hit.ms;
          s.loading.first = t - hit.ms + hit.ttfbMs;
          s.loading.end = t;
        }
      }
      // Async, like a real response.
      this.hitTimer = setTimeout(() => {
        this.hitTimer = null;
        if (this.context !== context) return;
        callbacks.onSuccess({ url, data: hit.data }, s, context, null);
      }, 0);
    }
  };
}
