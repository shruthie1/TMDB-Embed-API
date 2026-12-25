'use strict';
const SHIPPED=require('../routes/resolve-config.json').version;
const {test}=require('node:test');
const a=require('node:assert/strict');
const {openStore}=require('../utils/store');
const {createCloud}=require('../lib/selfheal/cloudConfig');
function setup(over={}) {
 const store=over.store||openStore(':memory:'); const applied=[],requests=[];
 let row=null,fail=false,conflict=false;
 const c=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'test-service-secret'}),
  builtin:()=>({version:7,mmhub:{site:'https://m1.multimovies.bar'}}),local:()=>({}),
  apply:(config,heals)=>applied.push({config,heals}),applyConfig:()=>{},
  fetch:async(url,opts)=>{
   requests.push({url,opts});a.equal(opts.redirect,'error');
   if(fail) throw new Error('network with test-service-secret');
   if(opts.method!=='POST') return Response.json(row?[row]:[]);
   const p=JSON.parse(opts.body);if(conflict) return Response.json(0);
   row={revision:(row?.revision||0)+1,config:p.p_config,verified_heals:p.p_heals};return Response.json(row.revision);
  },...over});
 return {c,store,applied,requests,setRow:r=>row=r,fail:v=>fail=v,conflict:v=>conflict=v};
}
test('separate Chitram endpoints only; no stream tokens or service credential in persisted state',async()=>{
 const s=setup();const doc={mmhub:{fields:{site:{value:'https://m1.multimovies.bar',how:'publisher',verifiedAt:123}}}};
 s.c.enqueue(doc);a.equal((await s.c.sync()).ok,true);s.c.stop();
 a.deepEqual(s.applied[0].heals,doc);a.equal(s.c.status().pending,false);
 a.ok(s.requests.every(r=>r.url.includes('chitram_')));
 a.equal(JSON.stringify(s.store.healsGet('chitram-supabase-config')).includes('test-service-secret'),false);
 s.store.close();
});
test('outage keeps durable outbox and last good settings; next sync retries successfully',async()=>{
 const s=setup();s.c.enqueue({vidrift:{base:{base:'https://embed.example'}}});s.fail(true);
 a.equal((await s.c.sync()).ok,false);a.equal(s.c.status().pending,true);a.equal(s.applied.length,0);
 s.fail(false);a.equal((await s.c.sync()).ok,true);a.equal(s.c.status().pending,false);s.c.stop();s.store.close();
});
test('revision conflict keeps pending data; a subsequent successful sync clears it',async()=>{
 const s=setup();s.c.enqueue({});s.conflict(true);a.equal((await s.c.sync()).ok,false);a.equal(s.c.status().pending,true);
 s.conflict(false);a.equal((await s.c.sync()).ok,true);a.equal(s.c.status().pending,false);s.c.stop();s.store.close();
});
test('single flight and a newer local finding during HTTP are not cleared by the old response',async()=>{
 let release;const wait=new Promise(r=>release=r);let count=0;
 const s=setup({fetch:async(_url,opts)=>{count++;if(opts.method==='POST'){await wait;return Response.json(count);}return Response.json([]);}});
 s.c.enqueue({old:{fields:{site:{value:'old',verifiedAt:1}}}});const first=s.c.sync();a.equal(first,s.c.sync());
 await new Promise(r=>setImmediate(r));s.c.enqueue({new:{fields:{site:{value:'new',verifiedAt:2}}}});release();await first;
 a.equal(s.c.status().pending,true);a.deepEqual(s.store.healsGet('chitram-supabase-config').pending.new.fields.site.value,'new');
 s.c.stop();s.store.close();
});
test('cloud settings survive process reconstruction and malformed remote data cannot replace them',async()=>{
 const store=openStore(':memory:');store.healsPut('chitram-supabase-config',{config:{version:SHIPPED,mmhub:{site:'https://good.example'}},heals:{},pending:null,seq:0,revision:4});
 const applied=[];const c=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),apply:(cfg)=>applied.push(cfg),fetch:async()=>Response.json([{revision:0,config:[],verified_heals:{}}])});
 c.start();await c.sync();a.equal(applied[0].mmhub.site,'https://good.example');a.equal(applied.length,1);a.equal(c.status().revision,4);c.stop();store.close();
});

test('rebase preserves sibling and newer cloud findings, applies local drops, and does not resurrect cloud drops',()=>{
 const {mergeHeals}=require('../lib/selfheal/cloudConfig');
 const old={value:'old',verifiedAt:1},fresh={value:'fresh',verifiedAt:3},local={value:'local',verifiedAt:2};
 const base={mmhub:{fields:{site:old,searchPath:old}},vidrift:{fields:{moviePath:old}}};
 const next={mmhub:{fields:{site:local}},vidrift:{fields:{moviePath:old}}};
 const remote={mmhub:{fields:{site:fresh,searchPath:old}},hubcloud:{fields:{base:fresh}}};
 a.deepEqual(mergeHeals(base,next,remote),{mmhub:{fields:{site:fresh}},hubcloud:{fields:{base:fresh}}});
});

test('failed local apply cannot advance durable checkpoint; restart accepts remote findings instead of replaying stale local state',async()=>{
 const store=openStore(':memory:');const old={vidrift:{fields:{moviePath:{value:'old',verifiedAt:1}}}},fresh={vidrift:{fields:{moviePath:{value:'new',verifiedAt:3}}}};
 store.healsPut('chitram-supabase-config',{config:{version:SHIPPED},heals:old,pending:null,seq:0,revision:1});
 const remote=()=>Response.json([{revision:2,config:{version:SHIPPED},verified_heals:fresh}]);
 const bad=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),local:()=>old,fetch:remote,apply:()=>{throw new Error('disk unavailable');}});
 a.equal((await bad.sync()).ok,false);a.deepEqual(store.healsGet('chitram-supabase-config').heals,old);bad.stop();
 const applied=[];const good=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),local:()=>old,fetch:remote,apply:(_c,h)=>applied.push(h)});
 good.start();await good.sync();a.deepEqual(applied.at(-1),fresh);a.equal(good.status().pending,false);good.stop();store.close();
});
test('cached lower-version cloud config cannot downgrade a newer build while offline',async()=>{
 const store=openStore(':memory:');store.healsPut('chitram-supabase-config',{config:{version:6,mmhub:{site:'https://old.example'}},heals:{},pending:null,seq:0,revision:1});
 const applied=[];const c=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),builtin:()=>({version:7,mmhub:{site:'https://new.example'}}),local:()=>({}),apply:cfg=>applied.push(cfg),fetch:async()=>{throw new Error('offline');}});
 c.start();await c.sync();a.equal(applied[0].mmhub.site,'https://new.example');c.stop();store.close();
});

test('store failure cannot prevent API startup; a later retry succeeds',async()=>{
 const memory=openStore(':memory:');let fail=true,applied=0;
 const store={healsGet:k=>{if(fail)throw new Error('read-only');return memory.healsGet(k);},healsPut:(k,v)=>memory.healsPut(k,v)};
 const c=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),local:()=>({}),fetch:async()=>Response.json([{revision:1,config:{version:SHIPPED},verified_heals:{}}]),apply:()=>applied++});
 a.doesNotThrow(()=>c.start());await c.sync();fail=false;a.equal((await c.sync()).ok,true);a.equal(applied,1);c.stop();memory.close();
});

test('cloud enable changes reach both provider list and lookup; local user disable still wins',()=>{
 const c=require('../lib/selfheal/config'),r=require('../providers/registry'),{config}=require('../utils/config');
 const original=config.enableHubcloudProvider;config.enableHubcloudProvider=true;
 try {
  c.shared.setCloud({version:SHIPPED,hubcloud:{enabled:false}});
  a.equal(r.listProviders().find(p=>p.name==='hubcloud').enabled,false);a.equal(r.getProvider('hubcloud').enabled,false);
  c.shared.setCloud({version:SHIPPED,hubcloud:{enabled:true}});a.equal(r.getProvider('hubcloud').enabled,true);
  config.enableHubcloudProvider=false;a.equal(r.getProvider('hubcloud').enabled,false);
 } finally {config.enableHubcloudProvider=original;c.shared.setCloud(null);}
});

test('two syncs preserve cloud-only siblings when a local finding arrives during the first POST',async()=>{
 const entry=v=>({fields:{site:{value:v,verifiedAt:1}}});const store=openStore(':memory:');
 let row={revision:1,config:{version:7},verified_heals:{remote:entry('R')}},release,first=true,local={a:entry('A')};
 const gate=new Promise(r=>release=r);
 const c=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),builtin:()=>({version:7}),local:()=>local,apply:(_cfg,h)=>local=structuredClone(h),fetch:async(_url,opts)=>{
  if(opts.method!=='POST')return Response.json([row]);
  const payload=JSON.parse(opts.body);if(first){first=false;await gate;}
  row={revision:row.revision+1,config:payload.p_config,verified_heals:payload.p_heals};return Response.json(row.revision);
 }});
 c.enqueue(local);const one=c.sync();await new Promise(r=>setImmediate(r));local={...local,b:entry('B')};c.enqueue(local);release();await one;
 a.ok(local.remote);a.ok(local.b);await c.sync();a.deepEqual(Object.keys(row.verified_heals).sort(),['a','b','remote']);a.equal(c.status().pending,false);c.stop();store.close();
});

test('runtime snapshot failure retains successful config sync and retries observation on next sync without republishing',async()=>{
 const store=openStore(':memory:');let revision=1,fail=true,publishes=0,observations=0,captures=0;
 const c=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),builtin:()=>({version:7}),local:()=>({}),apply:()=>{},
 runtime:()=>{captures++;return {effective_config:{version:7,vidrift:{bases:['https://effective.example']}},providers:[{name:'vidrift',enabled:true}]};},
 fetch:async(url,opts)=>{
  if(opts.method!=='POST')return Response.json([{revision,config:{version:7},verified_heals:{}}]);
  const body=JSON.parse(opts.body);
  if(url.includes('observe_provider_runtime')){observations++;a.equal(body.p_expected_revision,revision);a.equal(body.p_effective_config.vidrift.bases[0],'https://effective.example');return Response.json(!fail);}
  publishes++;return Response.json(++revision);
 }});
 c.enqueue({});a.equal((await c.sync()).ok,false);a.equal(c.status().pending,false);a.equal(c.status().revision,2);
 fail=false;a.equal((await c.sync()).ok,true);a.equal(publishes,1);a.equal(observations,2);a.equal(captures,2);c.stop();store.close();
});
test('new heal during runtime capture remains queued for the next successful publication',async()=>{
 const store=openStore(':memory:');let revision=1,enqueue=true;
 const c=createCloud({store,credentials:()=>({url:'https://project.supabase.co',key:'secret'}),builtin:()=>({version:7}),local:()=>({}),apply:()=>{},
 runtime:()=>{if(enqueue){enqueue=false;c.enqueue({vidrift:{fields:{moviePath:{value:'/new/{id}',verifiedAt:1}}}});}return {effective_config:{version:7},providers:[]};},
 fetch:async(url,opts)=>{if(opts.method!=='POST')return Response.json([{revision,config:{version:7},verified_heals:{}}]);return Response.json(url.includes('observe_provider_runtime')?true:++revision);}});
 await c.sync();a.equal(c.status().pending,true);await c.sync();a.equal(c.status().pending,false);a.equal(revision,2);c.stop();store.close();
});
