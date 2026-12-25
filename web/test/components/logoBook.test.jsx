import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';

// User 2026-12-25: "title icons are not getting cached every time I open it
// is reloading which is initially showing some English text and then moving to
// title icon when it fetches". Rows and the fast record carry no logo, so each
// open drew the text until /full answered. The device now notes each title's
// logo (lib/logoBook.js) and a title opened before draws it in the first paint.

const params = vi.hoisted(() => ({ value: { type: 'movie', id: '42' } }));
const gates = vi.hoisted(() => ({ list: [], full: null }));
vi.mock('../../lib/progress', async (orig) => ({ ...(await orig()), getProgress: () => null, getNextUp: () => null }));
const FAST = { tmdbId: 42, mediaType: 'movie', title: 'Kubera', year: 2025, poster: '/p.jpg', backdrop: '/b.jpg' };
const gated = (body) => new Promise((resolve) => gates.list.push(() => resolve({ ok: true, body })));
const mocks = vi.hoisted(() => ({ full: null, fast: null, calls: 0 }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig();
  return {
    ...real,
    fetchTitle: vi.fn((...a) => (mocks.fast ? mocks.fast(...a) : real.fetchTitle(...a))),
    fetchTitleFull: vi.fn((...a) => { mocks.calls += 1; return mocks.full ? mocks.full(...a) : real.fetchTitleFull(...a); }),
    fetchSimilar: vi.fn(async () => ({ ok: true, body: { titles: [] } })),
  };
});
vi.mock('next/navigation', () => ({
  useParams: () => params.value, useRouter: () => ({ back() {}, push() {}, prefetch() {} }), usePathname: () => '/',
}));
vi.mock('next/link', () => ({ default: ({ children, prefetch: _p, ...p }) => <a {...p}>{children}</a> }));
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
window.scrollTo = () => {};

const book = await import('../../lib/logoBook');
const api = await import('../../lib/api');
const { default: TitleLogo, useHeroLogo } = await import('../../components/TitleLogo');
const { seedTitle, clearSeeds } = await import('../../lib/titleSeed');

/** The text a sighted viewer sees in the title slot (sr-only and img alt excluded). */
function visibleText(h) {
  const clone = h.cloneNode(true);
  clone.querySelectorAll('.sr-only, img').forEach((n) => n.remove());
  return clone.textContent.trim();
}

const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

beforeEach(() => {
  window.localStorage.clear();
  book.resetLogoBook();
  clearSeeds();
  gates.list = [];
  gates.full = { ...FAST, logo: '/logo.png' };
  mocks.full = null; mocks.fast = null; mocks.calls = 0;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('logo book', () => {
  it('every /full answer notes the logo on the device, and it survives a reload', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ ...FAST, logo: '/k.png' }) }));
    await api.fetchTitleFull('movie', 42);
    expect(book.knownLogoPath('movie', 42)).toBe('/k.png');
    book.flushLogoBook();
    book.resetLogoBook();
    expect(book.knownLogoPath('movie', 42)).toBe('/k.png');
  });

  it('a title with no logo is noted as none, so it shows its text at once next time', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ ...FAST, logo: null }) }));
    await api.fetchTitleFull('movie', 42);
    expect(book.knownLogo('movie', 42)).toBeNull();
    const { container } = render(<h1><TitleLogo title="Kubera" type="movie" id={42} pending /></h1>);
    expect(visibleText(container.querySelector('h1'))).toBe('Kubera');
  });

  // TMDB down: /full answers the short record with no `logo` field. That says
  // nothing about the logo, so nothing is noted and the next open asks again.
  it('a short record (no logo field) notes nothing, from the API and from the Home hero', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ ...FAST }) }));
    await api.fetchTitleFull('movie', 42);
    expect(book.knownLogo('movie', 42)).toBeUndefined();
    function Probe() { useHeroLogo({ ...FAST }); return null; }
    render(<Probe />);
    await settle();
    expect(book.knownLogo('movie', 42)).toBeUndefined();
  });

  it('is bounded: past MAX the least recently used titles are dropped', () => {
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    for (let i = 1; i <= book.MAX + 20; i++) { now += 1; book.rememberLogo('movie', i, `/l${i}.png`); }
    now += 1; book.rememberLogo('movie', 1, '/l1.png'); // used again: kept
    book.flushLogoBook();
    const stored = JSON.parse(window.localStorage.getItem(book.KEY));
    expect(Object.keys(stored).length).toBe(book.MAX);
    expect(stored['movie/1']).toBeDefined();
    expect(stored['movie/2']).toBeUndefined();
    expect(stored[`movie/${book.MAX + 20}`]).toBeDefined();
  });

  it('keeps the decoded logo shape for the title', () => {
    book.rememberLogo('movie', 42, '/k.png');
    book.rememberLogoSize('movie', 42, '/k.png', 500, 200);
    expect(book.knownLogo('movie', 42).ratio).toBe(2.5);
  });
});

describe('TitleLogo', () => {
  it('a title seen before: the logo in the first render, no text, before any record', () => {
    book.rememberLogo('movie', 42, '/k.png');
    const { container } = render(<h1><TitleLogo title="Kubera" type="movie" id={42} pending /></h1>);
    expect(container.querySelector('img.title-logo').getAttribute('src')).toBe('https://image.tmdb.org/t/p/w500/k.png');
    expect(visibleText(container.querySelector('h1'))).toBe('');
  });

  it('never seen: the box stays quiet for HOLD_MS (name for screen readers only), then the text', () => {
    vi.useFakeTimers();
    const { container } = render(<h1><TitleLogo title="Kubera" type="movie" id={7} pending /></h1>);
    const h = container.querySelector('h1');
    expect(visibleText(h)).toBe('');
    expect(h.querySelector('.sr-only').textContent).toBe('Kubera');
    act(() => { vi.advanceTimersByTime(book.HOLD_MS); });
    expect(visibleText(container.querySelector('h1'))).toBe('Kubera');
  });

  it('a failed image falls back to the text', () => {
    book.rememberLogo('movie', 42, '/k.png');
    const { container } = render(<h1><TitleLogo title="Kubera" type="movie" id={42} pending /></h1>);
    act(() => { container.querySelector('img').dispatchEvent(new Event('error')); });
    act(() => { container.querySelector('img').dispatchEvent(new Event('error')); });
    expect(container.querySelector('img')).toBeNull();
    expect(visibleText(container.querySelector('h1'))).toBe('Kubera');
  });
});

describe('details page, second open', () => {
  it('fast record (no logo field) lands: the noted logo shows, never the text', async () => {
    mocks.fast = () => gated(FAST);
    mocks.full = () => gated(gates.full);
    globalThis.fetch = vi.fn(() => new Promise(() => {}));
    book.rememberLogo('movie', 42, '/logo.png');
    const { default: TitlePage } = await import('../../app/title/[type]/[id]/page');
    const { container } = render(<TitlePage />);
    await settle();
    await act(async () => { gates.list[0](); }); // fast record only
    await settle();
    const h = container.querySelector('.detail-title');
    expect(h.querySelector('img.title-logo')).not.toBeNull();
    expect(visibleText(h)).toBe('');
    expect(h.classList.contains('has-logo')).toBe(true);
  });

  it('route skeleton after a card press: the noted logo, not the card title text', async () => {
    const { default: TitleSkeleton } = await import('../../components/TitleSkeleton');
    book.rememberLogo('movie', 42, '/logo.png');
    seedTitle(FAST, null);
    const { container } = render(<TitleSkeleton />);
    const h = container.querySelector('.detail-title');
    expect(h.querySelector('img.title-logo')).not.toBeNull();
    expect(visibleText(h)).toBe('');
  });

  it('route skeleton, title never opened: quiet logo box, no text swapped a moment later', async () => {
    const { default: TitleSkeleton } = await import('../../components/TitleSkeleton');
    seedTitle(FAST, null);
    const { container } = render(<TitleSkeleton />);
    const h = container.querySelector('.detail-title');
    expect(h.classList.contains('logo-slot')).toBe(true);
    expect(visibleText(h)).toBe('');
    expect(h.textContent).toContain('Kubera');
  });
});

describe('Home hero', () => {
  function Hero({ t }) {
    const logo = useHeroLogo(t);
    return <h1><TitleLogo title={t.title} logo={logo} type={t.mediaType} id={t.tmdbId} pending={logo === undefined} /></h1>;
  }

  it('a title seen before: logo in the first render and no /full request', () => {
    mocks.full = async () => ({ ok: true, body: { ...FAST, logo: '/logo.png' } });
    book.rememberLogo('movie', 42, '/logo.png');
    const { container } = render(<Hero t={{ ...FAST }} />);
    expect(container.querySelector('img.title-logo')).not.toBeNull();
    expect(visibleText(container.querySelector('h1'))).toBe('');
    expect(mocks.calls).toBe(0);
  });

  it('never seen: quiet, then the logo from /full, with no text in between', async () => {
    mocks.full = async (type, id) => {
      book.rememberLogo(type, id, '/logo.png');
      return { ok: true, body: { ...FAST, logo: '/logo.png' } };
    };
    const { container } = render(<Hero t={{ ...FAST }} />);
    expect(visibleText(container.querySelector('h1'))).toBe('');
    await settle();
    expect(container.querySelector('img.title-logo')).not.toBeNull();
  });
});
