import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLongFrameMonitor, pickType, blockingOf } from '../lib/player/longFrames';
import { reportPlayback } from '../lib/api';

afterEach(() => { vi.unstubAllGlobals(); });

/** A PerformanceObserver stand-in: `emit` delivers entries to the live observer. */
function fakePO(types) {
  const live = [];
  function PO(cb) { this.cb = cb; this.type = null; live.push(this); }
  PO.supportedEntryTypes = types;
  PO.prototype.observe = function observe(o) { this.type = o.type; };
  PO.prototype.disconnect = function disconnect() { live.splice(live.indexOf(this), 1); };
  PO.prototype.takeRecords = function takeRecords() { return []; };
  PO.emit = (entries) => live.forEach((o) => o.cb({ getEntries: () => entries }));
  PO.live = live;
  return PO;
}

describe('long frames during player start', () => {
  it('prefers long-animation-frame and falls back to longtask', () => {
    expect(pickType(fakePO(['longtask', 'long-animation-frame']))).toBe('long-animation-frame');
    expect(pickType(fakePO(['longtask']))).toBe('longtask');
    expect(pickType(fakePO(['paint']))).toBe(null);
    expect(pickType(undefined)).toBe(null);
  });

  it('blocking time: LoAF blockingDuration, else a long task past 50 ms', () => {
    expect(blockingOf({ duration: 400, blockingDuration: 320 })).toBe(320);
    expect(blockingOf({ duration: 180 })).toBe(130);
    expect(blockingOf({ duration: 30 })).toBe(0);
  });

  it('records the worst blocking time and the count, and stops at the first frame', () => {
    const PO = fakePO(['long-animation-frame']);
    const m = createLongFrameMonitor({ PO });
    expect(m.start()).toBe(true);
    expect(PO.live[0].type).toBe('long-animation-frame');
    PO.emit([{ duration: 120, blockingDuration: 60 }, { duration: 900, blockingDuration: 840 }]);
    PO.emit([{ duration: 70, blockingDuration: 0 }]);
    expect(m.snapshot()).toEqual({ blockMs: 840, longFrames: 2 });
    m.stop();
    expect(PO.live).toHaveLength(0);
    PO.emit([{ duration: 5000, blockingDuration: 4950 }]);
    expect(m.snapshot()).toEqual({ blockMs: 840, longFrames: 2 });
    // A new play starts from zero.
    m.start();
    expect(m.snapshot()).toEqual({ blockMs: 0, longFrames: 0 });
  });

  it('reports nothing where the browser has neither entry type', () => {
    const m = createLongFrameMonitor({ PO: fakePO([]) });
    expect(m.start()).toBe(false);
    expect(m.snapshot()).toEqual({ blockMs: null, longFrames: null });
    const none = createLongFrameMonitor({ PO: undefined });
    expect(none.start()).toBe(false);
  });

  it('the play report carries blockMs and longFrames', () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    reportPlayback({ mediaType: 'movie', tmdbId: 9, provider: 'vidrock', ok: true, blockMs: 840, longFrames: 2 });
    reportPlayback({ mediaType: 'movie', tmdbId: 9, provider: 'vidrock', ok: true });
    const [a, b] = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(a).toMatchObject({ blockMs: 840, longFrames: 2 });
    expect(b.blockMs).toBe(null);
    expect(b.longFrames).toBe(null);
  });

  it('Player starts the monitor per play and reads it into the report metrics', () => {
    const src = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');
    expect(src).toMatch(/createLongFrameMonitor\(/);
    expect(src).toMatch(/longFramesRef\.current\??\.snapshot\(\)/);
    expect(src).toMatch(/longFramesRef\.current\??\.stop\(\)/);
  });
});
