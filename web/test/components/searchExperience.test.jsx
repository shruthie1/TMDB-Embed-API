import { describe, beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, act, cleanup } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Search (2026-12-25 spec, "keep it simple"): idle is the field, one line of
 * recent chips and Trending now; results are one line of people and one
 * poster grid in the API's order; no results shows the message and Trending
 * now. The query lives in the URL. D-pad paths use the real lib/dpad.js.
 * APK twin: android SearchModelTest.kt, TvSearchJourneyTest.kt.
 */
const mocks = vi.hoisted(() => ({ search: vi.fn(), row: vi.fn() }));
vi.mock('../../lib/api', () => ({ searchTitles: mocks.search, fetchRow: mocks.row, poster: (p) => (p ? `img${p}` : null) }));
vi.mock('../../components/Card', () => ({
  Card: ({ title }) => <a className="card" data-focus="" href={`/title/${title.mediaType}/${title.tmdbId}`}>{title.title}</a>,
  CardSkeleton: () => <span className="card-skel">Skeleton</span>,
}));
vi.mock('../../components/Icon', () => ({ default: () => null }));

import Search from '../../app/search/page';
import { initDpad } from '../../lib/dpad';
import { searchPhase, searchBack, mergeRanked, peopleLine, recentChips, COPY, MAX_RECENT, MAX_PEOPLE, MAX_TRENDING } from '../../components/search/searchModel';

const t = (id, title, mediaType = 'movie', extra = {}) => ({ tmdbId: id, mediaType, title, originalLang: 'te', year: 2024, ...extra });
const answer = (titles, people) => ({ ok: true, body: { titles, ...(people ? { people } : {}) } });
const pp = (id, name, rank, extra = {}) => ({ tmdbId: id, mediaType: 'person', name, profile: `/p${id}.jpg`, knownFor: 'Acting', knownForTitles: [], rank, ...extra });
const tick = async () => act(async () => { vi.advanceTimersByTime(300); await Promise.resolve(); await Promise.resolve(); });
const box = () => screen.getByRole('searchbox');
const RECENT_KEY = 'chitram:recent:v1';
// The page keeps the last query for Back from a title (module state), so each
// test starts from an empty field.
const mount = (props) => { const v = render(<Search {...props} />); fireEvent.change(box(), { target: { value: '' } }); return v; };

describe('searchModel', () => {
  it('people line: ranked first by rank, then unranked in server order, at most three', () => {
    const line = peopleLine([pp(1, 'Late', null), pp(2, 'Second', 3), pp(3, 'First', 0), pp(4, 'Third', 7), pp(5, 'Fourth', 9)]);
    expect(line.map(p => p.title)).toEqual(['First', 'Second', 'Third']);
    expect(peopleLine(undefined)).toEqual([]);
    expect(MAX_PEOPLE).toBe(3);
  });

  it('recent chips: newest first, at most six', () => {
    expect(recentChips(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(recentChips(null)).toEqual([]);
    expect([MAX_RECENT, MAX_TRENDING]).toEqual([6, 12]);
  });

  it('mergeRanked still rebuilds the server order (the fixture test relies on it)', () => {
    const merged = mergeRanked([t(1, 'A'), t(2, 'B'), t(3, 'C')], [pp(9, 'Star', 0), pp(8, 'Namesake', 3), pp(7, 'Late', 99)]);
    expect(merged.map(x => x.title)).toEqual(['Star', 'A', 'B', 'Namesake', 'C', 'Late']);
  });

  it('phase never shows an old answer or "no results" during the debounce', () => {
    const base = { query: 'devara', resultsFor: 'devara', loading: false, done: true, count: 3, error: null };
    expect(searchPhase({ ...base, query: '  ' })).toBe('idle');
    expect(searchPhase({ ...base, resultsFor: 'dev' })).toBe('loading');
    expect(searchPhase({ ...base, loading: true })).toBe('loading');
    expect(searchPhase(base)).toBe('results');
    expect(searchPhase({ ...base, count: 0 })).toBe('empty');
    expect(searchPhase({ ...base, error: 'x' })).toBe('error');
  });

  it('Back clears first, then exits; Backspace in a typed field still deletes', () => {
    const b = (o) => searchBack({ key: 'Backspace', keyCode: 8, tv: true, inField: false, query: '', ...o });
    expect(b({ query: 'dev' })).toBe('clear');
    expect(b({})).toBe('exit');
    expect(b({ inField: true, query: 'dev' })).toBe(null);
    expect(b({ inField: true })).toBe('exit');
    expect(b({ tv: false, query: 'dev' })).toBe(null);
    expect(searchBack({ key: 'Escape', tv: false, inField: true, query: 'dev' })).toBe('clear');
    expect(searchBack({ key: 'Escape', tv: false, inField: true, query: '' })).toBe(null);
  });

  it('copy matches the spec and has no em or en dashes; the old files are gone', () => {
    expect(COPY).toMatchObject({ placeholder: 'Search movies, shows and people', recent: 'Recent', clear: 'Clear',
      trending: 'Trending now', noResultsHint: 'Check the spelling or try fewer words.' });
    expect(COPY.noResults('q')).toBe('No results for “q”');
    const dir = join(process.cwd(), 'components/search');
    const files = readdirSync(dir);
    expect(files).not.toContain('TopResult.jsx');
    expect(files).not.toContain('ResultGroups.jsx');
    for (const f of files) expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/[\u2013\u2014]|\/browse|\bBrowse\b/);
    expect(readFileSync(join(process.cwd(), 'app/search/page.jsx'), 'utf8')).not.toMatch(/[\u2013\u2014]|\/browse|\bBrowse\b/);
  });
});

describe('search page', () => {
  beforeEach(() => {
    vi.useFakeTimers(); localStorage.clear();
    window.history.replaceState(null, '', '/search');
    mocks.search.mockReset(); mocks.row.mockReset();
    mocks.row.mockResolvedValue(answer([t(10, 'DNK'), t(11, 'Coolie'), t(12, 'Kantara', 'movie', { originalLang: 'kn' })]));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('idle: one line of at most six recent chips and Clear, then Trending now; nothing else', async () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(['Devara', 'Salaar', 'Leo', 'Coolie', 'Kalki', 'Pushpa', 'RRR', 'Hit']));
    mount(); await tick();
    expect(mocks.row).toHaveBeenCalledWith('trending', expect.objectContaining({ query: 'langs=te%2Cta%2Chi%2Cml%2Ckn%2Cen' }));
    expect(screen.getByRole('heading', { name: 'Recent' })).toBeTruthy();
    const line = document.querySelector('.search-recent-line');
    expect([...line.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Devara', 'Salaar', 'Leo', 'Coolie', 'Kalki', 'Pushpa', 'Clear']);
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Trending now' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Kantara' })).toBeTruthy();
    expect(screen.queryByText(/Trending searches|Browse|Top result/)).toBeNull();
    // A chip searches; Clear empties the list and hides the section.
    mocks.search.mockResolvedValueOnce(answer([t(10, 'DNK')]));
    fireEvent.click(screen.getByRole('button', { name: 'Salaar' }));
    expect(box().value).toBe('Salaar');
    await tick();
    expect(mocks.search).toHaveBeenCalledWith('Salaar', expect.anything());
    fireEvent.change(box(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('heading', { name: 'Recent' })).toBeNull();
    expect(JSON.parse(localStorage.getItem(RECENT_KEY))).toEqual([]);
    expect(document.activeElement).toBe(box());
  });

  it('results: skeleton grid, then one line of people and one grid in the API order', async () => {
    let resolve; mocks.search.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    mount();
    fireEvent.change(box(), { target: { value: 'vikram' } });
    const skel = screen.getByLabelText('Loading search results');
    expect(skel.querySelectorAll('.grid-titles .card-skel').length).toBe(12);
    await tick();
    await act(async () => resolve(answer(
      [t(1, 'Vikram', 'movie', { year: 2022 }), t(2, 'I'), t(3, 'Vikram Vedha', 'tv'), t(4, 'Anniyan')],
      [pp(20, 'Vikram', 0), pp(21, 'Vikram Prabhu', 5), pp(22, 'Vikram K', null), pp(23, 'Fourth', 9)],
    )));
    const results = screen.getByRole('region', { name: 'Search results for vikram' });
    const people = results.querySelector('.search-people');
    expect([...people.querySelectorAll('a')].map(a => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Vikram', '/person/20'], ['Vikram Prabhu', '/person/21'], ['Fourth', '/person/23']]);
    expect(people.compareDocumentPosition(results.querySelector('.grid-titles')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([...results.querySelectorAll('.grid-titles a')].map(a => a.textContent)).toEqual(['Vikram', 'I', 'Vikram Vedha', 'Anniyan']);
    expect(results.querySelectorAll('.grid-titles').length).toBe(1);
    expect(document.querySelector('.search-top, .search-group')).toBeNull();
    expect(screen.queryByText(/Top result|Movies|Shows/)).toBeNull();
  });

  it('no results: the message and hint, then the Trending now grid', async () => {
    mocks.search.mockResolvedValueOnce(answer([]));
    mount(); await tick();
    fireEvent.change(box(), { target: { value: 'zzqx' } }); await tick();
    expect(screen.getByText('No results for “zzqx”')).toBeTruthy();
    expect(screen.getByText('Check the spelling or try fewer words.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Trending now' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Coolie' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Browse/ })).toBeNull();
    // Enter in the field lands on the first trending poster.
    box().focus(); fireEvent.keyDown(box(), { key: 'Enter' });
    expect(document.activeElement.textContent).toBe('DNK');
  });

  it('the query lives in the URL: ?q= opens with results, typing replaces the entry, clearing drops it', async () => {
    // An old /browse?lang=te link redirects here with its query: lang is dropped, tv kept.
    window.history.replaceState(null, '', '/search?q=vikram&lang=te&tv=1');
    const push = vi.spyOn(window.history, 'pushState');
    mocks.search.mockResolvedValue(answer([t(1, 'Vikram')]));
    render(<Search searchParams={{ q: 'vikram' }} />);
    expect(box().value).toBe('vikram');
    await tick();
    expect(mocks.search).toHaveBeenCalledWith('vikram', expect.anything());
    expect(screen.getByRole('link', { name: 'Vikram' })).toBeTruthy();
    expect(window.location.search).toBe('?q=vikram&tv=1');
    const before = window.history.length;
    fireEvent.change(box(), { target: { value: 'mahesh babu' } });
    expect(window.location.search).toBe('?q=mahesh+babu&tv=1');
    expect(window.history.length).toBe(before);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(window.location.search).toBe('?tv=1');
    push.mockRestore();
  });

  it('a query typed before the URL is read still wins over an empty URL (no ?q=)', async () => {
    mocks.search.mockResolvedValue(answer([t(1, 'Devara')]));
    mount();
    fireEvent.change(box(), { target: { value: 'devara' } }); await tick();
    expect(window.location.search).toBe('?q=devara');
  });

  it('Back from a result returns to the same query, results and card', async () => {
    mocks.search.mockResolvedValue(answer([t(1, 'Devara'), t(2, 'Devara 2')]));
    mount();
    fireEvent.change(box(), { target: { value: 'devara' } }); await tick();
    fireEvent.click(screen.getByRole('link', { name: 'Devara 2' }));
    expect(JSON.parse(localStorage.getItem(RECENT_KEY))).toEqual(['devara']);
    cleanup();
    // The browser goes Back to /search?q=devara.
    expect(window.location.search).toBe('?q=devara');
    render(<Search searchParams={{ q: 'devara' }} />);
    await tick();
    expect(box().value).toBe('devara');
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Devara 2' }));
  });

  it('Escape from a result clears the query and returns to the field', async () => {
    mocks.search.mockResolvedValueOnce(answer([t(1, 'Devara')]));
    mount();
    fireEvent.change(box(), { target: { value: 'devara' } }); await tick();
    const card = screen.getByRole('link', { name: 'Devara' });
    card.focus();
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(box().value).toBe('');
    expect(document.activeElement).toBe(box());
  });
});

describe('search page on a TV remote (real lib/dpad.js)', () => {
  let teardown;
  const press = (key, keyCode) => {
    const e = new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true });
    (document.activeElement || document.body).dispatchEvent(e);
    return e;
  };
  const place = (el, left, top, width, height) => {
    el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
  };
  // 1920x1080: field at the top, then recent chips or people, then a 6-column grid.
  const layout = () => {
    place(box(), 108, 90, 1700, 56);
    const clear = screen.queryByRole('button', { name: 'Clear search' });
    if (clear) place(clear, 1820, 94, 48, 48);
    let y = 180;
    const recent = [...document.querySelectorAll('.search-recent-line button')].filter(b => !b.closest('[hidden]'));
    if (recent.length) { recent.forEach((b, i) => place(b, 108 + i * 200, y + 40, 180, 56)); y += 140; }
    const people = [...document.querySelectorAll('.search-people a')];
    if (people.length) { people.forEach((a, i) => place(a, 108 + i * 260, y, 240, 56)); y += 90; }
    [...document.querySelectorAll('.search-main .grid-titles a.card')].forEach((a, i) =>
      place(a, 108 + (i % 6) * 300, y + 40 + Math.floor(i / 6) * 460, 280, 420));
  };
  const focused = () => document.activeElement === box() ? 'FIELD' : document.activeElement?.textContent || 'BODY';
  const titles = (n, from = 1) => Array.from({ length: n }, (_, i) => t(from + i, `T${from + i}`));

  beforeEach(() => {
    vi.useFakeTimers(); localStorage.clear();
    window.history.replaceState(null, '', '/search');
    mocks.search.mockReset(); mocks.row.mockReset();
    mocks.row.mockResolvedValue(answer(titles(12, 100)));
    // A hidden recent chip has no offsetParent, as in a browser.
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.closest('[hidden]') ? null : this.parentNode; } });
    // Four recent chips fit on the line; the rest would start a second line.
    // With chip five hidden, chip six would fit: it must stay hidden (order kept).
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() {
      if (!this.parentElement?.classList.contains('search-recent')) return 0;
      // Chip five is too wide for what is left of the line; chip six alone would fit.
      const i = Array.prototype.indexOf.call(this.parentElement.children, this);
      const shown = [...this.parentElement.children].slice(0, i).filter(li => !li.hidden).length;
      return i === 4 || shown >= 5 ? 64 : 0;
    } });
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ opacity: '1', visibility: 'visible', pointerEvents: 'auto', getPropertyValue: () => '' });
    Element.prototype.scrollIntoView = () => {};
    localStorage.setItem('chitram.tv', JSON.stringify({ v: '1', until: Date.now() + 60000 }));
    document.documentElement.setAttribute('data-tv', 'true');
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1080 });
    teardown = initDpad();
  });
  afterEach(() => {
    teardown(); cleanup(); vi.useRealTimers(); vi.restoreAllMocks();
    delete HTMLElement.prototype.offsetParent; delete HTMLElement.prototype.offsetTop;
    document.documentElement.removeAttribute('data-tv'); localStorage.clear();
  });

  it('idle: field > recent > trending, straight Down/Up, column kept; overflow chips are never reached', async () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(['Devara', 'Salaar', 'Leo', 'Coolie', 'Kalki', 'Pushpa']));
    mount(); await tick();
    // Chips five and six would wrap: hidden, so the line holds four chips and Clear.
    const shown = [...document.querySelectorAll('.search-recent-line button')].filter(b => !b.closest('[hidden]'));
    expect(shown.map(b => b.textContent)).toEqual(['Devara', 'Salaar', 'Leo', 'Coolie', 'Clear']);
    layout();
    box().focus();
    press('ArrowDown'); expect(focused()).toBe('Devara');
    press('ArrowRight'); press('ArrowRight'); expect(focused()).toBe('Leo');
    press('ArrowRight'); press('ArrowRight'); expect(focused()).toBe('Clear');
    press('ArrowRight'); expect(focused()).toBe('Clear');
    press('ArrowLeft'); press('ArrowLeft'); expect(focused()).toBe('Leo');
    // Leo sits over the second poster column: Down keeps that column.
    press('ArrowDown'); expect(focused()).toBe('T101');
    press('ArrowDown'); expect(focused()).toBe('T107');
    press('ArrowUp'); expect(focused()).toBe('T101');
    press('ArrowUp'); expect(focused()).toBe('Leo');
    press('ArrowUp'); expect(focused()).toBe('FIELD');
  });

  it('idle without recent: Down from the field lands on the first trending poster', async () => {
    mount(); await tick();
    layout();
    box().focus();
    press('ArrowDown'); expect(focused()).toBe('T100');
    press('ArrowUp'); expect(focused()).toBe('FIELD');
  });

  it('results: field > people > grid, Down lands on the first person, column kept, Back clears then exits', async () => {
    mocks.search.mockResolvedValueOnce(answer(titles(12), [pp(50, 'Prabhas', 0), pp(51, 'Prabhas Sreenu', 3)]));
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    Object.defineProperty(window.history, 'length', { configurable: true, value: 3 });
    mount();
    fireEvent.change(box(), { target: { value: 'prabhas' } }); await tick();
    layout();
    box().focus();
    press('ArrowDown'); expect(focused()).toBe('Prabhas');
    press('ArrowRight'); expect(focused()).toBe('Prabhas Sreenu');
    press('ArrowRight'); expect(focused()).toBe('Prabhas Sreenu');
    press('ArrowLeft'); expect(focused()).toBe('Prabhas');
    press('ArrowDown'); expect(focused()).toBe('T1');
    press('ArrowRight'); press('ArrowRight'); expect(focused()).toBe('T3');
    press('ArrowDown'); expect(focused()).toBe('T9');
    press('ArrowUp'); expect(focused()).toBe('T3');
    press('ArrowLeft'); press('ArrowLeft'); press('ArrowUp'); expect(focused()).toBe('Prabhas');
    press('ArrowUp'); expect(focused()).toBe('FIELD');
    // Back from a result: clears and lands in the field. Nothing navigates.
    press('ArrowDown'); press('ArrowDown');
    let e1; act(() => { e1 = press('Backspace', 8); });
    expect(e1.defaultPrevented).toBe(true);
    expect(box().value).toBe('');
    expect(focused()).toBe('FIELD');
    expect(back).not.toHaveBeenCalled();
    // Back again, in the empty field: leaves the page (the remote is never stuck).
    act(() => { press('Backspace', 8); });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('results without people: Down from the field lands on the first poster', async () => {
    mocks.search.mockResolvedValueOnce(answer(titles(8)));
    mount();
    fireEvent.change(box(), { target: { value: 'devara' } }); await tick();
    layout();
    box().focus();
    press('ArrowDown'); expect(focused()).toBe('T1');
    press('ArrowUp'); expect(focused()).toBe('FIELD');
  });

  it('no results: Down from the field lands on the first trending poster', async () => {
    mocks.search.mockResolvedValueOnce(answer([]));
    mount();
    fireEvent.change(box(), { target: { value: 'zzqx' } }); await tick();
    layout();
    box().focus();
    press('ArrowDown'); expect(focused()).toBe('T100');
    press('ArrowDown'); expect(focused()).toBe('T106');
    press('ArrowUp'); press('ArrowUp'); expect(focused()).toBe('FIELD');
  });
});
