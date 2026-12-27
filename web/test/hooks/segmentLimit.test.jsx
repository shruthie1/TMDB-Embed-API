import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import { toSource } from '../../lib/backend';
import { noByteLimitMs, SEGMENT_LIMIT_CAP_MS } from '../../lib/player/segmentLimit';
import { beginSourceSwitch, tickSourceSwitch, SWITCH_HARD_MS } from '../../lib/player/switchFlow';
import { useRecovery } from '../../lib/player/useRecovery';
import useStartupSwitch, { STARTUP_SWITCH_MS, STARTUP_GIVE_UP_MS } from '../../lib/player/useStartupSwitch';

// A server's record sets segmentTimeoutMs (OneTouchTV 35 s: an uncached first
// segment byte comes at about 30 s). The app reads it (PlayPolicy.stallMs,
// hardMs: max(base, segmentTimeoutMs)). The web did not: fake-host plays on
// 2026-12-27 nudged (aborted) the pending segment at 12 s, sent a false
// "startup stall" failure at 25 s and a "switch timeout" at 20 s, while the
// row then played at 30 s and 34 s. A server without it keeps today's limits.
const SLOW = 35000;
const PROXIED = (route) => ({ url: 'https://vm/m3u8-proxy?url=https%3A%2F%2Fcdn%2Fa.m3u8', provider: 'OneTouchTV', container: 'hls', route });

describe('segment limit from the server record', () => {
  it('toSource carries the route segmentTimeoutMs, and nothing for a row without one', () => {
    expect(toSource(PROXIED({ web: 'proxy', apk: 'direct', segmentTimeoutMs: SLOW })).segmentTimeoutMs).toBe(SLOW);
    expect(toSource(PROXIED({ web: 'proxy', apk: 'direct' })).segmentTimeoutMs).toBeNull();
    expect(toSource(PROXIED(undefined)).segmentTimeoutMs).toBeNull();
  });

  it('the limit is max(base, segmentTimeoutMs), capped; bad values leave the base', () => {
    expect(noByteLimitMs({ segmentTimeoutMs: SLOW }, 12000)).toBe(SLOW);
    expect(noByteLimitMs({ segmentTimeoutMs: 8000 }, 12000)).toBe(12000);
    expect(noByteLimitMs({ segmentTimeoutMs: 10 ** 9 }, 12000)).toBe(SEGMENT_LIMIT_CAP_MS);
    for (const v of [null, undefined, 'x', -5, 0]) expect(noByteLimitMs({ segmentTimeoutMs: v }, 12000)).toBe(12000);
    expect(noByteLimitMs(null, 12000)).toBe(12000);
    expect(noByteLimitMs(SLOW, 25000)).toBe(SLOW);
  });
});

describe('switch watchdog (20 s hard cap)', () => {
  const OLD = { key: 'old' }; const NEW = { key: 'new' };
  const start = (target) => beginSourceSwitch({ target, label: 'OneTouchTV', streamKey: OLD, now: 0 });
  it('a slow server is not called dead at 20 s; it is at its own limit', () => {
    const t = { id: 'OneTouchTV-0', provider: 'OneTouchTV', segmentTimeoutMs: SLOW };
    expect(tickSourceSwitch(start(t), { streamKey: NEW, alive: true, now: SWITCH_HARD_MS + 1 }).verdict).toBe('wait');
    expect(tickSourceSwitch(start(t), { streamKey: NEW, alive: true, now: 34000 }).verdict).toBe('wait');
    expect(tickSourceSwitch(start(t), { streamKey: NEW, alive: true, now: SLOW }).verdict).toBe('dead');
  });
  it('a server without the setting is left at 20 s as today', () => {
    const t = { id: 'VaPlayer-0', provider: 'VaPlayer' };
    expect(tickSourceSwitch(start(t), { streamKey: NEW, alive: true, now: SWITCH_HARD_MS }).verdict).toBe('dead');
  });
});

describe('stall ladder (12 s nudge, 25 s switch)', () => {
  const STREAM = { masterUrl: 'x' };
  function harness(segmentTimeoutMs) {
    const api = {};
    const onReResolve = vi.fn();
    const video = document.createElement('video');
    const videoRef = { current: video };
    const hlsRef = { current: { bandwidthEstimate: 8_000_000, startLoad: vi.fn() } };
    function Probe() { Object.assign(api, useRecovery({ videoRef, hlsRef, stream: STREAM, onReResolve, segmentTimeoutMs })); return null; }
    render(<Probe />);
    act(() => { video.dispatchEvent(new Event('waiting')); });
    return { api, hlsRef, onReResolve };
  }
  const jump = (ms) => act(() => { vi.advanceTimersByTime(ms); });
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }));
  afterEach(() => vi.useRealTimers());

  it('a slow server: no nudge at 12 s, no failure at 25 s, the first byte at 34 s holds it', () => {
    const { api, hlsRef, onReResolve } = harness(SLOW);
    jump(25001);
    expect(hlsRef.current.startLoad).not.toHaveBeenCalled();
    expect(onReResolve).not.toHaveBeenCalled();
    jump(34000 - 25001);
    act(() => api.noteProgress());
    jump(2000);
    expect(onReResolve).not.toHaveBeenCalled();
  });

  it('a slow server with no byte by its own limit is left then', () => {
    const { onReResolve } = harness(SLOW);
    jump(SLOW - 1);
    expect(onReResolve).not.toHaveBeenCalled();
    jump(2);
    expect(onReResolve).toHaveBeenCalledTimes(1);
  });

  it('a slow server with no byte is left at its limit even though a nudge would restart the request', () => {
    // Headless run 2026-12-27 (case F): the nudge and the switch fell due at
    // the same 35 s; the nudge's new request counted as progress and held the
    // switch, so the dead row was left only at the 45 s give-up.
    const { api, hlsRef, onReResolve } = harness(SLOW);
    hlsRef.current.startLoad.mockImplementation(() => api.noteLoading());
    jump(SLOW + 1);
    expect(onReResolve).toHaveBeenCalledTimes(1);
  });

  it('a server without the setting: nudge at 12 s, switch at 25 s as today', () => {
    const { hlsRef, onReResolve } = harness(null);
    jump(12001);
    expect(hlsRef.current.startLoad).toHaveBeenCalled();
    jump(13000);
    expect(onReResolve).toHaveBeenCalledTimes(1);
  });
});

describe('startup switch (15 s with another row)', () => {
  function harness(segmentTimeoutMs) {
    const switchTo = vi.fn();
    const video = document.createElement('video');
    const refs = {
      videoRef: { current: video }, usedRef: { current: false }, startedRef: { current: false },
      sourceListRef: { current: [{ masterUrl: 'https://vm/a', provider: 'OneTouchTV' }, { masterUrl: 'https://vm/b', provider: 'B' }] },
      currentSourceRef: { current: 'OneTouchTV' }, recoverBySwitchingRef: { current: switchTo },
    };
    const stream = { masterUrl: 'https://vm/a' };
    function Probe() { useStartupSwitch({ stream, segmentTimeoutMs, ...refs }); return null; }
    render(<Probe />);
    return { switchTo };
  }
  afterEach(() => vi.useRealTimers());

  it('a slow server is not switched at 15 s; it is at its own limit', () => {
    vi.useFakeTimers();
    const { switchTo } = harness(SLOW);
    act(() => { vi.advanceTimersByTime(STARTUP_SWITCH_MS + 1); });
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(SLOW - STARTUP_SWITCH_MS); });
    expect(switchTo).toHaveBeenCalledWith('startup timeout');
  });

  it('a server without the setting is switched at 15 s as today', () => {
    vi.useFakeTimers();
    const { switchTo } = harness(undefined);
    act(() => { vi.advanceTimersByTime(STARTUP_SWITCH_MS + 1); });
    expect(switchTo).toHaveBeenCalledWith('startup timeout');
  });

  // Only row, nothing to switch to: the start ends at the give-up time.
  function alone(segmentTimeoutMs) {
    const giveUp = vi.fn();
    const refs = {
      videoRef: { current: document.createElement('video') }, usedRef: { current: false }, startedRef: { current: false },
      sourceListRef: { current: [{ masterUrl: 'https://vm/a', provider: 'OneTouchTV' }] },
      currentSourceRef: { current: 'OneTouchTV' }, recoverBySwitchingRef: { current: vi.fn() }, giveUpRef: { current: giveUp },
    };
    const stream = { masterUrl: 'https://vm/a' };
    function Probe() { useStartupSwitch({ stream, segmentTimeoutMs, ...refs }); return null; }
    render(<Probe />);
    return { giveUp };
  }

  it('the only row of a 60 s server is not given up at 45 s; it is at 60 s', () => {
    vi.useFakeTimers();
    const { giveUp } = alone(60000);
    act(() => { vi.advanceTimersByTime(STARTUP_GIVE_UP_MS + 1000); });
    expect(giveUp).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(60000 - STARTUP_GIVE_UP_MS); });
    expect(giveUp).toHaveBeenCalledWith('startup give-up');
  });

  it('the only row of a server without the setting is given up at 45 s as today', () => {
    vi.useFakeTimers();
    const { giveUp } = alone(undefined);
    act(() => { vi.advanceTimersByTime(STARTUP_GIVE_UP_MS + 1000); });
    expect(giveUp).toHaveBeenCalledWith('startup give-up');
  });
});
