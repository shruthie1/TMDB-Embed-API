'use strict';
// Nexus extract shape seen live 2026-12-23 (579974, from VM1 and the laptop):
// server "multi-audio" type mp4, one progressive file per audio track. The
// decoded urls point at *.workers.dev/<sub>/<path>?sign&t, and every such
// worker answers 200 "OK" (2 bytes). The same path on <sub>.hakunaymatata.com
// with the server's Referer answers 206 video/mp4 (ftypisom); without the
// Referer it answers 429.
const test=require('node:test');
const assert=require('node:assert/strict');
const nexus=require('../providers/nexus');
const original={...nexus._deps};
test.afterEach(()=>{Object.assign(nexus._deps,original);nexus._reset();});
const KEY='nexus-super-secret-key-999';
const enc=(s)=>Buffer.from(s,'utf8').map((b,i)=>b^KEY.charCodeAt(i%KEY.length)).toString('hex');
const worker=(sub,path)=>`https://gentle-feather.acct.workers.dev/${sub}/${path}?sign=abc&t=1798003174`;
function extract(){
 return {success:true,servers:[{id:'multi-audio',name:'Multi-Audio',type:'mp4',quality:'360p',headers:{Referer:'https://mzfi.me/'},
  url:enc(worker('bcdnxw','bt/hindi.mp4')),
  audioTracks:[
   {label:'Hindi',url:enc(worker('bcdnxw','bt/hindi.mp4'))},
   {label:'Telugu (Original)',url:enc(worker('bcdnxw','bt/telugu-orig.mp4'))},
   {label:'Telugu',url:enc(worker('bcdnxw','tran-audio/20250627/telugu.mp4'))},
   {label:'Russian',url:enc(worker('bcdnxw','resource/russian.mp4'))},
  ]}]};
}
function stub({refuse=new Set(),workerAlive=false}={}){
 const calls=[];
 nexus._deps.catalog=async()=>({servers:[{name:'Nexus',url:'https://nexus.example/movie/579974'}]});
 nexus._deps.read=async(url,options={})=>{calls.push({url,options});
  if(options.method==='POST')return {status:200,text:'1:{"token":"t","nonce":"n","timestamp":1}'};
  if(url.includes('/api/extract?'))return {status:200,text:JSON.stringify(extract())};
  const u=new URL(url);
  if(u.hostname.endsWith('.workers.dev'))return workerAlive?{status:206,text:'\0\0\0\x20ftypisom'}:{status:200,text:'OK'};
  if(u.hostname==='bcdnxw.hakunaymatata.com'){
   if(options.headers?.Referer!=='https://mzfi.me/')return {status:429,text:'<html>429</html>'};
   if([...refuse].some(x=>u.pathname.includes(x)))return {status:403,text:'forbidden'};
   return {status:206,text:'\0\0\0\x20ftypisom'};
  }
  return {status:404,text:''};
 };
 return calls;
}

test('mp4 audio tracks become one file row each, on the file CDN, with the language kept',async()=>{
 const calls=stub();
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.equal(rows.length,4);
 for(const r of rows){
  assert.equal(new URL(r.url).hostname,'bcdnxw.hakunaymatata.com');
  assert.match(r.url,/\?sign=abc&t=1798003174$/);
  assert.equal(r.container,'mp4');assert.equal(r.provider,'nexus');assert.equal(r.quality,'360p');
  assert.equal(r.headers.Referer,'https://mzfi.me/');assert.ok(r.headers['User-Agent']);
 }
 const byLabel=Object.fromEntries(rows.map(r=>[r.audio[0].name,r]));
 assert.deepEqual(byLabel['Telugu (Original)'].languages,['Telugu']);
 assert.deepEqual(byLabel['Telugu'].languages,['Telugu']);
 assert.equal(new URL(byLabel['Telugu'].url).pathname,'/tran-audio/20250627/telugu.mp4');
 assert.deepEqual(byLabel['Hindi'].languages,['Hindi']);
 assert.deepEqual(byLabel['Russian'].languages,['Russian']);
 assert.match(byLabel['Telugu (Original)'].title,/Telugu \(Original\)/);
 // First bytes were checked with the server's Referer, by Range.
 const checks=calls.filter(c=>new URL(c.url).hostname.endsWith('hakunaymatata.com'));
 assert.equal(checks.length,4);
 for(const c of checks)assert.match(c.options.headers.Range,/^bytes=0-/);
});

test('a track whose file is refused is left out with the reason; a CDN refusal does not park Nexus',async()=>{
 stub({refuse:new Set(['russian'])});
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.equal(rows.length,3);
 assert.ok(!rows.some(r=>r.audio[0].name==='Russian'));
 assert.match(rows.upstreamError,/Nexus file/);
 // Next call is not in cooldown.
 const again=await nexus.getNexusStreams('579974','movie');
 assert.equal(again.length,3);
});

test('when the file CDN refuses but the listed worker url serves bytes, the worker url is kept',async()=>{
 stub({refuse:new Set(['hindi','telugu','russian']),workerAlive:true});
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.equal(rows.length,4);
 for(const r of rows)assert.match(new URL(r.url).hostname,/\.workers\.dev$/);
});

test('a worker that answers 200 "OK" is never a row',async()=>{
 stub({refuse:new Set(['hindi','telugu','russian'])});
 // Every listed file dropped by the CDN check: dropped-all (file-cdn), not rows.
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.equal(rows.length,0);
 assert.equal(rows.drops.state,'dropped-all');
});
