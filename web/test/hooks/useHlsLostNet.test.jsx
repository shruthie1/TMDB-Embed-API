import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

// Records every hls.js instance and the url it was asked to load.
const made = { all: [] };
class FakeHls {
  static Events = { MANIFEST_PARSED: 'm', LEVEL_SWITCHED: 's', ERROR: 'e',
    AUDIO_TRACKS_UPDATED: 'atu', AUDIO_TRACK_SWITCHED: 'ats', MANIFEST_LOADED: 'ml', FRAG_LOADED: 'fl' };
  static isSupported = () => true;
  // A loader base so the hook wraps fLoader/pLoader as with real hls.js.
  static DefaultConfig = { loader: class { constructor() { this.stats = { loaded: 0 }; } load() {} abort() {} destroy() {} } };
  constructor(cfg) { this.cfg = cfg; this.levels = []; this.audioTracks = []; this.audioTrack = 0;
    this.h = {}; this.destroyed = false; made.all.push(this); }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); }
  emit(ev, d) { (this.h[ev] || []).forEach((f) => f(ev, d)); }
  loadSource(u) { this.src = u; } attachMedia() {} detachMedia() {} stopLoad() {} destroy() { this.destroyed = true; }
}
vi.mock('hls.js', () => ({ default: FakeHls }));
vi.mock('../../lib/subtitles', async (orig) => await orig());


const { useHls } = await import('../../lib/player/useHls');

// After the first frame, a fatal with no HTTP status is the host or the
// viewer's link. The server is blamed only when our origin answers.
const stream = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://vm.example/m3u8-proxy?url=x' };

function harness(linkUp) {
  const onFatal = vi.fn();
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  const videoRef = { current: video };
  function Probe() { useHls({ videoRef, stream, onFatal, linkUp }); return null; }
  render(<Probe />);
  return { onFatal, video };
}
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const last = () => made.all[made.all.length - 1];
const played = (video) => act(() => { video.dispatchEvent(new Event('loadeddata')); });

beforeEach(() => { made.all = []; vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

describe('useHls: fatal with no HTTP status after the first frame', () => {
  it('link up: the host is at fault, onFatal (next server)', async () => {
    const { onFatal, video } = harness(async () => true);
    await flush(); played(video);
    act(() => last().emit('e', { type: 'networkError', fatal: true, details: 'fragLoadError', response: { code: 0 } }));
    await flush();
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('link down: no server is blamed (the ladder holds and resumes)', async () => {
    const { onFatal, video } = harness(async () => false);
    await flush(); played(video);
    act(() => last().emit('e', { type: 'networkError', fatal: true, details: 'levelLoadError', response: { code: 0 } }));
    act(() => last().emit('e', { type: 'networkError', fatal: false, details: 'manifestLoadError', response: { code: 0 } }));
    act(() => last().emit('e', { type: 'networkError', fatal: false, details: 'manifestLoadError', response: { code: 0 } }));
    await flush();
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('a media error is the stream\'s own: onFatal at once, no check', async () => {
    const linkUp = vi.fn(async () => false);
    const { onFatal, video } = harness(linkUp);
    await flush(); played(video);
    act(() => last().emit('e', { type: 'mediaError', fatal: true, details: 'bufferAppendError' }));
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(linkUp).not.toHaveBeenCalled();
  });

  it('an HTTP status is an answer from the host: onFatal at once, no check', async () => {
    const linkUp = vi.fn(async () => false);
    const { onFatal, video } = harness(linkUp);
    await flush(); played(video);
    act(() => last().emit('e', { fatal: true, details: 'fragLoadError', response: { code: 403 } }));
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(linkUp).not.toHaveBeenCalled();
  });
});
