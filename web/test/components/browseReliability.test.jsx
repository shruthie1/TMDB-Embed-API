import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';
import { useState } from 'react';
const navigation = vi.hoisted(() => ({ url: '/browse', replace: vi.fn(), go: null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: navigation.replace }), useSearchParams: () => new URL(navigation.url, 'https://chitram.test').searchParams }));
vi.mock('../../components/Card', () => ({ Card: ({ title }) => <a data-focus="" href={`/title/${title.mediaType}/${title.tmdbId}`}>{title.title}</a>, CardSkeleton: () => <span>Loading card</span> }));
vi.mock('../../components/Filters', () => ({ FilterBar: () => null, FilterPanel: () => null }));
vi.mock('../../components/Icon', () => ({ default: () => null }));
vi.mock('../../lib/dpad', () => ({ isTv: () => false }));
import BrowsePage from '../../app/browse/page';
function App() {
 const [, refresh] = useState(0);
 navigation.go = url => { navigation.url = url; refresh(n => n + 1); };
 navigation.replace.mockImplementation(url => navigation.go(url));
 return <BrowsePage />;
}
const body = (page, status = 'success', ids = [page]) => ({ status, titles: ids.map(tmdbId => ({ tmdbId, mediaType: 'movie', title: `Title ${tmdbId}` })), totalResults: 200, totalPages: 10, page });
const response = value => ({ ok: true, json: async () => value });
const pageOf = url => Number(new URL(url, 'https://chitram.test').searchParams.get('page'));
const settle = async () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const more = async () => { fireEvent.click(screen.getByRole('button', { name: 'Load more' })); await settle(); };
beforeEach(() => { navigation.url = '/browse'; navigation.replace.mockReset(); globalThis.fetch = vi.fn(async url => response(body(pageOf(url)))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete globalThis.fetch; });
it('retries a degraded page before its successor, retaining prior pages and exact row scope', async () => {
 navigation.url = '/browse?row=series&lang=te&type=tv'; let attempts = 0;
 globalThis.fetch.mockImplementation(async url => { const page = pageOf(url); return response(body(page, page === 2 && attempts++ === 0 ? 'degraded' : 'success')); });
 render(<App />); await settle(); await more();
 expect(screen.getByText('Title 1')).toBeTruthy(); expect(screen.getByText('Title 2')).toBeTruthy();
 expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
 fireEvent.click(screen.getByRole('button', { name: 'Try again' })); await settle();
 expect(screen.getByText('Title 1')).toBeTruthy(); expect(screen.getByText('Title 2')).toBeTruthy();
 const retried = globalThis.fetch.mock.calls.at(-1); expect(pageOf(retried[0])).toBe(2); expect(retried[1].cache).toBe('reload');
 await more(); expect(screen.getByText('Title 3')).toBeTruthy();
 expect(globalThis.fetch.mock.calls.map(([url]) => pageOf(url))).toEqual([1, 2, 2, 3]);
 for (const [url] of globalThis.fetch.mock.calls) { const query = new URL(url, 'https://chitram.test').searchParams; expect(query.get('row')).toBe('series'); expect(query.get('lang')).toBe('te'); expect(query.get('type')).toBe('tv'); }
});
it('retains pages 1–6 across page-six failure/retry then loads seven', async () => {
 let failSix = true;
 globalThis.fetch.mockImplementation(async url => { const page = pageOf(url); if (page === 6 && failSix) { failSix = false; throw new Error('offline'); } return response(body(page)); });
 render(<App />); await settle(); for (let page = 2; page <= 6; page++) await more();
 expect(screen.getByText('Title 5')).toBeTruthy(); expect(screen.queryByText('Title 6')).toBeNull(); expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
 fireEvent.click(screen.getByRole('button', { name: 'Try again' })); await settle();
 for (let page = 1; page <= 6; page++) expect(screen.getByText(`Title ${page}`)).toBeTruthy();
 await more(); for (let page = 1; page <= 7; page++) expect(screen.getByText(`Title ${page}`)).toBeTruthy();
 expect(globalThis.fetch.mock.calls.map(([url]) => pageOf(url))).toEqual([1, 2, 3, 4, 5, 6, 6, 7]);
});
it('bounds cold restore, restores known URL pages without refetch, and resets a new scope', async () => {
 navigation.url = '/browse?page=1000000&lang=te'; render(<App />);
 await waitFor(() => expect(screen.getByText('Title 5')).toBeTruthy()); expect(globalThis.fetch).toHaveBeenCalledTimes(5);
 await more(); expect(screen.getByText('Title 6')).toBeTruthy();
 await act(async () => navigation.go('/browse?page=2&lang=te'));
 expect(screen.getByText('Title 2')).toBeTruthy(); expect(screen.queryByText('Title 3')).toBeNull(); expect(globalThis.fetch).toHaveBeenCalledTimes(6);
 await act(async () => navigation.go('/browse?page=6&lang=te'));
 expect(screen.getByText('Title 6')).toBeTruthy(); expect(globalThis.fetch).toHaveBeenCalledTimes(6);
 await act(async () => navigation.go('/browse?page=6&lang=ta'));
 expect(screen.queryByText('Title 6')).toBeNull(); expect(screen.getByText('Title 1')).toBeTruthy();
 expect(globalThis.fetch.mock.calls.filter(([url]) => new URL(url, 'https://chitram.test').searchParams.get('lang') === 'ta').map(([url]) => pageOf(url))).toEqual([1,2,3,4,5]);
 const last = globalThis.fetch.mock.calls.at(-1)[0]; expect(new URL(last, 'https://chitram.test').searchParams.get('lang')).toBe('ta'); expect(pageOf(last)).toBe(5);
});
it('ignores an obsolete route reply and permits next successful route', async () => {
 let resolveOld;
 globalThis.fetch.mockImplementation(url => { const query = new URL(url, 'https://chitram.test').searchParams; if (query.get('lang') === 'te') return new Promise(resolve => { resolveOld = resolve; }); return Promise.resolve(response(body(1, 'success', [99]))); });
 navigation.url = '/browse?lang=te'; render(<App />); await settle();
 await act(async () => navigation.go('/browse?lang=ta')); expect(screen.getByText('Title 99')).toBeTruthy();
 await act(async () => resolveOld(response(body(1)))); expect(screen.queryByText('Title 1')).toBeNull(); expect(screen.getByText('Title 99')).toBeTruthy();
});
