import { describe, it, expect, vi, afterEach } from 'vitest';
import { createTvScrub, scrubDir, okTakesScrub, SCRUB_SETTLE_MS } from '../lib/player/tvScrub';
import { SEEK_REPEAT_MS } from '../lib/tvKeys';

afterEach(() => vi.useRealTimers());

function setup(start = 100) {
  vi.useFakeTimers();
  let t = start;
  const seeks = [];
  const scrub = createTvScrub({ getTime: () => t, getDuration: () => 6000, seek: (x) => { seeks.push(x); t = x; } });
  const R = { key: 'ArrowRight' };
  return { scrub, seeks, R, tick: (ms) => vi.advanceTimersByTime(ms), play: (s) => { t += s; } };
}

describe('TV scrub: the film keeps playing while a seek key is held', () => {
  it('hold 3 s: 0 seeks before keyup, exactly 1 seek SCRUB_SETTLE_MS after it', () => {
    const { scrub, seeks, R, tick } = setup();
    scrub.press('right');
    for (let i = 0; i < 60; i++) { tick(50); scrub.press('right', { repeat: true }); }
    tick(2000);                                     // still held: the timer never started
    expect(seeks).toEqual([]);
    scrub.release(R);
    tick(SCRUB_SETTLE_MS - 1);
    expect(seeks).toEqual([]);
    tick(1);
    expect(seeks).toHaveLength(1);
    expect(seeks[0]).toBe(scrub.target);
    expect(scrub.active).toBe(false);
  });

  it('repeats more than SCRUB_SETTLE_MS apart while held: 0 seeks', () => {
    const { scrub, seeks, tick } = setup();
    scrub.press('right');
    for (let i = 0; i < 5; i++) { tick(SCRUB_SETTLE_MS + 300); scrub.press('right', { repeat: true }); }
    expect(seeks).toEqual([]);
  });

  it('one keydown and no repeats at all, held 5 s: 0 seeks', () => {
    const { scrub, seeks, tick } = setup();
    scrub.press('right');
    tick(5000);
    expect(seeks).toEqual([]);
    expect(scrub.active).toBe(true);
  });

  it('three quick taps join into one seek of 30 s', () => {
    const { scrub, seeks, R, tick } = setup();
    for (let i = 0; i < 3; i++) { scrub.press('right'); tick(80); scrub.release(R); tick(200); }
    expect(seeks).toEqual([]);
    tick(SCRUB_SETTLE_MS);
    expect(seeks).toEqual([130]);
  });

  it('a new keydown cancels the pending seek', () => {
    const { scrub, seeks, R, tick } = setup();
    scrub.press('right'); scrub.release(R);
    tick(SCRUB_SETTLE_MS - 10);
    scrub.press('right');
    tick(SCRUB_SETTLE_MS * 3);
    expect(seeks).toEqual([]);
  });

  it('Back cancels: 0 seeks, the film stays where it is', () => {
    const { scrub, seeks, R, tick } = setup();
    scrub.press('right'); scrub.release(R); scrub.press('right');
    expect(scrub.cancel()).toBe(true);
    scrub.release(R);
    tick(5000);
    expect(seeks).toEqual([]);
  });

  it('OK commits after its own keyup, not on keydown', () => {
    const { scrub, seeks, R, tick } = setup();
    scrub.press('left'); scrub.release({ key: 'ArrowLeft' });
    expect(scrub.ok()).toBe(true);
    tick(5000);                                     // OK held: the settle was stopped
    expect(seeks).toEqual([]);
    scrub.release({ key: 'Enter' });
    expect(seeks).toEqual([90]);
  });

  it('OK with no scrub is not consumed', () => {
    const { scrub } = setup();
    expect(scrub.ok()).toBe(false);
  });

  it('a lost keyup (blur, hidden page) while held cancels without a seek', () => {
    const { scrub, seeks, tick } = setup();
    scrub.press('right');
    scrub.lost();
    tick(5000);
    expect(seeks).toEqual([]);
    expect(scrub.active).toBe(false);
  });

  it('focus lost after release commits the released scrub', () => {
    const { scrub, seeks, R } = setup();
    scrub.press('right'); scrub.release(R);
    scrub.lost();
    expect(seeks).toEqual([110]);
  });

  it('the marker follows the target, real progress underneath does not pull it back', () => {
    const { scrub, play, tick } = setup();
    scrub.press('right');
    play(5); tick(SEEK_REPEAT_MS);
    scrub.press('right', { repeat: true });
    expect(scrub.target).toBe(120);
  });

  it('keyup of another key does not start the settle', () => {
    const { scrub, seeks, tick } = setup();
    scrub.press('right');
    scrub.release({ key: 'ArrowUp' });
    tick(5000);
    expect(seeks).toEqual([]);
  });
});

describe('scrubDir: every TV key that moves the film', () => {
  it('arrows, media keys by name and by VIDAA keyCode', () => {
    expect(scrubDir({ key: 'ArrowLeft' })).toBe('left');
    expect(scrubDir({ key: 'ArrowRight' })).toBe('right');
    expect(scrubDir({ key: 'MediaRewind' })).toBe('left');
    expect(scrubDir({ key: 'MediaFastForward' })).toBe('right');
    expect(scrubDir({ key: 'Unidentified', keyCode: 412 })).toBe('left');
    expect(scrubDir({ key: 'Unidentified', keyCode: 417 })).toBe('right');
    expect(scrubDir({ key: 'Enter' })).toBe(null);
  });

  it('the web constant matches the APK (PlayerRemote SCRUB_SETTLE_MS = 700)', () => {
    expect(SCRUB_SETTLE_MS).toBe(700);
  });
});

describe('TV scrub: review fixes (same rules as PlayerRemote.kt)', () => {
  it('bind: a new request cancels a pending scrub; the same request keeps it', () => {
    const { scrub, seeks, R, tick } = setup();
    scrub.bind('tv/1/1/1');
    scrub.press('right'); scrub.release(R);
    expect(scrub.bind('tv/1/1/1')).toBe(false);
    expect(scrub.active).toBe(true);
    expect(scrub.bind('tv/1/1/2')).toBe(true);
    tick(5000);
    expect(seeks).toEqual([]);
  });

  it('okTakesScrub: an overlay keeps OK', () => {
    expect(okTakesScrub(true, false)).toBe(true);
    expect(okTakesScrub(true, true)).toBe(false);
    expect(okTakesScrub(false, false)).toBe(false);
    const { scrub, seeks, R, tick } = setup();
    scrub.press('right'); scrub.release(R);
    expect(scrub.ok({ overlay: true })).toBe(false);
    scrub.release({ key: 'Enter' });
    tick(SCRUB_SETTLE_MS - 1);
    expect(seeks).toEqual([]);
  });

  it('unknown length: each press is one 10 s step, repeats add nothing, keyup seeks at once', () => {
    vi.useFakeTimers();
    let t = 100;
    const seeks = [];
    const scrub = createTvScrub({ getTime: () => t, getDuration: () => NaN, seek: (x) => { seeks.push(x); t = x; } });
    scrub.press('right');
    expect(scrub.target).toBe(110);
    for (let i = 0; i < 10; i++) { vi.advanceTimersByTime(SEEK_REPEAT_MS); scrub.press('right', { repeat: true }); }
    expect(scrub.target).toBe(110);
    expect(seeks).toEqual([]);
    scrub.release({ key: 'ArrowRight' });
    expect(seeks).toEqual([110]);
    scrub.press('left');
    scrub.release({ key: 'ArrowLeft' });
    expect(seeks).toEqual([110, 100]);
  });
});

