// useHls: a referrer-origin direct row loads through hls.js's FetchLoader with
// referrerPolicy 'origin' (the only way a browser sends our origin as Referer
// under the site's no-referrer meta). It is never retried through the proxy;
// a client that cannot send the Referer plays it via the proxy from the start.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

const made = { all: [] };
class BaseLoader { constructor(c) { this.c = c; this.stats = { loaded: 0 }; } load() {} abort() {} destroy() {} }
class XhrLoader extends BaseLoader {}
class FetchLoader extends BaseLoader {}
class FakeHls {
  static Events = { MANIFEST_PARSED: 'm', LEVEL_SWITCHED: 's', ERROR: 'e',
    AUDIO_TRACKS_UPDATED: 'atu', AUDIO_TRACK_SWITCHED: 'ats', MANIFEST_LOADED: 'ml', FRAG_LOADED: 'fl' };
  static isSupported = () => true;
  static DefaultConfig = { loader: XhrLoader };
  constructor(cfg) { this.cfg = cfg; this.levels = []; this.audioTracks = []; this.audioTrack = 0;
    this.h = {}; this.destroyed = false; made.all.push(this); }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); }
  emit(ev, d) { (this.h[ev] || []).forEach((f) => f(ev, d)); }
  loadSource(u) { this.src = u; } attachMedia() {} detachMedia() {} stopLoad() {} destroy() { this.destroyed = true; }
}
const hlsMod = { default: FakeHls, FetchLoader };
vi.mock('hls.js', () => hlsMod);
vi.mock('../../lib/subtitles', async (orig) => await orig());

const { useHls } = await import('../../lib/player/useHls');

const PROXY = 'https://vm.example/m3u8-proxy?url=x';
const DIRECT = 'https://2zo6sb3myz7fapc.globalexportgoods.shop/a/master.m3u8';

function harness(stream) {
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  const videoRef = { current: video }; const onFatal = vi.fn();
  function Probe() { useHls({ videoRef, stream, onFatal }); return null; }
  render(<Probe />);
  return { video, onFatal };
}
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const last = () => made.all[made.all.length - 1];
// The base loader under the wrappers (the start-race segment cache adds one).
const proto = (C) => {
  let P = Object.getPrototypeOf(C.prototype).constructor;
  while (P?.name === 'CachedSegmentLoader') P = Object.getPrototypeOf(P.prototype).constructor;
  return P;
};

beforeEach(() => { made.all = []; vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('useHls referrer-origin direct rows', () => {
  const stream = { id: 'vidout-0', provider: 'vidout', masterUrl: PROXY, webDirectUrl: DIRECT, webReferrer: 'origin' };

  it('loads the direct url via FetchLoader with referrerPolicy origin on every request', async () => {
    harness(stream);
    await flush();
    const h = last();
    expect(h.src).toBe(DIRECT);
    expect(h.cfg.loader).toBe(FetchLoader);
    // fLoader/pLoader wrap the fetch loader, not the XHR default.
    expect(proto(h.cfg.fLoader)).toBe(FetchLoader);
    expect(proto(h.cfg.pLoader)).toBe(FetchLoader);
    const req = h.cfg.fetchSetup({ url: DIRECT }, { method: 'GET', mode: 'cors', credentials: 'same-origin' });
    expect(req.url).toBe(DIRECT);
    expect(req.referrerPolicy).toBe('origin');
  });

  it('no frame by 10 s: no proxy retry, the direct FetchLoader attempt stays', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { video, onFatal } = harness(stream);
    await flush();
    for (let i = 0; i < 10; i++) {
      await act(async () => { video.dispatchEvent(new Event('progress')); vi.advanceTimersByTime(1000); });
    }
    await act(async () => { vi.advanceTimersByTime(1); });
    await flush();
    expect(made.all).toHaveLength(1);
    expect(last().src).toBe(DIRECT);
    expect(last().cfg.loader).toBe(FetchLoader);
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('a direct fatal goes to onFatal (next server), never a proxy attempt', async () => {
    const { onFatal } = harness(stream);
    await flush();
    act(() => last().emit('e', { fatal: true, details: 'manifestLoadError', response: { code: 404 } }));
    await flush();
    expect(made.all).toHaveLength(1);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('an hls.js build with no FetchLoader cannot send the Referer: proxy from the first request', async () => {
    const saved = hlsMod.FetchLoader;
    hlsMod.FetchLoader = undefined;
    try {
      harness(stream);
      await flush();
      expect(made.all).toHaveLength(1);
      expect(last().src).toBe(PROXY);
      expect(last().cfg.fetchSetup).toBeUndefined();
    } finally { hlsMod.FetchLoader = saved; }
  });

  it('Safari native HLS cannot send the Referer: proxy from the first request', async () => {
    const saved = FakeHls.isSupported;
    FakeHls.isSupported = () => false;
    try {
      const video = Object.assign(document.createElement('video'), { canPlayType: () => 'maybe' });
      const videoRef = { current: video };
      function Probe() { useHls({ videoRef, stream, onFatal: vi.fn() }); return null; }
      render(<Probe />);
      await flush();
      expect(made.all).toHaveLength(0);
      expect(video.getAttribute('src')).toBe(PROXY);
    } finally { FakeHls.isSupported = saved; }
  });

  it('a plain direct row keeps the default loader', async () => {
    harness({ ...stream, webReferrer: null });
    await flush();
    expect(last().cfg.fetchSetup).toBeUndefined();
    expect(proto(last().cfg.fLoader)).toBe(XhrLoader);
  });
});
