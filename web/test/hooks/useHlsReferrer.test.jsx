// useHls: a referrer-origin direct row loads through hls.js's FetchLoader with
// referrerPolicy 'origin' (the only way a browser sends our origin as Referer
// under the site's no-referrer meta). Its proxy fallback goes back to the
// default loader with no Referer change.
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
vi.mock('hls.js', () => ({ default: FakeHls, FetchLoader }));
vi.mock('../../lib/subtitles', async (orig) => await orig());

const { useHls } = await import('../../lib/player/useHls');
const { _resetDirectFailures } = await import('../../lib/player/directRoute');

const PROXY = 'https://vm.example/m3u8-proxy?url=x';
const DIRECT = 'https://2zo6sb3myz7fapc.globalexportgoods.shop/a/master.m3u8';

function harness(stream) {
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  const videoRef = { current: video }; const onFatal = vi.fn(); const onRouteFallback = vi.fn();
  function Probe() { useHls({ videoRef, stream, onFatal, onRouteFallback }); return null; }
  render(<Probe />);
  return { video };
}
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const last = () => made.all[made.all.length - 1];
// The base loader under the wrappers (the start-race segment cache adds one).
const proto = (C) => {
  let P = Object.getPrototypeOf(C.prototype).constructor;
  while (P?.name === 'CachedSegmentLoader') P = Object.getPrototypeOf(P.prototype).constructor;
  return P;
};

beforeEach(() => { made.all = []; _resetDirectFailures(); vi.spyOn(console, 'info').mockImplementation(() => {}); });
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

  it('the proxy fallback uses the default loader and no fetchSetup', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { video } = harness(stream);
    await flush();
    for (let i = 0; i < 10; i++) {
      await act(async () => { video.dispatchEvent(new Event('progress')); vi.advanceTimersByTime(1000); });
    }
    await act(async () => { vi.advanceTimersByTime(1); });
    await flush();
    const h = last();
    expect(h.src).toBe(PROXY);
    expect(h.cfg.loader).toBeUndefined();
    expect(h.cfg.fetchSetup).toBeUndefined();
    expect(proto(h.cfg.fLoader)).toBe(XhrLoader);
  });

  it('a plain direct row keeps the default loader', async () => {
    harness({ ...stream, webReferrer: null });
    await flush();
    expect(last().cfg.fetchSetup).toBeUndefined();
    expect(proto(last().cfg.fLoader)).toBe(XhrLoader);
  });
});
