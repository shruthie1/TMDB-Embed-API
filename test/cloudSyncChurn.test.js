'use strict';
// Prod 2026-12-19: provider-heals.json was rewritten every ~61 s with no change
// (about 1,440 local writes and 2,880 Supabase calls a day), a successful sync
// logged nothing, and an mmhub site heal that expired 2026-12-08 was still
// stored and still published.
const {test}=require('node:test');
const a=require('node:assert/strict');
const {openStore}=require('../utils/store');
const {createCloud,pruneExpired}=require('../lib/selfheal/cloudConfig');

const CREDS=()=>({url:'https://project.supabase.co',key:'secret'});
function quiet(fn){const w=console.warn,l=console.log,lines=[];console.warn=console.log=(...x)=>lines.push(x.join(' '));
 return Promise.resolve().then(fn).finally(()=>{console.warn=w;console.log=l;}).then(()=>lines);}
function setup({row,runtime=true,store=openStore(':memory:'),local=()=>({})}={}){
 const applied=[],calls={get:0,publish:0,observe:0};
 const c=createCloud({store,credentials:CREDS,builtin:()=>({version:7}),local,apply:(config,heals)=>applied.push({config,heals}),
  ...(runtime?{runtime:()=>({effective_config:{version:7},providers:[{name:'vidrift',enabled:true}]})}:{}),
  fetch:async(url,opts)=>{
   if(opts.method!=='POST'){calls.get++;return Response.json(row.value?[row.value]:[]);}
   const p=JSON.parse(opts.body);
   if(url.includes('observe_provider_runtime')){calls.observe++;return Response.json(true);}
   calls.publish++;row.value={revision:(row.value?.revision||0)+1,config:p.p_config,verified_heals:p.p_heals};return Response.json(row.value.revision);
  }});
 return {c,store,applied,calls,row};
}
const live=()=>({vidrift:{fields:{moviePath:{value:'/movie/{id}',how:'probe',verifiedAt:Date.now()}}}});

test('a fresh VM restores heals from Supabase once; unchanged polls apply, publish and observe nothing',async()=>{
 const heals=live();const row={value:{revision:3,config:{version:7},verified_heals:heals}};
 const s=setup({row});
 const lines=await quiet(async()=>{
  for(let i=0;i<5;i++) a.equal((await s.c.sync()).ok,true);
 });
 s.c.stop();
 a.equal(s.applied.length,1,'one local write for five unchanged polls');
 a.deepEqual(s.applied[0].heals,heals);
 a.equal(s.calls.publish,0);a.equal(s.calls.observe,1,'runtime observation only when it changed');
 a.equal(lines.filter(l=>l.startsWith('[selfheal-cloud] sync ok')).length,1,lines.join('\n'));
 // A real remote change is applied and logged.
 const next=live();next.vidrift.fields.moviePath.value='/m/{id}';
 row.value={...row.value,revision:4,verified_heals:next};
 const more=await quiet(()=>s.c.sync());
 a.equal(s.applied.length,2);a.deepEqual(s.applied[1].heals,next);
 a.equal(s.calls.observe,2,'new revision is observed');
 a.ok(more.some(l=>l.startsWith('[selfheal-cloud] sync ok rev=4')),more.join('\n'));
 s.c.stop();s.store.close();
});

test('a local heal still publishes and applies after quiet polls',async()=>{
 const row={value:{revision:1,config:{version:7},verified_heals:{}}};
 const s=setup({row});
 await quiet(async()=>{await s.c.sync();await s.c.sync();});
 a.equal(s.applied.length,1);
 const heal=live();s.c.enqueue(heal);
 await quiet(()=>s.c.sync());
 a.equal(s.calls.publish,1);a.deepEqual(row.value.verified_heals,heal);a.equal(s.c.status().pending,false);
 a.equal(s.applied.length,2);a.deepEqual(s.applied[1].heals,heal);
 s.c.stop();s.store.close();
});

test('pruneExpired drops fields past expiresAt; keeps live fields, fields without expiresAt and host bases',()=>{
 const now=Date.UTC(2026,11,19);
 const doc={
  mmhub:{fields:{site:{value:'https://m1.example',how:'publisher',verifiedAt:Date.UTC(2026,11,7,18),expiresAt:Date.UTC(2026,11,8,0,2)}}},
  vidrift:{base:{base:'https://embed.example',checkedAt:1},fields:{moviePath:{value:'/m',verifiedAt:now-1000}}},
  multimovies:{base:{base:'https://vidbolt.example'},fields:{token:{value:'t',verifiedAt:now-1000,expiresAt:now+1000}}},
 };
 const out=pruneExpired(doc,now);
 a.deepEqual(Object.keys(out).sort(),['multimovies','vidrift']);
 a.deepEqual(out.vidrift,doc.vidrift);a.deepEqual(out.multimovies,doc.multimovies);
 a.ok(doc.mmhub,'input not mutated');
});

test('an expired heal stored in Supabase is pruned before sync: published without it and applied without it',async()=>{
 const expired={value:'https://m1.example',how:'publisher',verifiedAt:Date.now()-12*864e5,expiresAt:Date.now()-11*864e5};
 const keep=live();
 const row={value:{revision:2,config:{version:7},verified_heals:{...keep,mmhub:{fields:{site:expired}}}}};
 const s=setup({row});
 await quiet(()=>s.c.sync());
 a.equal(s.calls.publish,1);a.deepEqual(row.value.verified_heals,keep);
 a.deepEqual(s.applied.at(-1).heals,keep);
 await quiet(()=>s.c.sync());
 a.equal(s.calls.publish,1,'no republish once pruned');a.equal(s.applied.length,1);
 s.c.stop();s.store.close();
});

test('restart: an expired heal in the local cache is pruned on load',async()=>{
 const store=openStore(':memory:');
 const expired={mmhub:{fields:{site:{value:'https://m1.example',verifiedAt:1,expiresAt:2}}}};
 store.healsPut('chitram-supabase-config',{config:{version:7},heals:expired,pending:null,seq:0,revision:1});
 const row={value:{revision:2,config:{version:7},verified_heals:{}}};
 const s=setup({row,store,local:()=>expired});
 await quiet(async()=>{s.c.start();await s.c.sync();});
 a.deepEqual(s.applied[0].heals,{},'start applies the pruned cache');
 a.equal(s.applied.length,1,'cloud agrees; no second write');
 a.equal(s.c.status().pending,false);
 s.c.stop();store.close();
});

test('a just-published document read back with jsonb key order is not applied again',async()=>{
 const row={value:{revision:1,config:{version:7},verified_heals:{}}};
 const s=setup({row});
 s.c.enqueue({b:{fields:{x:{value:'1',verifiedAt:Date.now()}}},a:{fields:{y:{value:'2',verifiedAt:Date.now()}}}});
 await quiet(()=>s.c.sync());
 a.equal(s.applied.length,1);
 const h=row.value.verified_heals;row.value={...row.value,verified_heals:{a:h.a,b:h.b}};
 await quiet(()=>s.c.sync());
 a.equal(s.applied.length,1,'reordered keys are the same document');a.equal(s.calls.publish,1);
 s.c.stop();s.store.close();
});
