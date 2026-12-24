import { describe, it, expect, vi, beforeEach } from 'vitest';
import { putSegment, takeSegment, hasSegment, clearSegments, cachedSegmentLoader, SEGMENT_CACHE_MAX_BYTES } from '../lib/player/segmentCache';

// The race's first segment is handed to hls.js once, so the winner's first
// segment is not downloaded twice (RACE-SPEC.md "Reuse").
class Base {
  constructor() { this.stats = { loaded: 0, total: 0, loading: { start: 0, first: 0, end: 0 } }; Base.loads += 1; }
  load(ctx, cfg, cb) { this.net = true; }
  abort() {} destroy() {}
}
Base.loads = 0;

beforeEach(() => { clearSegments(); Base.loads = 0; vi.useRealTimers(); });

describe('segment cache', () => {
  it('a kept segment answers one load, with no request, then it is gone', async () => {
    putSegment('https://a.test/seg0.ts', new Uint8Array(4096).buffer, { ms: 800, ttfbMs: 200 });
    const L = cachedSegmentLoader(Base);
    const l = new L();
    const got = await new Promise((resolve) => l.load({ url: 'https://a.test/seg0.ts', frag: { type: 'main' } }, {}, { onSuccess: (r, s) => resolve({ r, s }) }));
    expect(l.net).toBeUndefined();
    expect(got.r.data.byteLength).toBe(4096);
    expect(got.s.loaded).toBe(4096);
    // Real timings, so hls.js does not read a 0 ms load as infinite bandwidth.
    expect(got.s.loading.end - got.s.loading.start).toBe(800);
    expect(hasSegment('https://a.test/seg0.ts')).toBe(false);
    const l2 = new L();
    l2.load({ url: 'https://a.test/seg0.ts', frag: { type: 'main' } }, {}, { onSuccess() {} });
    expect(l2.net).toBe(true);
  });

  it('a byte-range request is never answered from the cache', () => {
    putSegment('https://a.test/seg0.ts', new Uint8Array(4096).buffer, { ms: 10 });
    const L = cachedSegmentLoader(Base);
    const l = new L();
    l.load({ url: 'https://a.test/seg0.ts', rangeStart: 0, rangeEnd: 100 }, {}, { onSuccess() {} });
    expect(l.net).toBe(true);
  });

  it('is bounded in bytes', () => {
    const big = Math.ceil(SEGMENT_CACHE_MAX_BYTES / 2) + 1;
    putSegment('https://a.test/1', new ArrayBuffer(big), {});
    putSegment('https://a.test/2', new ArrayBuffer(big), {});
    expect(hasSegment('https://a.test/1')).toBe(false);
    expect(hasSegment('https://a.test/2')).toBe(true);
    expect(takeSegment('https://a.test/2').data.byteLength).toBe(big);
  });
});
