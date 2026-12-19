import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { cacheHomeRow, readHome, patchHome, clearHome, HOME_TTL_MS, HOME_MAX_STALE_MS } from '../lib/homeCache';
const title = { mediaType: 'movie', tmdbId: 1, title: 'One' };
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-08T00:00:00Z')); clearHome(); });
afterEach(() => vi.useRealTimers());
describe('per-row last-good cache', () => {
  it('local updates and other rows do not renew an expired remote row', () => {
    cacheHomeRow('te', 'recent', [title]);
    vi.advanceTimersByTime(HOME_TTL_MS + 1);
    patchHome('te', { data: { continue: [title] }, recs: [] });
    cacheHomeRow('te', 'series', [title]);
    expect(readHome('te').fresh.recent).toBe(false);
    expect(readHome('te').data.recent).toEqual([title]);
    expect(readHome('te').fresh.series).toBe(true);
    vi.advanceTimersByTime(HOME_MAX_STALE_MS);
    expect(readHome('te').data.recent).toBeUndefined();
    cacheHomeRow('te', 'recent', [{ ...title, tmdbId: 2 }]);
    expect(readHome('te').fresh.recent).toBe(true);
    expect(readHome('ta')).toBeNull();
  });
  it('bounds a cached response and keeps valid empty distinct from missing', () => {
    cacheHomeRow('te', 'recent', Array.from({ length: 500 }, (_, tmdbId) => ({ ...title, tmdbId })));
    cacheHomeRow('te', 'series', []);
    expect(readHome('te').data.recent).toHaveLength(60);
    expect(readHome('te').fresh.series).toBe(true);
    expect(readHome('te').data.series).toEqual([]);
  });
});
