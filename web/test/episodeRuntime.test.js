import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { playRuntime, episodeRuntimeFrom, seasonKey, fetchSeason, SEASON_TIMEOUT_MS } from '../lib/player/episodeRuntime';
import { confirmVerdict, runtimeVerdict } from '../lib/player/runtimeCheck';

const player = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');

// The APK checks an episode against its own runtime, then the series runtime
// (Vms.kt:603 `e.runtimeMin ?: t.runtimeMin`). The web used the series runtime
// for every episode, so an episode under 82% of it was rejected as the wrong
// title, and the subtitle picker dropped files cut for the real length.
describe('playRuntime: episode first, then series, then unknown', () => {
  it('uses the episode runtime over the series runtime', () => {
    const r = playRuntime({ mediaType: 'tv', seriesRuntimeMin: 60, episodeRuntimeMin: 22, lookup: 'done', recordFinal: true });
    expect(r).toEqual({ runtimeMin: 22, final: true });
    // A 22 min episode against the 60 min series runtime was a false mismatch.
    expect(runtimeVerdict(60, 22 * 60)).toBe('mismatch');
    expect(runtimeVerdict(r.runtimeMin, 22 * 60)).toBe('ok');
  });

  it('falls back to the series runtime when the episode has none', () => {
    expect(playRuntime({ mediaType: 'tv', seriesRuntimeMin: 45, episodeRuntimeMin: null, lookup: 'done', recordFinal: true }))
      .toEqual({ runtimeMin: 45, final: true });
    expect(playRuntime({ mediaType: 'tv', seriesRuntimeMin: 45, episodeRuntimeMin: null, lookup: 'failed', recordFinal: true }))
      .toEqual({ runtimeMin: 45, final: true });
  });

  it('is unknown, and final, when neither has one (tv/262838 before its episodes had runtimes)', () => {
    const r = playRuntime({ mediaType: 'tv', seriesRuntimeMin: null, episodeRuntimeMin: null, lookup: 'done', recordFinal: true });
    expect(r).toEqual({ runtimeMin: null, final: true });
    expect(confirmVerdict({ runtimeMin: r.runtimeMin, durationSec: 2600, runtimeFinal: r.final, playedEnough: true })).toBe('ok');
  });

  it('waits while the episode lookup is pending: no series-runtime mismatch, no early confirm', () => {
    const r = playRuntime({ mediaType: 'tv', seriesRuntimeMin: 60, episodeRuntimeMin: null, lookup: 'pending', recordFinal: true });
    expect(r).toEqual({ runtimeMin: null, final: false });
    expect(confirmVerdict({ runtimeMin: r.runtimeMin, durationSec: 22 * 60, runtimeFinal: r.final, playedEnough: true })).toBe('wait');
  });

  it('keeps the Krack 784572 guard for a film: no runtime before the full record is not final', () => {
    expect(playRuntime({ mediaType: 'movie', seriesRuntimeMin: null, recordFinal: false })).toEqual({ runtimeMin: null, final: false });
    expect(playRuntime({ mediaType: 'movie', seriesRuntimeMin: 154, recordFinal: true })).toEqual({ runtimeMin: 154, final: true });
  });

  it('a series fallback needs the full record too', () => {
    expect(playRuntime({ mediaType: 'tv', seriesRuntimeMin: null, episodeRuntimeMin: null, lookup: 'done', recordFinal: false }).final).toBe(false);
  });
});

describe('episodeRuntimeFrom reads the season answer', () => {
  const answer = { season: 1, episodes: [{ episode: 1, runtimeMin: 44 }, { episode: 2, runtimeMin: null }] };
  it('finds the episode', () => {
    expect(episodeRuntimeFrom(answer, 1)).toBe(44);
    expect(episodeRuntimeFrom(answer, 2)).toBe(null);
    expect(episodeRuntimeFrom(answer, 9)).toBe(null);
    expect(episodeRuntimeFrom(null, 1)).toBe(null);
  });

  it('changes key with the episode, so next-episode and auto-advance never reuse the last runtime', () => {
    expect(seasonKey(262838, 1, 1)).not.toBe(seasonKey(262838, 1, 2));
    expect(seasonKey(262838, 1, 9)).not.toBe(seasonKey(262838, 2, 1));
  });
});

describe('Player uses the play runtime everywhere', () => {
  it('runtime check, success report and subtitles all read it', () => {
    expect(player).toMatch(/useEpisodeRuntime\(\{/);
    expect(player).toMatch(/playRuntime\(\{/);
    // The series runtime enters only through playRuntime.
    expect(player.match(/title\.runtimeMin/g)).toEqual(['title.runtimeMin']);
    expect(player).toMatch(/seriesRuntimeMin: title\.runtimeMin/);
    expect(player).toMatch(/runtimeMin: playRuntimeMin \|\| 0,/);
    const confirm = player.match(/const confirmPlayback = useCallback[\s\S]*?\n  \}, \[/)[0];
    expect(confirm).toMatch(/runtimeMin: playRuntimeMin/);
    expect(confirm).toMatch(/runtimeFinal: playRuntimeFinal/);
  });
});

// A hung /api/season left the lookup 'pending' for good: the play never
// confirmed and the runtime check never ran. The lookup is bounded and a
// timeout takes the failed-lookup path (series runtime, final).
describe('the season lookup is bounded', () => {
  it('rejects after SEASON_TIMEOUT_MS, so the lookup ends as failed', async () => {
    vi.useFakeTimers();
    try {
      let signal = null;
      const hang = vi.fn((_url, opts) => { signal = opts?.signal; return new Promise((_res, rej) => {
        signal?.addEventListener('abort', () => rej(signal.reason));
      }); });
      const p = fetchSeason(910001, 1, { fetchImpl: hang });
      const settled = p.then(() => 'resolved', () => 'failed');
      await vi.advanceTimersByTimeAsync(SEASON_TIMEOUT_MS + 1);
      expect(await settled).toBe('failed');
      expect(signal?.aborted).toBe(true);
      // A failed lookup is not kept: the next play asks again.
      const ok = vi.fn(async () => ({ ok: true, json: async () => ({ episodes: [{ episode: 1, runtimeMin: 42 }] }) }));
      expect(episodeRuntimeFrom(await fetchSeason(910001, 1, { fetchImpl: ok }), 1)).toBe(42);
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows the server its own 9 s TMDB bound plus a margin', () => {
    expect(SEASON_TIMEOUT_MS).toBe(10000);
  });

  it('a timed-out lookup falls back to the series runtime, as a failed one does', () => {
    expect(playRuntime({ mediaType: 'tv', seriesRuntimeMin: 44, lookup: 'failed', recordFinal: true }))
      .toEqual({ runtimeMin: 44, final: true });
  });
});
