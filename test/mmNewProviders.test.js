'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
test('a partial child answer remains partial through the mirror wrapper',async()=>{
 const {resolveLinked}=require('../lib/mmhub/linkedResolver');
 const child=Object.assign([{url:'https://cdn.example/a.m3u8',audio:[{languageCode:'te'}]}],{upstreamError:'child timeout'});
 const rows=await resolveLinked('https://cine.example/embed',{tmdbId:'579974',type:'movie'},
  {provider:'cineverse',display:'Cineverse',seedText:'<iframe src="https://vidout.pages.dev/embed/579974"></iframe>',resolveService:async()=>child});
 assert.equal(rows.length,1);assert.deepEqual(rows[0].languages,['Telugu']);assert.ok(rows.upstreamError);
});
test('a quota on a later linked page keeps prior results and stops subsequent requests',async()=>{
 const {resolveLinked}=require('../lib/mmhub/linkedResolver');const calls=[];
 const rows=await resolveLinked('https://cine.example/embed',{tmdbId:'579974',type:'movie'},
  {provider:'cineverse',display:'Cineverse',seedText:'<iframe src="https://vidout.pages.dev/embed/579974"></iframe><iframe src="https://quota.example/embed"></iframe><iframe src="https://never.example/embed"></iframe>',
   resolveService:async()=>[{url:'https://cdn.example/a.m3u8',audio:[{languageCode:'te'}]}],read:async url=>{calls.push(url);return {status:429,text:'quota'};}});
 assert.equal(rows.length,1);assert.ok(rows.upstreamError);assert.deepEqual(calls,['https://quota.example/embed']);
});
test('Cineverse follows the supplied proxy unchanged and reuses a supported child service',async()=>{
 const {resolveLinked}=require('../lib/mmhub/linkedResolver');const calls=[];
 const row={url:'https://cdn.example/master.m3u8',audio:[{languageCode:'te',language:'Telugu',name:'Original'}],headers:{'User-Agent':'signing-UA'}};
 const result=await resolveLinked('https://cine.example/embed/movie/579974',{tmdbId:'579974',type:'movie'},
  {provider:'cineverse',display:'Cineverse',seedText:'<div class="srv-item" data-platform="vidrift" data-url="/proxy.php?p=vidrift&custom=1">Vidrift</div>',
   read:async url=>{calls.push(url);return {status:200,text:'<iframe src="https://embed.vidrift.net/embed/movie/579974"></iframe>'};},
   resolveService:async(name,ctx)=>{assert.equal(name,'vidrift');assert.equal(ctx.tmdbId,'579974');return [row];}});
 assert.deepEqual(calls,['https://cine.example/proxy.php?p=vidrift&custom=1']);
 assert.equal(result[0].provider,'cineverse');assert.deepEqual(result[0].languages,['Telugu']);
 assert.equal(result[0].headers['User-Agent'],'signing-UA');
});
test('shared mirror resolver detects cycles and keeps request-level reuse intact',async()=>{
 const c=require('../lib/mmhub/resolveContext');let n=0;
 const cache=new Map();const ctx={tmdbId:'579974',resolveService:name=>{if(!cache.has(name))cache.set(name,Promise.resolve().then(()=>{n++;return [{url:'https://cdn.example/m.m3u8'}];}));return cache.get(name);}};
 await c.run('cineverse',ctx,async()=>{await c.resolve('vidrift',ctx);await c.resolve('vidrift',ctx);await assert.rejects(()=>c.resolve('cineverse',ctx),/cycle/);});assert.equal(n,1);
});

test('mirror deadline preserves resolved tagged rows and the next lookup starts fresh',async()=>{
 const {resolveLinked}=require('../lib/mmhub/linkedResolver');
 const controller=new AbortController();const calls=[];
 const options={provider:'gdmirror',display:'GD mirror',signal:controller.signal,
  seedText:'<iframe src="https://vidout.pages.dev/embed/579974"></iframe><iframe src="https://slow.example/embed"></iframe>',
  resolveService:async()=>[{url:'https://cdn.example/master.m3u8',audio:[{languageCode:'te'}]}],
  read:async url=>{calls.push(url);controller.abort(new DOMException('budget spent','TimeoutError'));throw controller.signal.reason;}};
 const rows=await resolveLinked('https://gd.example/embed',{tmdbId:'579974',type:'movie'},options);
 assert.deepEqual(rows[0].languages,['Telugu']);assert.ok(rows.upstreamError);
 assert.deepEqual(calls,['https://slow.example/embed']);
 await assert.rejects(()=>resolveLinked('https://gd.example/embed',{tmdbId:'27205',type:'movie'},
  {...options,signal:undefined,seedText:'<p>No sources</p>'}),/no supported playable sources/);
});
test('viewer cancellation after a mirror result propagates and starts no following request',async()=>{
 const {resolveLinked}=require('../lib/mmhub/linkedResolver');const controller=new AbortController();let reads=0;
 await assert.rejects(()=>resolveLinked('https://gd.example/embed',{tmdbId:'579974',type:'movie'},
  {provider:'gdmirror',display:'GD mirror',signal:controller.signal,
   seedText:'<iframe src="https://vidout.pages.dev/embed/579974"></iframe><iframe src="https://slow.example/embed"></iframe>',
   resolveService:async()=>{controller.abort(new Error('viewer left'));return [{url:'https://cdn.example/master.m3u8',audio:[{languageCode:'te'}]}];},
   read:async()=>{reads++;return {status:200,text:''};}}),/viewer left/);
 assert.equal(reads,0);
});
test('catalog says title not listed -> GD mirror and Cineverse answer notListed, never an error; unknown catalog stays an error',async()=>{
 const gd=require('./fixtures/type-harness/gdmirror'),cv=require('./fixtures/type-harness/cineverse');
 const keep=[{...gd._deps},{...cv._deps}];
 const notListed={site:'https://mm.example',path:null,pattern:null,servers:[],notListed:true};
 // Cineverse asks its direct link first (docs section 7); here it is down, so
 // the page is asked after the failure. No call leaves the process.
 const down=async()=>{throw Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNREFUSED'}});};
 let pageReads=0;
 try{
  gd._reset();
  gd._deps.read=async()=>notListed;cv._deps.read=async()=>{pageReads++;return notListed;};
  cv._deps.fetchPage=down;cv._deps.resolveLinked=async()=>{throw new Error('not reached');};
  for(const r of [await gd.getGdMirrorStreams('857598'),await cv.getCineverseStreams('857598')]){
   assert.equal(r.notListed,true);assert.equal(r.length,0);
  }
  assert.equal(pageReads,1);
  // GD mirror needs the page for its key: no page, no answer. Cineverse
  // keeps its own direct error when the page is down too.
  gd._deps.read=async()=>null;cv._deps.read=async()=>null;
  await assert.rejects(()=>gd.getGdMirrorStreams('857598'),/catalog lookup unavailable/);
  await assert.rejects(()=>cv.getCineverseStreams('857598'),/fetch failed/);
 }finally{Object.assign(gd._deps,keep[0]);Object.assign(cv._deps,keep[1]);}
});
// Prod 2026-12-19: 7 gdmirror runs logged "returned 0 streams" with no reason.
// Say which empty it was: the catalogue has no page for the title, or the
// page lists no GD mirror server.
test('GD mirror says why it returned no rows',async()=>{
 const gd=require('./fixtures/type-harness/gdmirror');const keep={...gd._deps};const warn=console.warn,lines=[];
 console.warn=(l)=>lines.push(String(l));
 try{
  gd._deps.read=async()=>({site:'https://mm.example',path:null,servers:[],notListed:true});
  assert.equal((await gd.getGdMirrorStreams('1384528')).notListed,true);
  gd._deps.read=async()=>({site:'https://mm.example',path:'/movie/x',servers:[{name:'Vidbolt',url:'https://vidbolt.xyz/e/1'}]});
  assert.equal((await gd.getGdMirrorStreams('656908')).notListed,true);
 }finally{console.warn=warn;Object.assign(gd._deps,keep);}
 assert.ok(lines.some(l=>/\[gdmirror\] 1384528 not listed: MultiMovies catalogue has no page for the title/.test(l)),lines.join('\n'));
 assert.ok(lines.some(l=>/\[gdmirror\] 656908 not listed: MultiMovies page \/movie\/x has no GD mirror server/.test(l)),lines.join('\n'));
});
