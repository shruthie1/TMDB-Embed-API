import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// Player wiring of a server's own segment limit:
// the playing row's segmentTimeoutMs must reach the stall ladder
// (useRecovery) and the startup switch (useStartupSwitch). Removing either
// prop left every other suite green. Here the hooks are spies and the resolve
// hook hands the Player one OneTouchTV row with a 35 s limit.
const seen = vi.hoisted(() => ({ recovery: [], startup: [] }));

vi.mock('../../lib/player/useRecovery', async (orig) => {
  const real = await orig();
  return {
    ...real,
    useRecovery: (args) => {
      seen.recovery.push(args);
      return { stallStage: null, noteProgress() {}, noteLoading() {}, noteLoadError() {}, noteLinkBack() {}, clearStall() {}, STAGES: {} };
    },
  };
});
vi.mock('../../lib/player/useStartupSwitch', async (orig) => {
  const real = await orig();
  return { ...real, default: (args) => { seen.startup.push(args); } };
});

const rowOf = (segmentTimeoutMs) => ({
  id: 'OneTouchTV-0', provider: 'OneTouchTV', label: 'OneTouchTV', masterUrl: 'https://vm/m3u8-proxy?url=x',
  quality: '1080p', levels: [], languages: ['Telugu'], audio: [], subtitles: [], segmentTimeoutMs,
});
const resolveState = vi.hoisted(() => ({ row: null, rows: null, load: null }));
vi.mock('../../lib/player/useResolve', () => ({
  useResolve: () => {
    const row = resolveState.row;
    const noop = () => {};
    return {
      requestKey: 1, stream: { masterUrl: row.masterUrl }, sources: resolveState.rows || [row], currentSource: row.provider, currentSourceId: row.id,
      sourcesPending: false, morePending: false, error: null, serviceDown: false, sameNameFilm: null,
      mergeSources: noop, replaceSource: noop, replaceSources: noop, requestedAt: 0,
      load: (...a) => resolveState.load?.(...a), switchSource: noop, setError: noop, stop: noop, raceVerdict: () => null,
      hedgeHeadBytes: noop, hedgeHeadFailed: noop, lateHedge: noop,
    };
  },
}));
vi.mock('../../lib/player/useHls', async (orig) => {
  const real = await orig();
  return {
    ...real,
    useHls: () => ({ hlsRef: { current: null }, routeRef: { current: null }, levels: [], currentLevel: -1, autoLevel: true,
      audioTracks: [], currentAudio: -1, pickLevel() {}, pickAudio() {}, videoSubs: [], videoSubsReady: false, videoSubTrack: -1, pickVideoSub() {} }),
  };
});

// jsdom has no matchMedia and no media playback; the watchdog wiring needs neither.
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
HTMLMediaElement.prototype.play = function play() { return Promise.resolve(); };
HTMLMediaElement.prototype.pause = function pause() {};
HTMLMediaElement.prototype.load = function load() {};
window.scrollTo = () => {};

const { default: Player } = await import('../../components/Player');

afterEach(() => { cleanup(); seen.recovery.length = 0; seen.startup.length = 0; resolveState.rows = null; });

describe('Player passes the playing row segment limit to its watchdogs', () => {
  for (const [limit, want] of [[35000, 35000], [undefined, null]]) {
    it(`segmentTimeoutMs ${limit ?? 'absent'}`, () => {
      resolveState.row = rowOf(limit);
      render(<Player title={{ id: 579974, mediaType: 'movie', title: 'RRR' }} onClose={() => {}} />);
      expect(seen.recovery.length).toBeGreaterThan(0);
      expect(seen.startup.length).toBeGreaterThan(0);
      expect(seen.recovery.at(-1).segmentTimeoutMs ?? null).toBe(want);
      expect(seen.startup.at(-1).segmentTimeoutMs ?? null).toBe(want);
    });
  }
});

// The stall verdict (lib/player/switchRules.js stallAction) is wired into the
// ladder's callback: the last row left is kept while its bytes still come,
// and returning false tells the ladder so (it judges again from zero).
describe('Player stall verdict', () => {
  const RRR = { id: 579974, mediaType: 'movie', title: 'RRR' };
  it('keeps the last row left while bytes came', () => {
    resolveState.row = rowOf(undefined);
    render(<Player title={RRR} onClose={() => {}} />);
    expect(seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: true })).toBe(false);
  });

  it('a row with no bytes is not kept', () => {
    resolveState.row = rowOf(undefined);
    render(<Player title={RRR} onClose={() => {}} />);
    expect(seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: false })).not.toBe(false);
  });

  it('another alive row: a stalled row with bytes still moves on, and says no Telugu is left', () => {
    resolveState.row = rowOf(undefined);
    const hindi = { ...rowOf(undefined), id: 'CastleTV-0', provider: 'CastleTV', label: 'CastleTV', masterUrl: 'https://vm/b.m3u8', languages: ['Hindi'] };
    resolveState.rows = [resolveState.row, hindi];
    const { container } = render(<Player title={RRR} onClose={() => {}} />);
    expect(seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: true })).not.toBe(false);
    act(() => { container.querySelector('video').dispatchEvent(new Event('playing')); });
    expect(screen.getByText('No Telugu server left. Playing Hindi audio.')).toBeTruthy();
  });

  it('an untagged row left may be Telugu: no notice (case k3)', () => {
    resolveState.row = rowOf(undefined);
    const hindi = { ...rowOf(undefined), id: 'CastleTV-0', provider: 'CastleTV', label: 'CastleTV', masterUrl: 'https://vm/b.m3u8', languages: ['Hindi'] };
    const untagged = { ...rowOf(undefined), id: 'MultiMovies-0', provider: 'MultiMovies', label: 'MultiMovies', masterUrl: 'https://vm/c.m3u8', languages: [] };
    resolveState.rows = [resolveState.row, hindi, untagged];
    const { container } = render(<Player title={RRR} onClose={() => {}} />);
    seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: false });
    act(() => { container.querySelector('video').dispatchEvent(new Event('playing')); });
    expect(screen.queryByText(/No Telugu server left/)).toBeNull();
  });
});

describe('Player automatic reload', () => {
  it('the only row failed: the reload skips its url', () => {
    resolveState.row = rowOf(undefined);
    resolveState.load = vi.fn();
    render(<Player title={{ id: 579974, mediaType: 'movie', title: 'RRR' }} onClose={() => {}} />);
    resolveState.load.mockClear();
    seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: false });
    expect(resolveState.load).toHaveBeenCalledTimes(1);
    const [refresh, opts] = resolveState.load.mock.calls[0];
    expect(refresh).toBe(true);
    expect(opts.skipUrls).toEqual([resolveState.row.masterUrl]);
    expect(typeof opts.onNothing).toBe('function');
    resolveState.load = null;
  });

  it('a reload with a fresh url keeps the position', () => {
    resolveState.row = rowOf(undefined);
    resolveState.load = vi.fn(() => {
      resolveState.row = { ...rowOf(undefined), masterUrl: 'https://vm/m3u8-proxy?url=fresh' };
    });
    const RRR = { id: 579974, mediaType: 'movie', title: 'RRR' };
    const { container, rerender } = render(<Player title={RRR} onClose={() => {}} />);
    const v = container.querySelector('video');
    let at = 1234;
    const seeks = [];
    Object.defineProperty(v, 'currentTime', { configurable: true, get: () => at, set: (x) => { seeks.push(x); at = x; } });
    seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: false });
    expect(resolveState.load).toHaveBeenCalledTimes(1);
    at = 0; // the fresh url starts from 0 until the player seeks
    rerender(<Player title={RRR} onClose={() => {}} />);
    expect(seeks).toContain(1234);
    resolveState.load = null;
  });

  it('offline marks no url dead', () => {
    resolveState.row = rowOf(undefined);
    resolveState.load = vi.fn();
    const online = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
    let up = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => up });
    try {
      render(<Player title={{ id: 579974, mediaType: 'movie', title: 'RRR' }} onClose={() => {}} />);
      resolveState.load.mockClear();
      expect(seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: false })).toBeUndefined();
      expect(resolveState.load).not.toHaveBeenCalled();
      // Back online, a real failure of the same row: its url is the only one skipped,
      // and only because it failed while online.
      up = true;
      seen.recovery.at(-1).onReResolve({ startup: false, bytesCame: false });
      expect(resolveState.load).toHaveBeenCalledTimes(1);
      expect(resolveState.load.mock.calls[0][1].skipUrls).toEqual([resolveState.row.masterUrl]);
    } finally {
      delete navigator.onLine;
      if (online) Object.defineProperty(Navigator.prototype, 'onLine', online);
      resolveState.load = null;
    }
  });
});
