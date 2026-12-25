'use strict';
// Audit 2026-12-23, measured live:
// - Srimathi (1737773): MultiMovies has no page, so Nexus returned 0 rows.
//   The same extract on www.moviesnexus.fun answered a Multi-Audio mp4
//   server with "Telugu (Original)" and "Telugu" tracks (2 rows).
// - Every extract server carries `subtitles` [{url,label,lang,kind,default}]
//   (RRR: 19 per server on subs5.strem.io, SRT, CORS *). Rows had [].
// - RRR Multi-Audio says quality "360p"; the files' tkhd (inside the 1 KiB
//   head read already made) say 910x480 (Telugu), 864x360, 1280x720 ...
// - A title Nexus does not have: extract HTTP 502
//   {"success":false,"error":"Backend server error: error code: 1016\n"}
//   (1000000 and 1999999999, ~7.5 s each).
const test=require('node:test');
const assert=require('node:assert/strict');
const nexus=require('../providers/nexus');
const original={...nexus._deps};
test.afterEach(()=>{Object.assign(nexus._deps,original);nexus._reset();});
// In-memory header book: tests never touch the real SQLite store.
const {createHeaderBook}=require('../lib/selfheal/headerProfile');
function memBook(){const m=new Map();return createHeaderBook({store:{selfhealHeaderGet:(h)=>m.get(h)||null,selfhealHeaderPut:(r)=>m.set(r.host,r)},log:()=>{}});}
test.beforeEach(()=>{nexus._deps.headerBook=(()=>{const b=memBook();return ()=>b;})();});
const KEY='nexus-super-secret-key-999';
const enc=(s)=>Buffer.from(s,'utf8').map((b,i)=>b^KEY.charCodeAt(i%KEY.length)).toString('hex');
const worker=(sub,path)=>`https://gentle-feather.acct.workers.dev/${sub}/${path}?sign=abc&t=1798003174`;

// ftyp + moov + mvhd + trak + tkhd (version 0) with width x height, as bytes.
function mp4Head(width,height,{audioFirst=false}={}){
 const box=(type,body)=>{const b=Buffer.alloc(8+body.length);b.writeUInt32BE(8+body.length,0);b.write(type,4,'latin1');body.copy(b,8);return b;};
 const tkhd=(w,h)=>{const body=Buffer.alloc(84);body.writeUInt32BE(0,0);body.writeUInt32BE(w*65536,76);body.writeUInt32BE(h*65536,80);return box('tkhd',body);};
 const ftyp=box('ftyp',Buffer.from('isom\0\0\x02\0isomiso2avc1mp41','latin1'));
 const traks=[box('trak',tkhd(width,height))];
 if(audioFirst)traks.unshift(box('trak',tkhd(0,0)));
 const moov=box('moov',Buffer.concat([box('mvhd',Buffer.alloc(100)),...traks]));
 return Buffer.concat([ftyp,moov]).toString('latin1');
}
const SUBS=[
 {url:'https://subs5.strem.io/en/download/file/1',label:'English',lang:'en',kind:'subtitles',default:true},
 {url:enc('https://subs5.strem.io/en/download/file/2'),label:'Telugu',lang:'te',kind:'subtitles',default:false},
 {url:'https://subs5.strem.io/en/download/file/3',label:'Portuguese (BR)',lang:'po',kind:'subtitles',default:false},
 {url:'https://subs5.strem.io/en/download/file/4',label:'Other',lang:'ms',kind:'subtitles',default:false},
 {url:'https://subs5.strem.io/en/download/file/1',label:'English',lang:'en',kind:'subtitles',default:true},
];
function extract(){
 return {success:true,servers:[{id:'multi-audio',name:'Multi-Audio',type:'mp4',quality:'360p',headers:{Referer:'https://mzfi.me/'},
  url:enc(worker('bcdnxw','bt/te.mp4')),subtitles:SUBS,
  audioTracks:[{label:'Telugu',url:enc(worker('bcdnxw','bt/te.mp4'))},{label:'Hindi',url:enc(worker('bcdnxw','bt/hi.mp4'))},{label:'Spanish (Latin)',url:enc(worker('bcdnxw','bt/es.mp4'))},{label:'Russian',url:enc(worker('bcdnxw','bt/ru.mp4'))}]}]};
}
const HEADS={'/bt/te.mp4':mp4Head(910,480),'/bt/hi.mp4':mp4Head(864,360,{audioFirst:true}),'/bt/es.mp4':mp4Head(1280,720)};
function stub({catalog,extractReply}={}){
 const calls=[];
 nexus._deps.catalog=catalog||(async()=>({servers:[{name:'Nexus',url:'https://nexus.example/movie/579974'}]}));
 nexus._deps.read=async(url,options={})=>{calls.push({url,options});
  if(options.method==='POST')return {status:200,text:'1:{"token":"t","nonce":"n","timestamp":1}'};
  if(url.includes('/api/extract?'))return extractReply?extractReply():{status:200,text:JSON.stringify(extract())};
  const u=new URL(url);
  if(u.hostname==='bcdnxw.hakunaymatata.com')return {status:206,text:HEADS[u.pathname]||'\0\0\0\x20ftypisom'};
  return {status:404,text:''};
 };
 return calls;
}

test('catalogue has no Nexus server: the configured root is asked, keyed on the TMDB id',async()=>{
 const calls=stub({catalog:async()=>Object.assign({servers:[{name:'Vidrift',url:'https://embed.vidrift.net/x'}]},{})});
 const rows=await nexus.getNexusStreams('1737773','movie');
 assert.ok(rows.length>0);
 assert.ok(!rows.notListed);
 const post=calls.find(c=>c.options.method==='POST');
 assert.equal(post.url,'https://www.moviesnexus.fun/movie/1737773');
 assert.ok(calls.some(c=>c.url.startsWith('https://www.moviesnexus.fun/api/extract?')));
 assert.ok(rows.some(r=>r.languages.includes('Telugu')));
});

test('catalogue says not listed: the root is still asked',async()=>{
 const calls=stub({catalog:async()=>({notListed:true,servers:[]})});
 const rows=await nexus.getNexusStreams('1737773','movie');
 assert.ok(rows.length>0);
 assert.ok(calls.some(c=>c.url.startsWith('https://www.moviesnexus.fun/api/extract?')));
});

test('root fallback: 502 Cloudflare 1016 is an outage on every title (origin DNS error), never not listed',async()=>{
 for(const id of ['1000000','1737773','579974']){
  stub({catalog:async()=>({notListed:true,servers:[]}),extractReply:()=>({status:502,text:'{"success":false,"error":"Backend server error: error code: 1016\\n"}'})});
  await assert.rejects(()=>nexus.getNexusStreams(id,'movie'),/Nexus extract HTTP 502/);
 }
 stub({catalog:async()=>({notListed:true,servers:[]}),extractReply:()=>({status:500,text:'oops'})});
 await assert.rejects(()=>nexus.getNexusStreams('1000000','movie'),/Nexus extract HTTP 500/);
 stub({catalog:async()=>({notListed:true,servers:[]}),extractReply:()=>{throw new Error('The user aborted a request.');}});
 await assert.rejects(()=>nexus.getNexusStreams('1000000','movie'),/aborted/);
});

test('a rotated Next-Action id (token POST 409 "Server Action unavailable.", live) is an error, never not listed',async()=>{
 for(const catalog of [undefined,async()=>({notListed:true,servers:[]})]){
  stub({catalog});
  const read=nexus._deps.read;
  nexus._deps.read=async(url,options={})=>options.method==='POST'?{status:409,text:'Server Action unavailable.'}:read(url,options);
  await assert.rejects(()=>nexus.getNexusStreams('579974','movie'),/Nexus token HTTP 409/);
 }
});

// docs/provider-architecture.md section 7: Nexus needs only the TMDB id and its
// configured address, so the MultiMovies page is not read when that answers.
test('the configured root answers: the page is never read, even when it is down',async()=>{
 let pageReads=0;
 stub({catalog:async()=>{pageReads++;return null;}});
 assert.ok((await nexus.getNexusStreams('1737773','movie')).length>0);
 assert.equal(pageReads,0);
});

test('a configured root replaces the built-in one',async()=>{
 const cfg=require('../lib/selfheal/config');
 // Remote layer stand-in: only nexus.root changes.
 cfg.shared._setRemote({nexus:{root:'https://nexus-mirror.example'}});
 try{
  const calls=stub({catalog:async()=>({notListed:true,servers:[]})});
  await nexus.getNexusStreams('1737773','movie');
  assert.equal(calls.find(c=>c.options.method==='POST').url,'https://nexus-mirror.example/movie/1737773');
 }finally{cfg.shared._setRemote(null);}
});

test('each server\'s subtitles reach its rows: absolute urls, label kept, no duplicates, no guessed language',async()=>{
 stub();
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.ok(rows.length>=3);
 for(const r of rows){
  assert.equal(r.subtitles.length,4);
  for(const s of r.subtitles)assert.match(s.url,/^https:\/\/subs5\.strem\.io\//);
  const by=Object.fromEntries(r.subtitles.map(s=>[s.label,s]));
  assert.equal(by.English.lang,'English');
  assert.equal(by.Telugu.lang,'Telugu');
  assert.equal(by.Telugu.url,'https://subs5.strem.io/en/download/file/2');
  assert.equal(by['Portuguese (BR)'].lang,'Portuguese (BR)');
  // "Other" with code "ms": the label names no language, so none is claimed.
  assert.equal(by.Other.lang,'Other');
 }
});

test('mp4 quality comes from the file header read, not the server label',async()=>{
 const calls=stub();
 const rows=await nexus.getNexusStreams('579974','movie');
 const by=Object.fromEntries(rows.map(r=>[r.audio[0].name,r]));
 assert.equal(by.Telugu.quality,'480p');
 assert.deepEqual(by.Telugu.levels.map(l=>[l.width,l.height]),[[910,480]]);
 assert.match(by.Telugu.name,/480p/);
 // 864x360 is a wide 480p-class picture (same tier rule as HLS rows).
 assert.equal(by.Hindi.quality,'480p');
 assert.deepEqual(by.Hindi.levels.map(l=>l.height),[360]);
 assert.equal(by['Spanish (Latin)'].quality,'720p');
 // No tkhd in the head: the server's stated quality stays.
 assert.equal(by.Russian.quality,'360p');
 // No extra read: one ranged read per file.
 assert.equal(calls.filter(c=>new URL(c.url).hostname==='bcdnxw.hakunaymatata.com').length,4);
});

test('every listed file refused after the CDN rewrite: dropped-all with file-cdn, not a silent partial',async()=>{
 stub();
 const read=nexus._deps.read;
 nexus._deps.read=async(url,options={})=>{const u=new URL(url);
  if(u.hostname.endsWith('hakunaymatata.com')||u.hostname.endsWith('workers.dev'))return {status:200,text:'OK'};
  return read(url,options);};
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.equal(rows.length,0);
 assert.ok(!rows.upstreamError,'no upstreamError: the registry would throw it as an outage');
 assert.equal(rows.drops.state,'dropped-all');
 assert.equal(rows.drops.drops['file-cdn'],4);
 assert.equal(rows.drops.variants.mp4.found,4);
});

test('some files kept: the account lists the dropped ones under the mp4 variant',async()=>{
 stub();
 const read=nexus._deps.read;
 nexus._deps.read=async(url,options={})=>{const u=new URL(url);
  if(/\/bt\/(hi|ru)\.mp4$/.test(u.pathname))return {status:403,text:'no'};
  return read(url,options);};
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.equal(rows.length,2);
 assert.equal(rows.drops.state,'ok');
 assert.equal(rows.drops.variants.mp4.found,4);
 assert.equal(rows.drops.variants.mp4.kept,2);
 assert.equal(rows.drops.drops['file-cdn'],2);
});

test('file CDN flips its Referer rule: 403 with Referer, 206 without; learned, and the row drops the Referer',async()=>{
 const calls=stub();
 const read=nexus._deps.read;
 nexus._deps.read=async(url,options={})=>{const u=new URL(url);
  if(u.hostname==='bcdnxw.hakunaymatata.com'){calls.push({url,options});
   if(options.headers?.Referer)return {status:403,text:'forbidden'};
   return {status:206,text:HEADS[u.pathname]||'\0\0\0\x20ftypisom'};}
  return read(url,options);};
 const rows=await nexus.getNexusStreams('579974','movie');
 assert.equal(rows.length,4);
 for(const r of rows){
  assert.equal(new URL(r.url).hostname,'bcdnxw.hakunaymatata.com');
  assert.equal(r.headers.Referer,undefined);
  assert.ok(r.headers['User-Agent']);
 }
 assert.equal(nexus._deps.headerBook().profileFor('bcdnxw.hakunaymatata.com'),'no-referer');
 // Learned: the next call asks without the Referer first.
 const before=calls.length;
 await nexus.getNexusStreams('579974','movie');
 const next=calls.slice(before).filter(c=>new URL(c.url).hostname==='bcdnxw.hakunaymatata.com');
 assert.equal(next.length,4);
 for(const c of next)assert.equal(c.options.headers.Referer,undefined);
});

// Follow-up: 1016 for one title while the same root served another title's
// extract within ~10 min is that title's miss; with no recent success it is
// an outage. Evidence from process memory only, no extra request.
const R1016=()=>({status:502,text:'{"success":false,"error":"Backend server error: error code: 1016\\n"}'});
test('1016 after a recent good extract from the same root is not listed',async()=>{
 let t=1_000_000;
 stub({catalog:async()=>({notListed:true,servers:[]})});nexus._deps.now=()=>t;
 assert.ok((await nexus.getNexusStreams('579974','movie')).length>0);
 t+=5*60*1000;
 stub({catalog:async()=>({notListed:true,servers:[]}),extractReply:R1016});nexus._deps.now=()=>t;
 const none=await nexus.getNexusStreams('1000000','movie');
 assert.equal(none.length,0);assert.equal(none.notListed,true);
});
test('1016 on every title with no recent success throws',async()=>{
 for(const id of ['1000000','1737773','579974']){
  stub({catalog:async()=>({notListed:true,servers:[]}),extractReply:R1016});
  await assert.rejects(()=>nexus.getNexusStreams(id,'movie'),/Nexus extract HTTP 502/);
 }
});
test('an old success (over 10 min) does not make 1016 a miss',async()=>{
 let t=2_000_000;
 stub({catalog:async()=>({notListed:true,servers:[]})});nexus._deps.now=()=>t;
 await nexus.getNexusStreams('579974','movie');
 t+=11*60*1000;
 stub({catalog:async()=>({notListed:true,servers:[]}),extractReply:R1016});nexus._deps.now=()=>t;
 await assert.rejects(()=>nexus.getNexusStreams('1000000','movie'),/Nexus extract HTTP 502/);
});
test('a success on another root does not count',async()=>{
 let t=3_000_000;
 stub();nexus._deps.now=()=>t;
 await require('../utils/upstreamBase').withBase('nexus','https://candidate.example',()=>nexus.getNexusStreams('579974','movie'));
 stub({catalog:async()=>({notListed:true,servers:[]}),extractReply:R1016});nexus._deps.now=()=>t+1000;
 await assert.rejects(()=>nexus.getNexusStreams('1000000','movie'),/Nexus extract HTTP 502/);
});

test('heal: a tested or healed host is asked even when the page lists a Nexus server',async()=>{
 const upstream=require('../utils/upstreamBase');
 const calls=stub(); // catalogue lists https://nexus.example
 const rows=await upstream.withBase('nexus','https://candidate.example',()=>nexus.getNexusStreams('579974','movie'));
 assert.ok(rows.length>0);
 const asked=calls.filter(c=>c.options.method==='POST'||c.url.includes('/api/extract?'));
 assert.ok(asked.length>=2);
 for(const c of asked)assert.equal(new URL(c.url).origin,'https://candidate.example');
});

test('heal: without a healed host the configured root is asked, not the page server',async()=>{
 let pageReads=0;
 const calls=stub({catalog:async()=>{pageReads++;return {servers:[{name:'Nexus',url:'https://nexus.example/movie/579974'}]};}});
 await nexus.getNexusStreams('579974','movie');
 assert.equal(new URL(calls.find(c=>c.options.method==='POST').url).origin,'https://www.moviesnexus.fun');
 assert.equal(pageReads,0);
});

test('the configured root fails: the page names the moved root, which is asked and remembered',async()=>{
 let pageReads=0;
 const calls=stub({catalog:async()=>{pageReads++;return {servers:[{name:'Nexus',url:'https://nexus.example/movie/579974'}]};}});
 const read=nexus._deps.read;
 nexus._deps.read=async(url,options={})=>new URL(url).hostname==='www.moviesnexus.fun'?(calls.push({url,options}),{status:500,text:'down'}):read(url,options);
 assert.ok((await nexus.getNexusStreams('579974','movie')).length>0);
 assert.equal(pageReads,1);
 const before=calls.length;
 assert.ok((await nexus.getNexusStreams('579974','movie')).length>0);
 assert.equal(pageReads,1,'the moved root is kept in memory');
 assert.equal(new URL(calls.slice(before).find(c=>c.options.method==='POST').url).origin,'https://nexus.example');
});

test('the configured root fails and the page names the same root: the first error stands',async()=>{
 stub({catalog:async()=>({servers:[{name:'Nexus',url:'https://www.moviesnexus.fun/movie/579974'}]}),extractReply:()=>({status:500,text:'oops'})});
 await assert.rejects(()=>nexus.getNexusStreams('579974','movie'),/Nexus extract HTTP 500/);
});

test('heal: Nexus is wired to its remote candidate list',()=>{
 assert.equal(nexus.UPSTREAM.name,'nexus');
 assert.equal(nexus.UPSTREAM.seed,nexus.ROOT);
 const run=nexus.UPSTREAM.healRun();
 assert.ok(Array.isArray(run.extra));
 assert.equal(typeof run.titleProven,'function');
});
