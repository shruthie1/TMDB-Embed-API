import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
let resolveOld, search;
beforeEach(() => {
 vi.useFakeTimers(); window.history.replaceState(null,'','/search');
 document.body.innerHTML = '<form id="searchForm"><input id="searchInput" /></form><div id="resultsGrid"></div><div id="resultsHeading"></div><div id="stateBlock"></div>';
 search = vi.fn().mockImplementationOnce(() => new Promise(r => {resolveOld=r;})).mockResolvedValue({results:[{title:'New'}]});
 window.ChitramAPI={search,dedupe:x=>x,cardHtml:x=>`<a>${x.title}</a>`,skeletonCards:()=>'<span>Loading</span>',esc:x=>x};
 new Function(readFileSync('../public/search.js','utf8'))();
});
afterEach(() => { vi.useRealTimers(); document.body.innerHTML=''; delete window.ChitramAPI; });
it('clear invalidates an old reply and the next search succeeds', async () => {
 const input=document.getElementById('searchInput'); const form=document.getElementById('searchForm');
 input.value='old';form.dispatchEvent(new Event('submit',{cancelable:true}));
 input.value='';input.dispatchEvent(new Event('input'));
 resolveOld({results:[{title:'Old'}]});await Promise.resolve();await Promise.resolve();
 expect(document.getElementById('resultsGrid').textContent).toBe('');
 input.value='new';form.dispatchEvent(new Event('submit',{cancelable:true}));await Promise.resolve();await Promise.resolve();
 expect(document.getElementById('resultsGrid').textContent).toBe('New');
});
