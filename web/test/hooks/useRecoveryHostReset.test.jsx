import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { useRecovery, watchHlsLoads } from '../../lib/player/useRecovery';

// A host that resets the connection mid-film: hls.js asks for the same
// segment again and again (118 times in 232 s, headless Chrome 2026-12-26)
// and every answer is a network error with no HTTP status.
const STREAM = { masterUrl: 'x' };

function fakeHls() {
  const subs = {};
  return {
    bandwidthEstimate: 8_000_000,
    startLoad: vi.fn(),
    on(ev, fn) { (subs[ev] ||= []).push(fn); },
    off(ev, fn) { subs[ev] = (subs[ev] || []).filter((f) => f !== fn); },
    emit(ev, data) { for (const fn of subs[ev] || []) fn(ev, data); },
  };
}

function harness({ linkUp, online = true } = {}) {
  const api = {};
  const onReResolve = vi.fn();
  const video = document.createElement('video');
  Object.defineProperty(video, 'currentTime', { value: 733, writable: true });
  const videoRef = { current: video };
  const hls = fakeHls();
  const hlsRef = { current: hls };
  function Probe({ on }) {
    Object.assign(api, useRecovery({ videoRef, hlsRef, stream: STREAM, onReResolve, online: on, linkUp }));
    return null;
  }
  const view = render(<Probe on={online} />);
  const unwire = watchHlsLoads(hls, api);
  return { api, video, hls, onReResolve, setOnline: (on) => view.rerender(<Probe on={on} />), unwire };
}

const stall = (v) => act(() => { v.dispatchEvent(new Event('waiting')); });
const jump = (ms) => act(() => { vi.advanceTimersByTime(ms); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
// hls.js retrying a segment the host resets: a request starts, then fails.
const resetOnce = (hls) => act(() => {
  hls.emit('hlsFragLoading', { frag: { sn: 223, type: 'main' } });
  hls.emit('hlsError', { type: 'networkError', details: 'fragLoadError', fatal: false, frag: { sn: 223, type: 'main' }, response: { code: 0, text: '' } });
});
async function resetsFor(hls, ms, every = 2000) {
  for (let t = 0; t < ms; t += every) { resetOnce(hls); jump(every); await flush(); }
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }));
afterEach(() => vi.useRealTimers());

describe('stall ladder: host reset mid-film', () => {
  it('a retried request that fails is not progress: the player moves on', async () => {
    const { video, hls, onReResolve } = harness({ linkUp: async () => true });
    await resetsFor(hls, 20000);            // the host has been failing for a while
    stall(video);                           // the buffer runs out
    await resetsFor(hls, 30000);
    expect(onReResolve).toHaveBeenCalledTimes(1);
    expect(onReResolve).toHaveBeenCalledWith({ startup: false });
  });

  it('moves within a few seconds of the stall when our origin answers', async () => {
    const { video, hls, onReResolve } = harness({ linkUp: async () => true });
    await resetsFor(hls, 10000);
    stall(video);
    await resetsFor(hls, 4000);
    expect(onReResolve).toHaveBeenCalledTimes(1);
  });

  it('a slow but moving download is still progress (rule 1)', async () => {
    const { video, hls, onReResolve, api } = harness({ linkUp: async () => true });
    stall(video);
    for (let t = 0; t < 40000; t += 5000) {
      act(() => hls.emit('hlsFragLoading', { frag: { sn: 1, type: 'main' } }));
      jump(5000); await flush();
      act(() => hls.emit('hlsFragLoaded', { frag: { sn: 1, type: 'main' } }));
    }
    expect(onReResolve).not.toHaveBeenCalled();
    expect(api.stallStage).toBe('buffering');
  });
});

describe('stall ladder: the viewer\'s own link is down', () => {
  it('navigator offline: no server is blamed, the same server resumes on return', async () => {
    const linkUp = vi.fn(async () => true);
    const { video, hls, onReResolve, setOnline } = harness({ linkUp, online: false });
    stall(video);
    await resetsFor(hls, 60000);
    expect(onReResolve).not.toHaveBeenCalled();
    hls.startLoad.mockClear();
    setOnline(true);
    await flush();
    expect(hls.startLoad).toHaveBeenCalled();   // resumes in place at once
    expect(onReResolve).not.toHaveBeenCalled();
  });

  it('online by navigator but no link (origin silent): holds, then resumes the same server', async () => {
    let up = false;
    const linkUp = vi.fn(async () => up);
    const { video, hls, onReResolve, api } = harness({ linkUp });
    stall(video);
    await resetsFor(hls, 90000);              // a slow return: 90 s with no link
    expect(onReResolve).not.toHaveBeenCalled();
    expect(api.stallStage).toBe('recovering');
    expect(linkUp).toHaveBeenCalled();
    hls.startLoad.mockClear();
    up = true;
    jump(5000); await flush();
    expect(hls.startLoad).toHaveBeenCalled();
    expect(onReResolve).not.toHaveBeenCalled();
  });

  it('after the link returns, a host that still resets is left', async () => {
    let up = false;
    const { video, hls, onReResolve } = harness({ linkUp: async () => up });
    stall(video);
    await resetsFor(hls, 40000);
    expect(onReResolve).not.toHaveBeenCalled();
    up = true;
    // Failures from before the link came back do not count: the host is judged
    // on fresh ones, so it is left by the ladder's 25 s stage, not at 2.5 s.
    await resetsFor(hls, 12000);
    expect(onReResolve).not.toHaveBeenCalled();
    await resetsFor(hls, 20000);
    expect(onReResolve).toHaveBeenCalledTimes(1);
  });
});
