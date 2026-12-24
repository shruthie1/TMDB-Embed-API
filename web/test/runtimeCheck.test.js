import { describe, it, expect } from 'vitest';
import { runtimeVerdict, confirmVerdict } from '../lib/player/runtimeCheck';

// Player.jsx sends ok:true only on 'ok'. On 'unknown' it defers the report
// until the durationchange/poll check can run.
describe('runtimeVerdict gates the success report', () => {
  it('is unknown while runtimeMin has not loaded, so a play is not confirmed', () => {
    // Krack 784572: truncated Castle Telugu file, first frame before runtimeMin.
    expect(runtimeVerdict(null, 102.5 * 60)).toBe('unknown');
    expect(runtimeVerdict(0, 102.5 * 60)).toBe('unknown');
    expect(runtimeVerdict(undefined, 102.5 * 60)).toBe('unknown');
  });

  it('is unknown while the duration is not known', () => {
    expect(runtimeVerdict(154, NaN)).toBe('unknown');
    expect(runtimeVerdict(154, 0)).toBe('unknown');
    expect(runtimeVerdict(154, undefined)).toBe('unknown');
  });

  it('flags the truncated file once runtimeMin arrives', () => {
    expect(runtimeVerdict(154, 102.5 * 60)).toBe('mismatch');
  });

  it('confirms a full-length file', () => {
    expect(runtimeVerdict(154, 9033)).toBe('ok');
  });

  it('keeps the 0.82 threshold', () => {
    expect(runtimeVerdict(100, 82 * 60)).toBe('ok');
    expect(runtimeVerdict(100, 81.9 * 60)).toBe('mismatch');
  });
});

// India's Got Latent (tv/262838), 2026-12-23: TMDB has no series runtime, so
// runtimeVerdict stayed 'unknown' for the whole play and the web never sent a
// success report. The play was missing from analytics. The APK already
// confirms such a row after 10 s of real play (PlayerVm.checkRuntime).
describe('confirmVerdict decides when a play is reported good', () => {
  it('confirms after 10 s of play when the full record has no runtime', () => {
    expect(confirmVerdict({ runtimeMin: null, durationSec: 44 * 60, runtimeFinal: true, playedEnough: true })).toBe('ok');
    expect(confirmVerdict({ runtimeMin: 0, durationSec: NaN, runtimeFinal: true, playedEnough: true })).toBe('ok');
  });

  it('waits before 10 s of play', () => {
    expect(confirmVerdict({ runtimeMin: null, durationSec: 44 * 60, runtimeFinal: true, playedEnough: false })).toBe('wait');
  });

  it('waits while the full record has not loaded (Krack 784572 truncated file)', () => {
    expect(confirmVerdict({ runtimeMin: null, durationSec: 102.5 * 60, runtimeFinal: false, playedEnough: true })).toBe('wait');
  });

  it('keeps the runtime check when a runtime is known', () => {
    expect(confirmVerdict({ runtimeMin: 154, durationSec: 102.5 * 60, runtimeFinal: true, playedEnough: true })).toBe('mismatch');
    expect(confirmVerdict({ runtimeMin: 154, durationSec: 9033, runtimeFinal: true, playedEnough: false })).toBe('ok');
    expect(confirmVerdict({ runtimeMin: 154, durationSec: NaN, runtimeFinal: true, playedEnough: true })).toBe('wait');
  });
});

// movie/1793054: every source is the same 99.4 min cut of a 138 min title.
// Once two independent sources agree (lib/player/agreedLength.js), that
// length passes the check, and only that length.
describe('an agreed shorter length passes the check', () => {
  it('passes a file of the agreed length', () => {
    expect(runtimeVerdict(138, 5965.76, 5965.8)).toBe('ok');
    expect(confirmVerdict({ runtimeMin: 138, durationSec: 5965.76, agreedSec: 5965.8 })).toBe('ok');
  });

  it('still rejects any other short length', () => {
    expect(runtimeVerdict(138, 600, 5965.8)).toBe('mismatch');
    expect(runtimeVerdict(138, 5965.8 + 90, 5965.8)).toBe('mismatch');
    expect(confirmVerdict({ runtimeMin: 138, durationSec: 600, agreedSec: 5965.8 })).toBe('mismatch');
  });

  it('changes nothing without an agreement', () => {
    expect(runtimeVerdict(138, 5965.76)).toBe('mismatch');
    expect(runtimeVerdict(138, 5965.76, null)).toBe('mismatch');
  });
});
