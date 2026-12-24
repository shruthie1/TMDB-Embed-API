import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  runtimeVerdict, confirmVerdict, judgeBeforeFrame, lengthVerdict, shorterNote, SHORTER_MIN_RATIO, SHORTER_FLOOR_MIN,
} from '../lib/player/runtimeCheck';
import { failoverStep } from '../lib/player/fullWait';
import { markDead } from '../lib/player/deadSources';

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

// Two levels for films (user decision 2026-12-24): under 0.6 of the runtime
// or under 40 min is rejected; 0.6 to 0.82 is a shorter version that plays
// at once with a note; 0.82 and over is normal. Episodes keep one level.
describe('a shorter version of a film plays', () => {
  it('Leo 949229: 6407 s of 163 min is a shorter version', () => {
    expect(lengthVerdict(163, 6407, 'movie')).toBe('shorter');
    expect(shorterNote(163, 6407)).toBe('Shorter version: 107 of 163 min');
  });

  it('1793054: 99.4 of 138 min is a shorter version', () => {
    expect(lengthVerdict(138, 5965.76, 'movie')).toBe('shorter');
  });

  it('keeps rejecting the NetMirror 600 s clip, trailers and broken files', () => {
    expect(SHORTER_MIN_RATIO).toBe(0.6);
    expect(SHORTER_FLOOR_MIN).toBe(40);
    expect(lengthVerdict(163, 600, 'movie')).toBe('mismatch');
    expect(lengthVerdict(20, 600, 'movie')).toBe('mismatch');
    // Floor min(40, 0.6 x 50 = 30) since 2026-12-24: 35 of 50 min (0.7) is a shorter version.
    expect(lengthVerdict(50, 35 * 60, 'movie')).toBe('shorter');
    expect(lengthVerdict(50, 29 * 60, 'movie')).toBe('mismatch');
    expect(lengthVerdict(138, 0.59 * 138 * 60, 'movie')).toBe('mismatch');
    expect(lengthVerdict(138, 0.61 * 138 * 60, 'movie')).toBe('shorter');
  });

  it('is normal at 0.82 and over, unknown without a runtime or duration', () => {
    expect(lengthVerdict(163, 0.82 * 163 * 60, 'movie')).toBe('ok');
    expect(lengthVerdict(null, 6407, 'movie')).toBe('unknown');
    expect(lengthVerdict(163, NaN, 'movie')).toBe('unknown');
  });

  it('episodes, and a call without the type, keep one level', () => {
    expect(lengthVerdict(163, 6407, 'tv')).toBe('mismatch');
    expect(lengthVerdict(163, 6407)).toBe('mismatch');
    expect(confirmVerdict({ runtimeMin: 163, durationSec: 6407, mediaType: 'tv' })).toBe('mismatch');
  });

  it('confirmVerdict says shorter for a film, so the play goes on', () => {
    expect(confirmVerdict({ runtimeMin: 163, durationSec: 6407, mediaType: 'movie' })).toBe('shorter');
    expect(confirmVerdict({ runtimeMin: 163, durationSec: 600, mediaType: 'movie' })).toBe('mismatch');
  });
});

// Problem 2 (Leo 949229, APK 1.2.97, 2026-12-24 09:29:21 UTC): a full-length
// gdmirror row passed, died 6 s later, and the play dead-ended because every
// 106 min copy had been rejected before it. Now no shorter copy is rejected,
// so when the full row dies the next alive row is a shorter copy that plays.
describe('Leo 949229: a full-length row that dies does not dead-end', () => {
  const row = (id, provider, durationSec) => ({ id, provider, languages: ['Telugu'], masterUrl: `https://${provider}.example/${id}.m3u8`, durationSec });
  const rows = [row(1, 'gdmirror', 9694), row(2, 'castletv', 6407), row(3, 'multimovies', 6407)];

  it('the next alive Telugu row after the full row is a shorter copy that plays', () => {
    const dead = new Set();
    markDead(dead, { id: 1, provider: 'gdmirror' });
    const step = failoverStep({ sources: rows, dead, ctx: { lang: 'Telugu' }, lang: 'Telugu', morePending: false });
    expect(step.alt.provider).toBe('castletv');
    expect(lengthVerdict(163, step.alt.durationSec, 'movie')).toBe('shorter');
  });
});

// Leo 949229 (APK 1.2.97, 2026-12-24): a 106 min copy against 163 min was
// seen and heard before the check rejected it. The length is judged as soon
// as it is final, before the first frame; a live or growing playlist reports
// only the length so far, so it is judged after the first frame, as before.
describe('the length is judged before the first frame only when it is final', () => {
  it('judges a known file length or an ended playlist', () => {
    expect(judgeBeforeFrame({ durationSec: 6407 })).toBe(true);
    expect(judgeBeforeFrame({ durationSec: 6407, growing: false })).toBe(true);
  });

  it('never judges a growing or unknown length early', () => {
    expect(judgeBeforeFrame({ durationSec: 6407, growing: true })).toBe(false);
    expect(judgeBeforeFrame({ durationSec: Infinity })).toBe(false);
    expect(judgeBeforeFrame({ durationSec: NaN })).toBe(false);
    expect(judgeBeforeFrame({ durationSec: 0 })).toBe(false);
    expect(judgeBeforeFrame({})).toBe(false);
  });
});

describe('Player wiring: the length check before the first frame', () => {
  const player = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');
  const reject = player.match(/const rejectRuntimeMismatch = useCallback[\s\S]*?\n  \}, \[/)[0];

  it('skips a growing playlist until the first frame', () => {
    expect(reject).toMatch(/!startedRef\.current && !judgeBeforeFrame\(\{ durationSec, growing: lengthGrowingRef\.current\(\) \}\)/);
  });

  it('runs at loadedmetadata and durationchange, and again at the first frame', () => {
    expect(player).toMatch(/v\.addEventListener\('loadedmetadata', check\)/);
    expect(player).toMatch(/v\.addEventListener\('durationchange', check\)/);
    const onPlaying = player.match(/const onPlaying = \(\) => \{[\s\S]*?\n    \};/)[0];
    expect(onPlaying.indexOf('rejectRuntimeMismatch()')).toBeLessThan(onPlaying.indexOf('setStarted(true)'));
  });

  it('reads the live flag of the hls.js level playing', () => {
    expect(player).toMatch(/lengthGrowingRef\.current = \(\) => \{[\s\S]*?details\?\.live/);
  });
});

describe('Player wiring: the two-level rule', () => {
  const player = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');
  const reject = player.match(/const rejectRuntimeMismatch = useCallback[\s\S]*?\n  \}, \[/)[0];
  const confirm = player.match(/const confirmPlayback = useCallback[\s\S]*?\n  \}, \[/)[0];

  it('rejects only a mismatch, by the title type', () => {
    expect(reject).toMatch(/const verdict = lengthVerdict\(expected, durationSec, title\.mediaType, \{ strict \}\);/);
    expect(reject).toMatch(/if \(verdict !== 'mismatch'\) return false;/);
  });

  it('a shorter version plays on with one note per play and sends no report', () => {
    expect(confirm).toMatch(/mediaType: title\.mediaType/);
    const shorter = confirm.slice(confirm.indexOf("if (verdict === 'shorter')"), confirm.indexOf('const c = reportCtx.current;'));
    expect(shorter).toMatch(/shorterNotedRef\.current = true; setNotice\(shorterNote\(/);
    expect(shorter).not.toMatch(/reportPlayback\(/);
    expect(shorter).toMatch(/return true;/);
    expect(player).toMatch(/shorterNotedRef\.current = false;/);
  });

  it('no agreement code is left', () => {
    expect(player).not.toMatch(/agreement|agreedLength|fullListStep|exhaustedAction/);
  });
});

