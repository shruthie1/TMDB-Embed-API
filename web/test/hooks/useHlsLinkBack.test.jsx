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
const { useRecovery, watchHlsLoads } = await import('../../lib/player/useRecovery');

// The viewer's link drops while 30 s of film is still buffered. hls.js retries,
// fails with no HTTP status and goes fatal (it stops loading). The link is back
// at 10 s. The buffer ends at 30 s. The server never did anything wrong.
const STREAM = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://vm.example/m3u8-proxy?url=x' };

function harness(link) {
  const onFatal = vi.fn();
  const onReResolve = vi.fn();
  const video = Object.assign(document.createElement('video'), { canPlayType: () => '' });
  Object.defineProperty(video, 'currentTime', { value: 700, writable: true });
  const videoRef = { current: video };
  const linkUp = vi.fn(async () => link.up);
  const out = { onFatal, onReResolve, video, linkUp };
  // As Player.jsx wires it: useHls first, the ladder after, fed by watchHlsLoads.
  function Probe({ stream }) {
    const recRef = { current: null };
    const hls = useHls({ videoRef, stream, onFatal, linkUp, onLinkBack: () => out.rec?.noteLinkBack?.() });
    const rec = useRecovery({ videoRef, hlsRef: hls.hlsRef, stream, onReResolve, online: link.online !== false, linkUp });
    recRef.current = rec;
    out.rec = rec;
    out.hlsRef = hls.hlsRef;
    return null;
  }
  out.view = render(<Probe stream={STREAM} />);
  return out;
}
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const jump = async (ms) => { for (let t = 0; t < ms; t += 500) { await act(async () => { vi.advanceTimersByTime(500); }); await flush(); } };
const last = () => made.all[made.all.length - 1];
const NET = { type: 'networkError', details: 'fragLoadError', frag: { sn: 70, type: 'main' }, response: { code: 0 } };

async function linkDropsWithBuffer(h) {
  await flush();
  act(() => { h.video.dispatchEvent(new Event('loadeddata')); });
  const hls = last();
  hls.startLoad = vi.fn();
  const unwire = watchHlsLoads(hls, h.rec);
  for (let i = 0; i < 4; i++) {
    act(() => { hls.emit('hlsFragLoading', { frag: NET.frag }); hls.emit('e', { ...NET, fatal: false }); hls.emit('hlsError', { ...NET, fatal: false }); });
  }
  act(() => { hls.emit('e', { ...NET, fatal: true }); hls.emit('hlsError', { ...NET, fatal: true }); });
  await flush();
  return { hls, unwire };
}

beforeEach(() => { made.all = []; vi.useFakeTimers({ shouldAdvanceTime: false }); vi.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a fatal held for the link, with film still buffered', () => {
  it('link back at 10 s: loading resumes on the same server, and the buffer ending later blames nobody', async () => {
    const link = { up: false };
    const h = harness(link);
    const { hls } = await linkDropsWithBuffer(h);
    expect(h.onFatal).not.toHaveBeenCalled();
    await jump(10000);
    link.up = true;
    await jump(6000);                         // the next link check
    expect(hls.startLoad).toHaveBeenCalled();  // same server, loading again
    await jump(14000);                         // 30 s: the buffer runs out
    act(() => { h.video.dispatchEvent(new Event('waiting')); });
    await jump(5000);                          // past the 2.5 s host check
    expect(h.onReResolve).not.toHaveBeenCalled();
    expect(h.onFatal).not.toHaveBeenCalled();
  });

  it('navigator back online: resumes at once on the same server', async () => {
    const link = { up: false };
    const h = harness(link);
    const { hls } = await linkDropsWithBuffer(h);
    await jump(2000);
    link.up = true;
    act(() => { window.dispatchEvent(new Event('online')); });
    await flush();
    expect(hls.startLoad).toHaveBeenCalled();
    expect(h.onFatal).not.toHaveBeenCalled();
  });

  it('stream swapped while waiting for the link: no late startLoad, no timer left', async () => {
    const link = { up: false };
    const h = harness(link);
    const { hls } = await linkDropsWithBuffer(h);
    h.view.rerender(null);                     // player closed
    await flush();
    link.up = true;
    act(() => { window.dispatchEvent(new Event('online')); });
    await jump(12000);
    expect(hls.startLoad).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
