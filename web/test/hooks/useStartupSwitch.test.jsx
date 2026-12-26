import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import useStartupSwitch, { STARTUP_SWITCH_MS, STARTUP_GIVE_UP_MS } from '../../lib/player/useStartupSwitch';
import { SWITCH_FLOW_GAP_MS, SWITCH_FLOWING_MAX_MS } from '../../lib/player/switchFlow';

// The 15 s startup switch must give a same-row direct->proxy fallback its own
// full window (review I3): a direct timeout at 10 s used to leave the proxy 5 s.
function harness() {
  const switchTo = vi.fn();
  const video = document.createElement('video');
  const refs = {
    videoRef: { current: video },
    usedRef: { current: false },
    startedRef: { current: false },
    sourceListRef: { current: [{ masterUrl: 'https://vm/a', provider: 'A' }, { masterUrl: 'https://vm/b', provider: 'B' }] },
    currentSourceRef: { current: 'A' },
    recoverBySwitchingRef: { current: switchTo },
  };
  const stream = { masterUrl: 'https://vm/a' };
  function Probe({ restartKey }) { useStartupSwitch({ stream, restartKey, ...refs }); return null; }
  const r = render(<Probe restartKey={0} />);
  return { switchTo, video, rerender: (k) => r.rerender(<Probe restartKey={k} />) };
}

afterEach(() => vi.useRealTimers());

describe('useStartupSwitch', () => {
  it('switches server after 15 s with no playable picture', () => {
    vi.useFakeTimers();
    const { switchTo } = harness();
    act(() => { vi.advanceTimersByTime(STARTUP_SWITCH_MS + 1); });
    expect(switchTo).toHaveBeenCalledWith('startup timeout');
  });

  it('a route fallback at 10 s re-arms the clock: no switch at 15 s, switch at 25 s', () => {
    vi.useFakeTimers();
    const { switchTo, rerender } = harness();
    act(() => { vi.advanceTimersByTime(10000); });
    rerender(1);
    act(() => { vi.advanceTimersByTime(5001); });
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(10000); });
    expect(switchTo).toHaveBeenCalledTimes(1);
  });
});

// 2026-11-24: a NetMirror mp4 (bcdnxw) has a 7,323,216-byte moov at the front.
// On 4g the first play gets no metadata until all of it is in, so a fixed 15 s
// cut switched away while bytes were still arriving. Same rule as the in-player
// switch (switchFlow bytesFlowing): wait while `progress` fires, cap 45 s.
describe('useStartupSwitch waits while bytes arrive', () => {
  const progressEvery = (video, ms, until) => {
    for (let t = 0; t < until; t += ms) {
      act(() => { vi.advanceTimersByTime(ms); video.dispatchEvent(new Event('progress')); });
    }
  };

  it('progress every 1 s: no switch at 15 s or 30 s, switch at the 45 s cap', () => {
    vi.useFakeTimers();
    const { switchTo, video } = harness();
    progressEvery(video, 1000, 30000);
    expect(switchTo).not.toHaveBeenCalled();
    progressEvery(video, 1000, SWITCH_FLOWING_MAX_MS - 30000 - 1000);
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1500); video.dispatchEvent(new Event('progress')); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(switchTo).toHaveBeenCalledWith('startup timeout');
  });

  it('bytes stop at 14 s: wait at 15 s, switch once the gap passes', () => {
    vi.useFakeTimers();
    const { switchTo, video } = harness();
    act(() => { vi.advanceTimersByTime(14000); video.dispatchEvent(new Event('progress')); });
    act(() => { vi.advanceTimersByTime(1001); });
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(SWITCH_FLOW_GAP_MS); });
    expect(switchTo).toHaveBeenCalledTimes(1);
  });

  it('progress from before a re-arm never counts', () => {
    vi.useFakeTimers();
    const { switchTo, video, rerender } = harness();
    act(() => { vi.advanceTimersByTime(9999); video.dispatchEvent(new Event('progress')); });
    act(() => { vi.advanceTimersByTime(1); });
    rerender(1);
    act(() => { vi.advanceTimersByTime(STARTUP_SWITCH_MS + 1); });
    expect(switchTo).toHaveBeenCalledTimes(1);
  });
});

// Owner 2026-11-24: one row that never shows a picture, and nothing to switch
// to, left "Starting <server>" up forever (measured: 90 s on the local dev
// server, RRR, OneTouchTV only). At 45 s it ends on the end card.
describe('useStartupSwitch gives up with no alternate', () => {
  function single({ giveUp = vi.fn(), list } = {}) {
    const switchTo = vi.fn();
    const refs = {
      videoRef: { current: document.createElement('video') },
      usedRef: { current: false },
      startedRef: { current: false },
      sourceListRef: { current: list || [{ masterUrl: 'https://vm/a', provider: 'A' }] },
      currentSourceRef: { current: 'A' },
      recoverBySwitchingRef: { current: switchTo },
      giveUpRef: { current: giveUp },
    };
    function Probe() { useStartupSwitch({ stream: { masterUrl: 'https://vm/a' }, ...refs }); return null; }
    render(<Probe />);
    return { switchTo, giveUp, refs };
  }

  it('no switch at 15 s; gives up once at 45 s', () => {
    vi.useFakeTimers();
    const { switchTo, giveUp } = single();
    act(() => { vi.advanceTimersByTime(STARTUP_GIVE_UP_MS - 1000); });
    expect(giveUp).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(STARTUP_GIVE_UP_MS).toBe(45000);
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(giveUp).toHaveBeenCalledWith('startup give-up');
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(60000); });
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('a second row that lands at 20 s is switched to instead', () => {
    vi.useFakeTimers();
    const { switchTo, giveUp, refs } = single();
    act(() => { vi.advanceTimersByTime(20000); });
    refs.sourceListRef.current = [...refs.sourceListRef.current, { masterUrl: 'https://vm/b', provider: 'B' }];
    act(() => { vi.advanceTimersByTime(1000); });
    expect(switchTo).toHaveBeenCalledWith('startup timeout');
    act(() => { vi.advanceTimersByTime(60000); });
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('a picture before 45 s: no give-up', () => {
    vi.useFakeTimers();
    const { giveUp, refs } = single();
    act(() => { vi.advanceTimersByTime(30000); });
    refs.startedRef.current = true;
    act(() => { vi.advanceTimersByTime(30000); });
    expect(giveUp).not.toHaveBeenCalled();
  });
});

// RRR 579974, 2026-12-26 (headless, MultiMovies rows only, bcdnt blocked): the
// 1080p Telugu row sent no bytes and the 480p Telugu and Multi Audio Telugu rows
// of the same server were in hand, but the startup clock counted only rows of
// ANOTHER provider. It never fired; the stall ladder moved at 25 s instead.
// A row is its id (deadSources.deadKey), not its provider name. A dead row is
// no alternate. APK twin: PlayerVm.checkSwitch judges every row the same way.
describe('useStartupSwitch counts rows of the same server', () => {
  function sameServer({ dead = new Set(), giveUp = vi.fn() } = {}) {
    const switchTo = vi.fn();
    const refs = {
      videoRef: { current: document.createElement('video') },
      usedRef: { current: false },
      startedRef: { current: false },
      sourceListRef: { current: [
        { id: 'mm-1080-te', masterUrl: 'https://cdn/a.mp4', provider: 'multimovies', languages: ['Telugu'] },
        { id: 'mm-480-te', masterUrl: 'https://cdn/b.mp4', provider: 'multimovies', languages: ['Telugu'] },
      ] },
      currentSourceRef: { current: 'multimovies' },
      currentSourceIdRef: { current: 'mm-1080-te' },
      deadRef: { current: dead },
      recoverBySwitchingRef: { current: switchTo },
      giveUpRef: { current: giveUp },
    };
    function Probe() { useStartupSwitch({ stream: { masterUrl: 'https://cdn/a.mp4' }, ...refs }); return null; }
    render(<Probe />);
    return { switchTo, giveUp };
  }

  it('another Telugu row of the same server: switch at 15 s', () => {
    vi.useFakeTimers();
    const { switchTo } = sameServer();
    act(() => { vi.advanceTimersByTime(STARTUP_SWITCH_MS - 1); });
    expect(switchTo).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(2); });
    expect(switchTo).toHaveBeenCalledWith('startup timeout');
  });

  it('the other row is dead: no switch, give up at 45 s', () => {
    vi.useFakeTimers();
    const { switchTo, giveUp } = sameServer({ dead: new Set(['mm-480-te']) });
    act(() => { vi.advanceTimersByTime(STARTUP_GIVE_UP_MS + 1000); });
    expect(switchTo).not.toHaveBeenCalled();
    expect(giveUp).toHaveBeenCalledWith('startup give-up');
  });
});
