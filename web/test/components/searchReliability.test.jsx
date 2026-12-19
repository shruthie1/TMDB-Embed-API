import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, act, cleanup } from '@testing-library/react';
const mocks = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock('../../lib/api', () => ({ searchTitles: mocks.search }));
vi.mock('../../components/Card', () => ({ Card: ({title}) => <a className="card" href={`/title/movie/${title.tmdbId}`}>{title.title}</a>, CardSkeleton: () => <span>Skeleton</span> }));
vi.mock('../../components/Icon', () => ({ default: () => null }));
import Search from '../../app/search/page';
const ok = title => ({ ok: true, body: { titles: [{ tmdbId: 1, mediaType: 'movie', title }] } });
const tick = async () => act(async () => { vi.advanceTimersByTime(270); await Promise.resolve(); });
let view;
beforeEach(async () => {
 vi.useFakeTimers(); localStorage.clear(); mocks.search.mockReset();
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
 mocks.search.mockResolvedValueOnce({ok:true,body:{titles:[],status:'empty'}});
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'empty'}});await tick();
 screen.getByRole('searchbox').focus();fireEvent.keyDown(screen.getByRole('searchbox'),{key:'Enter'});
 expect(document.activeElement).toBe(screen.getByRole('button',{name:'Browse'}));
});
it('Enter while loading moves to the next current-query result without opening it', async () => {
 let resolve;mocks.search.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
 fireEvent.change(screen.getByRole('searchbox'),{target:{value:'delayed'}});await tick();
 screen.getByRole('searchbox').focus();fireEvent.keyDown(screen.getByRole('searchbox'),{key:'Enter'});
 await act(async()=>resolve(ok('Delayed title')));
 expect(document.activeElement).toBe(screen.getByRole('link',{name:'Delayed title'}));
});
