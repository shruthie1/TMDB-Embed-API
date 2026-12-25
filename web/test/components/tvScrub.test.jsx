import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';

vi.mock('../../components/Icon', () => ({ default: () => null }));
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });

const { default: PlayerControls, SCRUB_SETTLE_MS } = await import('../../components/PlayerControls');
const { seekStepSecs, SEEK_REPEAT_MS } = await import('../../lib/tvKeys');

function setup(props = {}) {
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 6000, configurable: true });
  let t = 100;
  Object.defineProperty(video, 'currentTime', { get: () => t, set: (x) => { t = x; }, configurable: true });
  video.play = vi.fn(() => Promise.resolve());
  const onHide = vi.fn();
  const utils = render(<PlayerControls videoRef={{ current: video }} title="RRR" visible tv onHide={onHide} {...props} />);
  const scrub = utils.container.querySelector('.pctl-scrub');
  return { ...utils, video, scrub, onHide, time: () => t };
}

afterEach(() => vi.useRealTimers());

describe('seekStepSecs: the step grows with how long the key is held', () => {
  it('10 s under 1 s held, then 30, 60 from 2 s, 120 from 4 s', () => {
    expect([0, 999, 1000, 1999, 2000, 3999, 4000, 20000].map(seekStepSecs)).toEqual([10, 10, 30, 30, 60, 60, 120, 120]);
  });
});

describe('TV remote scrub on the seek bar', () => {
  it('moves a preview, then seeks once and plays after release', () => {
    vi.useFakeTimers();
    const { scrub, video, time } = setup();
    fireEvent.keyDown(scrub, { key: 'ArrowRight' });
    act(() => { vi.advanceTimersByTime(SEEK_REPEAT_MS); });
    fireEvent.keyDown(scrub, { key: 'ArrowRight', repeat: true });
    expect(time()).toBe(100);                       // preview only
    expect(scrub.getAttribute('aria-valuetext')).toBe('2:00');
    fireEvent.keyUp(scrub, { key: 'ArrowRight' });
    act(() => { vi.advanceTimersByTime(SCRUB_SETTLE_MS); });
    expect(time()).toBe(120);
    expect(video.play).toHaveBeenCalled();
  });

  it('holding speeds up: 10 s steps for the first second, then 30, 60, 120', () => {
    vi.useFakeTimers();
    const { scrub } = setup();
    const secs = () => { const [m, s] = scrub.getAttribute('aria-valuetext').split(':').map(Number); return m * 60 + s; };
    fireEvent.keyDown(scrub, { key: 'ArrowRight' });              // tap: 100 -> 110
    expect(secs()).toBe(110);
    const seen = [];
    let prev = secs();
    for (let i = 0; i < 25; i++) {                                // 25 x 200 ms = 5 s held
      act(() => { vi.advanceTimersByTime(SEEK_REPEAT_MS); });
      fireEvent.keyDown(scrub, { key: 'ArrowRight', repeat: true });
      seen.push(secs() - prev); prev = secs();
    }
    expect(seen.slice(0, 4)).toEqual([10, 10, 10, 10]);
    expect(seen[5]).toBe(30);
    expect(seen[10]).toBe(60);
    expect(seen.at(-1)).toBe(120);
  });

  it('repeats faster than SEEK_REPEAT_MS are dropped, so a fast remote cannot overshoot', () => {
    vi.useFakeTimers();
    const { scrub } = setup();
    fireEvent.keyDown(scrub, { key: 'ArrowRight' });
    for (let i = 0; i < 10; i++) fireEvent.keyDown(scrub, { key: 'ArrowRight', repeat: true });
    expect(scrub.getAttribute('aria-valuetext')).toBe('1:50');
  });

  it('OK confirms after its own keyup and resumes', () => {
    const { scrub, video, time } = setup();
    fireEvent.keyDown(scrub, { key: 'ArrowLeft' });
    fireEvent.keyUp(scrub, { key: 'ArrowLeft' });
    fireEvent.keyDown(scrub, { key: 'Enter' });
    expect(time()).toBe(100);                       // OK still down: no seek
    expect(video.play).not.toHaveBeenCalled();      // and no pause toggle either
    fireEvent.keyUp(scrub, { key: 'Enter' });
    expect(time()).toBe(90);
    expect(video.play).toHaveBeenCalled();
  });

  it('Down focuses Play', () => {
    const { scrub, container } = setup();
    scrub.focus();
    fireEvent.keyDown(scrub, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(container.querySelector('[data-primary]'));
  });

  it('first Up hides the bar; Up after coming back is left to the D-pad', () => {
    const { scrub, onHide } = setup();
    scrub.focus();
    fireEvent.keyDown(scrub, { key: 'ArrowUp' });
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(scrub);
    scrub.focus();
    const ev = fireEvent.keyDown(scrub, { key: 'ArrowUp' });
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(ev).toBe(true);                          // not prevented: dpad moves on
  });
});
