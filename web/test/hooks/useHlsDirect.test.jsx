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

const PROXY = 'https://vm.example/m3u8-proxy?url=x';
const DIRECT = 'https://img1.hscow.com/a.m3u8';

function harness(stream) {
  const onFatal = vi.fn();
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  const videoRef = { current: video };
  const out = { onFatal, video, api: null };
  function Probe() { out.api = useHls({ videoRef, stream, onFatal }); return null; }
  render(<Probe />);
  return out;
}
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const last = () => made.all[made.all.length - 1];

let logs;
beforeEach(() => {
  made.all = [];
  logs = [];
  vi.spyOn(console, 'info').mockImplementation((...a) => logs.push(a.join(' ')));
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('useHls web-direct routing', () => {
  const stream = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: PROXY, webDirectUrl: DIRECT };

  it('plays the direct url first and logs the decision', async () => {
    harness(stream);
    await flush();
    expect(made.all.length).toBe(1);
    expect(last().src).toBe(DIRECT);
    expect(logs.some((l) => /\[route\] web direct provider=CastleTV host=img1\.hscow\.com/.test(l))).toBe(true);
  });

  it('a single non-fatal fragment error is left to hls.js (no proxy fallback)', async () => {
    const { onFatal } = harness(stream);
    await flush();
    act(() => last().emit('e', { fatal: false, details: 'fragLoadError', response: { code: 0 } }));
    await flush();
    expect(made.all.length).toBe(1);
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('a direct failure before the first frame goes to onFatal (next server), never the same row via proxy', async () => {
    const { onFatal } = harness(stream);
    await flush();
    const first = last();
    // Two manifest failures escalate to fatal (existing rule). The 403 reaches
    // onFatal as is, so the player's stale-link and failover rules apply.
    act(() => first.emit('e', { fatal: false, details: 'manifestLoadError', response: { code: 403 } }));
    act(() => first.emit('e', { fatal: false, details: 'manifestLoadError', response: { code: 403 } }));
    await flush();
    expect(made.all.length).toBe(1);
    expect(made.all.some((h) => h.src === PROXY)).toBe(false);
    expect(onFatal).toHaveBeenCalledTimes(1);
    const [data, inst, src] = onFatal.mock.calls[0];
    expect(data).toMatchObject({ fatal: true, details: 'manifestLoadError', response: { code: 403 } });
    expect(inst).toBe(first);
    expect(src).toBe(stream);
    expect(logs.some((l) => /\[route\] web direct-failed .*fallback=none next=failover/.test(l))).toBe(true);
    expect(logs.some((l) => /fallback=proxy/.test(l))).toBe(false);
  });

  it('a fatal hls.js error on direct reaches onFatal once', async () => {
    const { onFatal } = harness(stream);
    await flush();
    act(() => last().emit('e', { fatal: true, details: 'levelLoadError', response: { code: 0 } }));
    act(() => last().emit('e', { fatal: true, details: 'levelLoadError', response: { code: 0 } }));
    await flush();
    expect(made.all.length).toBe(1);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('the attempt mode stays direct: there is no proxy attempt', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { api } = harness(stream);
    await flush();
    expect(api.routeRef.current).toBe('direct');
    await act(async () => { vi.advanceTimersByTime(10001); });
    await flush();
    expect(api.routeRef.current).toBe('direct');
  });

  it('a stream with no masterUrl does not keep the previous direct route', async () => {
    const out = { api: null };
    const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
    const videoRef = { current: video };
    const onFatal = vi.fn();
    const masterless = { id: 'x', provider: 'CastleTV', masterUrl: null };
    function Probe({ s }) { out.api = useHls({ videoRef, stream: s, onFatal }); return null; }
    const { rerender } = render(<Probe s={stream} />);
    await flush();
    expect(out.api.routeRef.current).toBe('direct');
    rerender(<Probe s={masterless} />);
    await flush();
    expect(out.api.routeRef.current).toBeNull();
  });

  it('no first frame within 10 s on direct: no proxy retry, the switch clocks decide', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { video, onFatal } = harness(stream);
    await flush();
    expect(last().src).toBe(DIRECT);
    // Bytes keep arriving (slow, not stalled), so only the 10 s cap applies.
    for (let i = 0; i < 10; i++) {
      await act(async () => { video.dispatchEvent(new Event('progress')); vi.advanceTimersByTime(1000); });
    }
    await act(async () => { vi.advanceTimersByTime(1); });
    await flush();
    expect(made.all.length).toBe(1);
    expect(last().src).toBe(DIRECT);
    expect(onFatal).not.toHaveBeenCalled();
    expect(logs.some((l) => /direct-stalled .*reason=no-first-frame-10s fallback=none/.test(l))).toBe(true);
  });

  it('a fatal after a stall still reaches onFatal (failover)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { onFatal } = harness(stream);
    await flush();
    await act(async () => { vi.advanceTimersByTime(4200); });
    act(() => last().emit('e', { fatal: true, details: 'fragLoadError', response: { code: 404 } }));
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(made.all.length).toBe(1);
  });

  it('after the first frame a direct error is a normal error (no proxy retry)', async () => {
    const { onFatal, video } = harness(stream);
    await flush();
    act(() => { video.dispatchEvent(new Event('loadeddata')); });
    act(() => last().emit('e', { fatal: true, details: 'fragLoadError' }));
    expect(made.all.length).toBe(1);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('a row without webDirectUrl plays the proxied url, as before', async () => {
    harness({ ...stream, webDirectUrl: null });
    await flush();
    expect(last().src).toBe(PROXY);
  });

  it('progressive direct: video error before loadeddata goes to onFatal, the src never moves to the proxy', async () => {
    const { video, onFatal } = harness({ ...stream, progressive: true, masterUrl: 'https://vm.example/ts-proxy?url=y', webDirectUrl: 'https://cdn.example/v.mp4' });
    await flush();
    expect(video.getAttribute('src')).toBe('https://cdn.example/v.mp4');
    act(() => { video.dispatchEvent(new Event('error')); });
    expect(video.getAttribute('src')).toBe('https://cdn.example/v.mp4');
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal.mock.calls[0][0]).toMatchObject({ fatal: true, message: 'CastleTV did not play.' });
  });
});

// P6 (2026-11-22): a direct row with NO bytes for 4 s before the first frame
// once went to the proxy at 4 s. Now it is only logged: no proxy retry, the
// startup and switch clocks move to the next server.
describe('useHls direct stall: no bytes for 4 s', () => {
  const stream = { id: 'MultiMovies-0', provider: 'MultiMovies', masterUrl: PROXY, webDirectUrl: DIRECT };

  it('no bytes at all for 4 s: logged, no proxy retry', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const { onFatal } = harness(stream);
    await flush();
    expect(last().src).toBe(DIRECT);
    await act(async () => { vi.advanceTimersByTime(4200); });
    await flush();
    expect(made.all.length).toBe(1);
    expect(last().src).toBe(DIRECT);
    expect(onFatal).not.toHaveBeenCalled();
    expect(logs.some((l) => /direct-stalled .*reason=no-bytes-4s fallback=none/.test(l))).toBe(true);
  });

  it('a playlist arrived, then nothing for 4 s: still the direct url', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    harness(stream);
    await flush();
    await act(async () => { vi.advanceTimersByTime(2000); });
    act(() => last().emit('ml', {}));          // MANIFEST_LOADED = bytes
    await act(async () => { vi.advanceTimersByTime(3900); });
    expect(last().src).toBe(DIRECT);
    await act(async () => { vi.advanceTimersByTime(200); });
    await flush();
    expect(made.all.length).toBe(1);
    expect(last().src).toBe(DIRECT);
  });

  it('fragment bytes flowing (loader stats) keep the direct row past 4 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    harness(stream);
    await flush();
    // The fragment loader the hook wraps: its stats.loaded grows from onprogress.
    const Loader = last().cfg.fLoader;
    expect(Loader).toBeTruthy();
    const l = new Loader();
    l.load({ frag: { type: 'main' } }, {}, { onSuccess() {} });
    for (let i = 1; i <= 8; i++) {
      l.stats.loaded = i * 100_000;
      await act(async () => { vi.advanceTimersByTime(1000); });
    }
    expect(last().src).toBe(DIRECT);
  });
});
