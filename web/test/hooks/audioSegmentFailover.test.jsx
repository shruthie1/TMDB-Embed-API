import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

// 2026-12-25 CastleTV demux, Vikram (743563): video segment 0 was 200, the
// Telugu rendition's segment 0 a 502 "demux failed" on every retry. hls.js
// keeps those NON-fatal, so the player sat on "Trying CastleTV" with
// readyState 0 for over 60 s and never failed over.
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
const { fatalAction, audioSegmentFailCounter, AUDIO_SEGMENT_FAILS } = await import('../../lib/player/fatalPolicy');

const PROXY = 'https://vm.example/castle-demux/abc/master.m3u8';
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const last = () => made.all[made.all.length - 1];

function harness() {
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  const videoRef = { current: video };
  const onFatal = vi.fn();
  const stream = { id: 'CastleTV-1', provider: 'CastleTV', masterUrl: PROXY };
  function Probe() { useHls({ videoRef, stream, onFatal }); return null; }
  render(<Probe />);
  return { onFatal };
}
const fragErr = (type, sn, code = 502, details = 'fragLoadError') =>
  ({ type: 'networkError', details, fatal: false, frag: { type, sn, level: 0 }, response: { code } });
const err = (d) => act(() => { last().emit('e', d); });
const loaded = (type, sn) => act(() => { last().emit('fl', { frag: { type, sn, stats: { loaded: 300000 } }, payload: new ArrayBuffer(300000) }); });

beforeEach(() => { made.all = []; _resetDirectFailures(); vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

describe('audio segments that keep failing leave the row', () => {
  it('the same audio fragment failing 3 times in a row: stopLoad, then a failover fatal', async () => {
    const h = harness();
    await flush();
    loaded('main', 0); // video segment 0 is fine, as on Vikram
    err(fragErr('audio', 0));
    err(fragErr('audio', 0));
    expect(h.onFatal).not.toHaveBeenCalled();
    err(fragErr('audio', 0));
    expect(h.onFatal).toHaveBeenCalledTimes(1);
    const data = h.onFatal.mock.calls[0][0];
    expect(data).toMatchObject({ fatal: true, details: 'audioSegments' });
    expect(data.reason).toContain('http 502');
    expect(last().stopped).toBeGreaterThan(0);
    expect(fatalAction(data)).toMatchObject({ kind: 'noaudio', failover: true });
    err(fragErr('audio', 0)); // fires once
    expect(h.onFatal).toHaveBeenCalledTimes(1);
  });

  it('healthy rows: one blip then a loaded audio fragment, video errors and failures on different fragments never fire', async () => {
    const h = harness();
    await flush();
    err(fragErr('audio', 4));
    err(fragErr('audio', 4));
    loaded('audio', 4);
    err(fragErr('audio', 5));
    err(fragErr('audio', 5));
    for (let i = 0; i < 5; i++) err(fragErr('main', 7));
    err(fragErr('audio', 6, 0, 'fragLoadTimeOut'));
    err(fragErr('subtitle', 1)); err(fragErr('subtitle', 1)); err(fragErr('subtitle', 1));
    expect(h.onFatal).not.toHaveBeenCalled();
    expect(last().stopped).toBe(0);
  });
});

describe('audioSegmentFailCounter', () => {
  it('counts timeouts too, and names them', () => {
    const c = audioSegmentFailCounter();
    let label = null;
    for (let i = 0; i < AUDIO_SEGMENT_FAILS; i++) label = c.onError(fragErr('audio', 2, 0, 'fragLoadTimeOut'));
    expect(label).toBe('3x fragLoadTimeOut audio/2');
  });
  it('ignores hls.js fatals (onFatal already gets those) and other error kinds', () => {
    const c = audioSegmentFailCounter();
    for (let i = 0; i < 5; i++) {
      expect(c.onError({ ...fragErr('audio', 1), fatal: true })).toBeNull();
      expect(c.onError({ ...fragErr('audio', 1), details: 'bufferAppendError' })).toBeNull();
    }
  });
});
