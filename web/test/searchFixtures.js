import { vi } from 'vitest';
import fixture from './fixtures/search/tmdb-2026-12-20.json';

/**
 * Replays the TMDB and Cinemeta responses captured on 2026-12-20 so search
 * ranking runs offline against real data. Any request the capture does not
 * hold answers empty, the same as a TMDB miss.
 */
export const SEARCH_QUERIES = Object.keys(fixture.tmdb);

export function replaySearchFixture() {
  globalThis.fetch = vi.fn(async (input) => {
    const url = new URL(String(input));
    let body = { results: [] };
    if (url.pathname.endsWith('/search/multi')) {
      const q = (url.searchParams.get('query') || '').toLowerCase();
      body = fixture.tmdb[q] || { results: [] };
    } else if (url.pathname.includes('/find/')) {
      const id = url.pathname.split('/find/')[1];
      body = fixture.find[id] || { movie_results: [], tv_results: [] };
    } else if (url.pathname.includes('/catalog/')) {
      const m = url.pathname.match(/\/catalog\/(movie|series)\/top\/search=([^/]+)\.json$/);
      body = (m && fixture.cinemeta[`${m[1]}:${decodeURIComponent(m[2])}`]) || { metas: [] };
    }
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  });
}

export const label = (t) => `${t.title} (${t.year ?? '?'}, ${t.originalLang}, ${t.mediaType})`;
