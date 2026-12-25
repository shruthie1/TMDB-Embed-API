import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
const mocks = vi.hoisted(() => ({ row: vi.fn(), similar: vi.fn(), seeds: [] }));
vi.mock('../../lib/api', () => ({ fetchRow: mocks.row, fetchSimilar: mocks.similar, fetchTitleFull: vi.fn() }));
vi.mock('../../lib/prefetch', () => ({ warmContinueWatching() {} }));
vi.mock('../../lib/progress', () => ({ getContinueWatching: () => [], getSeeds: () => mocks.seeds, getFinishedMovieKeys: () => new Set(), PROGRESS_EVENT: 'chitram:progress' }));
vi.mock('../../components/Hero', () => ({ default: ({loading}) => <div>{loading ? 'Hero loading' : 'Hero settled'}</div> }));
vi.mock('../../components/Row', () => ({ Row: ({label,titles,error,onRetry}) => <section aria-label={label}><h2>{label}</h2>{titles.map(t => <span key={t.tmdbId}>{t.title}</span>)}{error && <button onClick={onRetry}>Retry {label}</button>}</section> }));
import Home from '../../app/page';
import { cacheHomeRow, clearHome, patchHome, HOME_TTL_MS } from '../../lib/homeCache';
import { prefsQuery, getPrefs, savePrefs } from '../../lib/prefs';
const titles = (prefix, base=1) => Array.from({length:8}, (_,i) => ({ tmdbId:base+i, mediaType:'movie', title:`${prefix} ${i}`, backdrop:'/x.jpg' }));
const ok = values => ({ok:true, body:{titles:values,status:'success'}});
const flush = async () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
beforeEach(() => {
 localStorage.clear(); clearHome(); mocks.seeds=[]; mocks.row.mockReset(); mocks.similar.mockReset();
 localStorage.setItem('chitram:prefs:v1', JSON.stringify({langs:['te']}));
 mocks.row.mockResolvedValue(ok([])); mocks.similar.mockResolvedValue(ok([]));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it('a delayed initial rail cannot overwrite a newer successful retry', async () => {
 const query = prefsQuery(getPrefs());
 cacheHomeRow(query,'top10',titles('Saved'),{fetchedAt:Date.now()-HOME_TTL_MS-1});
 patchHome(query,{rowErrors:{top10:'offline'}});
 let resolveOld; let calls=0;
 mocks.row.mockImplementation(kind => kind !== 'top10' ? Promise.resolve(ok([])) : ++calls === 1
   ? new Promise(resolve => {resolveOld=resolve;}) : Promise.resolve(ok(titles('New',100))));
 render(<Home/>); await flush();
 fireEvent.click(screen.getByRole('button',{name:'Retry Top 10 in your languages'})); await flush();
 expect(screen.getByText('New 0')).toBeTruthy();
 await act(async () => resolveOld(ok(titles('Old',200))));
 expect(screen.queryByText('Old 0')).toBeNull(); expect(screen.getByText('New 0')).toBeTruthy();
});
it('preference generation rejects old replies and a degraded empty rail settles the hero', async () => {
 let resolveOld;
 mocks.row.mockImplementation((kind,{query}) => {
   if(query.includes('te') && kind==='top10') return new Promise(r => {resolveOld=r;});
   return Promise.resolve(kind==='top10' ? {ok:true,body:{titles:[],status:'degraded'}} : ok([]));
 });
 render(<Home/>); await flush();
 act(() => savePrefs({langs:['ta']})); await flush();
 expect(screen.getByText('Hero settled')).toBeTruthy();
 await act(async () => resolveOld(ok(titles('Wrong language'))));
 expect(screen.queryByText('Wrong language 0')).toBeNull();
});
it('removes the old personalized rail if a new seed fails, then recovers on next resume', async () => {
 mocks.seeds=[{mediaType:'movie',tmdbId:11,title:'Seed one'}];
 mocks.similar.mockResolvedValueOnce(ok(titles('Recommendation',400)));
 render(<Home/>); await flush();
 expect(screen.getByText('Because you watched Seed one')).toBeTruthy();
 mocks.seeds=[{mediaType:'movie',tmdbId:22,title:'Seed two'}];
 mocks.similar.mockResolvedValueOnce({ok:false,status:503});
 act(() => window.dispatchEvent(new Event('chitram:progress'))); await flush();
 expect(screen.queryByText('Because you watched Seed one')).toBeNull();
 mocks.similar.mockResolvedValueOnce(ok(titles('Recovered',500)));
 act(() => window.dispatchEvent(new Event('focus'))); await flush();
 expect(screen.getByText('Because you watched Seed two')).toBeTruthy();
 expect(screen.getByText('Recovered 0')).toBeTruthy();
});

it('a retry fills a queued rail before its worker starts, without an obsolete second request', async () => {
 const query=prefsQuery(getPrefs());
 cacheHomeRow(query,'genre-35',titles('Saved comedy',700),{fetchedAt:Date.now()-HOME_TTL_MS-1});
 patchHome(query,{rowErrors:{'genre-35':'offline'}});
 const pending=[];
 mocks.row.mockImplementation((kind,opts) => {
   if(opts.force) return Promise.resolve(ok(titles('Repaired comedy',800)));
   // The first five remote rails hold all five workers, so Comedy stays queued.
   if(['recent','series','top10','genre-28','genre-53'].includes(kind)) return new Promise(r=>pending.push(r));
   return Promise.resolve({ok:false,status:503});
 });
 render(<Home/>);await flush();
 fireEvent.click(screen.getByRole('button',{name:'Retry Comedy'}));await flush();
 expect(screen.getByText('Repaired comedy 0')).toBeTruthy();
 await act(async()=>{pending.forEach(r=>r(ok([])));});await flush();
 expect(mocks.row.mock.calls.filter(([k])=>k==='genre-35')).toHaveLength(1);
 expect(screen.getByText('Repaired comedy 0')).toBeTruthy();
});

it('requests the hero, then Top 10, and no per-language rails (2026-12-20 home slim)', async () => {
 render(<Home/>); await flush();
 const kinds = mocks.row.mock.calls.map(([k]) => k);
 expect(kinds.slice(0, 2)).toEqual(['hero', 'top10']);
 expect([...new Set(kinds)].sort()).toEqual(['genre-28','genre-35','genre-53','hero','recent','series','top10','upcoming']);
});
