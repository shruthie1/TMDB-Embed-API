import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { recentlyAdded, trendingIndiaPool, languageRow, ottSeries } from '../lib/catalog';
import { buildHomeRow } from '../lib/catalogRows';
import { homeRows, dedupeRows } from '../lib/homeRows';
import { _resetRowsSignal } from '../lib/rowsSignal';

// Home revamp (2026-12-19). Rows follow India OTT arrivals and the viewer's
// languages in their order. Fixture: the TMDB state measured that day.
// Ramayana: Rise of a Legend (656908, hi) reached JioHotstar on 2026-12-17,
// 101 votes, popularity 105. Chor Nikal Ke Bhaga 2 (1417487, hi) reached
// Netflix the same day with 9 votes, popularity 42 (FlixPatrol Netflix India #2).

const NOW = new Date('2026-12-19T06:00:00Z');
const iso = (days) => new Date(NOW.getTime() + 330 * 60e3 - days * 864e5).toISOString().slice(0, 10);
const mv = (id, lang, { date = iso(5), pop = 5, votes = 10, ...extra } = {}) => ({ id, title: `M${id}`,
  original_language: lang, release_date: date, poster_path: `/${id}.jpg`, backdrop_path: `/b${id}.jpg`,
  vote_average: 7, popularity: pop, vote_count: votes, ...extra });
const tv = (id, lang, pop) => ({ id, name: `S${id}`, original_language: lang, first_air_date: iso(200),
  poster_path: `/${id}.jpg`, backdrop_path: `/b${id}.jpg`, popularity: pop, vote_count: 10 });

const RAMAYANA = mv(656908, 'hi', { date: iso(2), pop: 105, votes: 101 });
const CNKB2 = mv(1417487, 'hi', { date: iso(2), pop: 42, votes: 9 });
// 34 Telugu IN digital arrivals: enough to fill a 30-title row alone.
const TE_FRESH = Array.from({ length: 34 }, (_, i) => mv(1000 + i, 'te', { pop: 18 - i * 0.4, votes: 3 }));
const TA_FRESH = [mv(1384528, 'ta', { date: iso(1), pop: 32.8, votes: 13 }), mv(2001, 'ta', { pop: 13 })];
const ML_FRESH = [mv(3001, 'ml', { pop: 16, votes: 9 })];
// Kannada page measured that day: one notable title, the rest popularity < 1.
const KN_FRESH = [mv(4001, 'kn', { pop: 3.2, votes: 6 }), mv(4002, 'kn', { pop: 0.6, votes: 0 }),
  mv(4003, 'kn', { pop: 0.5, votes: 0 })];
const FRESH = { te: TE_FRESH, ta: TA_FRESH, hi: [RAMAYANA, CNKB2], ml: ML_FRESH, kn: KN_FRESH };

const page = (results, p = 1) => ({ results: results.slice((p - 1) * 20, p * 20),
  total_pages: Math.max(1, Math.ceil(results.length / 20)), total_results: results.length });

/** A TMDB stand-in that answers each discover query from the fixture. */
function tmdbFixture(u) {
  const p = Number(u.searchParams.get('page') || 1);
  const langs = (u.searchParams.get('with_original_language') || '').split('|').filter(Boolean);
  const pick = (pool) => pool.filter(m => !langs.length || langs.includes(m.original_language))
    .sort((a, b) => b.popularity - a.popularity);
  if (u.pathname === '/3/discover/movie' && u.searchParams.get('with_release_type') === '4|5') {
    const gte = u.searchParams.get('release_date.gte');
    return page(pick(Object.values(FRESH).flat()).filter(m => m.release_date >= gte), p);
  }
  if (u.pathname === '/3/discover/movie') {
    // The older popularity pools (top10 400 d, language rail 2 y, genre 5 y).
    const floor = Number(u.searchParams.get('vote_count.gte') || 0);
    const older = [RAMAYANA, mv(5001, 'te', { date: iso(200), pop: 9, votes: 78 }),
      mv(5002, 'ta', { date: iso(150), pop: 8, votes: 81 }), mv(5003, 'hi', { date: iso(80), pop: 12, votes: 35 }),
      ...TE_FRESH.slice(0, 2).map(m => ({ ...m, vote_count: 3 })), CNKB2];
    return page(pick(older).filter(m => m.vote_count >= floor), p);
  }
  if (u.pathname === '/3/discover/tv') return page(pick([tv(7001, 'hi', 50), tv(7002, 'hi', 40),
    tv(7003, 'hi', 30), tv(7004, 'ta', 20), tv(7005, 'te', 10)]), p);
  if (u.pathname.startsWith('/3/tv/')) return { number_of_episodes: 8 };
  return page([]);
}

let calls;
const stub = (respond) => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    calls.push(String(url));
    const u = new URL(String(url));
    if (u.pathname === '/api/rows-signal') return { ok: false, json: async () => ({}) };
    const body = await respond(u);
    if (body === undefined) return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => body };
  }));
};
const tmdbCalls = () => calls.map(u => new URL(u)).filter(u => u.pathname.startsWith('/3/'));
const ids = (titles) => titles.map(t => t.tmdbId);

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); _resetRowsSignal(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('recent: every chosen language gets a share, in the viewer order', () => {
  it('Ramayana (hi, IN digital 2 days ago) is in the first 5 for te,ta,hi,ml,kn although Telugu alone fills 30', async () => {
    stub(tmdbFixture);
    const out = await recentlyAdded({ langs: ['te', 'ta', 'hi', 'ml', 'kn'], limit: 30 });
    expect(out).toHaveLength(30);
    expect(ids(out).indexOf(656908)).toBeGreaterThanOrEqual(0);
    expect(ids(out).indexOf(656908)).toBeLessThan(5);
    // Viewer order: Telugu leads, then Tamil, Hindi, Malayalam, Kannada.
    expect(out.slice(0, 5).map(t => t.originalLang)).toEqual(['te', 'ta', 'hi', 'ml', 'kn']);
    // Chor Nikal Ke Bhaga 2 has 9 votes; recent has no vote floor.
    expect(ids(out)).toContain(1417487);
  });

  it('Ramayana leads recent for langs=hi', async () => {
    stub(tmdbFixture);
    const out = await recentlyAdded({ langs: ['hi'], limit: 30 });
    expect(out[0].tmdbId).toBe(656908);
  });

  it('asks every chosen language at once, one first page each', async () => {
    stub(tmdbFixture);
    await recentlyAdded({ langs: ['te', 'ta', 'hi', 'ml', 'kn'], limit: 30 });
    const asked = tmdbCalls().map(u => u.searchParams.get('with_original_language'));
    expect(asked.slice(0, 5).sort()).toEqual(['hi', 'kn', 'ml', 'ta', 'te']);
  });

  it('keeps titles under the popularity floor after every notable title', async () => {
    stub(tmdbFixture);
    const out = await recentlyAdded({ langs: ['kn', 'te'], limit: 30 });
    // Kannada first by choice, but its popularity-0.6 uploads do not take turns.
    expect(out[0].tmdbId).toBe(4001);
    const junk = ids(out).indexOf(4002);
    expect(junk === -1 || junk >= out.filter(t => t.originalLang === 'te').length).toBe(true);
  });
});

describe('top10: fresh India OTT arrivals join the pool without the vote floor', () => {
  it('Chor Nikal Ke Bhaga 2 (9 votes, popularity 42, IN digital 2 days ago) is in the pool', async () => {
    stub(tmdbFixture);
    const pool = await trendingIndiaPool({ langs: ['te', 'ta', 'hi', 'ml', 'kn'] });
    expect(ids(pool)).toContain(656908);
    expect(ids(pool)).toContain(1417487);
    const fresh = tmdbCalls().find(u => u.searchParams.get('with_release_type') === '4|5');
    expect(fresh.searchParams.get('region')).toBe('IN');
    expect(fresh.searchParams.get('vote_count.gte')).toBeNull();
  });

  it('does not add fresh titles under the popularity floor', async () => {
    stub(tmdbFixture);
    const pool = await trendingIndiaPool({ langs: ['kn'] });
    expect(ids(pool)).not.toContain(4002);
  });
});

describe('language rail: fresh India OTT arrivals first', () => {
  it('hi rail leads with Ramayana and keeps Chor Nikal Ke Bhaga 2 (9 votes)', async () => {
    stub(tmdbFixture);
    const out = await languageRow('hi', { limit: 30 });
    expect(ids(out).slice(0, 2)).toEqual([656908, 1417487]);
  });
});

describe('series: the viewer language order, not popularity alone', () => {
  it('takes turns by language (te,ta,hi), so Hindi does not take the first three places', async () => {
    stub(tmdbFixture);
    const out = await ottSeries(['te', 'ta', 'hi'], { limit: 18 });
    expect(out.slice(0, 3).map(t => t.originalLang)).toEqual(['te', 'ta', 'hi']);
  });
});

describe('the whole home page, deduped as both clients do', () => {
  const page$ = async (langs) => {
    const plan = homeRows(langs).filter(r => r.kind !== 'continue' && r.kind !== 'list');
    const data = {};
    for (const r of plan) data[r.kind] = await buildHomeRow(r.kind, langs, { limit: 30 });
    return { plan, shown: dedupeRows(plan, data) };
  };
  const where = (shown, id) => Object.entries(shown)
    .filter(([, t]) => t && ids(t).includes(id)).map(([k, t]) => [k, ids(t).indexOf(id) + 1]);

  // top10 is the first catalogue row (after Continue watching) and a chart
  // (contract "ranked", "limit": 10): it shows exactly 10 titles in their real order,
  // and no row below it repeats one of them.
  it('Ramayana shows once, at its real chart place in top10, for te,ta,hi,ml,kn', async () => {
    stub(tmdbFixture);
    const { shown } = await page$(['te', 'ta', 'hi', 'ml', 'kn']);
    expect(where(shown, 656908)).toEqual([['top10', 3]]);
    expect(shown.top10).toHaveLength(10);
    const t10 = new Set(ids(shown.top10));
    expect(ids(shown.recent).filter(id => t10.has(id))).toEqual([]);
    expect(shown.recent.length).toBeGreaterThanOrEqual(20);
  });

  // The hi stub answers only 3 top10 titles: under its thin limit (4), so the
  // page hides that row and it claims nothing. Ramayana then leads recent.
  it('a hidden thin top10 claims nothing: Ramayana leads recent for langs=hi', async () => {
    stub(tmdbFixture);
    const { shown } = await page$(['hi']);
    expect(shown.top10).toHaveLength(3);
    expect(where(shown, 656908)).toEqual([['top10', 1], ['recent', 1]]);
  });
});
