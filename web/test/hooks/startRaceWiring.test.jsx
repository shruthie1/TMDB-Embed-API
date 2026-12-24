import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

// RACE-SPEC-V2.md: the hedge sits on the first list (useResolve onDone). The
// head plays at once and is never probed. The hedge moves the player at most
// once per title. A title or episode change, or a viewer pick, cancels it,
// and a late result is ignored. Rows are never removed.
const emit = { fn: null };
vi.mock('../../lib/backend', () => ({
  PREFERRED_LANGUAGE: 'Telugu',
  playableUrl: (u) => u,
  proxiedSegment: (u) => u,
  resolveLive: (type, id, opts) => { emit.fn = opts; return () => {}; },
  sinkLengthSuspect: (list) => list,
}));

const { useResolve } = await import('../../lib/player/useResolve');
const { putSegment, segmentCacheBytes, clearSegments } = await import('../../lib/player/segmentCache');

const rowsTe = () => [
  { id: 'a', provider: 'CastleTV', masterUrl: 'https://a.test/m.m3u8', languages: ['Telugu'] },
  { id: 'b', provider: 'Vidrift', masterUrl: 'https://b.test/m.m3u8', languages: ['Telugu'] },
  { id: 'h', provider: 'Mapple', masterUrl: 'https://h.test/m.m3u8', languages: ['Hindi'] },
];

function harness(raceCtx) {
  const runs = [];
  const hedge = vi.fn((opts) => {
    const h = { opts, cancel: vi.fn(), headBytes: vi.fn(), headFailed: vi.fn(() => true) };
    runs.push(h);
    return h;
  });
  const onSwitch = vi.fn();
  const raceRef = { current: { enabled: true, hedge, onSwitch, dead: new Set(), ...raceCtx } };
  const api = {};
  function Probe(p) { Object.assign(api, useResolve(p)); return null; }
  const r = render(<Probe mediaType="movie" tmdbId={1402181} raceRef={raceRef} />);
  return { api, runs, hedge, onSwitch, raceRef, rerender: (p) => r.rerender(<Probe raceRef={raceRef} {...p} />), unmount: () => r.unmount() };
}

const done = (rows) => act(() => emit.fn.onDone({ ...rows[0], sources: rows }));
const results = (entries) => new Map(entries.map(([id, verdict]) => [id, { id, verdict }]));
const switchTo = (h, winner, entries) => act(() => { h.opts.onSwitch({ winner, results: results(entries), line: '[race] hedge x' }); });

beforeEach(() => { emit.fn = null; localStorage.clear(); vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe('useResolve start hedge', () => {
  it('the head plays at once; only the other Telugu rows go to the hedge', () => {
    const { api, runs } = harness();
    done(rowsTe());
    expect(api.stream.masterUrl).toBe('https://a.test/m.m3u8');
    expect(api.currentSourceId).toBe('a');
    expect(runs).toHaveLength(1);
    expect(runs[0].opts.head.id).toBe('a');
    expect(runs[0].opts.rows.map((r) => r.id)).toEqual(['b']);
    expect(api.sources.map((s) => s.id)).toEqual(['a', 'b', 'h']);
  });

  it('a hedge switch goes to the player once; the head is slow, not dead, and keeps its place', () => {
    const { api, runs, onSwitch } = harness();
    done(rowsTe());
    switchTo(runs[0], rowsTe()[1], [['a', 'slow'], ['b', 'proven']]);
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch.mock.calls[0][0].id).toBe('b');
    expect(api.sources.map((s) => s.id)).toEqual(['a', 'b', 'h']);
    expect(api.sources[0].race).toBe('slow');
    expect(api.raceVerdict('a')).toBe('slow');
    expect(api.raceVerdict('b')).toBe('proven');
  });

  it('head bytes and a head failure reach the hedge only for the head row', () => {
    const { api, runs } = harness();
    done(rowsTe());
    api.hedgeHeadBytes('b');
    expect(runs[0].headBytes).not.toHaveBeenCalled();
    api.hedgeHeadBytes('a');
    expect(runs[0].headBytes).toHaveBeenCalledTimes(1);
    const cont = vi.fn();
    expect(api.hedgeHeadFailed('b', cont)).toBe(false);
    expect(api.hedgeHeadFailed('a', cont)).toBe(true);
    expect(runs[0].headFailed).toHaveBeenCalledTimes(1);
    // The hedge answers with the proven row: marked, handed on, and the
    // title's one hedge move is used.
    act(() => { runs[0].headFailed.mock.calls[0][0](rowsTe()[1], { results: results([['b', 'proven']]), line: '[race] hedge x' }); });
    expect(cont).toHaveBeenCalledTimes(1);
    expect(cont.mock.calls[0][0].id).toBe('b');
    expect(api.raceVerdict('b')).toBe('proven');
    act(() => { api.load(true); });
    done(rowsTe());
    expect(runs).toHaveLength(1);
  });

  it('a title change cancels the hedge and a late switch is ignored', () => {
    const { runs, onSwitch, rerender } = harness();
    done(rowsTe());
    rerender({ mediaType: 'movie', tmdbId: 770906 });
    expect(runs[0].cancel).toHaveBeenCalled();
    switchTo(runs[0], rowsTe()[1], [['b', 'proven']]);
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('a viewer pick cancels the hedge and a late switch is ignored', () => {
    const { api, runs, onSwitch } = harness();
    done(rowsTe());
    act(() => { api.switchSource(rowsTe()[2]); });
    expect(runs[0].cancel).toHaveBeenCalled();
    switchTo(runs[0], rowsTe()[1], [['b', 'proven']]);
    expect(onSwitch).not.toHaveBeenCalled();
    expect(api.currentSourceId).toBe('h');
  });

  it('no hedge when the viewer picked', () => {
    const { api, hedge } = harness({ picked: true });
    done(rowsTe());
    expect(hedge).not.toHaveBeenCalled();
    expect(api.currentSourceId).toBe('a');
  });

  it('once per title: after a hedge switch a reload does not hedge again; a new title does', () => {
    const { api, runs, rerender } = harness();
    done(rowsTe());
    switchTo(runs[0], rowsTe()[1], [['a', 'slow'], ['b', 'proven']]);
    act(() => { api.load(true); });
    done(rowsTe());
    expect(runs).toHaveLength(1);
    rerender({ mediaType: 'movie', tmdbId: 770906 });
    done(rowsTe());
    expect(runs).toHaveLength(2);
  });

  it('late rows do not restart the hedge', () => {
    const { runs } = harness();
    done(rowsTe());
    act(() => { emit.fn.onMore([{ id: 'c', provider: 'HubCloud', masterUrl: 'https://c.test/m.m3u8', languages: ['Telugu'] }]); });
    expect(runs).toHaveLength(1);
  });

  it('a hedge that ends without a switch marks what it learned and leaves the head playing', () => {
    const { api, runs, onSwitch } = harness();
    done(rowsTe());
    act(() => { runs[0].opts.onEnd({ winner: null, results: results([['b', 'refused']]), line: '[race] hedge x' }); });
    expect(onSwitch).not.toHaveBeenCalled();
    expect(api.currentSourceId).toBe('a');
    expect(api.sources[1].race).toBe('refused');
  });
});

// Review 2026-12-24: kept segments (up to 24 MB) are freed on a new title and
// on leaving the player.
describe('kept segments are freed', () => {
  it('on a new title', () => {
    clearSegments();
    const { rerender } = harness();
    putSegment('https://b.test/seg0.ts', new ArrayBuffer(500000));
    expect(segmentCacheBytes()).toBe(500000);
    rerender({ mediaType: 'movie', tmdbId: 770906 });
    expect(segmentCacheBytes()).toBe(0);
  });

  it('on leaving the player', () => {
    clearSegments();
    const { unmount } = harness();
    putSegment('https://b.test/seg0.ts', new ArrayBuffer(500000));
    unmount();
    expect(segmentCacheBytes()).toBe(0);
  });
});
