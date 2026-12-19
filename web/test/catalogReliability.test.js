import { describe, it, expect, afterEach, vi } from 'vitest';
import { collectCatalog, createCatalogCache, noteCatalogRequest, catalogJson, mapCatalogDetails } from '../lib/catalogResult';

const movie = (id, title = `Movie ${id}`) => ({ id, title, media_type: 'movie',
  original_language: 'te', release_date: '2026-01-01', poster_path: `/${id}.jpg` });
const response = (results) => ({ ok: true, json: async () => ({ results, total_pages: 1 }) });
const req = path => new Request(`https://chitram.test${path}`);

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('request-scoped catalog outcomes', () => {
  it('keeps concurrent failure separate from a healthy empty result and next success', async () => {
    const [failed, empty] = await Promise.all([
      collectCatalog(async () => { await Promise.resolve(); noteCatalogRequest(false); return []; }),
      collectCatalog(async () => { noteCatalogRequest(true); return []; }),
    ]);
    expect(failed.status).toBe('error');
    expect(empty.status).toBe('empty');
    const next = await collectCatalog(async () => { noteCatalogRequest(true); return [movie(1)]; });
    expect(next.status).toBe('success');
  });
  it('coalesces healthy JSON lookups and preserves source age without caching failure', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1000);
    const load = vi.fn(async () => ({ results: [] }));
    const url = 'https://api.themoviedb.org/3/search/multi?q=cache-fixture';
    const [first, sibling] = await Promise.all([
      collectCatalog(() => catalogJson(url, load)), collectCatalog(() => catalogJson(url, load)),
    ]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(first.status).toBe('empty');
    expect(sibling.sources.succeeded).toBe(1);
    vi.advanceTimersByTime(1000);
    const next = await collectCatalog(() => catalogJson(url, load));
    expect(next.fetchedAt).toBe(1000);
    expect(next.expiresAt).toBe(first.expiresAt);
    const bad = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ results: [] });
    await collectCatalog(() => catalogJson(`${url}x`, bad));
    expect((await collectCatalog(() => catalogJson(`${url}x`, bad))).status).toBe('empty');
    expect(bad).toHaveBeenCalledTimes(2);
  });
  it('bounds concurrent series details while preserving order and the next batch', async () => {
    let active = 0, peak = 0;
    const load = async x => { active++; peak = Math.max(peak, active); await Promise.resolve(); active--; return x * 2; };
    expect(await mapCatalogDetails([1, 2, 3, 4, 5], load, 2)).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBe(2);
    expect(active).toBe(0);
    expect(await mapCatalogDetails([6], load, 2)).toEqual([12]);
  });
  it('bounds last-good retention by age and size without renewing reads', () => {
    const cache = createCatalogCache({ freshMs: 10, staleMs: 30, max: 2 });
    cache.set('a', [1], 0);
    expect(cache.get('a', 11)).toMatchObject({ fetchedAt: 0, expiresAt: 10, stale: true });
    expect(cache.get('a', 30)).toBeNull();
    cache.set('a', [1], 40); cache.set('b', [2], 40); cache.set('c', [3], 40);
    expect(cache.get('a', 41)).toBeNull();
  });
});

describe('real route cache/error contracts', () => {
  it('does not pin a failed-empty search; retry can return fresh results', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/search/route');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const failed = await GET(req('/api/search?q=zzqvcatalogprobe'));
    expect(failed.status).toBe(503);
    expect(failed.headers.get('cache-control')).toBe('no-store');
    expect((await failed.json()).status).toBe('error');
    vi.stubGlobal('fetch', vi.fn(async () => response([movie(7, 'Zzqvcatalogprobe')])));
    const retried = await GET(req('/api/search?q=zzqvcatalogprobe'));
    expect(await retried.json()).toMatchObject({ status: 'success', titles: [{ tmdbId: 7 }] });
  });
  it('rejects HTTP200 error objects instead of caching them as empty success', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/discover/route');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ error: 'upstream unavailable' }) })));
    const failed = await GET(req('/api/discover?lang=ml'));
    expect(failed.status).toBe(503);
    vi.stubGlobal('fetch', vi.fn(async () => response([movie(8)])));
    expect((await (await GET(req('/api/discover?lang=ml'))).json()).titles[0].tmdbId).toBe(8);
  });
  it('does not cache failed recommendations; the next request recovers', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/similar/[type]/[id]/route');
    const call = () => GET(req('/api/similar/movie/9876543'), { params: { type: 'movie', id: '9876543' } });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const failed = await call();
    expect(failed.status).toBe(503);
    expect(failed.headers.get('cache-control')).toBe('no-store');
    vi.stubGlobal('fetch', vi.fn(async url => String(url).includes('recommendations')
      ? response([movie(2)]) : response([])));
    expect(await (await call()).json()).toMatchObject({ status: 'success', titles: [{ tmdbId: 2 }] });
  });
  it('marks local index outage results degraded and does not cache them as fresh', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/search/route');
    const fetcher = vi.fn(async () => ({ ok: false }));
    vi.stubGlobal('fetch', fetcher);
    const first = await GET(req('/api/search?q=push'));
    const body = await first.json();
    expect(body.status).toBe('degraded');
    expect(body.titles.length).toBeGreaterThan(0);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const calls = fetcher.mock.calls.length;
    await GET(req('/api/search?q=push'));
    expect(fetcher.mock.calls.length).toBeGreaterThan(calls);
  });
  it('serves bounded last-good rails during failure and refreshes on the next success', async () => {
    vi.resetModules();
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-08T00:00:00Z'));
    const { GET } = await import('../app/api/rows/[kind]/route');
    const call = () => GET(req('/api/rows/recent?langs=te'), { params: { kind: 'recent' } });
    vi.stubGlobal('fetch', vi.fn(async () => response([movie(1)])));
    const first = await (await call()).json();
    vi.advanceTimersByTime(6 * 3600e3 + 1);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const stale = await call();
    expect(stale.status).toBe(200);
    expect(stale.headers.get('cache-control')).toBe('no-store');
    expect(await stale.json()).toMatchObject({ status: 'degraded', stale: true,
      fetchedAt: first.fetchedAt, titles: [{ tmdbId: 1 }] });
    vi.stubGlobal('fetch', vi.fn(async () => response([movie(2)])));
    expect(await (await call()).json()).toMatchObject({ status: 'success', stale: false,
      titles: [{ tmdbId: 2 }] });
  });
  it('distinguishes healthy empty and failure for discover, preserving See All rail scope', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/discover/route');
    const urls = [];
    vi.stubGlobal('fetch', vi.fn(async url => { urls.push(String(url)); return response([movie(1)]); }));
    const result = await (await GET(req('/api/discover?row=recent&langs=te'))).json();
    expect(result).toMatchObject({ row: 'recent', langs: ['te'], status: 'success' });
    expect(new URL(urls[0]).searchParams.get('region')).toBe('IN');
    expect(new URL(urls[0]).searchParams.get('with_release_type')).toBe('4|5');
    expect(new URL(urls[0]).searchParams.get('with_original_language')).toBe('te');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    expect((await GET(req('/api/discover?lang=kn'))).status).toBe(503);
    vi.stubGlobal('fetch', vi.fn(async () => response([])));
    const next = await GET(req('/api/discover?lang=kn'));
    expect(next.status).toBe(200);
    expect((await next.json()).status).toBe('empty');
  });
});
