import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

// RACE-SPEC-V2.md: the hedge asks "does the head have media bytes yet?".
// That means a real media segment: not an init segment, not an audio-only
// fragment, not a tiny stand-in (vidrock and showsst send 70-72 byte images
// with HTTP 200), or mp4 data in video.buffered.
//
// Bytes but no frame: a stub head pulled 113 MB in 10 s. Six media segments
// in and video.buffered still empty is "proven, no frame" at once.
const made = { all: [] };
class FakeHls {
  static Events = { MANIFEST_PARSED: 'm', LEVEL_SWITCHED: 's', ERROR: 'e', AUDIO_TRACKS_UPDATED: 'atu',
    AUDIO_TRACK_SWITCHED: 'ats', MANIFEST_LOADED: 'ml', FRAG_LOADED: 'fl', FRAG_BUFFERED: 'fb', BUFFER_APPENDED: 'ba' };
  static isSupported = () => true;
  static DefaultConfig = { loader: class { constructor() { this.stats = { loaded: 0 }; } load() {} abort() {} destroy() {} } };
  constructor(cfg) { this.cfg = cfg; this.levels = []; this.audioTracks = []; this.audioTrack = 0; this.h = {}; this.stopped = 0; made.all.push(this); }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); }
  emit(ev, d) { (this.h[ev] || []).forEach((f) => f(ev, d)); }
  loadSource(u) { this.src = u; } attachMedia() {} detachMedia() {} stopLoad() { this.stopped += 1; } destroy() {}
}
vi.mock('hls.js', () => ({ default: FakeHls }));
vi.mock('../../lib/subtitles', async (orig) => await orig());

const { useHls } = await import('../../lib/player/useHls');
const { _resetDirectFailures } = await import('../../lib/player/directRoute');
const { RACE_MIN_SEGMENT_BYTES } = await import('../../lib/player/startRace');
const { putSegment, segmentCacheBytes, clearSegments, SEGMENT_STEADY_MS } = await import('../../lib/player/segmentCache');

const PROXY = 'https://vm.example/m3u8-proxy?url=x';
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const last = () => made.all[made.all.length - 1];

function ranges(list) {
  return { length: list.length, start: (i) => list[i][0], end: (i) => list[i][1] };
}

function harness({ stream = { id: 'Stub-0', provider: 'Stub', masterUrl: PROXY }, onAliveNoFrame = vi.fn(() => true) } = {}) {
  const onMediaBytes = vi.fn();
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  let buffered = [];
  Object.defineProperty(video, 'buffered', { get: () => ranges(buffered), configurable: true });
  // One ref for every render: useHls re-attaches when videoRef changes.
  const videoRef = { current: video };
  const onFatal = vi.fn();
  function Probe() { useHls({ videoRef, stream, onFatal, onMediaBytes, onAliveNoFrame }); return null; }
  render(<Probe />);
  return { video, onMediaBytes, onAliveNoFrame, onFatal, setBuffered: (b) => { buffered = b; } };
}

const frag = (over = {}) => {
  const bytes = over.bytes ?? 400000;
  return { frag: { type: over.type ?? 'main', sn: over.sn ?? 1, stats: { loaded: bytes } }, payload: new ArrayBuffer(bytes) };
};
const load = (d) => act(() => { last().emit('fl', d); });

beforeEach(() => { made.all = []; _resetDirectFailures(); vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('media bytes for the hedge', () => {
  it('one call, on the first real media segment', async () => {
    const h = harness();
    await flush();
    load(frag({ sn: 1 }));
    load(frag({ sn: 2 }));
    expect(h.onMediaBytes).toHaveBeenCalledTimes(1);
  });

  it('an init segment, an audio fragment or a 72-byte stand-in is not media', async () => {
    const h = harness();
    await flush();
    load(frag({ sn: 'initSegment', bytes: 4000 }));
    load(frag({ type: 'audio', sn: 1 }));
    load(frag({ sn: 1, bytes: 72 }));
    load(frag({ sn: 2, bytes: RACE_MIN_SEGMENT_BYTES - 1 }));
    expect(h.onMediaBytes).not.toHaveBeenCalled();
    load(frag({ sn: 3, bytes: RACE_MIN_SEGMENT_BYTES }));
    expect(h.onMediaBytes).toHaveBeenCalledTimes(1);
  });

  it('an mp4 row: data in video.buffered', async () => {
    const h = harness({ stream: { id: 'MM-0', provider: 'MultiMovies', masterUrl: 'https://vm.example/ts-proxy?url=y', progressive: true } });
    await flush();
    act(() => { h.video.dispatchEvent(new Event('progress')); });
    expect(h.onMediaBytes).not.toHaveBeenCalled();
    h.setBuffered([[0, 4.2]]);
    act(() => { h.video.dispatchEvent(new Event('progress')); });
    expect(h.onMediaBytes).toHaveBeenCalledTimes(1);
  });
});

describe('bytes but no frame', () => {
  it('six media segments and nothing buffered: left at once, no 10 s wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness();
    await flush();
    for (let sn = 1; sn <= 5; sn++) load(frag({ sn }));
    expect(h.onAliveNoFrame).not.toHaveBeenCalled();
    load(frag({ sn: 6 }));
    expect(h.onAliveNoFrame).toHaveBeenCalledTimes(1);
    load(frag({ sn: 7 }));
    expect(h.onAliveNoFrame).toHaveBeenCalledTimes(1);
  });

  it('no other row left: loading goes on, with the retries it had before (no stop)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness({ onAliveNoFrame: vi.fn(() => false) });
    await flush();
    for (let sn = 1; sn <= 7; sn++) load(frag({ sn }));
    expect(h.onAliveNoFrame).toHaveBeenCalledTimes(1);
    expect(last().stopped).toBe(0);
  });

  it('no other row left on a direct row: the 10 s proxy retry still runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness({
      stream: { id: 'Stub-0', provider: 'Stub', masterUrl: PROXY, webDirectUrl: 'https://cdn.example/a/master.m3u8' },
      onAliveNoFrame: vi.fn(() => false),
    });
    await flush();
    expect(last().src).toBe('https://cdn.example/a/master.m3u8');
    for (let sn = 1; sn <= 6; sn++) load(frag({ sn }));
    expect(last().stopped).toBe(0);
    await act(async () => { vi.advanceTimersByTime(10500); });
    await flush();
    expect(made.all.length).toBe(2);
    expect(last().src).toBe(PROXY);
  });

  it('slow separate audio: video appended but nothing playable yet is not caught', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness();
    await flush();
    load(frag({ sn: 1 }));
    // hls.js appended video; video.buffered (audio AND video) stays empty
    // while the audio rendition is still loading.
    act(() => { last().emit('ba', { type: 'video', timeRanges: { video: ranges([[0, 6]]) } }); });
    for (let sn = 2; sn <= 8; sn++) load(frag({ sn }));
    act(() => { last().emit('fb', { frag: { type: 'main', sn: 8 } }); });
    expect(h.video.buffered.length).toBe(0);
    expect(h.onAliveNoFrame).not.toHaveBeenCalled();
    expect(last().stopped).toBe(0);
  });

  it('an audio append alone does not count as video', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness();
    await flush();
    act(() => { last().emit('ba', { type: 'audio', timeRanges: { audio: ranges([[0, 6]]) } }); });
    for (let sn = 1; sn <= 6; sn++) load(frag({ sn }));
    expect(h.onAliveNoFrame).toHaveBeenCalledTimes(1);
  });

  it('muxed audio+video appended counts as video', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness();
    await flush();
    act(() => { last().emit('ba', { type: 'audiovideo', timeRanges: { audiovideo: ranges([[0, 6]]) } }); });
    for (let sn = 1; sn <= 6; sn++) load(frag({ sn }));
    expect(h.onAliveNoFrame).not.toHaveBeenCalled();
  });

  it('a normal slow start is not caught: six segments with buffered media', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness();
    await flush();
    load(frag({ sn: 1 }));
    h.setBuffered([[0, 6]]);
    for (let sn = 2; sn <= 8; sn++) load(frag({ sn }));
    act(() => { last().emit('fb', { frag: { type: 'main', sn: 8 } }); });
    expect(h.onAliveNoFrame).not.toHaveBeenCalled();
    expect(last().stopped).toBe(0);
  });

  it('stand-ins and audio fragments do not count toward the six', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const h = harness();
    await flush();
    for (let sn = 1; sn <= 5; sn++) load(frag({ sn }));
    load(frag({ type: 'audio', sn: 1 }));
    load(frag({ sn: 'initSegment', bytes: 4000 }));
    expect(h.onAliveNoFrame).not.toHaveBeenCalled();
  });
});

// Review 2026-12-24: a fatal from the old head between the hedge switch and
// its teardown blamed the new row. The event carries its own stream.
describe('a fatal names its own stream', () => {
  it('onFatal gets the stream that hls instance was playing', async () => {
    const stream = { id: 'Head-0', provider: 'Head', masterUrl: PROXY };
    const h = harness({ stream });
    await flush();
    act(() => { last().emit('e', { fatal: true, type: 'networkError', details: 'fragLoadError' }); });
    expect(h.onFatal).toHaveBeenCalledTimes(1);
    expect(h.onFatal.mock.calls[0][2]).toBe(stream);
  });
});

it('onAliveNoFrame gets the stream too, so an old row cannot blame the new one', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  const stream = { id: 'Head-0', provider: 'Head', masterUrl: PROXY };
  const h = harness({ stream });
  await flush();
  for (let sn = 1; sn <= 6; sn++) load(frag({ sn }));
  expect(h.onAliveNoFrame).toHaveBeenCalledWith(stream);
});

// Review 2026-12-24: kept segments are freed once playback is steady.
describe('kept segments are freed when playback is steady', () => {
  it('SEGMENT_STEADY_MS after the first frame, not before', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    clearSegments();
    const h = harness();
    await flush();
    putSegment('https://b.test/seg0.ts', new ArrayBuffer(400000));
    act(() => { h.video.dispatchEvent(new Event('loadeddata')); });
    await act(async () => { vi.advanceTimersByTime(SEGMENT_STEADY_MS - 100); });
    expect(segmentCacheBytes()).toBe(400000);
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(segmentCacheBytes()).toBe(0);
  });
});
