import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, prefetch() {} }), usePathname: () => '/' }));
vi.mock('../../lib/prefetch', () => ({ warmContinueWatching() {}, intentProps: () => ({}) }));

import { Row } from '../../components/Row';
import { rankFor, RANK_KIND, RANK_MAX } from '../../components/Card';
import Home from '../../app/page';

/**
 * Top 10 rank badges (2026-12-20 user ask: "#" small, number big, 1 to 10).
 * Only the home row of kind `top10` gets them, positions 1 to 10. The APK
 * uses the same rule (Rank.of, android RankSpecTest).
 */
const t = (id) => ({ tmdbId: id, mediaType: 'movie', title: `T${id}`, poster: null,
                     backdrop: `/b${id}.jpg`, year: 2025, originalLang: 'te' });
const titles = Array.from({ length: 14 }, (_, i) => t(i + 1));

beforeEach(() => { globalThis.ResizeObserver = class { observe() {} disconnect() {} }; });
afterEach(() => cleanup());

describe('rankFor', () => {
  it('ranks 1 to 10 in the top10 row only', () => {
    expect(RANK_KIND).toBe('top10');
    expect(RANK_MAX).toBe(10);
    expect(rankFor('top10', 0)).toBe(1);
    expect(rankFor('top10', 9)).toBe(10);
    expect(rankFor('top10', 10)).toBeNull();
    expect(rankFor('top10', -1)).toBeNull();
    for (const kind of ['recent', 'series', 'continue', 'genre-28', 'te', null, undefined]) {
      expect(rankFor(kind, 0)).toBeNull();
    }
  });
});

describe('Row rank badges', () => {
  it('top10: a "#" and a numeral on the first 10 posters, none after', () => {
    const { container } = render(<Row kind="top10" label="Top" titles={titles} />);
    const cards = [...container.querySelectorAll('a.card')];
    expect(cards).toHaveLength(14);
    const badges = cards.map((c) => c.querySelector('.card-rank'));
    expect(badges.slice(0, 10).every(Boolean)).toBe(true);
    expect(badges.slice(10).every((b) => b === null)).toBe(true);
    badges.slice(0, 10).forEach((b, i) => {
      // The badge sits inside the poster, decorative to screen readers.
      expect(b.parentElement.classList.contains('poster')).toBe(true);
      expect(b.getAttribute('aria-hidden')).toBe('true');
      expect(b.querySelector('.card-rank-hash').textContent).toBe('#');
      expect(b.querySelector('.card-rank-num').textContent).toBe(String(i + 1));
    });
    // The link says the rank first.
    expect(cards[0].getAttribute('aria-label')).toBe('Rank 1, T1, 2025');
    expect(cards[9].getAttribute('aria-label')).toBe('Rank 10, T10, 2025');
    expect(cards[10].getAttribute('aria-label')).toBe('T11, 2025');
  });

  it('every other row kind, and a row with no kind, shows no badge', () => {
    for (const kind of ['recent', 'series', 'continue', 'genre-28', undefined]) {
      const { container, unmount } = render(<Row kind={kind} label="Other" titles={titles} />);
      expect(container.querySelectorAll('.card-rank')).toHaveLength(0);
      expect(container.querySelector('a.card').getAttribute('aria-label')).toBe('T1, 2025');
      unmount();
    }
  });
});

describe('Home: badges on the top10 row only', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['te', 'hi'] }));
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      const base = 100 * n++;
      return { ok: true, status: 200,
               json: async () => ({ titles: Array.from({ length: 30 }, (_, i) => t(base + i + 1)) }) };
    });
  });
  afterEach(() => { delete globalThis.fetch; });

  it('only the Top 10 section has badges, 1 to 10, and it is the first row with 10 cards', async () => {
    let view;
    await act(async () => { view = render(<Home />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const sections = [...view.container.querySelectorAll('section')]
      .filter((s) => s.querySelector('.row-label') && s.querySelector('a.card'));
    expect(sections.length).toBeGreaterThan(3);
    const withBadges = sections.filter((s) => s.querySelector('.card-rank'));
    expect(withBadges.map((s) => s.querySelector('.row-label').textContent))
      .toEqual(['Top 10 in your languages']);
    const nums = [...withBadges[0].querySelectorAll('.card-rank-num')].map((e) => e.textContent);
    expect(nums).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    // 2026-12-20 home slim: first row, no 11th card (the pool holds 30).
    expect(sections[0]).toBe(withBadges[0]);
    expect(withBadges[0].querySelectorAll('a.card')).toHaveLength(10);
  });
});
