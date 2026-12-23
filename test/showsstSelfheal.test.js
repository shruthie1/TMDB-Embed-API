'use strict';
const {test,beforeEach,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'showsst-heal-'));
process.env.UPSTREAM_BASES_FILE=path.join(dir,'heals.json');
const up=require('../utils/upstreamBase');
const cfg=require('../lib/selfheal/config');
const {explain}=require('../lib/selfheal/classify');
const {providerVerdict}=require('../lib/runtime/providerVerdict');
const real=global.fetch;
beforeEach(()=>{const stores=require('../utils/store');stores._setStore(stores.openStore(':memory:'));up._reset();fs.rmSync(process.env.UPSTREAM_BASES_FILE,{force:true});});
afterEach(()=>{global.fetch=real;up._reset();});
const response=(status,text='')=>({status,headers:{get:()=>null},text:async()=>text,body:{resume(){}}});
test('all retired API roots preserve HTTP410 and run host healing; missing title alone does not',async()=>{
 const s=require('../providers/showsst');
 for(const rootStatus of [410,200]){
  const calls=[];global.fetch=async u=>{calls.push(String(u));return new Response(null,{status:new URL(u).pathname==='/'?rootStatus:410});};
  await assert.rejects(s.getShowsstStreams(27205),e=>{
   assert.equal(e.status,410);assert.equal(e.errors.length,2);
   assert.equal(explain({message:e.message,status:e.status,base:e.hostFailure}).kind,rootStatus===410?'host':'drift');return true;
  });
  assert.equal(calls.length,4);assert.ok(calls.slice(2).every(u=>new URL(u).pathname==='/'));
 }
});
test('a blocked mirror is not converted to a host-move repair',async()=>{
 global.fetch=async u=>new Response(null,{status:new URL(u).host==='q.vidgold.vip'?403:410});
 await assert.rejects(require('../providers/showsst').getShowsstStreams(27205),e=>{
  assert.equal(e.status,403);assert.equal(e.hostFailure,false);assert.equal(explain(e).kind,'blocked');return true;
 });
});
test('explicit non-api hostname is discovered, pairing is pinned, saved, restored, and expires safely',async()=>{
 const seed='https://q.vidgold.vip',player='https://vidqueen.st',next='https://new.example';
 const page=player+'/embed/movie/27205';
 const f=async u=>String(u)===page?response(200,`<script>window.__vlApiBase="${next}"</script>`):response(200);
 const s=require('../providers/showsst');
 const verify=require('../providers/registry')._makeVerify(s.UPSTREAM,async()=>{
  assert.deepEqual(s._mirrors(),[{api:next,player}]);return [{url:'https://media.example/a.mp4'}];
 },{titleProven:async()=>true},require('../lib/selfheal/proof').createBudget());
 const result=await up.rediscover('showsst',{seed,player:page,verify},{fetch:f});
 assert.equal(result.applied,next);assert.equal(up.getPlayer('showsst',next),player);
 assert.equal(cfg.shared.snapshot().showsst.mirrors[0].api,next);
 up._reset();assert.equal(up.getBase('showsst',seed),next);assert.equal(up.getPlayer('showsst',next),player);
 assert.deepEqual(s._mirrors()[0],{api:next,player});
 const saved=structuredClone(require('../utils/store').getStore().healsGet(process.env.UPSTREAM_BASES_FILE));saved.showsst.base.checkedAt=1;saved.showsst.base.updatedAt=1;
 fs.writeFileSync(process.env.UPSTREAM_BASES_FILE,JSON.stringify(saved));require('../utils/store').getStore().healsPut(process.env.UPSTREAM_BASES_FILE,saved);up._reset();
 assert.equal(up.getBase('showsst',seed),seed);assert.equal(up.getPlayer('showsst',next),null);
 assert.notEqual(cfg.shared.snapshot().showsst.mirrors[0].api,next);
});
test('verification never falls through to a good configured mirror after its candidate fails',async()=>{
 const s=require('../providers/showsst');const calls=[];
 global.fetch=async u=>{calls.push(String(u));return new Response(null,{status:404});};
 await assert.rejects(up.withBase('showsst','https://bad.example',()=>s.getShowsstStreams(27205),'https://player.example'));
 assert.deepEqual(calls,['https://bad.example/movie?id=27205&mode=json&sources=s4']);
 assert.equal(s._mirrors()[0].api,'https://q.vidgold.vip');
});
test('malformed explicit declarations are ignored; a rejected candidate cannot change live config',async()=>{
 for(const value of ['http://unsafe.example','https://user:pass@unsafe.example','https://safe.example/path','https://safe.example/?key=x']){
  assert.deepEqual(await up.apiHostsFromPlayer('https://player.example/embed/movie/27205',{fetch:async()=>response(200,`window.__vlApiBase="${value}"`)}),[]);
 }
 const out=await up.rediscover('showsst',{seed:'https://q.vidgold.vip',player:'https://vidqueen.st/embed/movie/27205',verify:async()=>false},{fetch:async u=>response(200,String(u).includes('/embed/')?'window.__vlApiBase="https://rejected.example"':'')});
 assert.equal(out.applied,null);assert.equal(up.getBase('showsst','https://q.vidgold.vip'),'https://q.vidgold.vip');
});
test('current canary/breaker failures override historical hits, and a newer success clears that verdict',()=>{
 const h={hit:563,empty:0,error:13,timeout:0,consecutiveMisses:0,lastOkAt:100};
 const heal={state:'drift',lastRunAt:200,lastOkAt:100};
 assert.equal(providerVerdict(h,heal,300),'failing');
 assert.equal(providerVerdict({...h,lastOkAt:250},heal,300),'degraded');
 assert.equal(providerVerdict({...h,lastOkAt:250},{...heal,state:'ok',lastOkAt:250},300),'healthy');
 assert.equal(providerVerdict({...h,trippedUntil:500},null,300),'failing');
 assert.equal(providerVerdict({...h,lastErr:'HTTP410',consecutiveMisses:5},null,300),'failing');
 assert.equal(providerVerdict(null,heal,300),'failing');
});

test('real all-mirror410 error reaches the canary host healer and its next resolve succeeds',async()=>{
 const rows=new Map();const store={canaryGet:n=>rows.get(n),canaryPut:(n,p)=>{rows.set(n,{provider:n,...rows.get(n),...p});return rows.get(n);}};
 let repaired=false;let attempts=0;const kinds=[];const logs=[];
 global.fetch=async()=>new Response(null,{status:410});
 const s=require('../providers/showsst');
 const canary=require('../lib/selfheal/canary').createCanary({store,explain,providers:()=>[{name:'showsst',enabled:true,resolve:async()=>{attempts++;return repaired?[{url:'https://media.example/master.m3u8',languages:['Telugu']}]:s.getShowsstStreams(27205);}}],now:()=>1000,log:s=>logs.push(s),heal:async(_,kind)=>{kinds.push(kind);repaired=true;return {applied:true,how:'player-bundle'};}});
 await canary.tick();assert.deepEqual(kinds,['host'],logs.join('\n'));assert.ok(attempts>=2);assert.equal(store.canaryGet('showsst').state,'ok');
});

test('verified pairing overrides a configured secondary, survives restart and returning to the seed',async()=>{
 const s=require('../providers/showsst');const primary='https://q.vidgold.vip',secondary='https://m.vidgold.vip';
 const discover=async(api,player)=>up.rediscover('showsst',{seed:primary,player:player+'/embed/movie/27205',verify:async(candidate,ctx)=>up.withBase('showsst',candidate,async()=>{assert.deepEqual(s._mirrors()[0],{api,player});return true;},ctx.candidate.player)},{fetch:async(url,opts)=>response(200,opts?.method==='HEAD'?'':`window.__vlApiBase="${api}"`)});
 assert.equal((await discover(secondary,'https://changed-player.example')).applied,secondary);
 assert.deepEqual(s._mirrors()[0],{api:secondary,player:'https://changed-player.example'});
 up._reset();assert.deepEqual(s._mirrors()[0],{api:secondary,player:'https://changed-player.example'});
 assert.equal((await discover(primary,'https://changed-seed-player.example')).applied,primary);
 up._reset();assert.deepEqual(s._mirrors()[0],{api:primary,player:'https://changed-seed-player.example'});
 assert.equal(s._mirrors().filter(m=>m.api===primary).length,1);
});

test('nested fetch DNS/reset causes survive aggregation for canary classification',async()=>{
 const s=require('../providers/showsst');
 for(const [code,kind] of [['ENOTFOUND','host'],['ECONNRESET','down']]){
  global.fetch=async()=>{throw new TypeError('fetch failed',{cause:Object.assign(new Error(code),{code})});};
  await assert.rejects(s.getShowsstStreams(27205),e=>{assert.equal(explain(e).kind,kind);assert.equal(e.errors[0].cause.code,code);return true;});
 }
});

// 2026-12-19 check (docs/diagnostics/2026-12-19-showsst-check.md): a gate must
// read as blocked (wait), never as an HTML-on-the-API host move (rediscover).
test('a 2xx Cloudflare challenge page on every mirror is blocked, not a host move',async()=>{
 const page='<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>';
 global.fetch=async()=>new Response(page,{status:200,headers:{'content-type':'text/html; charset=UTF-8'}});
 await assert.rejects(require('../providers/showsst').getShowsstStreams(27205),e=>{
  const r=explain(e);assert.equal(r.kind,'blocked');assert.equal(e.hostFailure,false);return true;
 });
});
test('a cf-mitigated challenge header on a non-2xx answer is blocked',async()=>{
 global.fetch=async()=>new Response('<html></html>',{status:503,headers:{'content-type':'text/html','cf-mitigated':'challenge'}});
 await assert.rejects(require('../providers/showsst').getShowsstStreams(27205),e=>{assert.equal(explain(e).kind,'blocked');return true;});
});
test('a plain HTML page (parked host) on the API still reads as host, not blocked',async()=>{
 global.fetch=async()=>new Response('<!DOCTYPE html><html><body>parked</body></html>',{status:200,headers:{'content-type':'text/html'}});
 await assert.rejects(require('../providers/showsst').getShowsstStreams(27205),e=>{assert.equal(explain(e).kind,'host');return true;});
});

test('canary state empty (upstream-empty) shows its own verdict, not failing',()=>{
 const h={hit:563,empty:0,error:13,timeout:0,consecutiveMisses:0,lastOkAt:100};
 const heal={state:'empty',kind:'empty',lastRunAt:200,lastOkAt:100};
 assert.equal(providerVerdict(h,heal,300),'upstream-empty');
 assert.equal(providerVerdict(null,heal,300),'upstream-empty');
 // Rows served after the canary run: the request metrics decide.
 assert.equal(providerVerdict({...h,lastOkAt:250},heal,300),'healthy');
 // Current request failures, quarantine and an open breaker still win.
 assert.equal(providerVerdict({...h,lastErr:'HTTP410',consecutiveMisses:5},heal,300),'failing');
 assert.equal(providerVerdict({...h,trippedUntil:500},heal,300),'failing');
 assert.equal(providerVerdict(h,{...heal,quarantined:true},300),'quarantined');
});
