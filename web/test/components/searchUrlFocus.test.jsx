import { describe, beforeEach, afterEach, it, expect, vi } from 'vitest';
import { StrictMode } from 'react';
import { render, fireEvent, screen, act, cleanup } from '@testing-library/react';

/**
 * Review fixes, 2026-12-25:
 *  1. Retry moves focus to the first thing shown, or back to Retry if it fails again.
 *  2. Back restores a card opened from Trending now (idle and no results).
 *  3. The URL is the truth for navigation from outside: /search without q is
 *     the idle page with an empty focused field, the Search tab or "/" on
 *     /search adds no history entry, Back/Forward between queries works.
 */
const mocks = vi.hoisted(() => ({ search: vi.fn(), row: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock('../../lib/api', () => ({ searchTitles: mocks.search, fetchRow: mocks.row, poster: (p) => (p ? `img${p}` : null) }));
vi.mock('../../components/Card', () => ({
  Card: ({ title }) => <a className="card" data-focus="" href={`/title/${title.mediaType}/${title.tmdbId}`}>{title.title}</a>,
  CardSkeleton: () => <span className="card-skel">Skeleton</span>,
}));
vi.mock('../../components/Icon', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));
// A Link that navigates the way Next does: a history entry unless the click was handled.
vi.mock('next/link', () => ({
  default: ({ href, children, onClick, ...rest }) => (
    <a href={href} {...rest} onClick={e => { onClick?.(e); if (!e.defaultPrevented) { e.preventDefault(); window.history.pushState(null, '', href); } }}>{children}</a>
  ),
}));

import Search from '../../app/search/page';
import { AppNav } from '../../components/Nav';
import Shortcuts from '../../components/Shortcuts';

const t = (id, title, mediaType = 'movie') => ({ tmdbId: id, mediaType, title, originalLang: 'te', year: 2024 });
const pp = (id, name) => ({ tmdbId: id, mediaType: 'person', name, profile: `/p${id}.jpg`, rank: 0 });
const answer = (titles, people) => ({ ok: true, body: { titles, ...(people ? { people } : {}) } });
const fail = { ok: false, status: 503, body: null };
const tick = async () => act(async () => { vi.advanceTimersByTime(300); await Promise.resolve(); await Promise.resolve(); });
const box = () => screen.getByRole('searchbox');
const active = () => document.activeElement;

beforeEach(() => {
  vi.useFakeTimers(); localStorage.clear();
  window.history.replaceState(null, '', '/search');
  mocks.search.mockReset(); mocks.row.mockReset(); mocks.push.mockReset(); mocks.replace.mockReset();
  mocks.row.mockResolvedValue(answer([t(10, 'DNK'), t(11, 'Coolie'), t(12, 'Kantara')]));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('1. Retry focus', () => {
  it('a retry that works lands on the first thing shown (people first)', async () => {
    mocks.search.mockResolvedValueOnce(fail).mockResolvedValueOnce(answer([t(1, 'Vikram')], [pp(20, 'Vikram Star')]));
    render(<Search />);
    fireEvent.change(box(), { target: { value: 'vikram' } }); await tick();
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus(); fireEvent.click(retry);
    await tick();
    expect(mocks.search).toHaveBeenLastCalledWith('vikram', expect.objectContaining({ force: true }));
    expect(active()).toBe(screen.getByRole('link', { name: 'Vikram Star' }));
  });

  it('a retry that works with no people lands on the first poster', async () => {
    mocks.search.mockResolvedValueOnce(fail).mockResolvedValueOnce(answer([t(1, 'Vikram'), t(2, 'Vikram 2')]));
    render(<Search />);
    fireEvent.change(box(), { target: { value: 'vikram' } }); await tick();
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus(); fireEvent.click(retry);
    await tick();
    expect(active()).toBe(screen.getByRole('link', { name: 'Vikram' }));
  });

  it('a retry that fails again lands on Try again, never the page body', async () => {
    mocks.search.mockResolvedValue(fail);
    render(<Search />);
    fireEvent.change(box(), { target: { value: 'vikram' } }); await tick();
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus(); fireEvent.click(retry);
    await tick();
    expect(active()).toBe(screen.getByRole('button', { name: 'Try again' }));
  });
});

describe('2. Back restores a Trending now card', () => {
  it('idle: query (empty), scroll and the trending card come back', async () => {
    render(<Search />); await tick();
    Object.defineProperty(window, 'scrollY', { value: 640, configurable: true });
    fireEvent.click(screen.getByRole('link', { name: 'Kantara' }));
    cleanup();
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    // Back lands on the same entry: /search, no q.
    window.history.replaceState(window.history.state, '', '/search');
    render(<Search />); await tick();
    expect(box().value).toBe('');
    expect(scroll).toHaveBeenCalledWith(0, 640);
    expect(active()).toBe(screen.getByRole('link', { name: 'Kantara' }));
    scroll.mockRestore();
  });

  it('no results: query, and the trending card under the message come back', async () => {
    mocks.search.mockResolvedValue(answer([]));
    render(<Search />); await tick();
    fireEvent.change(box(), { target: { value: 'zzqx' } }); await tick();
    fireEvent.click(screen.getByRole('link', { name: 'Coolie' }));
    cleanup();
    expect(window.location.search).toBe('?q=zzqx');
    render(<Search searchParams={{ q: 'zzqx' }} />); await tick();
    expect(box().value).toBe('zzqx');
    expect(screen.getByText('No results for “zzqx”')).toBeTruthy();
    expect(active()).toBe(screen.getByRole('link', { name: 'Coolie' }));
  });

  it('Back when Next hands a stale searchParams prop (the entry was typed into): the URL wins, the card comes back', async () => {
    mocks.search.mockResolvedValue(answer([]));
    render(<Search />); await tick();
    fireEvent.change(box(), { target: { value: 'zzqx' } }); await tick();
    fireEvent.click(screen.getByRole('link', { name: 'Coolie' }));
    cleanup();
    // Next restores the tree of /search as first loaded: searchParams has no q.
    // Dev runs effects twice (reactStrictMode), which is how it showed up in Chrome.
    render(<StrictMode><Search searchParams={{}} /></StrictMode>); await tick();
    expect(window.location.search).toBe('?q=zzqx');
    expect(box().value).toBe('zzqx');
    expect(active()).toBe(screen.getByRole('link', { name: 'Coolie' }));
  });

  it('a fresh visit to /search (a new history entry) does not restore an old card', async () => {
    render(<Search />); await tick();
    fireEvent.click(screen.getByRole('link', { name: 'Kantara' }));
    cleanup();
    window.history.pushState(null, '', '/search');
    render(<Search />); await tick();
    expect(active()).toBe(box());
  });
});

describe('3. The URL is the truth', () => {
  it('arriving at /search without q (remount) shows idle with an empty focused field', async () => {
    mocks.search.mockResolvedValue(answer([t(1, 'Vikram')]));
    window.history.replaceState(null, '', '/search?q=vikram');
    render(<Search searchParams={{ q: 'vikram' }} />); await tick();
    expect(box().value).toBe('vikram');
    cleanup();
    window.history.pushState(null, '', '/search');
    render(<Search />); await tick();
    expect(box().value).toBe('');
    expect(active()).toBe(box());
    expect(screen.getByRole('heading', { name: 'Trending now' })).toBeTruthy();
  });

  it('arriving at /search without q (same instance, new searchParams) shows idle with an empty focused field', async () => {
    mocks.search.mockResolvedValue(answer([t(1, 'Vikram')]));
    window.history.replaceState(null, '', '/search?q=vikram');
    const v = render(<Search searchParams={{ q: 'vikram' }} />); await tick();
    screen.getByRole('link', { name: 'Vikram' }).focus();
    window.history.pushState(null, '', '/search');
    v.rerender(<Search searchParams={{}} />); await tick();
    expect(box().value).toBe('');
    expect(active()).toBe(box());
  });

  it('the Search tab on /search?q=vikram adds no history entry and empties the field', async () => {
    mocks.search.mockResolvedValue(answer([t(1, 'Vikram')]));
    window.history.replaceState(null, '', '/search?q=vikram');
    render(<><AppNav /><Search searchParams={{ q: 'vikram' }} /></>); await tick();
    screen.getByRole('link', { name: 'Vikram' }).focus();
    const before = window.history.length;
    fireEvent.click(screen.getByRole('link', { name: 'Search' }));
    expect(window.history.length).toBe(before);
    expect(window.location.pathname + window.location.search).toBe('/search');
    expect(box().value).toBe('');
    expect(active()).toBe(box());
  });

  it('"/" on /search adds no history entry and focuses the empty field', async () => {
    mocks.search.mockResolvedValue(answer([t(1, 'Vikram')]));
    window.history.replaceState(null, '', '/search?q=vikram');
    render(<><Shortcuts /><Search searchParams={{ q: 'vikram' }} /></>); await tick();
    screen.getByRole('link', { name: 'Vikram' }).focus();
    fireEvent.keyDown(window, { key: '/' });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
    expect(box().value).toBe('');
    expect(active()).toBe(box());
  });

  it('"/" elsewhere still opens search', () => {
    window.history.replaceState(null, '', '/');
    render(<Shortcuts />);
    fireEvent.keyDown(window, { key: '/' });
    expect(mocks.push).toHaveBeenCalledWith('/search');
  });

  it('Back/Forward between two queries shows each query', async () => {
    mocks.search.mockImplementation(async q => answer([t(q.length, `${q} film`)]));
    window.history.replaceState(null, '', '/search?q=vikram');
    render(<Search searchParams={{ q: 'vikram' }} />); await tick();
    window.history.pushState(null, '', '/search?q=leo');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    await tick();
    expect(box().value).toBe('leo');
    expect(screen.getByRole('link', { name: 'leo film' })).toBeTruthy();
    window.history.replaceState(null, '', '/search?q=vikram');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })); });
    await tick();
    expect(box().value).toBe('vikram');
    expect(screen.getByRole('link', { name: 'vikram film' })).toBeTruthy();
  });

  it('typing is not undone by a stale searchParams prop and adds no entry', async () => {
    mocks.search.mockResolvedValue(answer([t(1, 'Vikram')]));
    window.history.replaceState(null, '', '/search?q=vikram');
    const v = render(<Search searchParams={{ q: 'vikram' }} />); await tick();
    const before = window.history.length;
    fireEvent.change(box(), { target: { value: 'vikram v' } });
    fireEvent.change(box(), { target: { value: 'vikram ve' } });
    v.rerender(<Search searchParams={{ q: 'vikram' }} />);
    v.rerender(<Search searchParams={{ q: 'vikram v' }} />);
    expect(box().value).toBe('vikram ve');
    expect(window.location.search).toBe('?q=vikram+ve');
    expect(window.history.length).toBe(before);
  });
});
