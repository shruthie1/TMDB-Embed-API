import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { initDpad } from '../../lib/dpad';

// Coordinator 2026-12-25, measured on a TV build with the title API held 4 s:
// an arrow pressed while the skeleton shows moved focus to the side menu (or
// the logo), and Play, landing later, never took it (6 of 6 runs). Rule: when
// Play first attaches it takes focus, unless the viewer pressed an arrow or
// clicked AFTER the title landed, or the side menu, a dialog or a text field
// holds focus. Once Play held focus for this title it is never pulled back.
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

const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const release = async () => { await act(async () => { gates.list.splice(0).forEach((go) => go()); }); await settle(); };
const play = (c) => c.querySelector('.hero-actions .btn.primary');
const active = () => document.activeElement;
const press = (key) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  (document.activeElement || document.body).dispatchEvent(e);
  return e;
};

let teardown;
let nav;
beforeEach(() => {
  progress.value = null; progress.nextUp = null;
  params.value = { type: 'movie', id: '42' };
  gates.list = [];
  window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = vi.fn(() => new Promise(() => {}));
  localStorage.setItem('chitram.tv', JSON.stringify({ v: '1', until: Date.now() + 60000 }));
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1080 });
  // jsdom has no layout: every element sits on screen and is usable.
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });
  const real = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
    const s = real(el);
    return { ...s, opacity: '1', visibility: 'visible', pointerEvents: 'auto', position: s.position || 'static', getPropertyValue: s.getPropertyValue?.bind(s) };
  });
  // The side menu and the logo, as the layout renders them around the page.
  nav = document.createElement('div');
  nav.innerHTML = '<a href="/" class="brand focusable" data-focus="">Chitram</a>'
    + '<nav class="app-nav" data-nav=""><a class="app-nav-item focusable" data-focus="" href="/search">Search</a></nav>';
  document.body.appendChild(nav);
  teardown = initDpad();
});
afterEach(() => {
  teardown(); cleanup(); nav.remove(); localStorage.clear(); vi.restoreAllMocks();
  delete HTMLElement.prototype.offsetParent; document.body.focus?.();
});

describe('TV: an arrow pressed during the skeleton does not keep Play from focus', () => {
  it('arrow during the skeleton, then the title lands: Play has focus', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    press('ArrowDown');
    press('ArrowLeft');
    await release();
    expect(play(container)).not.toBeNull();
    expect(active()).toBe(play(container));
  });

  it('arrow after the fast record, before the full record: Play still gets focus', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    await act(async () => { gates.list[0](); });
    await settle();
    press('ArrowDown');
    await act(async () => { gates.list[1](); });
    await settle();
    expect(active()).toBe(play(container));
  });

  it('the page shows content but the full record hangs: arrows work', async () => {
    render(<TitlePage />);
    await settle();
    press('ArrowDown');
    expect(active()).toBe(document.body);
    await act(async () => { gates.list[0](); });
    await settle();
    press('ArrowDown');
    expect(active()).not.toBe(document.body);
  });

  it('off a TV the arrows are left alone on the skeleton', async () => {
    localStorage.clear();
    render(<TitlePage />);
    await settle();
    press('ArrowDown');
    expect(active()).not.toBe(document.body);
  });

  it('something reached before the title landed (Back) gives way to Play', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    container.querySelector('.detail-back').focus();
    await release();
    expect(active()).toBe(play(container));
  });

  it('the side menu, opened before the title landed, keeps focus', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    const item = nav.querySelector('.app-nav-item');
    item.focus();
    await release();
    expect(active()).toBe(item);
    expect(play(container)).not.toBeNull();
  });

  it('a text field keeps focus', async () => {
    const field = document.createElement('input');
    nav.appendChild(field);
    render(<TitlePage />);
    await settle();
    field.focus();
    await release();
    expect(active()).toBe(field);
  });

  it('once Play held focus for this title, a viewer who moved on is not pulled back', async () => {
    const { container } = render(<TitlePage />);
    await settle();
    await release();
    expect(active()).toBe(play(container));
    // The viewer moves to My List (jsdom has no geometry for the arrow itself).
    const myList = [...container.querySelectorAll('.hero-actions button')].find((b) => b.textContent.includes('My List'));
    myList.focus();
    // A later claim for the same title (a re-render, the player closing) only takes free focus.
    const { claimPlay } = await import('../../lib/playFocus');
    expect(claimPlay(play(container))).toBe(false);
    expect(active()).toBe(myList);
  });
});
