import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const grabber = { grab: vi.fn(), stop: vi.fn(), destroy: vi.fn(), broken: false };
const create = vi.fn(async () => grabber);
vi.mock('../../lib/player/frameGrab', () => ({
  createFrameGrabber: (...a) => create(...a),
  captureFrame: vi.fn(async () => null),
}));
const { useFrameGrab } = await import('../../lib/player/useFrameGrab');
const { PREVIEW_REST_MS } = await import('../../lib/player/seekPreviewRules');

const direct = { id: 'castletv-0', masterUrl: 'https://vm/m3u8-proxy?url=x', webDirectUrl: 'https://cdn/x.m3u8' };
const proxy = { id: 'hubcloud-0', masterUrl: 'https://vm/m3u8-proxy?url=y', webDirectUrl: null };

function mainVideo(aheadS = 60) {
  const v = document.createElement('video');
  Object.defineProperty(v, 'duration', { value: 6000 });
  Object.defineProperty(v, 'currentTime', { value: 100 });
  Object.defineProperty(v, 'buffered', { value: { length: 1, start: () => 90, end: () => 100 + aheadS } });
  return v;
}
let revoked;
beforeEach(() => {
  vi.useFakeTimers();
  revoked = [];
  let n = 0;
  grabber.grab = vi.fn(async (t) => `blob:f${t}-${n++}`);
  grabber.stop = vi.fn(); grabber.destroy.mockClear(); create.mockClear();
  URL.revokeObjectURL = (u) => revoked.push(u);
});
afterEach(() => vi.useRealTimers());

const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };

describe('useFrameGrab', () => {
  it('a pointer grab waits PREVIEW_REST_MS, then shows the frame for its bucket', async () => {
    const videoRef = { current: mainVideo() };
    const { result } = renderHook((p) => useFrameGrab(p), { initialProps: { row: direct, videoRef, started: true, want: 1234 } });
    await act(async () => { await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS - 1); });
    expect(grabber.grab).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await flush();
    expect(grabber.grab).toHaveBeenCalledWith(1230);
    expect(result.current.frameFor(1239)).toBe('blob:f1230-0');
  });

  it('a moving pointer grabs only where it rests (superseded positions are dropped)', async () => {
    const videoRef = { current: mainVideo() };
    const { rerender } = renderHook((p) => useFrameGrab(p), { initialProps: { row: direct, videoRef, started: true, want: 100 } });
    for (const w of [200, 300, 400]) { await act(async () => { await vi.advanceTimersByTimeAsync(40); }); rerender({ row: direct, videoRef, started: true, want: w }); }
    await act(async () => { await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS); });
    await flush();
    expect(grabber.grab.mock.calls.map((c) => c[0])).toEqual([400]);
  });

  it('a cached bucket is not grabbed again', async () => {
    const videoRef = { current: mainVideo() };
    const { rerender } = renderHook((p) => useFrameGrab(p), { initialProps: { row: direct, videoRef, started: true, want: 50, immediate: true } });
    await flush(); await flush();
    rerender({ row: direct, videoRef, started: true, want: null, immediate: true });
    rerender({ row: direct, videoRef, started: true, want: 55, immediate: true });
    await flush(); await flush();
    expect(grabber.grab).toHaveBeenCalledTimes(1);
  });

  it('never before the first frame, and not while the main buffer ahead is short', async () => {
    const videoRef = { current: mainVideo(4) };
    const { rerender } = renderHook((p) => useFrameGrab(p), { initialProps: { row: direct, videoRef, started: false, want: 500, immediate: true } });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(create).not.toHaveBeenCalled();
    rerender({ row: direct, videoRef, started: true, want: 500, immediate: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(create).not.toHaveBeenCalled();          // 4 s ahead < PREVIEW_MIN_AHEAD_S
  });

  it('a proxy row never grabs: the VM carries no preview bytes', async () => {
    const videoRef = { current: mainVideo() };
    const { result } = renderHook((p) => useFrameGrab(p), { initialProps: { row: proxy, videoRef, started: true, want: 500, immediate: true } });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(create).not.toHaveBeenCalled();
    expect(result.current.capable).toBe(false);
  });

  it('a row change and unmount destroy the hidden player and revoke every frame', async () => {
    const videoRef = { current: mainVideo() };
    const { rerender, unmount } = renderHook((p) => useFrameGrab(p), { initialProps: { row: direct, videoRef, started: true, want: 50, immediate: true } });
    await flush(); await flush();
    const other = { ...direct, id: 'castletv-1', webDirectUrl: 'https://cdn/y.m3u8' };
    rerender({ row: other, videoRef, started: true, want: 50, immediate: true });
    await flush();
    expect(grabber.destroy).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual(['blob:f50-0']);
    await flush(); await flush();
    unmount();
    await flush();
    expect(grabber.destroy).toHaveBeenCalledTimes(2);
    expect(revoked).toHaveLength(2);
  });

  it('a grabber that cannot start (no MSE) leaves time only', async () => {
    create.mockImplementationOnce(async () => null);
    const videoRef = { current: mainVideo() };
    const { result } = renderHook((p) => useFrameGrab(p), { initialProps: { row: direct, videoRef, started: true, want: 50, immediate: true } });
    await flush(); await flush();
    expect(result.current.capable).toBe(false);
    expect(result.current.frameFor(50)).toBe(null);
  });

  it('a held TV key: one grab start per GRAB_GAP_MS, one in flight, the newest target wins', async () => {
    const starts = []; let inflight = 0; let maxInflight = 0;
    grabber.grab = vi.fn((t) => { starts.push([Date.now(), t]); inflight += 1; maxInflight = Math.max(maxInflight, inflight);
      return new Promise((r) => { const id = setTimeout(() => { inflight -= 1; r(`blob:${t}`); }, 300);
        grabber.stop = vi.fn(() => { clearTimeout(id); inflight -= 1; r(null); }); }); });
    const videoRef = { current: mainVideo() };
    const p = (want) => ({ row: direct, videoRef, started: true, want, immediate: true });
    const { rerender } = renderHook((q) => useFrameGrab(q), { initialProps: p(110) });
    for (let w = 120; w <= 220; w += 10) { await act(async () => { await vi.advanceTimersByTimeAsync(200); }); rerender(p(w)); }
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(maxInflight).toBe(1);
    for (let i = 1; i < starts.length; i += 1) expect(starts[i][0] - starts[i - 1][0]).toBeGreaterThanOrEqual(500);
    expect(starts.length).toBeLessThanOrEqual(Math.ceil(2200 / 500) + 1);
    expect(starts.at(-1)[1]).toBe(220);
  });

  it('a grab that hangs is stopped by the newer position: it never blocks the newest', async () => {
    let cut = null;
    grabber.grab = vi.fn((t) => new Promise((r) => { cut = () => r(null); if (t >= 300) setTimeout(() => r(`blob:${t}`), 50); }));
    grabber.stop = vi.fn(() => cut?.());
    const videoRef = { current: mainVideo() };
    const p = (want) => ({ row: direct, videoRef, started: true, want, immediate: true });
    const { result, rerender } = renderHook((q) => useFrameGrab(q), { initialProps: p(110) });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });   // 110 hangs
    rerender(p(300));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(grabber.stop).toHaveBeenCalled();
    expect(grabber.grab.mock.calls.map((c) => c[0])).toEqual([110, 300]);
    expect(result.current.frameFor(300)).toBe('blob:300');
  });

  it('a small TV (allowHidden false) never builds the hidden player', async () => {
    const videoRef = { current: mainVideo() };
    const { result } = renderHook((q) => useFrameGrab(q), { initialProps: { row: direct, videoRef, started: true, want: 500, immediate: true, allowHidden: false } });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(create).not.toHaveBeenCalled();
    expect(result.current.capable).toBe(false);
    expect(result.current.pending).toBe(false);
  });

  it('never starts the hidden player in a hidden page', async () => {
    const hidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
    let isHidden = true;
    Object.defineProperty(document, 'hidden', { get: () => isHidden, configurable: true });
    try {
      const videoRef = { current: mainVideo() };
      renderHook((q) => useFrameGrab(q), { initialProps: { row: direct, videoRef, started: true, want: 500, immediate: true } });
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(create).not.toHaveBeenCalled();
      isHidden = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      delete document.hidden;
      if (hidden) Object.defineProperty(Document.prototype, 'hidden', hidden);
    }
  });
});
