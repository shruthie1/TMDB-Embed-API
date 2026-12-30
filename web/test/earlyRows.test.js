// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EARLY_TITLE_SCRIPT, EARLY_ROWS_SCRIPT, EARLY_ROW_KINDS, earlyRowUrl, takeEarly } from '../lib/earlyRows';
import { fetchRow, fetchTitleFull, heroBackdrop } from '../lib/api';
import { prefsQuery, getPrefs } from '../lib/prefs';

const run = () => { new Function(EARLY_ROWS_SCRIPT)(); };   // eslint-disable-line no-new-func

beforeEach(() => { localStorage.clear(); delete window.__chitramEarly; });

describe('early home rows', () => {
  it('requests the same urls fetchRow builds, with no stored choice', async () => {
    const seen = [];
    globalThis.fetch = vi.fn(async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => ({ titles: [{ id: u }] }) }; });
    run();
    expect(seen).toEqual(EARLY_ROW_KINDS.map(k => `/api/rows/${k}`));
    // fetchRow takes the early answer: no second request.
    const res = await fetchRow('top10', { query: prefsQuery(getPrefs()) });
    expect(res).toEqual({ ok: true, status: 200, body: { titles: [{ id: '/api/rows/top10' }] }, age: 0 });
    expect(seen).toHaveLength(4);
    // Taken once: a retry fetches again.
    await fetchRow('top10', { query: '' });
    expect(seen).toHaveLength(5);
  });

  it('skips rows the home page holds fresh for the same languages, fetches the rest', async () => {
    const now = Date.now();
    const meta = (age, ttl) => ({ fetchedAt: now - age, expiresAt: now - age + ttl });
    const save = (query, rowMeta) => localStorage.setItem('chitram:home:v2', JSON.stringify({
      version: 2, query, rowMeta, data: Object.fromEntries(Object.keys(rowMeta).map(k => [k, [{ tmdbId: 1, mediaType: 'movie', title: 'A', backdrop: '/b.jpg' }]])),
    }));
    const seen = [];
    globalThis.fetch = vi.fn(async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => ({ titles: [] }) }; });
    // top10 fresh, recent expired, series absent.
    save('', { top10: meta(60e3, 3600e3), recent: meta(7200e3, 3600e3) });
    run();
    expect(seen).toEqual(['/api/rows/hero', '/api/rows/recent', '/api/rows/series']);
    // Same rule as readHome: fresh means now < expiresAt, capped at HOME_TTL_MS.
    const { readHome } = await import('../lib/homeCache');
    expect(readHome('').fresh).toEqual({ top10: true, recent: false });
    // Other languages stored: nothing counts as fresh.
    seen.length = 0; delete window.__chitramEarly;
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['te'] }));
    run();
    expect(seen).toEqual(EARLY_ROW_KINDS.map(k => `/api/rows/${k}?langs=te`));
    // Stored with those languages: all skipped.
    seen.length = 0; delete window.__chitramEarly;
    save('langs=te', { hero: meta(0, 60e3), top10: meta(0, 60e3), recent: meta(0, 60e3), series: meta(0, 60e3) });
    run();
    expect(seen).toEqual([]);
  });

  it('a fresh stored hero starts its backdrop, with no request', async () => {
    const made = [];
    const Orig = globalThis.Image;
    globalThis.Image = class { constructor() { made.push(this); } };
    window.matchMedia = () => ({ matches: true });
    const now = Date.now();
    localStorage.setItem('chitram:home:v2', JSON.stringify({ version: 2, query: '',
      rowMeta: { hero: { fetchedAt: now, expiresAt: now + 60e3 }, top10: { fetchedAt: now, expiresAt: now + 60e3 } },
      data: { hero: [{ backdrop: '/h1.jpg' }], top10: [{ backdrop: '/b2.jpg' }] } }));
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    run();
    globalThis.Image = Orig;
    expect(globalThis.fetch.mock.calls.map(c => c[0])).not.toContain('/api/rows/hero');
    expect(made.map(i => i.src)).toEqual([heroBackdrop('/h1.jpg', true)]);
  });

  it('a fresh stored Top 10 starts the backdrop when the hero row fails', async () => {
    const made = [];
    const Orig = globalThis.Image;
    globalThis.Image = class { constructor() { made.push(this); } };
    window.matchMedia = () => ({ matches: true });
    const now = Date.now();
    localStorage.setItem('chitram:home:v2', JSON.stringify({ version: 2, query: '',
      rowMeta: { top10: { fetchedAt: now, expiresAt: now + 60e3 } }, data: { top10: [{ backdrop: '/b2.jpg' }] } }));
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'unknown row' }) }));
    run();
    await fetchRow('hero', {});
    globalThis.Image = Orig;
    expect(globalThis.fetch.mock.calls.map(c => c[0])).not.toContain('/api/rows/top10');
    expect(made.map(i => i.src)).toEqual([heroBackdrop('/b2.jpg', true)]);
  });

  it('matches a stored language choice, cleaned the same way', async () => {
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['TE', 'xx', 'hi', 'te'] }));
    const seen = [];
    globalThis.fetch = vi.fn(async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => ({}) }; });
    run();
    const q = prefsQuery(getPrefs());
    expect(q).toBe('langs=te%2Chi');
    expect(seen[0]).toBe(`/api/rows/hero?${q}`);
    expect(seen[1]).toBe(earlyRowUrl('top10', ['te', 'hi']));
    expect(takeEarly(`/api/rows/recent?${q}`)).not.toBeNull();
    expect(takeEarly(`/api/rows/recent?${q}`)).toBeNull();
  });

  it('reads a list saved in tap order in the fixed order, as getPrefs does', async () => {
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['hi', 'en', 'te'], v: 2 }));
    const seen = [];
    globalThis.fetch = vi.fn(async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => ({}) }; });
    run();
    const q = prefsQuery(getPrefs());
    expect(q).toBe('langs=te%2Chi%2Cen');
    expect(seen[0]).toBe(`/api/rows/hero?${q}`);
    expect(earlyRowUrl('hero', ['hi', 'en', 'te'])).toBe(`/api/rows/hero?${q}`);
  });

  it('starts the first hero backdrop at high priority, with the hero url', async () => {
    const made = [];
    const Orig = globalThis.Image;
    globalThis.Image = class { constructor() { made.push(this); } };
    window.matchMedia = () => ({ matches: true });
    globalThis.fetch = vi.fn(async (u) => ({ ok: true, status: 200,
      json: async () => (u.includes('hero') ? { titles: [{ backdrop: null }, { backdrop: '/b1.jpg' }] }
        : u.includes('top10') ? { titles: [{ backdrop: '/t1.jpg' }] } : {}) }));
    run();
    await fetchRow('hero', {});
    await fetchRow('top10', {});
    globalThis.Image = Orig;
    expect(made).toHaveLength(1);
    expect(made[0].fetchPriority).toBe('high');
    expect(made[0].src).toBe(heroBackdrop('/b1.jpg', true));
  });

  it('a failed early request falls back to a normal fetch', async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => { if (n++ === 0) throw new Error('offline'); return { ok: true, status: 200, json: async () => ({ titles: [] }) }; });
    run();
    const res = await fetchRow('top10', {});
    expect(res.ok).toBe(true);
  });

  it('title page: requests the full record fetchTitleFull uses and starts its backdrop', async () => {
    const seen = [];
    const made = [];
    const Orig = globalThis.Image;
    globalThis.Image = class { constructor() { made.push(this); } };
    window.matchMedia = () => ({ matches: false });
    globalThis.fetch = vi.fn(async (u) => { seen.push(u); return { ok: true, status: 200, json: async () => ({ title: 'X', backdrop: '/bx.jpg' }) }; });
    window.history.replaceState(null, '', '/title/movie/1057265');
    new Function(EARLY_TITLE_SCRIPT)();   // eslint-disable-line no-new-func
    const res = await fetchTitleFull('movie', '1057265');
    globalThis.Image = Orig;
    expect(seen).toEqual(['/api/title/movie/1057265/full']);
    expect(res).toEqual({ ok: true, status: 200, body: { title: 'X', backdrop: '/bx.jpg' } });
    expect(made[0].src).toBe(heroBackdrop('/bx.jpg', false));
    expect(made[0].fetchPriority).toBe('high');
    // Not a title path: nothing requested.
    window.history.replaceState(null, '', '/title/movie/abc');
    new Function(EARLY_TITLE_SCRIPT)();   // eslint-disable-line no-new-func
    expect(seen).toHaveLength(1);
  });
});
