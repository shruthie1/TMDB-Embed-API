import { describe, it, expect, afterEach, vi } from 'vitest';
import { heroFromTrending, HERO_TRENDING_PAGES, HERO_UNRELEASED_MAX_RANK } from '../lib/catalog';
import { upstreamTtlMs } from '../lib/catalogResult';
import { heroPool, stableHero, HERO_COUNT } from '../lib/homeRows';
import { heroRefreshDelay, HERO_MIN_REFRESH_MS, cacheHomeRow, readHome, homeRowDue } from '../lib/homeCache';
import { EARLY_ROW_KINDS } from '../lib/earlyRows';
import contract from '../lib/contracts/discovery.v1.json';
import clockCases from './fixtures/hero-clock/cases.json';

// The home hero is what TMDB says is trending today, in the viewer's
// languages, Telugu first (2026-12-25). Measured that day: King (hi, released
// 12-23) was #5 on /trending/all/day and missing from the old Top 10 hero.

const raw = (id, lang, date, extra = {}) => ({ id, media_type: 'movie', title: `M${id}`,
  original_language: lang, release_date: date, backdrop_path: `/b${id}.jpg`, ...extra });
const TODAY = '2026-12-25';
const ids = list => list.map(t => t.tmdbId);

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.doUnmock('../lib/rowsSignal'); });

describe('heroFromTrending', () => {
  const langs = ['te', 'ta', 'hi', 'ml', 'kn'];
  it('keeps only the viewer languages, Telugu leads, then turns by language in trending order', () => {
    const trending = [raw(1, 'en', '2026-12-01'), raw(2, 'hi', '2026-12-23'), raw(3, 'ko', '2026-12-01'),
      raw(4, 'ml', '2026-11-26'), raw(5, 'te', '2026-11-20'), raw(6, 'ta', '2026-11-05'), raw(7, 'te', '2026-12-03'),
      raw(8, 'hi', '2026-11-05')];
    const out = heroFromTrending(trending, [], langs, { today: TODAY });
    expect(ids(out)).toEqual([5, 6, 2, 4, 7, 8]);
    expect(out.every(t => langs.includes(t.originalLang))).toBe(true);
  });
  it('drops unreleased titles unless they are truly trending (top ranks)', () => {
    const filler = Array.from({ length: HERO_UNRELEASED_MAX_RANK }, (_, i) => raw(1000 + i, 'en', '2026-01-01'));
    const trending = [raw(1, 'te', '2026-12-31'), ...filler, raw(2, 'te', '2027-01-10'), raw(3, 'te', ''), raw(4, 'te', '2026-12-24')];
    // #1 is unreleased but ranked first: kept. #2 and #3 sit past the cut: dropped.
    expect(ids(heroFromTrending(trending, [], ['te'], { today: TODAY }))).toEqual([1, 4]);
  });
  it('drops titles TMDB marks adult', () => {
    const trending = [raw(1, 'te', '2026-12-01', { adult: true }), raw(2, 'te', '2026-12-01')];
    expect(ids(heroFromTrending(trending, [], ['te'], { today: TODAY }))).toEqual([2]);
  });
  it('skips titles with no backdrop, series included, and repeats across pages', () => {
    const trending = [raw(1, 'te', '2026-12-01', { backdrop_path: null }),
      { id: 9, media_type: 'tv', name: 'S9', original_language: 'te', first_air_date: '2026-12-01', backdrop_path: '/s.jpg' },
      raw(2, 'te', '2026-12-01'), raw(2, 'te', '2026-12-01'), { id: 5, media_type: 'person', original_language: 'te' }];
    const out = heroFromTrending(trending, [], ['te'], { today: TODAY });
    expect(out.map(t => `${t.mediaType}:${t.tmdbId}`)).toEqual(['tv:9', 'movie:2']);
  });
  it('tops up from the popularity pool in the viewer languages, and Telugu still leads', () => {
    const trending = [raw(2, 'hi', '2026-12-23'), raw(3, 'ml', '2026-12-01')];
    const pool = [{ tmdbId: 10, mediaType: 'movie', originalLang: 'ko', backdrop: '/k' },
      { tmdbId: 11, mediaType: 'movie', originalLang: 'te', backdrop: '/t' },
      { tmdbId: 12, mediaType: 'movie', originalLang: 'ta', backdrop: null },
      { tmdbId: 2, mediaType: 'movie', originalLang: 'hi', backdrop: '/h' },
      { tmdbId: 13, mediaType: 'movie', originalLang: 'ta', backdrop: '/a' }];
    expect(ids(heroFromTrending(trending, pool, langs, { today: TODAY }))).toEqual([11, 2, 3, 13]);
  });
  it('is never empty while either source has a title', () => {
    expect(ids(heroFromTrending([], [{ tmdbId: 1, mediaType: 'movie', originalLang: 'te', backdrop: '/x' }], ['te'], { today: TODAY }))).toEqual([1]);
  });
});

describe('hero row on the server', () => {
  const page = results => ({ ok: true, json: async () => ({ results, total_pages: 500 }) });
  it('reads TMDB trending/day pages, caches them 10 min, and the row lives 10 min with a short edge grace', async () => {
    vi.resetModules();
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-25T06:00:00Z'));
    vi.doMock('../lib/rowsSignal', () => ({ getRowsSignal: async () => null, rankBySignal: p => p }));
    const asked = [];
    vi.stubGlobal('fetch', vi.fn(async url => {
      const u = new URL(url);
      asked.push(u.pathname + (u.searchParams.get('page') ? `#${u.searchParams.get('page')}` : ''));
      if (u.pathname.endsWith('/trending/all/day')) return page(u.searchParams.get('page') === '1'
        ? [raw(2, 'hi', '2026-12-23'), raw(5, 'te', '2026-11-20')] : []);
      return page([]);
    }));
    const { GET } = await import('../app/api/rows/[kind]/route');
    const res = await GET(new Request('https://chitram.test/api/rows/hero?langs=te,hi'), { params: { kind: 'hero' } });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(ids(body.titles)).toEqual([5, 2]);
    expect(asked.filter(p => p.startsWith('/3/trending/all/day')).length).toBe(HERO_TRENDING_PAGES);
    expect(body.expiresAt - Date.now()).toBeLessThanOrEqual(600e3);
    // The server's own clock at send time: clients move server times onto theirs.
    expect(Math.abs(body.servedAt - Date.now())).toBeLessThan(5e3);
    const cc = res.headers.get('cache-control');
    expect(Number(cc.match(/s-maxage=(\d+)/)[1])).toBeLessThanOrEqual(600);
    expect(cc).toContain('stale-while-revalidate=60');
    // The browser must not keep it: a copy from its own HTTP cache keeps its old
    // Age, so Home would count the life from the wrong moment (Chrome,
    // 2026-12-25: planned 581 s, true 478 s). The CDN still caches it.
    expect(cc).toMatch(/^public, max-age=0, s-maxage=\d+,/);
    expect(upstreamTtlMs('https://api.tmdb.org/3/trending/all/day?page=1')).toBe(600e3);
    expect(upstreamTtlMs('https://api.tmdb.org/3/discover/movie?page=1')).toBe(6 * 3600e3);
  });
  it('does not wait for the popularity pool when trending alone fills the hero, Telugu first', async () => {
    vi.resetModules();
    vi.doMock('../lib/rowsSignal', () => ({ getRowsSignal: async () => null, rankBySignal: p => p }));
    const six = [1, 2, 3, 4, 5, 6].map(i => raw(i, i % 2 ? 'te' : 'hi', '2026-12-01'));
    vi.stubGlobal('fetch', vi.fn(url => new URL(url).pathname.endsWith('/trending/all/day')
      ? Promise.resolve(page(new URL(url).searchParams.get('page') === '1' ? six : []))
      : new Promise(() => {})));   // the discover pool never answers
    const { buildHomeRow } = await import('../lib/catalogRows');
    const row = await buildHomeRow('hero', ['te', 'hi']);
    expect(ids(row)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('every home row is edge-cached but never browser-cached', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ results: [], total_pages: 1 }) })));
    const { GET } = await import('../app/api/rows/[kind]/route');
    for (const kind of ['top10', 'recent', 'series']) {
      const res = await GET(new Request(`https://chitram.test/api/rows/${kind}?langs=te`), { params: { kind } });
      const cc = res.headers.get('cache-control');
      if (cc === 'no-store') continue;
      expect(cc, kind).toMatch(/^public, max-age=0, s-maxage=\d+, stale-while-revalidate=\d+$/);
    }
  });
  it('keeps the last good hero when TMDB fails', async () => {
    vi.resetModules();
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-25T06:00:00Z'));
    vi.doMock('../lib/rowsSignal', () => ({ getRowsSignal: async () => null, rankBySignal: p => p }));
    vi.stubGlobal('fetch', vi.fn(async url => page(new URL(url).searchParams.get('page') === '1' ? [raw(5, 'te', '2026-11-20')] : [])));
    const { GET } = await import('../app/api/rows/[kind]/route');
    const call = () => GET(new Request('https://chitram.test/api/rows/hero?langs=te'), { params: { kind: 'hero' } });
    await call();
    vi.advanceTimersByTime(11 * 60e3);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const body = await (await call()).json();
    expect(body).toMatchObject({ status: 'degraded', stale: true });
    expect(ids(body.titles)).toEqual([5]);
  });
});

describe('hero on the client', () => {
  const t = (id, backdrop = '/x') => ({ tmdbId: id, mediaType: 'movie', title: `T${id}`, backdrop });
  it('the contract names the hero row, six slides and the refresh floor', () => {
    expect(contract.hero).toEqual({ kind: 'hero', count: 6, minRefreshSec: 60 });
    expect(HERO_COUNT).toBe(6);
    expect(HERO_MIN_REFRESH_MS).toBe(60e3);
  });
  it('heroPool: trending only (no Continue watching), the old rows only as a fallback', () => {
    // User 2026-12-25: "must be always point in time trending content".
    expect(ids(heroPool({ cont: [t(1), t(2)], hero: [t(3), t(2), t(4)], fallback: [t(5)] }))).toEqual([3, 2, 4, 5]);
    expect(ids(heroPool({ cont: [], hero: [], fallback: [t(5), t(6)] }))).toEqual([5, 6]);
    expect(heroPool({ cont: [], hero: Array.from({ length: 9 }, (_, i) => t(i + 1)), fallback: [] })).toHaveLength(6);
  });
  it('stableHero keeps the slide being viewed in its place', () => {
    const shown = [t(1), t(2), t(3)];
    expect(stableHero(shown, [t(4), t(5), t(6)], 1)).toEqual({ pool: [t(4), t(2), t(5), t(6)].slice(0, 6), at: 1 });
    expect(stableHero(shown, [t(3), t(2), t(9)], 1)).toEqual({ pool: [t(3), t(2), t(9)], at: 1 });
    expect(stableHero(shown, [t(2), t(8)], 2).pool[2]).toEqual(t(3));
    expect(stableHero([], [t(4)], 0)).toEqual({ pool: [t(4)], at: 0 });
    // An empty refresh never empties the hero.
    expect(stableHero(shown, [], 0)).toEqual({ pool: shown, at: 0 });
  });
  it('stableHero drops a pinned slide the viewer has finished, like the APK', () => {
    const shown = [t(1), t(2), t(3)];
    expect(stableHero(shown, [t(4), t(5)], 1, x => x.tmdbId !== 2)).toEqual({ pool: [t(4), t(5)], at: 0 });
    expect(stableHero(shown, [t(4), t(5)], 1, () => true).pool[1]).toEqual(t(2));
  });
  // This user's TV once ran 17 days behind. The row's life comes from the
  // server alone (expiresAt - servedAt, less the HTTP Age), counted from
  // arrival, so no clock error and no edge copy moves the refresh. Same table
  // as android HeroTrendingTest.
  for (const c of clockCases.cases) {
    it(`device clock ${c.name}: the hero is fresh and refreshes when the server says`, () => {
      const now = clockCases.deviceNow;
      const sent = now - c.skewMin * 60e3 - c.ageSec * 1e3;
      vi.spyOn(Date, 'now').mockReturnValue(now);
      const q = `clock${c.skewMin}|${c.ageSec}`;
      cacheHomeRow(q, 'hero', [t(1)], { fetchedAt: sent - 5e3, expiresAt: sent + 595e3, servedAt: sent },
        { ageMs: c.ageSec * 1e3, mono: 1_000 });
      const home = readHome(q);
      expect(home.fresh.hero).toBe(true);
      expect(home.rowMeta.hero).toEqual({ fetchedAt: now - c.fetchedAgoMs, expiresAt: now + c.leftMs });
      expect(heroRefreshDelay(home.rowMeta.hero, now, homeRowDue(q, 'hero'), 1_000)).toBe(Math.max(c.leftMs, 60e3));
      // The clock is corrected while the page is open: the monotonic due time holds.
      expect(heroRefreshDelay(home.rowMeta.hero, now + 17 * 864e5, homeRowDue(q, 'hero'), 31_000))
        .toBe(Math.max(c.leftMs - 30e3, 60e3));
    });
  }
  it('fetchRow reports the HTTP Age of an edge copy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ titles: [] }),
      { status: 200, headers: { age: '480', 'content-type': 'application/json' } })));
    const { fetchRow } = await import('../lib/api');
    expect((await fetchRow('hero', { force: true })).age).toBe(480);
  });
  it('heroRefreshDelay: at expiry, never sooner than the floor, floor when unknown', () => {
    const now = 1_000_000;
    expect(heroRefreshDelay({ expiresAt: now + 300e3 }, now)).toBe(300e3);
    expect(heroRefreshDelay({ expiresAt: now - 5 }, now)).toBe(60e3);
    expect(heroRefreshDelay(null, now)).toBe(60e3);
  });
  it('the early script asks for the hero first', () => {
    expect(EARLY_ROW_KINDS[0]).toBe('hero');
  });
});
