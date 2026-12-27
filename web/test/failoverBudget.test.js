import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createFailoverBudget, createReportOnce, failureKey, MAX_AUTO_RELOADS, NO_STREAM_WORKS, realPlay }
  from '../lib/player/failoverBudget';

const player = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');

// movie/1793054, 2026-12-23 17:06-17:24 UTC, an armv7l TV browser: both rows
// (castletv, multimovies) were 99 min against a 138 min TMDB runtime. Each
// failed, the player re-resolved, the server handed back the same two files,
// and the cycle ran for 18 minutes: 367 fail reports, 519 resolves, no play.
const ROWS = [
  { provider: 'castletv', masterUrl: '/m3u8-proxy?url=https%3A%2F%2Fcdn.castle.example%2Fv%2Fa.m3u8%3Fsig%3D1' },
  { provider: 'multimovies', masterUrl: '/m3u8-proxy?url=https%3A%2F%2Fmm.example%2Fhls%2Fb.m3u8%3Ftoken%3D9' },
];

// Drives the Player's loop: every resolve returns the same rows, every row
// fails, and when none is left the player asks the budget whether to re-resolve.
function simulate({ budget, reportOnce, maxRounds = 200, afterRound = null }) {
  let resolves = 1; let reports = 0; let rounds = 0; let ended = null;
  while (rounds < maxRounds) {
    rounds += 1;
    for (const row of ROWS) {
      const sig = String(rounds); // a refresh mints a new signature for the same file
      const r = { provider: row.provider, mediaUrl: row.masterUrl.replace(/sig%3D1|token%3D9/, `sig%3D${sig}`),
        reason: 'runtime mismatch (99m vs 138m)' };
      if (reportOnce.first(r)) reports += 1;
    }
    if (afterRound) afterRound(budget);
    if (!budget.take()) { ended = 'no-stream-works'; break; }
    resolves += 1;
  }
  return { resolves, reports, rounds, ended };
}

describe('a title whose every row fails', () => {
  it('re-resolves a bounded number of times, then ends', () => {
    const out = simulate({ budget: createFailoverBudget(), reportOnce: createReportOnce() });
    expect(out.ended).toBe('no-stream-works');
    expect(out.resolves).toBe(1 + MAX_AUTO_RELOADS);
    expect(out.rounds).toBe(1 + MAX_AUTO_RELOADS);
  });

  it('reports one failure of one row once, even when a refresh re-signs the url', () => {
    const out = simulate({ budget: createFailoverBudget(), reportOnce: createReportOnce() });
    expect(out.reports).toBe(ROWS.length);
  });

  it('a manual retry gets a fresh budget', () => {
    const b = createFailoverBudget();
    while (b.take()) { /* spend it */ }
    expect(b.take()).toBe(false);
    b.reset();
    expect(b.left).toBe(true);
    expect(b.take()).toBe(true);
    expect(b.left).toBe(false);
  });

  it('keys a failure by provider and file, not by signature or reason text', () => {
    const a = failureKey({ provider: 'castletv', mediaUrl: '/m3u8-proxy?url=https%3A%2F%2Fh.example%2Fx.m3u8%3Fs%3D1' });
    const b = failureKey({ provider: 'castletv', mediaUrl: '/m3u8-proxy?url=https%3A%2F%2Fh.example%2Fx.m3u8%3Fs%3D2' });
    const c = failureKey({ provider: 'castletv', mediaUrl: '/m3u8-proxy?url=https%3A%2F%2Fh.example%2Fy.m3u8' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(failureKey({ provider: 'vidrock', mediaUrl: null })).toBe('vidrock|');
  });

  it('says plainly that no stream works', () => {
    expect(NO_STREAM_WORKS).toMatch(/No stream works/);
  });
});

describe('Player wiring', () => {
  it('sends every automatic re-resolve through the budget', () => {
    // The four automatic sites: full-list wait with nothing, runtime mismatch,
    // a stale url with no row left, and the stall ladder.
    expect(player.match(/autoReload\(/g).length).toBeGreaterThanOrEqual(4);
    expect(player).toMatch(/const autoReload = useCallback/);
    expect(player).toMatch(/failoverBudgetRef\.current\.take\(\)/);
    expect(player).toMatch(/resolve\.stop\(\{ message: NO_STREAM_WORKS/);
    // Only the viewer's own actions re-resolve without the budget.
    const bare = player.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l) && /resolve\.load\(true\)/.test(l));
    expect(bare.length).toBe(2); // retryAll, "Try another source"
    // autoReload re-resolves without the urls that already failed.
    expect(player).toMatch(/resolve\.load\(true, \{ skipUrls:/);
  });

  it('resets the budget and the report set per play, and the budget on retry', () => {
    expect(player).toMatch(/failoverBudgetRef\.current\.reset\(\)/);
    expect(player).toMatch(/reportOnceRef\.current = createReportOnce\(\)/);
    const retry = player.match(/const retryAll = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(retry).toMatch(/failoverBudgetRef\.current\.reset\(\)/);
  });

  it('sends every failure report through reportFailure', () => {
    expect(player).toMatch(/const reportFailure = useCallback/);
    expect(player.match(/ok: false/g).length).toBe(player.match(/reportFailure\(\{/g).length);
    expect(player).toMatch(/reportOnceRef\.current\.first\(/);
  });
});

// Mid-play expiry: startup failover can spend the one re-resolve, and signed
// links expire after about an hour of play. The budget comes back once a
// stream has really played: 10 s of play AND confirmed good. A row rejected
// before that (the 1793054 loop) never earns it back, so the loop stays capped.
describe('the budget after a real play', () => {
  it('comes back only after 10 s of a confirmed play', () => {
    expect(realPlay({ playedEnough: true, confirmed: true, mismatch: false })).toBe(true);
    expect(realPlay({ playedEnough: false, confirmed: true, mismatch: false })).toBe(false);
    expect(realPlay({ playedEnough: true, confirmed: false, mismatch: false })).toBe(false);
    expect(realPlay({ playedEnough: true, confirmed: true, mismatch: true })).toBe(false);
  });

  it('an expiry after a real play re-resolves instead of ending', () => {
    const b = createFailoverBudget();
    expect(b.take()).toBe(true); // startup failover spent it
    if (realPlay({ playedEnough: true, confirmed: true, mismatch: false })) b.reset();
    expect(b.take()).toBe(true); // links expired an hour in
  });

  it('the 1793054 loop stays capped: rows rejected before play never reset it', () => {
    const out = simulate({ budget: createFailoverBudget(), reportOnce: createReportOnce(),
      afterRound: (b) => { if (realPlay({ playedEnough: false, confirmed: false, mismatch: true })) b.reset(); } });
    expect(out.resolves).toBe(1 + MAX_AUTO_RELOADS);
  });

  it('Player resets the budget on a real play', () => {
    // One gate (afterRealPlay), reached from the confirmation and from the 10 s timer.
    expect(player.match(/realPlay\(\{ playedEnough: playedEnoughRef\.current, confirmed: reportedRef\.current, mismatch: runtimeMismatchRef\.current \}\)/g)).toHaveLength(1);
    expect(player.match(/afterRealPlay\(\);/g)).toHaveLength(2);
    expect(player).toMatch(/const afterRealPlay = useCallback\(\(\) => \{\n    if \(!realPlay\([^\n]*\)\) return false;\n    failoverBudgetRef\.current\.reset\(\);/);
  });
});
