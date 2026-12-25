import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
const mocks = vi.hoisted(() => ({ row: vi.fn() }));
vi.mock('../../lib/api', async (orig) => ({ ...(await orig()), fetchRow: mocks.row, fetchSimilar: vi.fn(async () => ({ ok: false })), fetchTitleFull: vi.fn(async () => ({ ok: false })) }));
vi.mock('../../lib/prefetch', () => ({ warmContinueWatching() {} }));
vi.mock('../../lib/progress', () => ({ getContinueWatching: () => mocks.cw || [], getSeeds: () => [], getFinishedMovieKeys: () => new Set(), PROGRESS_EVENT: 'chitram:progress' }));
vi.mock('../../components/Row', () => ({ Row: () => null }));
vi.mock('../../components/TitleLogo', () => ({ default: ({ title }) => <span>{title}</span>, useHeroLogo: () => null }));
import Home from '../../app/page';
import Hero from '../../components/Hero';
import { clearHome, cacheHomeRow } from '../../lib/homeCache';
import { prefsQuery, getPrefs } from '../../lib/prefs';

const t = (id, prefix = 'T') => ({ tmdbId: id, mediaType: 'movie', title: `${prefix}${id}`, backdrop: `/b${id}.jpg`, originalLang: 'te' });
const ok = (titles, extra = {}) => ({ ok: true, body: { titles, status: 'success', ...extra } });
const flush = async () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const heading = () => document.querySelector('.home-hero-title')?.textContent;
const setVisibility = v => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });

beforeEach(() => {
  localStorage.clear(); clearHome(); mocks.row.mockReset(); setVisibility('visible');
  localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['te'], v: 9 }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Home hero source', () => {
  it('never leads with Continue watching; a trending title with progress keeps Watch now to its page', async () => {
    mocks.cw = [{ ...t(5, 'Resume'), positionMs: 1000, durationMs: 9000 }, { ...t(1, 'Trend'), positionMs: 1000, durationMs: 9000 }];
    mocks.row.mockImplementation(kind => Promise.resolve(kind === 'hero' ? ok([t(1, 'Trend'), t(2, 'Trend')]) : ok([])));
    render(<Home />); await flush();
    mocks.cw = null;
    expect(heading()).toBe('Trend1');
    expect(screen.queryByRole('tab', { name: 'Show Resume5' })).toBeNull();
    const play = document.querySelector('.home-hero .btn-play');
    expect(play.textContent).toContain('Watch now');
    expect(play.getAttribute('href')).toBe('/title/movie/1');
  });
  it('shows the trending hero row, not Top 10', async () => {
    mocks.row.mockImplementation(kind => Promise.resolve(kind === 'hero' ? ok([t(1, 'Trend')]) : kind === 'top10' ? ok([t(9, 'Top')]) : ok([])));
    render(<Home />); await flush();
    expect(heading()).toBe('Trend1');
    expect(mocks.row.mock.calls[0][0]).toBe('hero');
  });
  it('falls back to Top 10 when the hero row fails, never an empty hero', async () => {
    mocks.row.mockImplementation(kind => Promise.resolve(kind === 'hero' ? { ok: false, status: 404, body: null } : kind === 'top10' ? ok([t(9, 'Top')]) : ok([])));
    render(<Home />); await flush();
    expect(heading()).toBe('Top9');
  });
  it('an open page refreshes the hero when it expires, only while visible, and a failed refresh keeps the last list', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const query = prefsQuery(getPrefs());
    const now = Date.now();
    cacheHomeRow(query, 'hero', [t(1, 'Old')], { fetchedAt: now, expiresAt: now + 120e3 });
    let mode = 'fail';
    mocks.row.mockImplementation((kind, opts) => {
      if (kind !== 'hero') return Promise.resolve(ok([]));
      if (mode === 'fail') return Promise.resolve({ ok: false, status: 503, body: { status: 'error' } });
      return Promise.resolve(ok([t(2, 'New')], { fetchedAt: Date.now(), expiresAt: Date.now() + 600e3 }));
    });
    render(<Home />); await flush();
    expect(heading()).toBe('Old1');
    const heroCalls = () => mocks.row.mock.calls.filter(c => c[0] === 'hero').length;
    expect(heroCalls()).toBe(0); // fresh: no request on first paint
    await act(async () => { await vi.advanceTimersByTimeAsync(121e3); });
    expect(heroCalls()).toBe(1);
    expect(mocks.row.mock.calls.find(c => c[0] === 'hero')[1].force).toBe(true);
    expect(heading()).toBe('Old1'); // failure keeps the last good list
    setVisibility('hidden');
    mode = 'ok';
    await act(async () => { await vi.advanceTimersByTimeAsync(61e3); });
    expect(heroCalls()).toBe(1); // hidden tab: no request
    setVisibility('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(10); });
    await flush();
    expect(heroCalls()).toBe(2);
    // The slide on screen stays (no swap under the viewer); the new title has
    // joined the carousel and is the next slide.
    expect(heading()).toBe('Old1');
    expect(screen.getByRole('tab', { name: 'Show New2' })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(heading()).toBe('New2');
  });
});

describe('Hero refresh is invisible to the viewer', () => {
  it('keeps the slide being viewed and the focused Watch now when the list changes', () => {
    vi.useFakeTimers();
    const first = [1, 2, 3, 4].map(n => t(n));
    const { container, rerender } = render(<Hero titles={first} />);
    fireEvent.click(container.querySelectorAll('.hero-dot')[2]);
    expect(heading()).toBe('T3');
    const watch = container.querySelector('.btn-play');
    act(() => { watch.focus(); });
    rerender(<Hero titles={[5, 6, 7, 8].map(n => t(n))} />);
    expect(heading()).toBe('T3');
    expect(document.activeElement).toBe(watch);
    expect(container.querySelector('.btn-play')).toBe(watch);
    // Once the viewer moves on, the new list takes over.
    act(() => { watch.blur(); });
    act(() => { vi.advanceTimersByTime(8000); });
    expect(['T5', 'T6', 'T7', 'T8']).toContain(heading());
  });
  it('drops a slide the viewer has finished instead of pinning it', () => {
    const { container, rerender } = render(<Hero titles={[1, 2, 3].map(n => t(n))} />);
    fireEvent.click(container.querySelectorAll('.hero-dot')[1]);
    expect(heading()).toBe('T2');
    rerender(<Hero titles={[5, 6].map(n => t(n))} keep={x => x.tmdbId !== 2} />);
    expect(heading()).toBe('T5');
  });
});
