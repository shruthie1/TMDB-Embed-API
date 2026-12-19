import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { recentlyAdded, trendingIndia, INDIAN_LANGS } from '../lib/catalog';
import { rankBySignal, getRowsSignal, _resetRowsSignal } from '../lib/rowsSignal';
import { collectCatalog } from '../lib/catalogResult';

// Home row contents: `recent` (digital releases in India, viewer languages
// first) and `top10` (re-ranked by what played well here). Kinds, labels and
// order are unchanged, so the APK picks these up with no release.

const NOW = new Date('2026-12-19T06:00:00Z');
const iso = (days) => new Date(NOW.getTime() - days * 864e5).toISOString().slice(0, 10);
const mv = (id, lang, date = iso(5), extra = {}) => ({ id, title: `M${id}`, original_language: lang,
  release_date: date, poster_path: `/${id}.jpg`, backdrop_path: `/b${id}.jpg`, vote_average: 7, ...extra });

let calls;
/** Stub fetch with a responder; returns the list of called URLs. */
const stub = (respond) => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    calls.push(String(url));
    const body = await respond(new URL(String(url)));
    if (body === undefined) return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => body };
  }));
};
const page = (results, total_pages = 1) => ({ results, total_pages, total_results: results.length });
const tmdb = () => calls.filter(u => u.includes('/discover/') || u.includes('/trending/')).map(u => new URL(u));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); _resetRowsSignal(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('recent: digital releases in India, viewer languages first', () => {
  it('asks TMDB for region IN digital/streaming releases in the last 60 days, nothing in the future', async () => {
    stub(u => page(u.searchParams.get('with_original_language') === 'te'
      ? [mv(1, 'te'), mv(2, 'te', iso(-3))] : []));
    const out = await recentlyAdded({ langs: ['te'], limit: 1 });
    const [first] = tmdb();
    expect(first.pathname).toBe('/3/discover/movie');
    expect(first.searchParams.get('region')).toBe('IN');
    expect(first.searchParams.get('with_release_type')).toBe('4|5');
    expect(first.searchParams.get('release_date.gte')).toBe(iso(60));
    expect(first.searchParams.get('release_date.lte')).toBe(iso(0));
    expect(first.searchParams.get('sort_by')).toBe('popularity.desc');
    expect(first.searchParams.get('with_original_language')).toBe('te');
    expect(out.map(t => t.tmdbId)).toEqual([1]);
  });

  it('drops a title whose returned date is after today', async () => {
    stub(u => page(u.searchParams.get('with_original_language') === 'te'
      ? [mv(2, 'te', iso(-3)), mv(1, 'te')] : []));
    const out = await recentlyAdded({ langs: ['te'], limit: 30 });
    expect(out.map(t => t.tmdbId)).toEqual([1]);
  });

  it('orders by the viewer languages in their order, then other Indian languages, then the rest', async () => {
    stub(u => {
      const l = u.searchParams.get('with_original_language');
      if (l === 'ta') return page([mv(10, 'ta'), mv(11, 'ta')]);
      if (l === 'te') return page([mv(20, 'te')]);
      if (l && l.split('|').includes('mr')) return page([mv(30, 'mr'), mv(10, 'ta')]);
      if (!l) return page([mv(40, 'en'), mv(20, 'te'), mv(41, 'ko')]);
      return page([]);
    });
    const out = await recentlyAdded({ langs: ['ta', 'te'], limit: 30 });
    expect(out.map(t => t.tmdbId)).toEqual([10, 11, 20, 30, 40, 41]);
    const langsAsked = tmdb().map(u => u.searchParams.get('with_original_language'));
    expect(langsAsked.slice(0, 2)).toEqual(['ta', 'te']);
    // Other Indian languages exclude the chosen ones.
    expect(langsAsked[2].split('|')).toEqual(INDIAN_LANGS.filter(c => !['ta', 'te'].includes(c)));
    expect(langsAsked[3]).toBeNull();
  });

  // Revamp 2026-12-19: chosen languages are asked together (each gets a
  // share); other tiers are still asked only while the row is short.
  it('stops asking other tiers once the chosen languages fill the row', async () => {
    const te = Array.from({ length: 20 }, (_, i) => mv(100 + i, 'te'));
    const te2 = Array.from({ length: 14 }, (_, i) => mv(200 + i, 'te'));
    stub(u => page(u.searchParams.get('with_original_language') === 'te'
      ? (u.searchParams.get('page') === '2' ? te2 : te) : [mv(9, 'hi')], 2));
    const out = await recentlyAdded({ langs: ['te', 'hi'], limit: 30 });
    expect(out).toHaveLength(30);
    // te and hi page 1 together, then page 2 of each (the stub says 2 pages); no other-language tier.
    const asked = tmdb().map(u => `${u.searchParams.get('with_original_language')}:${u.searchParams.get('page')}`);
    expect(asked.sort()).toEqual(['hi:1', 'hi:2', 'te:1', 'te:2']);
  });

  it('defaults to Telugu first when no languages are given', async () => {
    stub(() => page([]));
    await recentlyAdded({ limit: 30 });
    expect(tmdb()[0].searchParams.get('with_original_language')).toBe('te');
  });

  it('M1: a TMDB outage costs one parallel round (5 first pages, not 7 in series)', async () => {
    stub(() => undefined);
    const r = await collectCatalog(() => recentlyAdded({ limit: 30, langs: ['te', 'ta', 'hi', 'ml', 'kn'] }));
    expect(tmdb()).toHaveLength(5);
    expect(r.status).toBe('error');
    expect(r.value).toEqual([]);
  });

  it('M1: a hanging TMDB ends the row within one 8 s deadline, marked failed', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });  // setTimeout too, not only Date
    calls = [];
    vi.stubGlobal('fetch', vi.fn((url, { signal } = {}) => {
      calls.push(String(url));
      // Answers the first tier fast, then hangs until aborted.
      if (calls.length === 1) return Promise.resolve({ ok: true, json: async () => page([mv(1, 'te')]) });
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }));
    let done = null;
    const run = collectCatalog(() => recentlyAdded({ limit: 30, langs: ['te', 'ta', 'hi', 'ml', 'kn'] }))
      .then(r => { done = r; });
    await vi.advanceTimersByTimeAsync(7999);
    expect(done).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(done).not.toBeNull();
    expect(done.value.map(t => t.tmdbId)).toEqual([1]);
    expect(done.status).toBe('degraded');
    // The 5 chosen-language first pages, asked together; nothing after.
    expect(tmdb().length).toBeLessThanOrEqual(5);
  });

  it('L9: "today" is the India date, not UTC (01:30 IST on 20 Dec is 20 Dec)', async () => {
    vi.setSystemTime(new Date('2026-12-19T20:00:00Z'));
    stub(() => page([]));
    await recentlyAdded({ langs: ['te'], limit: 1 });
    expect(tmdb()[0].searchParams.get('release_date.lte')).toBe('2026-12-20');
  });

  it('keeps what it has when a later tier fails', async () => {
    stub(u => (u.searchParams.get('with_original_language') === 'te' ? page([mv(5, 'te')]) : undefined));
    expect((await recentlyAdded({ langs: ['te'], limit: 30 })).map(t => t.tmdbId)).toEqual([5]);
  });
});

describe('top10 pool: lower vote floor for the first chosen language only', () => {
  it('adds one first-language page at 10 votes; other languages keep 15', async () => {
    stub(u => {
      const floor = u.searchParams.get('vote_count.gte');
      const l = u.searchParams.get('with_original_language');
      if (floor === '10' && l === 'te') return page([mv(77, 'te', iso(60), { popularity: 5 })]);
      if (floor === '15' && u.searchParams.get('page') === '1') {
        return page([mv(1, 'hi', iso(5), { popularity: 50 }), mv(2, 'te', iso(5), { popularity: 40 }),
          mv(3, 'ta', iso(5), { popularity: 30 }), mv(4, 'hi', iso(5), { popularity: 20 }),
          mv(5, 'ta', iso(5), { popularity: 10 }), mv(6, 'te', iso(5), { popularity: 2 })]);
      }
      return page([]);
    });
    const out = await trendingIndia({ langs: ['te', 'ta', 'hi'], limit: 30 });
    const urls = tmdb();
    expect(urls.filter(u => u.searchParams.get('vote_count.gte') === '15')).toHaveLength(2);
    const low = urls.filter(u => u.searchParams.get('vote_count.gte') === '10');
    expect(low).toHaveLength(1);
    expect(low[0].searchParams.get('with_original_language')).toBe('te');
    // Popularity order within Telugu (40, 5, 2), then the usual round-robin.
    expect(out.map(t => t.tmdbId)).toEqual([2, 3, 1, 77, 5, 4, 6]);
  });
});

describe('top10 signal', () => {
  const pool = [
    { tmdbId: 1, mediaType: 'movie', originalLang: 'te' },
    { tmdbId: 2, mediaType: 'movie', originalLang: 'ta' },
    { tmdbId: 3, mediaType: 'movie', originalLang: 'hi' },
    { tmdbId: 4, mediaType: 'movie', originalLang: 'te' },
    { tmdbId: 5, mediaType: 'movie', originalLang: 'ta' },
  ];
  const sig = (titles) => ({ v: 1, available: true, titles });

  it('lifts titles that played well in a chosen language, more asks first; keeps the rest in order', () => {
    const s = sig([
      { type: 'movie', id: 5, asks: 2, okLangs: ['te'] },
      { type: 'movie', id: 4, asks: 9, okLangs: ['te'] },
      { type: 'movie', id: 3, asks: 50, okLangs: ['en'] },  // played, not in a chosen language
      { type: 'tv', id: 2, asks: 99, okLangs: ['te'] },     // other type, same id
    ]);
    expect(rankBySignal(pool, s, ['te', 'ta']).map(t => t.tmdbId)).toEqual([4, 5, 1, 2, 3]);
  });

  it('uses the viewer languages, not a fixed Telugu', () => {
    const s = sig([{ type: 'movie', id: 3, asks: 1, okLangs: ['hi'] }, { type: 'movie', id: 4, asks: 5, okLangs: ['te'] }]);
    expect(rankBySignal(pool, s, ['hi']).map(t => t.tmdbId)).toEqual([3, 1, 2, 4, 5]);
  });

  it('M4: lifted titles follow the viewer language order first, then asks (te,hi: te before hi)', () => {
    const p = [{ mediaType: 'movie', tmdbId: 1, originalLang: 'te' }, { mediaType: 'movie', tmdbId: 2, originalLang: 'hi' },
      { mediaType: 'movie', tmdbId: 3, originalLang: 'te' }, { mediaType: 'movie', tmdbId: 4, originalLang: 'te' }];
    const s = sig([{ type: 'movie', id: 1, asks: 3, okLangs: ['te'] }, { type: 'movie', id: 2, asks: 40, okLangs: ['hi'] },
      { type: 'movie', id: 4, asks: 9, okLangs: ['hi', 'te'] }]);
    expect(rankBySignal(p, s, ['te', 'hi']).map(t => t.tmdbId)).toEqual([4, 1, 2, 3]);
    expect(rankBySignal(p, s, ['hi', 'te']).map(t => t.tmdbId)).toEqual([2, 4, 1, 3]);
  });

  it('never drops a title and returns the input order without a signal', () => {
    expect(rankBySignal(pool, null, ['te'])).toEqual(pool);
    expect(rankBySignal(pool, sig([]), ['te'])).toEqual(pool);
    expect(rankBySignal(pool, sig([{ type: 'movie', id: 999, asks: 9, okLangs: ['te'] }]), ['te'])).toEqual(pool);
  });

  it('fetches the signal from API_ORIGIN, caches it 10 minutes, and gives null on failure', async () => {
    vi.stubEnv('API_ORIGIN', 'https://api.example');
    stub(u => (u.pathname === '/api/rows-signal' ? sig([{ type: 'movie', id: 1, asks: 1, okLangs: ['te'] }]) : undefined));
    expect((await getRowsSignal()).titles).toHaveLength(1);
    expect(calls[0]).toBe('https://api.example/api/rows-signal');
    await getRowsSignal();
    expect(calls).toHaveLength(1);
    vi.setSystemTime(NOW.getTime() + 10 * 60e3 + 1);
    stub(() => undefined);
    expect(await getRowsSignal()).toBeNull();
    // A failure is remembered briefly, so a down API is not asked on every request.
    await getRowsSignal();
    expect(calls).toHaveLength(1);
    vi.unstubAllEnvs();
  });

  it('treats a body that is not a signal as no signal', async () => {
    stub(() => ({ results: [] }));
    expect(await getRowsSignal()).toBeNull();
  });
});

describe('/api/rows/top10 route', () => {
  const trendingPage = () => page([mv(1, 'hi', iso(5), { popularity: 50 }), mv(2, 'te', iso(5), { popularity: 40 }),
    mv(3, 'ta', iso(5), { popularity: 30 }), mv(4, 'hi', iso(5), { popularity: 20 }),
    mv(5, 'ta', iso(5), { popularity: 10 }), mv(6, 'te', iso(5), { popularity: 2 })]);
  const req = (path) => new Request(`https://chitram.test${path}`);

  it('falls back to today\'s order exactly when the signal is unreachable, with status success', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/rows/[kind]/route');
    const { trendingIndia: ti } = await import('../lib/catalog');
    stub(u => (u.pathname.includes('/discover/') ? (u.searchParams.get('page') === '1' && u.searchParams.get('vote_count.gte') === '15' ? trendingPage() : page([])) : undefined));
    const res = await GET(req('/api/rows/top10?langs=te,ta,hi'), { params: { kind: 'top10' } });
    const body = await res.json();
    expect(body.status).toBe('success');
    const base = await ti({ langs: ['te', 'ta', 'hi'], limit: 30 });
    expect(body.titles.map(t => t.tmdbId)).toEqual(base.map(t => t.tmdbId));
    expect(calls.some(u => u.includes('/api/rows-signal'))).toBe(true);
  });

  it('M2: an unranked top10 (signal unavailable) is cached 60 s only, route and CDN', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/rows/[kind]/route');
    stub(u => (u.pathname === '/api/rows-signal' ? undefined
      : (u.searchParams.get('page') === '1' && u.searchParams.get('vote_count.gte') === '15' ? trendingPage() : page([]))));
    const res = await GET(req('/api/rows/top10?langs=te'), { params: { kind: 'top10' } });
    const body = await res.json();
    expect(body.status).toBe('success');
    expect(body.expiresAt - Date.now()).toBeLessThanOrEqual(60e3);
    const cc = res.headers.get('cache-control');
    expect(Number(/s-maxage=(\d+)/.exec(cc)[1])).toBeLessThanOrEqual(60);
    expect(Number(/max-age=(\d+)/.exec(cc)[1])).toBeLessThanOrEqual(60);
    // After 61 s the route rebuilds (and asks the signal again) instead of serving the unranked copy.
    vi.setSystemTime(NOW.getTime() + 61e3);
    const signal = { v: 1, available: true, titles: [{ type: 'movie', id: 6, asks: 3, okLangs: ['te'] }] };
    stub(u => (u.pathname === '/api/rows-signal' ? signal
      : (u.searchParams.get('page') === '1' && u.searchParams.get('vote_count.gte') === '15' ? trendingPage() : page([]))));
    const again = await (await GET(req('/api/rows/top10?langs=te'), { params: { kind: 'top10' } })).json();
    expect(again.cached).toBeUndefined();
    expect(again.titles[0].tmdbId).toBe(6);
  });

  it('M2: See All top10 uses 600 s when ranked and 60 s when unranked; other rows keep 6 h', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/discover/route');
    const pool = u => (u.searchParams.get('page') === '1' && u.searchParams.get('vote_count.gte') === '15' ? trendingPage() : page([]));
    stub(u => (u.pathname === '/api/rows-signal' ? undefined : pool(u)));
    const un = await GET(req('/api/discover?row=top10&langs=te'));
    const unBody = await un.json();
    expect(unBody.expiresAt - Date.now()).toBeLessThanOrEqual(60e3);
    expect(Number(/s-maxage=(\d+)/.exec(un.headers.get('cache-control'))[1])).toBeLessThanOrEqual(60);
    vi.setSystemTime(NOW.getTime() + 61e3);
    _resetRowsSignal();
    const signal = { v: 1, available: true, titles: [{ type: 'movie', id: 6, asks: 3, okLangs: ['te'] }] };
    stub(u => (u.pathname === '/api/rows-signal' ? signal : pool(u)));
    const ranked = await GET(req('/api/discover?row=top10&langs=te'));
    const rBody = await ranked.json();
    expect(rBody.titles[0].tmdbId).toBe(6);
    expect(rBody.expiresAt - Date.now()).toBeGreaterThan(60e3);
    expect(rBody.expiresAt - Date.now()).toBeLessThanOrEqual(600e3);
    const sMax = Number(/s-maxage=(\d+)/.exec(ranked.headers.get('cache-control'))[1]);
    expect(sMax).toBeGreaterThan(60);
    expect(sMax).toBeLessThanOrEqual(600);
    const other = await (await GET(req('/api/discover?row=recent&langs=te'))).json();
    expect(other.expiresAt - Date.now()).toBeGreaterThan(600e3);
  });

  it('ranks by the signal, keys the cache by languages, and refreshes within 10 minutes', async () => {
    vi.resetModules();
    const { GET } = await import('../app/api/rows/[kind]/route');
    const signal = { v: 1, available: true, titles: [{ type: 'movie', id: 6, asks: 3, okLangs: ['te'] },
      { type: 'movie', id: 4, asks: 1, okLangs: ['hi'] }] };
    stub(u => (u.pathname === '/api/rows-signal' ? signal
      : (u.searchParams.get('page') === '1' && u.searchParams.get('vote_count.gte') === '15' ? trendingPage() : page([]))));
    const te = await GET(req('/api/rows/top10?langs=te,ta,hi'), { params: { kind: 'top10' } });
    const teBody = await te.json();
    expect(teBody.titles[0].tmdbId).toBe(6);
    const sMax = Number(/s-maxage=(\d+)/.exec(te.headers.get('cache-control'))[1]);
    expect(sMax).toBeLessThanOrEqual(600);
    expect(teBody.expiresAt - Date.now()).toBeLessThanOrEqual(600e3);
    const hi = await (await GET(req('/api/rows/top10?langs=hi'), { params: { kind: 'top10' } })).json();
    expect(hi.titles[0].tmdbId).toBe(4);
    // Same languages again: served from the route cache.
    const again = await (await GET(req('/api/rows/top10?langs=te,ta,hi'), { params: { kind: 'top10' } })).json();
    expect(again.cached).toBe(true);
  });
});
