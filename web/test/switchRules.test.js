import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { PLAY_RESET_MS, STALL_SWITCH_MS, STALL_TICK_CAP_MS, createStallClock, stallAction, unchangedTarget } from '../lib/player/switchRules';
import { STAGES } from '../lib/player/useRecovery';
import { Copy, noLanguageLeftNotice } from '../lib/player/loadingModel';

// The app's switch fixes (StallSwitch.kt, FailPolicy.kt, LoadingModel.kt), as
// rules the web shares. The tree's Kotlin is read: this fails until the web and
// app parts of the change are in one tree (no fallback to a local-only ref).
const KT = 'android/app/src/main/java/com/chitram/app/player/';
const kt = (f) => readFileSync(new URL(`../../${KT}${f}`, import.meta.url), 'utf8');
const value = (src, name) => Number(src.match(new RegExp(`const val ${name} = ([\\d_]+)L?`))?.[1].replace(/_/g, ''));

describe('switch constants match the app', () => {
  it('PLAY_RESET_MS', () => expect(value(kt('StallSwitch.kt'), 'PLAY_RESET_MS')).toBe(PLAY_RESET_MS));
  it('STALL_SWITCH_MS, and the ladder switches at it', () => {
    expect(value(kt('PlayerVm.kt'), 'STALL_SWITCH_MS')).toBe(STALL_SWITCH_MS);
    expect(STAGES.switching).toBe(STALL_SWITCH_MS);
  });
  it('a tick gap counts at most one second', () => {
    expect(kt('StallSwitch.kt')).toContain('coerceIn(0, 1_000)');
    expect(STALL_TICK_CAP_MS).toBe(1000);
  });
});

describe('stall clock (StallSwitch)', () => {
  const run = (clock, steps) => { let t = 1_000; let pos = 100; let w = 0;
    for (const [ms, { stalled, play = 0, bytes = 0 }] of steps) {
      for (let i = 0; i < ms; i += 500) { t += 500; pos += play; w = clock.tick({ stalled, positionS: pos, bytesAt: bytes, now: t }); }
    }
    return w; };

  it('counts time spent waiting; a playing burst does not restart it', () => {
    const c = createStallClock();
    // 1.5 s waiting, then a 100 ms play burst, repeated (pvh s03c): 4 s of play in 80 s.
    const steps = [];
    for (let i = 0; i < 40; i++) steps.push([1500, { stalled: true }], [500, { stalled: false, play: 0.1 }]);
    expect(run(c, steps)).toBeGreaterThanOrEqual(STALL_SWITCH_MS);
  });

  it('a normal rebuffer (3 s, then 5 s of play) never adds up', () => {
    const c = createStallClock();
    const steps = [];
    for (let i = 0; i < 30; i++) steps.push([3000, { stalled: true }], [5500, { stalled: false, play: 0.5 }]);
    expect(run(c, steps)).toBeLessThan(STALL_SWITCH_MS);
  });

  it('bytes during the stall are not progress, only noted as grew', () => {
    const c = createStallClock();
    let t = 0;
    for (let i = 0; i < 60; i++) { t += 500; c.tick({ stalled: true, positionS: 10, bytesAt: t, now: t }); }
    expect(c.waitingMs).toBeGreaterThanOrEqual(STALL_SWITCH_MS);
    expect(c.grew).toBe(true);
  });

  it('a tick gap (hidden tab, busy main thread) counts at most one second', () => {
    const c = createStallClock();
    c.tick({ stalled: true, positionS: 0, bytesAt: 0, now: 1_000 });
    c.tick({ stalled: true, positionS: 0, bytesAt: 0, now: 61_000 });
    expect(c.waitingMs).toBe(STALL_TICK_CAP_MS);
  });
});

describe('what a stall does (PlayerVm stall branch)', () => {
  it('a hand pick that has not really played goes back', () => {
    expect(stallAction({ guardPending: true, startup: false, bytesCame: true, otherAlive: true })).toBe('back');
  });
  it('the last row is kept while bytes still come', () => {
    expect(stallAction({ guardPending: false, startup: false, bytesCame: true, otherAlive: false })).toBe('keep');
    expect(stallAction({ guardPending: false, startup: false, bytesCame: false, otherAlive: false })).toBe('switch');
    expect(stallAction({ guardPending: false, startup: false, bytesCame: true, otherAlive: true })).toBe('switch');
  });
});

describe('unchangedTarget (FailPolicy)', () => {
  const a = { masterUrl: 'https://vm/m3u8-proxy?url=https%3A%2F%2Fh%2Fa.m3u8', referer: 'https://r/' };
  it('the same target, direct or proxied, is unchanged; a new signed url is not', () => {
    expect(unchangedTarget(a, { ...a })).toBe(true);
    expect(unchangedTarget(a, { masterUrl: 'https://h/a.m3u8', referer: 'https://r/' })).toBe(true);
    expect(unchangedTarget(a, { masterUrl: 'https://vm/m3u8-proxy?url=https%3A%2F%2Fh%2Fa.m3u8%3Ftok%3D2', referer: 'https://r/' })).toBe(false);
    expect(unchangedTarget(a, { ...a, referer: 'https://other/' })).toBe(false);
  });
});

describe('no row of the wanted language left (LoadingModel.noLanguageLeft)', () => {
  it('uses the app words', () => {
    expect(Copy.noLanguageLeft('Telugu', 'Hindi')).toBe('No Telugu server left. Playing Hindi audio.');
    expect(Copy.noLanguageLeft('Telugu', null)).toBe('No Telugu server left. Playing another language.');
    expect(kt('LoadingModel.kt')).toContain('"No $lang server left. Playing "');
  });
  // LanguageGoneTest.kt: only when a Telugu row failed, the pick is tagged with
  // another language, and no Telugu-tagged and no untagged row is left.
  const TE = { id: 't', languages: ['Telugu'] };
  const HI = { id: 'h', languages: ['hin', 'Tamil'] };
  it('a Telugu row failed and only another language is left', () => {
    expect(noLanguageLeftNotice('Telugu', HI, { failed: [TE], left: [HI, { id: 'm', languages: ['Tamil'] }] }))
      .toBe('No Telugu server left. Playing Hindi audio.');
  });
  it('an untagged row left may be Telugu', () => {
    expect(noLanguageLeftNotice('Telugu', HI, { failed: [TE], left: [HI, { id: 'u', languages: [] }] })).toBeNull();
  });
  it('a Telugu row left, an untagged pick, or a tagged-Telugu pick says nothing', () => {
    expect(noLanguageLeftNotice('Telugu', HI, { failed: [TE], left: [{ id: 't2', languages: ['Telugu'] }] })).toBeNull();
    expect(noLanguageLeftNotice('Telugu', { id: 'u', languages: [] }, { failed: [TE], left: [] })).toBeNull();
    expect(noLanguageLeftNotice('Telugu', { id: 't2', languages: ['Telugu'] }, { failed: [TE], left: [] })).toBeNull();
    expect(noLanguageLeftNotice('Telugu', null, { failed: [TE] })).toBeNull();
  });
  it('a title that never had a Telugu row says nothing (case 7c)', () => {
    expect(noLanguageLeftNotice('Telugu', HI, { failed: [{ id: 'd', languages: [] }], left: [HI] })).toBeNull();
    expect(noLanguageLeftNotice('Telugu', HI)).toBeNull();
  });
});
