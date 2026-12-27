import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import { useRecovery } from '../../lib/player/useRecovery';
import { STALL_SWITCH_MS } from '../../lib/player/switchRules';

// A row that already played and then stalls (the app's StallSwitch). Before:
// a `playing` or `canplay` event restarted the count, and bytes in the last
// 6 s held the switch, so a row trickling bytes below real time (50-160 ms
// play bursts, pvh s03c/s03e on the app) never left. Now the time spent
// waiting counts, and only 5 s of real play (position) ends a stall.
const STREAM = { masterUrl: 'x' };
function harness(onReResolve = vi.fn(() => true)) {
  const api = {};
  const video = document.createElement('video');
  Object.defineProperty(video, 'currentTime', { value: 100, writable: true });
  Object.defineProperty(video, 'paused', { value: false, writable: true });
  const videoRef = { current: video };
  const hlsRef = { current: { bandwidthEstimate: 8_000_000, startLoad: vi.fn() } };
  function Probe() { Object.assign(api, useRecovery({ videoRef, hlsRef, stream: STREAM, onReResolve })); return null; }
  render(<Probe />);
  const fire = (e) => act(() => { video.dispatchEvent(new Event(e)); });
  fire('playing');                                   // the row played
  const wait = (ms, { bytes = false } = {}) => {
    fire('waiting');
    for (let t = 0; t < ms; t += 500) act(() => { if (bytes) api.noteProgress(); vi.advanceTimersByTime(500); });
  };
  // `rate`: seconds of position per 500 ms tick (0.5 = real time, 0.1 = a 100 ms burst).
  const play = (ms, { bytes = false, rate = 0.5 } = {}) => {
    fire('playing');
    for (let t = 0; t < ms; t += 500) act(() => { video.currentTime += rate; if (bytes) api.noteProgress(); vi.advanceTimersByTime(500); });
  };
  return { api, video, hlsRef, onReResolve, fire, wait, play };
}
beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }));
afterEach(() => { vi.useRealTimers(); Object.defineProperty(document, 'hidden', { value: false, configurable: true }); });

describe('mid-play stall clock', () => {
  it('short play bursts between waits do not restart it: the row is left', () => {
    const h = harness();
    // 1.5 s waiting, then a 100 ms burst (pvh s03c), with bytes all along.
    for (let i = 0; i < 40 && !h.onReResolve.mock.calls.length; i++) { h.wait(1500, { bytes: true }); h.play(500, { bytes: true, rate: 0.1 }); }
    expect(h.onReResolve).toHaveBeenCalledTimes(1);
    expect(h.onReResolve.mock.calls[0][0]).toMatchObject({ startup: false, bytesCame: true });
  });

  it('recent bytes do not hold the switch', () => {
    const h = harness();
    h.wait(STALL_SWITCH_MS + 1000, { bytes: true });
    expect(h.onReResolve).toHaveBeenCalledTimes(1);
  });

  it('canplay does not restart it either', () => {
    const h = harness();
    h.wait(15000);
    h.fire('canplay');
    h.wait(11000);
    expect(h.onReResolve).toHaveBeenCalledTimes(1);
  });

  it('a normal rebuffer (3 s, then play) never switches', () => {
    const h = harness();
    for (let i = 0; i < 15; i++) { h.wait(3000); h.play(6000); }
    expect(h.onReResolve).not.toHaveBeenCalled();
  });

  it('a slow but working row (8 s buffering with bytes, then 10 s of play) never switches', () => {
    const h = harness();
    for (let i = 0; i < 8; i++) { h.wait(8000, { bytes: true }); h.play(10000, { bytes: true }); }
    expect(h.onReResolve).not.toHaveBeenCalled();
  });

  it('a seek is judged from zero', () => {
    const h = harness();
    h.wait(20000);
    h.fire('seeking');
    h.wait(20000);
    expect(h.onReResolve).not.toHaveBeenCalled();
  });

  it('pause and a hidden tab do not count', () => {
    const h = harness();
    h.wait(10000);
    h.video.paused = true;
    h.fire('pause');
    h.wait(30000);
    h.video.paused = false;
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    h.wait(30000);
    expect(h.onReResolve).not.toHaveBeenCalled();
  });

  it('the last row kept while bytes come (callback answers false) stays on buffering and is judged again', () => {
    const h = harness(vi.fn(() => false));
    h.wait(STALL_SWITCH_MS + 1000, { bytes: true });
    expect(h.onReResolve).toHaveBeenCalledTimes(1);
    expect(h.api.stallStage).toBe('buffering');
    h.wait(STALL_SWITCH_MS + 1000, { bytes: true });
    expect(h.onReResolve).toHaveBeenCalledTimes(2);
  });
});
