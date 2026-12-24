import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

// RACE-SPEC.md "No repeats on the same dead row": bytes arrive but no frame
// -> the next row at once, with no proxy retry of the same row. A row proven
// in the race gets PROVEN_NO_FRAME_MS. The last playable row keeps today's
// patience.
const made = { all: [] };
class FakeHls {
  static Events = { MANIFEST_PARSED: 'm', LEVEL_SWITCHED: 's', ERROR: 'e',
    AUDIO_TRACKS_UPDATED: 'atu', AUDIO_TRACK_SWITCHED: 'ats', MANIFEST_LOADED: 'ml', FRAG_LOADED: 'fl' };
  static isSupported = () => true;
  static DefaultConfig = { loader: class { constructor() { this.stats = { loaded: 0 }; } load() {} abort() {} destroy() {} } };
  constructor(cfg) { this.cfg = cfg; this.levels = []; this.audioTracks = []; this.audioTrack = 0; this.h = {}; made.all.push(this); }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); }
  emit(ev, d) { (this.h[ev] || []).forEach((f) => f(ev, d)); }
  loadSource(u) { this.src = u; } attachMedia() {} detachMedia() {} stopLoad() {} destroy() {}
}
vi.mock('hls.js', () => ({ default: FakeHls }));
vi.mock('../../lib/subtitles', async (orig) => await orig());

const { useHls } = await import('../../lib/player/useHls');
const { _resetDirectFailures } = await import('../../lib/player/directRoute');
const { default: useStartupSwitch, STARTUP_SWITCH_MS } = await import('../../lib/player/useStartupSwitch');
const { PROVEN_NO_FRAME_MS } = await import('../../lib/player/startRace');
const { tickSourceSwitch, beginSourceSwitch, SWITCH_HARD_MS } = await import('../../lib/player/switchFlow');

const PROXY = 'https://vm.example/m3u8-proxy?url=x';
const DIRECT = 'https://cdn.example/a.m3u8';
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const last = () => made.all[made.all.length - 1];

beforeEach(() => { made.all = []; _resetDirectFailures(); vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function hlsHarness(onAliveNoFrame) {
  const onRouteFallback = vi.fn();
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  const stream = { id: 'Vidrift-0', provider: 'Vidrift', masterUrl: PROXY, webDirectUrl: DIRECT };
  // One ref for every render: a new videoRef each render re-attached hls.js
  // in a loop and ran the test worker out of memory.
  const videoRef = { current: video };
  const onFatal = vi.fn();
  function Probe() { useHls({ videoRef, stream, onFatal, onRouteFallback, onAliveNoFrame }); return null; }
  render(<Probe />);
  return { video, onRouteFallback };
}

async function bytesFor10s(video) {
  for (let i = 0; i < 10; i++) {
    await act(async () => { video.dispatchEvent(new Event('progress')); vi.advanceTimersByTime(1000); });
  }
  await act(async () => { vi.advanceTimersByTime(1); });
  await flush();
}

describe('alive, no frame on a direct row', () => {
  it('goes to the next row at once: no proxy retry of the same row', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const onAlive = vi.fn(() => true);
    const { video, onRouteFallback } = hlsHarness(onAlive);
    await flush();
    expect(last().src).toBe(DIRECT);
    await bytesFor10s(video);
    expect(onAlive).toHaveBeenCalledTimes(1);
    expect(made.all).toHaveLength(1);
    expect(last().src).toBe(DIRECT);
    expect(onRouteFallback).not.toHaveBeenCalled();
  });

  it('the last playable row keeps today\'s patience: proxy retry as before', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const onAlive = vi.fn(() => false);
    const { video } = hlsHarness(onAlive);
    await flush();
    await bytesFor10s(video);
    expect(onAlive).toHaveBeenCalledTimes(1);
    expect(last().src).toBe(PROXY);
  });

  it('no bytes at all is not "alive": the 4 s proxy retry stays', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const onAlive = vi.fn(() => true);
    hlsHarness(onAlive);
    await flush();
    await act(async () => { vi.advanceTimersByTime(4200); });
    await flush();
    expect(onAlive).not.toHaveBeenCalled();
    expect(last().src).toBe(PROXY);
  });
});

function startupHarness({ proven, rows, held = false }) {
  const switchTo = vi.fn();
  const video = document.createElement('video');
  const refs = {
    videoRef: { current: video }, usedRef: { current: false }, startedRef: { current: false },
    sourceListRef: { current: rows }, currentSourceRef: { current: 'A' },
    recoverBySwitchingRef: { current: switchTo }, giveUpRef: { current: vi.fn() },
    isProven: () => proven, isHeld: () => held,
  };
  const stream = { masterUrl: 'https://vm/a' };
  function Probe() { useStartupSwitch({ stream, restartKey: 0, ...refs }); return null; }
  render(<Probe />);
  return { switchTo, video };
}

describe('a row proven in the race', () => {
  const two = [{ masterUrl: 'https://vm/a', provider: 'A' }, { masterUrl: 'https://vm/b', provider: 'B' }];

  it('is left at PROVEN_NO_FRAME_MS without a frame, even while bytes flow', () => {
    vi.useFakeTimers();
    const { switchTo, video } = startupHarness({ proven: true, rows: two });
    for (let t = 0; t < PROVEN_NO_FRAME_MS - 1000; t += 1000) {
      act(() => { vi.advanceTimersByTime(1000); video.dispatchEvent(new Event('progress')); });
    }
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1001); });
    expect(switchTo).toHaveBeenCalledWith('startup: proven, no frame');
  });

  it('held (paused, or play() refused): the proven rule does not fire', () => {
    vi.useFakeTimers();
    const { switchTo } = startupHarness({ proven: true, rows: two, held: true });
    act(() => { vi.advanceTimersByTime(PROVEN_NO_FRAME_MS + 1); });
    expect(switchTo).not.toHaveBeenCalledWith('startup: proven, no frame');
  });

  it('a row not proven keeps today\'s 15 s', () => {
    vi.useFakeTimers();
    const { switchTo } = startupHarness({ proven: false, rows: two });
    act(() => { vi.advanceTimersByTime(PROVEN_NO_FRAME_MS + 1); });
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(STARTUP_SWITCH_MS - PROVEN_NO_FRAME_MS); });
    expect(switchTo).toHaveBeenCalledWith('startup timeout');
  });

  it('the last playable row does not give up early', () => {
    vi.useFakeTimers();
    const { switchTo } = startupHarness({ proven: true, rows: [two[0]] });
    act(() => { vi.advanceTimersByTime(STARTUP_SWITCH_MS + 1); });
    expect(switchTo).not.toHaveBeenCalled();
  });

  it('a server switch to a proven row is judged dead at PROVEN_NO_FRAME_MS, others at 20 s', () => {
    const s = beginSourceSwitch({ target: { id: 'b' }, streamKey: 'old', now: 0 });
    const look = (now, proven) => tickSourceSwitch(s, { streamKey: 'new', alive: true, lastProgressAt: now - 100, now, proven }).verdict;
    expect(look(PROVEN_NO_FRAME_MS - 1, true)).toBe('wait');
    expect(look(PROVEN_NO_FRAME_MS + 1, true)).toBe('dead');
    expect(look(PROVEN_NO_FRAME_MS + 1, false)).toBe('wait');
    expect(SWITCH_HARD_MS).toBe(20000);
  });
});
