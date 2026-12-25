import { describe, it, expect, vi, beforeEach } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  process.env.TMDB_API_KEY ||= 'test';
  globalThis.fetch = vi.fn(async () => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => ({ results: [
      { id: 1, title: 'Clean', name: 'Clean', poster_path: '/a.jpg', backdrop_path: '/a.jpg', original_language: 'en', release_date: '2026-01-01', first_air_date: '2026-01-01', popularity: 9, vote_count: 50 },
      { id: 2, title: 'Flagged', name: 'Flagged', adult: true, poster_path: '/b.jpg', backdrop_path: '/b.jpg', original_language: 'en', release_date: '2026-01-01', first_air_date: '2026-01-01', popularity: 8, vote_count: 50 },
    ] }),
  }));
});

describe('trending lists drop titles TMDB marks adult', () => {
  for (const fn of ['trendingGlobal', 'trendingSeriesGlobal']) {
    it(fn, async () => {
      const titles = (await (await import('../lib/catalog'))[fn]({})).map(t => t.title);
      expect(titles).toEqual(['Clean']);
    });
  }
});
