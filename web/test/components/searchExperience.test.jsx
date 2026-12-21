import { describe, beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, act, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Search experience (2026-12-20 redesign): idle state, top result, groups,
 * no-results suggestions, Back, and the D-pad path through the page with the
 * real lib/dpad.js. APK twin: android SearchModelTest.kt.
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
import { groupResults, searchPhase, searchBack, firstLanguage, trendingTerms, mergeRanked, personLine } from '../../components/search/searchModel';

const t = (id, title, mediaType = 'movie', extra = {}) => ({ tmdbId: id, mediaType, title, originalLang: 'te', year: 2024, ...extra });
const answer = (titles, people) => ({ ok: true, body: { titles, ...(people ? { people } : {}) } });
const pp = (id, name, rank, extra = {}) => ({ tmdbId: id, mediaType: 'person', name, title: name, profile: `/p${id}.jpg`, knownFor: 'Acting', knownForTitles: [], rank, ...extra });
const tick = async () => act(async () => { vi.advanceTimersByTime(300); await Promise.resolve(); await Promise.resolve(); });
const box = () => screen.getByRole('searchbox');
// The page keeps the last query for Back from a title (module state), so each
// test starts from an empty field.
const mount = () => { const v = render(<Search />); fireEvent.change(box(), { target: { value: '' } }); return v; };

describe('searchModel', () => {
  it('mergeRanked rebuilds the server order from titles and ranked people', () => {
    const merged = mergeRanked([t(1, 'A'), t(2, 'B'), t(3, 'C')], [pp(9, 'Star', 0), pp(8, 'Namesake', 3), pp(7, 'Late', 99)]);
    expect(merged.map(x => x.title)).toEqual(['Star', 'A', 'B', 'Namesake', 'C', 'Late']);
    expect(mergeRanked([t(1, 'A')], undefined).map(x => x.title)).toEqual(['A']);
    expect(mergeRanked([], [pp(9, 'Only', 0)]).map(x => x.mediaType)).toEqual(['person']);
    const g = groupResults(merged);
    expect(g.top.title).toBe('Star');
    expect(g.groups.map(x => x.label)).toEqual(['Movies', 'People']);
    expect(personLine({ knownFor: 'Acting', knownForTitles: [{ title: 'Baahubali' }, { title: 'Salaar' }] })).toBe('Acting. Known for Baahubali, Salaar');
  });

  it('top result leaves its group; groups follow the rank of their best member', () => {
    const { top, groups } = groupResults([t(1, 'Mirzapur', 'tv'), t(2, 'Mirzapur Film'), t(3, 'Mirzapur 2', 'tv')]);
    expect(top.tmdbId).toBe(1);
    expect(groups.map(g => [g.label, g.items.map(x => x.tmdbId)])).toEqual([['Movies', [2]], ['Shows', [3]]]);
    const s = groupResults([t(1, 'A'), t(2, 'B', 'tv'), t(3, 'C'), t(4, 'D', 'person')]);
    expect(s.groups.map(g => g.label)).toEqual(['Shows', 'Movies', 'People']);
    expect(groupResults([])).toEqual({ top: null, groups: [] });
    expect(groupResults([t(1, 'Only')]).groups).toEqual([]);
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
    expect(searchBack({ key: 'Escape', tv: false, inField: false, query: 'dev' })).toBe('clear');
    expect(searchBack({ key: 'Escape', tv: false, inField: true, query: '' })).toBe(null);
    expect(searchBack({ key: 'a', tv: true, inField: false, query: 'dev' })).toBe(null);
  });

  it('Telugu leads when no language is chosen; trending terms are unique', () => {
    expect(firstLanguage([]).label).toBe('Telugu');
    expect(firstLanguage(undefined).code).toBe('te');
    expect(firstLanguage(['ta']).label).toBe('Tamil');
    expect(trendingTerms([t(1, 'A'), t(2, 'a'), t(3, 'B')])).toEqual(['A', 'B']);
  });

  it('copy has no em or en dashes', () => {
    const dir = join(process.cwd(), 'components/search');
    for (const f of ['TopResult.jsx', 'ResultGroups.jsx', 'SearchIdle.jsx', 'NoResults.jsx', 'searchModel.js']) {
      expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/[\u2013\u2014]/);
    }
    expect(readFileSync(join(process.cwd(), 'app/search/page.jsx'), 'utf8')).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('search page', () => {
  beforeEach(() => {
    vi.useFakeTimers(); localStorage.clear();
    mocks.search.mockReset(); mocks.row.mockReset();
    mocks.row.mockResolvedValue(answer([t(10, 'DNK'), t(11, 'Coolie'), t(12, 'Kantara', 'movie', { originalLang: 'kn' })]));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('before typing: recent searches are removable, trending terms search, trending titles show', async () => {
    localStorage.setItem('chitram:recent:v1', JSON.stringify(['Devara', 'Salaar']));
    mount(); await tick();
    expect(mocks.row).toHaveBeenCalledWith('trending', expect.objectContaining({ query: 'langs=te%2Cta%2Chi%2Cml%2Ckn' }));
    expect(screen.getByText('Recent searches')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Devara from recent searches' }));
    expect(screen.queryByRole('button', { name: 'Devara' })).toBeNull();
    expect(JSON.parse(localStorage.getItem('chitram:recent:v1'))).toEqual(['Salaar']);
    // Every language is in play with none chosen (Telugu first), so the label says so.
    expect(screen.getByText('Trending now')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Kantara' })).toBeTruthy();
    mocks.search.mockResolvedValueOnce(answer([t(10, 'DNK')]));
    fireEvent.click(screen.getByRole('button', { name: 'Coolie' }));
    expect(box().value).toBe('Coolie');
    expect(document.activeElement).toBe(box());
    await tick();
    expect(mocks.search).toHaveBeenCalledWith('Coolie', expect.anything());
  });

  it('while typing: skeleton, then the top result card and grouped grids', async () => {
    let resolve; mocks.search.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    mount();
    fireEvent.change(box(), { target: { value: 'pushpa' } });
    const skel = screen.getByLabelText('Loading search results');
    expect(skel.querySelector('.search-top.is-skel')).toBeTruthy();
    expect(screen.getByText('Searching for “pushpa”')).toBeTruthy();
    await tick();
    await act(async () => resolve(answer([
      t(1, 'Pushpa: The Rise', 'movie', { backdrop: '/b.jpg', overview: 'A labourer rises.', rating: 7.6 }),
      t(2, 'Pushpa 2: The Rule'), t(3, 'Pushpa Impossible', 'tv', { originalLang: 'hi' }),
    ])));
    const top = screen.getByRole('link', { name: 'Pushpa: The Rise, 2024' });
    expect(top.classList.contains('search-top')).toBe(true);
    expect(top.querySelector('.lang-chip').textContent).toBe('Telugu');
    expect(top.textContent).toContain('Top result');
    expect(screen.getByRole('group', { name: 'Movies 1' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Shows 1' })).toBeTruthy();
    expect(screen.getAllByRole('link').map(a => a.getAttribute('aria-label') || a.textContent).filter(x => x.startsWith('Pushpa: The Rise')).length).toBe(1);
    expect(screen.getByText('3 results for “pushpa”')).toBeTruthy();
  });

  it('no results: says so, offers Browse in the first language and trending suggestions', async () => {
    mocks.search.mockResolvedValueOnce(answer([]));
    mount(); await tick();
    fireEvent.change(box(), { target: { value: 'zzqx' } }); await tick();
    expect(screen.getByText('No results for “zzqx”')).toBeTruthy();
    expect(screen.getByText(/browse Telugu titles/)).toBeTruthy();
    expect(screen.getByText('Try one of these')).toBeTruthy();
    mocks.search.mockResolvedValueOnce(answer([t(11, 'Coolie')]));
    fireEvent.click(screen.getByRole('button', { name: 'Coolie' }));
    await tick();
    expect(screen.getByRole('link', { name: 'Coolie, 2024' })).toBeTruthy();
  });

  it('Escape from a result clears the query and returns to the field', async () => {
    mocks.search.mockResolvedValueOnce(answer([t(1, 'Devara')]));
    mount();
    fireEvent.change(box(), { target: { value: 'devara' } }); await tick();
    const top = screen.getByRole('link', { name: 'Devara, 2024' });
    top.focus();
    fireEvent.keyDown(top, { key: 'Escape' });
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
  const layout = () => {
    place(box(), 108, 90, 1700, 56);
    const clear = screen.queryByRole('button', { name: 'Clear search' });
    if (clear) place(clear, 1820, 94, 48, 48);
    const top = document.querySelector('.search-top');
    if (top) place(top, 108, 200, 1780, 360);
    [...document.querySelectorAll('.search-results a.card')].forEach((a, i) => place(a, 108 + i * 300, 640, 280, 420));
    [...document.querySelectorAll('.search-results a.search-person')].forEach((a, i) => place(a, 108 + i * 140, 1140, 112, 140));
  };
  const focusedText = () => document.activeElement === box() ? 'FIELD' : document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || 'BODY';

  beforeEach(() => {
    vi.useFakeTimers(); localStorage.clear();
    mocks.search.mockReset(); mocks.row.mockReset();
    mocks.row.mockResolvedValue(answer([]));
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ opacity: '1', visibility: 'visible', pointerEvents: 'auto', getPropertyValue: () => '' });
    Element.prototype.scrollIntoView = () => {};
    localStorage.setItem('chitram.tv', JSON.stringify({ v: '1', until: Date.now() + 60000 }));
    document.documentElement.setAttribute('data-tv', 'true');
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1080 });
    teardown = initDpad();
  });
  afterEach(() => { teardown(); cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); document.documentElement.removeAttribute('data-tv'); localStorage.clear(); });

  it('Down enters results at the top result, Up returns, Back clears and then exits', async () => {
    mocks.search.mockResolvedValueOnce(answer([t(1, 'Devara'), t(2, 'Devara 2'), t(3, 'Devara Kaadu')]));
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    Object.defineProperty(window.history, 'length', { configurable: true, value: 3 });
    mount();
    fireEvent.change(box(), { target: { value: 'devara' } }); await tick();
    layout();
    box().focus();
    press('ArrowDown');
    expect(focusedText()).toBe('Devara, 2024');
    press('ArrowDown');
    expect(focusedText()).toBe('Devara 2');
    press('ArrowRight');
    expect(focusedText()).toBe('Devara Kaadu');
    press('ArrowUp');
    expect(focusedText()).toBe('Devara, 2024');
    press('ArrowUp');
    expect(focusedText()).toBe('FIELD');
    // Back from a result: clears and lands in the field. Nothing navigates.
    press('ArrowDown');
    let e1; act(() => { e1 = press('Backspace', 8); });
    expect(e1.defaultPrevented).toBe(true);
    expect(box().value).toBe('');
    expect(focusedText()).toBe('FIELD');
    expect(back).not.toHaveBeenCalled();
    // Back again, in the empty field: leaves the page (the remote is never stuck).
    act(() => { press('Backspace', 8); });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('a person top result opens the person page; Down reaches the People group in visual order', async () => {
    mocks.search.mockResolvedValueOnce(answer([t(2, 'Baahubali'), t(3, 'Salaar')],
      [pp(1, 'Prabhas', 0, { knownForTitles: [{ title: 'Baahubali' }] }), pp(4, 'Prabhas Sreenu', 3), pp(5, 'Sumanth Prabhas', 4)]));
    mount();
    fireEvent.change(box(), { target: { value: 'prabhas' } }); await tick();
    layout();
    expect(document.querySelector('.search-top').getAttribute('href')).toBe('/person/1');
    expect(document.querySelector('.search-top').textContent).toContain('Acting. Known for Baahubali');
    expect([...document.querySelectorAll('.search-group-label')].map(h => h.firstChild.textContent.trim())).toEqual(['Movies', 'People']);
    box().focus();
    press('ArrowDown');
    expect(focusedText()).toBe('Prabhas');
    press('ArrowDown');
    expect(focusedText()).toBe('Baahubali');
    // Down lands on the person under the poster (geometry), Left/Right walk the row.
    press('ArrowDown');
    expect(document.activeElement.closest('.search-people')).not.toBeNull();
    press('ArrowLeft');
    expect(focusedText()).toBe('Prabhas Sreenu');
    press('ArrowLeft');
    expect(focusedText()).toBe('Prabhas Sreenu');
    press('ArrowRight');
    expect(focusedText()).toBe('Sumanth Prabhas');
    expect(document.activeElement.getAttribute('href')).toBe('/person/5');
    press('ArrowUp');
    expect(document.activeElement.getAttribute('href')).toMatch(/^\/title\/movie\//);
  });
});
