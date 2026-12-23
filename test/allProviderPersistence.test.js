'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'all-provider-heals-'));
process.env.UPSTREAM_BASES_FILE=path.join(dir,'heals.json');
const up=require('../utils/upstreamBase'),cloud=require('../lib/selfheal/cloudConfig');
test('verified host/key/path/catalog producers share the durable snapshot and queue; drops and cloud restore preserve siblings',async()=>{
 const enqueue=cloud.enqueue,queue=[];cloud.enqueue=doc=>queue.push(structuredClone(doc));
 try {
  // A redirect is a candidate only to a same-brand sibling (lib/selfheal/redirectMove.js).
  const result=await up.rediscover('castletv',{seed:'https://castle.com',verify:async u=>u==='https://castle.net'},
   {fetch:async()=>({status:301,headers:{get:k=>k==='location'?'https://castle.net':null}})});
  a.equal(result.applied,'https://castle.net');
  up.setField('vidrock','key','synthetic-public-key','bundle');
  up.setField('onetouchtv','iv','synthetic-public-iv','bundle');
  up.setField('vidrift','moviePath','/movie/{id}','titlepage');
  up.setField('mmhub','site','https://m1.multimovies.bar','publisher',undefined,{evidence:{publisher:'https://multimovies.wtf/'}});
  const doc=queue.at(-1);
  a.equal(doc.castletv.base.base,'https://castle.net');a.equal(doc.vidrock.fields.key.value,'synthetic-public-key');
  a.equal(doc.onetouchtv.fields.iv.value,'synthetic-public-iv');a.equal(doc.vidrift.fields.moviePath.value,'/movie/{id}');
  a.equal(doc.mmhub.fields.site.evidence.publisher,'https://multimovies.wtf/');
  // 2026-12-23: SQLite is the local copy; the JSON file is no longer written.
  a.deepEqual(require('../utils/store').getStore().healsGet(process.env.UPSTREAM_BASES_FILE),doc);a.equal(fs.existsSync(process.env.UPSTREAM_BASES_FILE),false);
  up.dropField('vidrift','moviePath');a.equal(queue.at(-1).vidrift,undefined);a.ok(queue.at(-1).vidrock);
  const count=queue.length;up.replaceFromCloud(doc);a.equal(queue.length,count);a.equal(up.getField('vidrift','moviePath').value,'/movie/{id}');
 } finally {cloud.enqueue=enqueue;fs.rmSync(dir,{recursive:true,force:true});}
});
