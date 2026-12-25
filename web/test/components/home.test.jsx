import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, prefetch() {} }), usePathname: () => '/' }));
vi.mock('../../lib/prefetch', () => ({ warmContinueWatching() {}, intentProps: () => ({}) }));

import Home from '../../app/page';

const t = (id) => ({ tmdbId: id, mediaType: 'movie', title: `T${id}`, poster: null,
                     backdrop: `/b${id}.jpg`, year: 2025, originalLang: 'te' });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['te', 'hi'] }));
  // Each row answers with 30 titles that overlap the previous row's by 20,
  // so a page without cross-row dedupe would repeat most of them.
  let n = 0;
  globalThis.fetch = vi.fn(async () => {
    const base = 10 * n++;
    return { ok: true, status: 200,
             json: async () => ({ titles: Array.from({ length: 30 }, (_, i) => t(base + i + 1)) }) };
  });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
});
afterEach(() => { cleanup(); delete globalThis.fetch; });

describe('Home', () => {
  it('renders each section once and each title once across rows', async () => {
    let view;
    await act(async () => { view = render(<Home />); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const labels = [...view.container.querySelectorAll('.row-label')].map(e => e.textContent);
    expect(labels.length, labels.join(' / ')).toBeGreaterThan(4);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain('Top 10 in your languages');
    // No watch history: the empty Continue watching row leaves no section and
    // no gap, so Top 10 is the first row. It holds exactly 10 titles, and every
    // title on the page shows once. No per-language rows.
    expect(labels).not.toContain('Continue watching');
    expect(labels[0]).toBe('Top 10 in your languages');
    expect(view.container.querySelector('section.home-row')?.querySelector('.row-label')?.textContent)
      .toBe('Top 10 in your languages');
    expect(labels.filter(l => /^Popular /.test(l))).toEqual([]);
    const sections = [...view.container.querySelectorAll('section')].filter(s => s.querySelector('a.card'));
    const hrefsOf = s => [...s.querySelectorAll('a.card')].map(a => a.getAttribute('href'));
    expect(sections[0].querySelector('.row-label').textContent).toBe('Top 10 in your languages');
    expect(sections[0].querySelector('.see-all')).toBeNull();
    const top10 = hrefsOf(sections[0]);
    expect(top10).toHaveLength(10);
    const all = sections.flatMap(hrefsOf);
    expect(new Set(all).size).toBe(all.length);
  });

  // User, 2026-12-25: Continue watching is the first row, Top 10 right after.
  it('with watch history, Continue watching is the first row and Top 10 the second', async () => {
    localStorage.setItem('chitram:progress:v1', JSON.stringify({
      'movie:900001:0:0': { mediaType: 'movie', tmdbId: 900001, season: 0, episode: 0, positionSec: 600,
        durationSec: 7200, pct: 8, finished: false, title: 'Watched', poster: null, updatedAt: Date.now() },
    }));
    let view;
    await act(async () => { view = render(<Home />); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const labels = [...view.container.querySelectorAll('.row-label')].map(e => e.textContent);
    expect(labels.slice(0, 2)).toEqual(['Continue watching', 'Top 10 in your languages']);
    const sections = [...view.container.querySelectorAll('section')].filter(s => s.querySelector('a.card'));
    expect(sections[0].querySelectorAll('a.card')).toHaveLength(1);
    expect(sections[1].querySelectorAll('a.card')).toHaveLength(10);
  });
});
