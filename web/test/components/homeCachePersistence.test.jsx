import { it, expect, vi, beforeEach } from 'vitest';
beforeEach(()=>{localStorage.clear();vi.resetModules();});
it('ignores malformed/timeless/future snapshots and the next successful write works', async()=>{
 const title={tmdbId:1,mediaType:'movie',title:'One'};
 localStorage.setItem('chitram:home:v2',JSON.stringify({version:2,query:'te',data:{recent:[title],series:'bad',top10:[title]},rowMeta:{recent:null,series:{fetchedAt:Date.now(),expiresAt:Date.now()+1000},top10:{fetchedAt:Date.now()+999999,expiresAt:Date.now()+9999999}}}));
 const cache=await import('../../lib/homeCache');
 expect(cache.readHome('te').data).toEqual({});
 cache.cacheHomeRow('te','recent',[title]);
 expect(cache.readHome('te').fresh.recent).toBe(true);
 expect(cache.readHome('te').data.recent).toEqual([title]);
});
it('restores valid durable last-good without renewing source timestamps',async()=>{
 const observed=Date.now()-7*3600e3;
 localStorage.setItem('chitram:home:v2',JSON.stringify({version:2,query:'te',data:{recent:[{tmdbId:1,mediaType:'movie',title:'One'}],timeless:[]},rowMeta:{recent:{fetchedAt:observed,expiresAt:observed+6*3600e3}}}));
 const cache=await import('../../lib/homeCache');
 expect(cache.readHome('te').fresh.recent).toBe(false);
 expect(cache.readHome('te').data.timeless).toBeUndefined();
 cache.patchHome('te',{recs:[],data:{continue:[]}});
 expect(cache.readHome('te').rowMeta.recent.fetchedAt).toBe(observed);
});
