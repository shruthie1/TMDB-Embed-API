import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';

// Owner 2026-11-24: "focus on play and resume buttons on loading". Play/Resume
// takes focus as soon as it is usable, when Play turns into Resume, and when
// the player closes. Never on a touch phone (coarse pointer).
// User 2026-12-25: while the page loads, the whole action row is a skeleton
// (not a live Play): no button, not focusable, hidden from screen readers.
// A key press during loading starts nothing; the real row replaces the
// skeleton once the full record is in, or once it fails (fast record kept).

const progress = vi.hoisted(() => ({ value: null, nextUp: null }));
const params = vi.hoisted(() => ({ value: { type: 'movie', id: '42' } }));
const gates = vi.hoisted(() => ({ list: [] }));
vi.mock('../../lib/progress', async (orig) => ({
  ...(await orig()),
  getProgress: () => progress.value,
  getNextUp: (_id, seasons) => (seasons ? progress.nextUp : progress.value),
}));
const TITLE = { tmdbId: 42, mediaType: 'movie', title: 'Kubera', year: 2025, poster: '/p.jpg', backdrop: '/b.jpg' };
const SHOW = { tmdbId: 42, mediaType: 'tv', title: 'Show', year: 2024, poster: '/p.jpg', seasonList: [{ number: 1, name: 'Season 1', episodeCount: 8 }] };
// Each title request waits for the test to release it.
const gated = (body) => new Promise((resolve) => gates.list.push(() => resolve({ ok: true, body })));
vi.mock('../../lib/api', async (orig) => ({
  ...(await orig()),
  fetchTitle: vi.fn(() => gated(params.value.type === 'tv' ? SHOW : TITLE)),
  fetchTitleFull: vi.fn(() => gated(params.value.type === 'tv' ? SHOW : TITLE)),
  fetchSimilar: vi.fn(async () => ({ ok: true, body: { titles: [] } })),
}));
vi.mock('next/navigation', () => ({
  useParams: () => params.value, useRouter: () => ({ back() {}, push() {}, prefetch() {} }),
  usePathname: () => '/',
}));
vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
// The real player is 55 kB of hls.js wiring; a stub dialog with a close button stands in.
vi.mock('next/dynamic', () => ({
  default: () => function PlayerStub({ onClose }) {
    return <div role="dialog" aria-modal="true" className="player"><button type="button" className="pclose" onClick={onClose}>Close</button></div>;
  },
}));
vi.mock('../../components/EpisodeList', () => ({
  default: () => <div className="episodes" />, EpisodeListSkeleton: () => <div className="episodes skel" />,
}));
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
window.scrollTo = () => {};

const { default: TitlePage } = await import('../../app/title/[type]/[id]/page');
const { default: TitleSkeleton } = await import('../../components/TitleSkeleton');

const coarse = (on) => {
  window.matchMedia = (q) => ({ matches: on && q.includes('coarse'), media: q, addEventListener() {}, removeEventListener() {} });
};

beforeEach(() => {
  progress.value = null; progress.nextUp = null;
  params.value = { type: 'movie', id: '42' };
  gates.list = [];
  coarse(false);
  globalThis.fetch = vi.fn(() => new Promise(() => {}));
});
afterEach(() => { cleanup(); document.querySelectorAll('body > .card').forEach((n) => n.remove()); document.body.focus?.(); });

const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const release = async () => { await act(async () => { gates.list.splice(0).forEach((go) => go()); }); await settle(); };
const play = (c) => c.querySelector('.hero-actions .btn.primary');
const active = () => document.activeElement;

describe('Play holds focus on the title page', () => {
  const skeletonRow = (c) => {
    const row = c.querySelector('.hero-actions');
    expect(row).not.toBeNull();
    expect(row.getAttribute('aria-hidden')).toBe('true');
    expect(row.querySelectorAll('button, a, [tabindex]').length).toBe(0);
    // Play, My List and the round refresh, as shapes in the real buttons' places.
    expect(row.querySelector('.btn-play.skel')).not.toBeNull();
    expect(row.querySelectorAll('.skel-btn').length).toBe(3);
    return row;
  };

  it('skeleton: the action row is skeleton shapes, nothing focusable, aria-busy page', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    expect(container.querySelector('.title-skeleton')?.getAttribute('aria-busy')).toBe('true');
    skeletonRow(container);
    expect(active()).toBe(document.body);
  });

  it('the route loading boundary draws the same skeleton row', async () => {
    const { container } = render(<TitleSkeleton />);
    skeletonRow(container);
    expect(active()).toBe(document.body);
  });

  it('fast record in, full record still loading: the row stays a skeleton', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    await act(async () => { gates.list[0](); });
    await settle();
    expect(container.querySelector('.title-skeleton')).toBeNull();
    expect(container.querySelector('.detail-title').textContent).toContain('Kubera');
    expect(container.querySelector('article.detail').getAttribute('aria-busy')).toBe('true');
    skeletonRow(container);
    await act(async () => { gates.list[1](); });
    await settle();
    expect(container.querySelector('article.detail').getAttribute('aria-busy')).toBeNull();
    expect(active()).toBe(play(container));
  });

  it('a D-pad key during loading starts nothing; a viewer who moved to content stays there', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    // A key moved focus to real content below (Dpad.jsx picks a card).
    const stray = document.createElement('button');
    stray.className = 'card';
    document.body.appendChild(stray);
    stray.focus();
    fireEvent.keyDown(stray, { key: 'Enter' });
    fireEvent.keyDown(stray, { key: 'ArrowDown' });
    await release();
    expect(container.querySelector('.player')).toBeNull();
    expect(active()).toBe(stray);
  });

  const scrolledDown = async (tv, scrollY = 400, top = -229) => {
    window.scrollY = scrollY;
    const seen = [];
    const proto = window.HTMLElement.prototype;
    const rect = proto.getBoundingClientRect;
    const into = proto.scrollIntoView;
    proto.scrollIntoView = function (o) { seen.push([this.className, o]); };
    // Play sits above the viewport (review: top -229px after 8 Downs).
    proto.getBoundingClientRect = function () {
      return this.hasAttribute?.('data-play-focus') ? { top, bottom: top + 46, left: 0, right: 100, width: 100, height: 46 } : rect.call(this);
    };
    if (tv) localStorage.setItem('chitram.tv', JSON.stringify({ v: '1', until: Date.now() + 60000 }));
    try {
      const { container } = render(<TitlePage />);
      await settle();
      await release();
      return { container, seen };
    } finally { proto.getBoundingClientRect = rect; proto.scrollIntoView = into; window.scrollY = 0; localStorage.removeItem('chitram.tv'); }
  };

  it('TV, focus free while the page is scrolled down: Play takes focus and is brought into view', async () => {
    const { container, seen } = await scrolledDown(true);
    expect(active()).toBe(play(container));
    expect(seen.some(([c, o]) => c.includes('btn-play') && o?.block === 'nearest')).toBe(true);
  });

  it('desktop, scrolled away while loading: no focus off screen, so Space never starts the film', async () => {
    const { container, seen } = await scrolledDown(false);
    expect(play(container)).not.toBeNull();
    expect(active()).toBe(document.body);
    expect(seen.length).toBe(0);
  });

  it('desktop, scrolled while loading, Play still on screen: no focus either', async () => {
    const { container } = await scrolledDown(false, 726, 101);
    expect(play(container)).not.toBeNull();
    expect(active()).toBe(document.body);
  });

  it('desktop, not scrolled, Play off screen while the page settles: Play takes focus, no scroll', async () => {
    const { container, seen } = await scrolledDown(false, 0);
    expect(active()).toBe(play(container));
    expect(seen.length).toBe(0);
  });

  it('full record fails, fast record in: the real row replaces the skeleton', async () => {
    const api = await import('../../lib/api');
    api.fetchTitleFull.mockImplementationOnce(async () => ({ ok: false, status: 502 }));
    const { container } = render(<TitlePage />);
    await settle();
    await act(async () => { gates.list.splice(0).forEach((go) => go()); });
    await settle();
    expect(container.querySelector('.hero-actions').getAttribute('aria-hidden')).toBeNull();
    expect(play(container)?.tagName).toBe('BUTTON');
    expect(active()).toBe(play(container));
  });

  it('keeps focus on Play when the record lands (no jump to Back or body)', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    await release();
    expect(container.querySelector('.title-skeleton')).toBeNull();
    const btn = play(container);
    expect(btn.textContent.trim()).toBe('Play');
    expect(active()).toBe(btn);
  });

  it('keeps focus when Play turns into Resume (series next-up from the full record)', async () => {
    params.value = { type: 'tv', id: '42' };
    progress.nextUp = { season: 1, episode: 3, resume: true, positionSec: 300 };
    const { container } = render(<TitlePage />);
    await settle();
    await release();
    const btn = play(container);
    expect(btn.textContent).toContain('Resume');
    expect(active()).toBe(btn);
  });

  it('a movie with progress lands on Resume, focused', async () => {
    progress.value = { positionSec: 600, durationSec: 7200, resume: true };
    const { container } = render(<TitlePage />);
    await settle();
    await release();
    const btn = play(container);
    expect(btn.textContent.trim()).toBe('Resume');
    expect(active()).toBe(btn);
  });

  it('a viewer who moved to Back during loading stays there', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    const back = container.querySelector('.detail-back');
    back.focus();
    await release();
    expect(active()).toBe(back);
  });

  it('closing the player puts focus back on Play/Resume', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    await release();
    fireEvent.click(play(container));
    await settle();
    const close = container.querySelector('.player .pclose');
    expect(close).not.toBeNull();
    close.focus();
    fireEvent.click(close);
    await settle();
    expect(container.querySelector('.player')).toBeNull();
    expect(active()).toBe(play(container));
  });

  it('touch phone (coarse pointer): no programmatic focus', async () => {
    coarse(true);
    const { container } = render(<TitlePage />);
    await settle();
    expect(active()).not.toBe(play(container));
    await release();
    expect(active()).not.toBe(play(container));
  });
});
