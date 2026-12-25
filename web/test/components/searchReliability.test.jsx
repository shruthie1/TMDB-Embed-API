import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, act, cleanup } from '@testing-library/react';
const mocks = vi.hoisted(() => ({ search: vi.fn(), row: vi.fn() }));
vi.mock('../../lib/api', () => ({ searchTitles: mocks.search, fetchRow: mocks.row, poster: () => null }));
vi.mock('../../components/Card', () => ({ Card: ({title}) => <a className="card" data-focus="" href={`/title/movie/${title.tmdbId}`}>{title.title}</a>, CardSkeleton: () => <span>Skeleton</span> }));
vi.mock('../../components/Icon', () => ({ default: () => null }));
import Search from '../../app/search/page';
const ok = title => ({ ok: true, body: { titles: [{ tmdbId: 1, mediaType: 'movie', title }] } });
const tick = async () => act(async () => { vi.advanceTimersByTime(270); await Promise.resolve(); });
let view;
beforeEach(async () => {
 vi.useFakeTimers(); localStorage.clear(); mocks.search.mockReset();
 mocks.row.mockReset(); mocks.row.mockResolvedValue({ ok: true, body: { titles: [{ tmdbId: 7, mediaType: 'movie', title: 'Trending one' }] } });
 mocks.search.mockResolvedValue(ok('Initial'));
 view = render(<Search />);
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
it('rejects old replies after new query, then handles clear and a successful next search', async () => {
 let oldResolve;
 mocks.search.mockImplementationOnce(() => new Promise(r => { oldResolve = r; })).mockResolvedValueOnce(ok('New title'));
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'old' } }); await tick();
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'new' } });
 expect(screen.queryByText('Initial')).toBeNull(); await tick();
 expect(screen.getByText('New title')).toBeTruthy();
 await act(async () => oldResolve(ok('Old title')));
 expect(screen.queryByText('Old title')).toBeNull();
 fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
 expect(screen.queryByText('Nothing found')).toBeNull();
 expect(screen.queryByText('New title')).toBeNull();
 mocks.search.mockResolvedValueOnce(ok('Recovered'));
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'again' } }); await tick();
 expect(screen.getByText('Recovered')).toBeTruthy();
});
it('distinguishes outage from no matches, retries, and records only submitted/opened queries', async () => {
 mocks.search.mockResolvedValueOnce({ ok: false, status: 503 });
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Devara' } }); await tick();
 expect(screen.getByText('Search unavailable')).toBeTruthy();
 expect(screen.queryByText('Nothing found')).toBeNull();
 expect(localStorage.getItem('chitram:recent:v1')).toBeNull();
 mocks.search.mockResolvedValueOnce(ok('Devara'));
 fireEvent.click(screen.getByRole('button', { name: 'Try again' })); await tick();
 expect(screen.getByRole('link', { name: 'Devara' })).toBeTruthy();
 fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
 expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Devara' }));
 expect(screen.queryByText('Search unavailable')).toBeNull();
});
it('keeps partial results usable, and preferences re-run the active query', async () => {
 mocks.search.mockResolvedValueOnce({ ...ok('Partial'), body: { ...ok('Partial').body, status: 'degraded' } });
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'partial' } }); await tick();
 expect(screen.getByText('Partial search results')).toBeTruthy();
 expect(screen.getByRole('link', { name: 'Partial' })).toBeTruthy();
 mocks.search.mockResolvedValueOnce(ok('Preferred'));
 act(() => window.dispatchEvent(new Event('chitram:prefs'))); await tick();
 expect(screen.getByText('Preferred')).toBeTruthy();
 expect(screen.queryByText('Partial')).toBeNull();
});

it('Enter focuses existing retry/empty actions and consumes the activation event', async () => {
 mocks.search.mockResolvedValueOnce({ok:false,status:503});
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'failed'}});await tick();
 const propagated=vi.fn();document.addEventListener('keydown',propagated);
 fireEvent.keyDown(screen.getByRole('searchbox'),{key:'Enter'});
 expect(document.activeElement).toBe(screen.getByRole('button',{name:'Try again'}));
 expect(propagated).not.toHaveBeenCalled();document.removeEventListener('keydown',propagated);
 // No results: Enter lands on the first Trending now poster (no Browse button any more).
 mocks.search.mockResolvedValueOnce({ok:true,body:{titles:[],status:'empty'}});
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'empty'}});await tick();
 expect(screen.queryByRole('button',{name:'Browse'})).toBeNull();
 screen.getByRole('searchbox').focus();fireEvent.keyDown(screen.getByRole('searchbox'),{key:'Enter'});
 expect(document.activeElement.textContent).toBe('Trending one');
});
it('Enter while loading moves to the next current-query result without opening it', async () => {
 let resolve;mocks.search.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'delayed'}});await tick();
 screen.getByRole('searchbox').focus();fireEvent.keyDown(screen.getByRole('searchbox'),{key:'Enter'});
 await act(async()=>resolve(ok('Delayed title')));
 expect(document.activeElement).toBe(screen.getByRole('link',{name:'Delayed title'}));
});

it('an abort the page did not ask for ends loading with a retry, not a stuck skeleton', async () => {
 // getJson reports aborted:true for any AbortError (a browser-level cancel,
 // a frozen tab). Only this page's own controller means "superseded".
 mocks.search.mockResolvedValueOnce({ ok: false, status: 0, aborted: true, error: 'The operation was aborted.' });
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ramayana' } }); await tick();
 expect(screen.queryByLabelText('Loading search results')).toBeNull();
 expect(screen.getByText('Search unavailable')).toBeTruthy();
 mocks.search.mockResolvedValueOnce(ok('Ramayana: Rise of a Legend'));
 fireEvent.click(screen.getByRole('button', { name: 'Try again' })); await tick();
 expect(screen.getByRole('link', { name: 'Ramayana: Rise of a Legend' })).toBeTruthy();
});

it('the loading skeleton keeps the same gap under the search box as the results', async () => {
 const fs = await import('node:fs'); const path = await import('node:path');
 const css = fs.readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8');
 // The focus ring (2px + 2px offset) drew onto a skeleton with no top margin.
 expect(css).toMatch(/\.search-results\{[^}]*margin-top:var\(--space-7\)/);
 let resolve; mocks.search.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
 fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ramayana' } });
 const skel = screen.getByLabelText('Loading search results');
 expect(skel.classList.contains('search-results')).toBe(true);
 await tick(); await act(async () => resolve(ok('Ramayana')));
 const results = screen.getByRole('link', { name: 'Ramayana' }).closest('section');
 expect(results.classList.contains('search-results')).toBe(true);
 expect(results.getAttribute('style')).toBeNull();
});
