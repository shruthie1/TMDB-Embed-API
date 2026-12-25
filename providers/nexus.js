'use strict';
const crypto=require('node:crypto');
const page=require('../lib/mmhub/page');
const {fetchPublic,publicBase,publicAddress}=require('../lib/mmhub/publishedSources');
const tagged=require('../lib/media/taggedHlsRow');
const {knownLanguage}=require('../utils/streamSchema');
const {quotaError}=require('../lib/mmhub/upstreamFailure');
const ACTION='6083fa9bf317439b0ab1f882f7ba7ccd49d1369361';
// Public player-format key, not a user's credential. Kept server-side.
const FORMAT_KEY='nexus-super-secret-key-999';
const UA=require('../lib/mmhub/linkedResolver').UA;
// Nexus's own site. Its extract API is keyed on the TMDB id, so a title
// MultiMovies has no page for (Srimathi 1737773, live 2026-12-23) is asked
// here. Config: resolve-config `nexus.root` (selfheal layers), this default.
const ROOT=(require('../lib/providers/records').get('nexus').source||{}).root||'https://www.moviesnexus.fun';
// fetchPublic's checks, with the body kept as bytes: res.text() decodes UTF-8
// and loses the mp4 header's binary fields. Used for the file head read only.
async function readBytes(url,{signal,maxBytes=4096,headers={}}={}){
 const u=new URL(url);
 if(!publicBase(u.origin)||u.username||u.password)throw new Error('Untrusted discovery URL');
 const addresses=await require('node:dns').promises.lookup(u.hostname,{all:true});
 if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw new Error('Non-public discovery address');
 const agent=new (require('node:https').Agent)({keepAlive:false,lookup:(_h,o,cb)=>o.all?cb(null,addresses):cb(null,addresses[0].address,addresses[0].family)});
 try{
  const res=await require('node-fetch')(u.href,{agent,redirect:'manual',headers:{'User-Agent':'Mozilla/5.0',...headers},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),size:maxBytes});
  const bytes=await res.buffer();
  return {status:res.status,text:bytes.toString('latin1'),bytes};
 }finally{agent.destroy();}
}
const headerProfile=require('../lib/selfheal/headerProfile');
const upstream=require('../utils/upstreamBase');
const {createDropAccount,attach,record:recordDrops}=require('../lib/selfheal/dropAccount');
const _deps={read:(url,options={})=>options.bytes?readBytes(url,options):fetchPublic(url,options),catalog:page.read,now:Date.now,headerBook:()=>headerProfile.headerBook()};
let blockedUntil=0;
// The address the MultiMovies page gave after the configured one failed, with
// the configured root it replaced ({root, over}). Memory only. Like a field
// heal it is used only while the configured root is still `over`: an admin
// root saved later beats it (review 2026-12-26, finding 8).
let learnedRoot=null;
// Root origin -> when it last answered a good extract (servers listed).
// Process memory only. A 1016 for one title while the same root served
// another within RECENT_OK_MS is that title's miss, not an outage.
const lastGoodExtract=new Map();
const RECENT_OK_MS=10*60*1000;
function tokenData(body){
 for(const line of String(body||'').split(/\r?\n/))if(/^1:/.test(line)){try{return JSON.parse(line.slice(2));}catch{/* Try subsequent RSC records, then a plain JSON response. */}}
 try{return JSON.parse(body);}catch{return null;}
}
function decodeUrl(value,key=FORMAT_KEY){
 const input=String(value||'');if(input.length>16384)return null;
 let out=input;
 if(/^[a-f0-9]+$/i.test(input)&&input.length%2===0){if(!key)return null;out=Buffer.from(input,'hex').map((b,i)=>b^key.charCodeAt(i%key.length)).toString('utf8');}
 try{const u=new URL(out);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
async function solve(seed,prefix='000',{deadline,signal,now=Date.now,maxIterations=200000}={}){
 if(typeof seed!=='string'||seed.length>512||!/^[a-f0-9]{1,6}$/i.test(prefix))return null;
 for(let n=0;n<Math.min(maxIterations,200000);n++){
  if(n%256===0){if(signal?.aborted)throw signal.reason;if(deadline&&now()>=deadline)return null;await new Promise(resolve=>setImmediate(resolve));}
  if(crypto.createHash('sha256').update(`${seed}:${n}`).digest('hex').startsWith(prefix.toLowerCase()))return String(n);
 }
 return null;
}
function quota(response){
 const error=quotaError(response,'Nexus',_deps.now());
 // Every Nexus request goes to one upstream, so its limit is provider-wide:
 // the fan-out skips Nexus for retryAfter instead of counting a miss.
 if(error){blockedUntil=_deps.now()+error.retryAfter*1000;error.throttleScope='provider';throw error;}
}
// A media playlist (no variants): the 4K server's fallbackUrl decoded to a
// 1080p index playlist on 2026-12-20. It names no audio language and no
// tier, so the row says so (Unknown, Auto) rather than guessing.
function mediaRow(text,url,headers){
 const t=String(text||'').replace(/^\uFEFF/,'').trimStart();
 if(!t.startsWith('#EXTM3U')||!/#EXTINF:/.test(t)||/#EXT-X-STREAM-INF/.test(t))return null;
 return {name:'Nexus | Auto',title:'Nexus · Unknown',url,provider:'nexus',quality:'Auto',container:'hls',audioTagsOnly:true,
  languages:[],audio:[],selectableAudio:false,subtitles:[],headers:{...headers}};
}
// Live 2026-12-23 (579974, VM1 and laptop): the "multi-audio" server is
// type mp4, one progressive file per audio track. Its decoded urls are
// <name>.workers.dev/<sub>/<path>?sign&t and every such worker answers 200
// "OK" (2 bytes), so no file ever played. The same path on
// <sub>.hakunaymatata.com with the server's Referer answers 206 video/mp4
// (429 without the Referer). The file CDN is tried first, the listed url next.
function fileUrls(url,cdn){
 const out=[];
 try{
  const u=new URL(url);const m=/^\/([a-z0-9]{2,16})\/(.+)$/i.exec(u.pathname);
  if(cdn&&/\.workers\.dev$/i.test(u.hostname)&&m)out.push(`https://${m[1].toLowerCase()}.${cdn}/${m[2]}${u.search}`);
 }catch{/* decodeUrl already checked it */}
 out.push(url);
 return out;
}
// "Telugu (Original)" -> Telugu. The full label stays in the row title.
function trackLanguage(label){
 const raw=String(label||'').trim();
 return knownLanguage(raw)||knownLanguage(raw.replace(/\s*\(.*\)\s*$/,''))||null;
}
// The first video track's width x height from an mp4 head (tkhd), or null.
// RRR 2026-12-23: moov at byte 36, the video tkhd inside the 1 KiB read the
// file check already makes. The server's "360p" was wrong for 4 of 7 files
// (910x480, 1280x720 ...).
function mp4Dimensions(bytes){
 const b=Buffer.isBuffer(bytes)?bytes:Buffer.from(String(bytes||''),'latin1');
 for(let at=b.indexOf('tkhd');at>=4;at=b.indexOf('tkhd',at+4)){
  const v=b[at+4];if(v!==0&&v!==1)continue;
  const off=at+8+(v===1?32:20)+52;if(off+8>b.length)break;
  const width=Math.round(b.readUInt32BE(off)/65536),height=Math.round(b.readUInt32BE(off+4)/65536);
  if(width>0&&height>0&&width<=8192&&height<=8192)return {width,height};
 }
 return null;
}
// A server's subtitles: absolute http(s) urls (plain or in the format
// encoding), no playlists, no repeats. Label first for the language: the
// codes are not ISO ("po" Polish and Portuguese, "ms" labelled "Other"), and
// a label that names no language stays as written.
function serverSubtitles(list,formatKey){
 const out=[];
 for(const s of Array.isArray(list)?list:[]){
  if(!s||s.kind&&!/^(subtitles|captions)$/i.test(String(s.kind)))continue;
  const url=decodeUrl(s.url,formatKey);if(!url||/\.m3u8?(?=$|[?#])/i.test(new URL(url).pathname)||out.some(x=>x.url===url))continue;
  const label=String(s.label||'').trim()||null;
  const lang=knownLanguage(label)||label||knownLanguage(s.lang)||(s.lang?String(s.lang):null)||`Subtitle ${out.length+1}`;
  out.push({url,lang,label:label||lang,id:`nx-sub-${out.length}`});
 }
 return out;
}
function withSubtitles(row,subs){
 const out=[...(row.subtitles||[])];
 for(const s of subs)if(!out.some(x=>x.url===s.url))out.push(s);
 return {...row,subtitles:out};
}
function fileRow(url,label,quality,headers,dims=null,subtitles=[]){
 const language=trackLanguage(label);const name=String(label||'').trim()||'Unknown';
 const stated=Number((/\b(2160|1440|1080|720|480|360)p\b/i.exec(String(quality||''))||[])[1])||0;
 // The file's own header first; the server's label only when it has none.
 const q=dims?tagged.tierOf(dims)||'Auto':stated?`${stated}p`:'Auto';
 const levels=dims?[{height:dims.height,width:dims.width,quality:q,bandwidth:0,codecs:null}]:stated?[{height:stated,quality:q,bandwidth:0,codecs:null}]:[];
 return {name:`Nexus | ${q} | ${name}`,title:`Nexus · ${name}${language&&language!==name?` (${language})`:''}`,url,provider:'nexus',quality:q,container:'mp4',
  languages:language?[language]:[],audio:[{language,name,channels:null,codec:null}],selectableAudio:false,
  levels,subtitles:[...subtitles],headers:{...headers}};
}
async function getNexusStreams(tmdbId,mediaType='movie',season=null,episode=null){
 if(blockedUntil>_deps.now())throw Object.assign(new Error('Nexus quota cooldown active'),{status:429,kind:'down',rule:'quota',throttleScope:'provider',retryAfter:Math.ceil((blockedUntil-_deps.now())/1000)});
 const type=mediaType==='movie'?'movie':'tv';if(type==='tv'&&!(season&&episode))return Object.assign([],{notListed:true});
 const deadline=_deps.now()+16000;
 const signal=AbortSignal.timeout(16000);
 const ctx={tmdbId:String(tmdbId),type,season,episode};
 // Step times for the log: where a slow run spent its time.
 const t0=Date.now(),steps=[];const mark=(step)=>steps.push(`${step}=${Date.now()-t0-steps.reduce((a,x)=>a+Number(x.split('=')[1]),0)}`);
 const cfg=require('../lib/selfheal/config');
 // Nexus is keyed on the TMDB id, so its configured address is asked
 // directly; the MultiMovies page is read only after that address failed, to
 // find where Nexus moved (docs/provider-architecture.md, section 7).
 // A healed host, or the candidate a heal run is testing, goes first: else a
 // candidate would pass its check without ever being asked.
 const seedRoot=cfg.cfg('nexus','root',ROOT),base=upstream.getBase('nexus',seedRoot);
 const httpsOrigin=(v)=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password?u.origin:null;}catch{return null;}};
 const healed=base!==seedRoot;
 const first=healed?new URL(base).origin:((learnedRoot&&learnedRoot.over===seedRoot&&learnedRoot.root)||httpsOrigin(seedRoot));
 if(!first)throw new Error('Nexus root configuration invalid');
 try{return await attempt(first);}
 catch(error){
  // A rate limit, our own budget, or a heal candidate's failure is final.
  if(healed||signal.aborted||error.status===429||error.throttleScope)throw error;
  let found=null;
  try{found=await require('../lib/linkfinder/multimovies').server(ctx,cfg.cfg('nexus','linkFinderServer',(require('../lib/providers/records').get('nexus').source||{}).linkFinderServer||'^nexus$'),{signal,read:_deps.catalog});}catch{found=null;}
  mark('catalog');
  const moved=found&&found.status==='listed'?httpsOrigin(found.server.url):null;
  if(!moved||moved===first)throw error;
  console.log(`[nexus] ${first} failed (${String(error.message).slice(0,80)}); the MultiMovies page names ${moved}`);
  learnedRoot={root:moved,over:seedRoot};
  return attempt(moved);
 }
 async function attempt(root){
 const action=cfg.cfg('nexus','nextAction',ACTION),formatKey=cfg.cfg('nexus','formatKey',FORMAT_KEY);
 if(!/^[a-f0-9]{40,64}$/i.test(action))throw new Error('Nexus action configuration invalid');
 const read=async(url,options={})=>{const left=deadline-_deps.now();if(left<=0)throw new Error('Nexus budget spent');const r=await _deps.read(url,{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(Math.min(6000,left))])});quota(r);return r;};
 const url=`${root}/${type}/${tmdbId}`+(type==='tv'?`/${season}/${episode}`:'');
 const headers={'User-Agent':UA,Referer:url};
 const reply=await read(url,{method:'POST',headers:{...headers,'Next-Action':action,Accept:'text/x-component','Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify([type==='tv'?`${tmdbId}-s${season}e${episode}`:String(tmdbId),type])});
 mark('token');
 if(reply.status===404)return Object.assign([],{notListed:true});
 if(reply.status!==200)throw new Error(`Nexus token HTTP ${reply.status}`);
 const token=tokenData(reply.text);
 if(!token?.token||!token.nonce||token.timestamp==null)throw new Error('Nexus token schema changed');
 const query=new URLSearchParams({mediaType:type,tmdbId:String(tmdbId),token:String(token.token),nonce:String(token.nonce),timestamp:String(token.timestamp)});
 if(type==='tv'){query.set('season',String(season));query.set('episode',String(episode));}
 if(token.challengeSeed){
  const answer=await solve(token.challengeSeed,token.difficulty||'000',{deadline,now:_deps.now,signal});
  if(answer==null)throw new Error('Nexus public challenge budget exhausted');
  query.set('challengeSeed',token.challengeSeed);query.set('challengeAnswer',answer);
 }
 mark('solve');
 const result=await read(`${root}/api/extract?${query}`,{headers});
 mark('extract');
 // A title Nexus lacks answered 502 {"success":false,"error":"Backend server
 // error: error code: 1016"} (1000000 and 1999999999, live 2026-12-23). 1016
 // is Cloudflare's origin DNS error, so a whole-Nexus outage reads the same.
 // It is a miss only when this root gave a good extract for some title in
 // the last RECENT_OK_MS; otherwise an outage. A rotated Next-Action id
 // answers the token POST 409 "Server Action unavailable." (live): an error.
 if(result.status===502&&/error code: 1016\b/.test(result.text||'')){
  const age=_deps.now()-(lastGoodExtract.get(root)??-Infinity);
  if(age>=0&&age<=RECENT_OK_MS){console.log(`[nexus] not-listed ${tmdbId}: extract 1016, ${root} served a title ${Math.round(age/1000)}s ago`);return Object.assign([],{notListed:true});}
 }
 if(result.status!==200)throw new Error(`Nexus extract HTTP ${result.status}`);
 let body;try{body=JSON.parse(result.text);}catch{throw new Error('Nexus extraction schema changed');}
 if(Array.isArray(body.servers)&&body.servers.length)lastGoodExtract.set(root,_deps.now());
 // Each server also sends `fallbackUrl` (same encoding). Review 2026-12-20:
 // the decoded `url` answers 200 "OK" (2 bytes) or a Cloudflare 500, so a
 // server whose url gives no playlist is asked once on its fallbackUrl.
 const candidates=[];
 const files=[];
 const cdn=cfg.cfg('nexus','fileCdn','hakunaymatata.com');
 for(const server of (body.servers||[]).slice(0,4)){
  const subtitles=serverSubtitles(server.subtitles,formatKey);
  if(String(server.type||'').toLowerCase()==='mp4'){
   const headers={'User-Agent':UA,...server.headers};
   for(const item of server.audioTracks?.length?server.audioTracks:[{url:server.url,label:server.language||''}]){
    const url=decodeUrl(item.url,formatKey);if(url&&!files.some(x=>x.url===url))files.push({url,label:item.label,quality:server.quality,headers,subtitles});
   }
   continue;
  }
  const fallback=decodeUrl(server.fallbackUrl,formatKey);
  for(const item of server.audioTracks?.length?server.audioTracks:[{url:server.url}]){
   const url=decodeUrl(item.url,formatKey);if(url&&!candidates.some(x=>x.url===url))candidates.push({url,fallback,headers:{'User-Agent':UA,...server.headers},subtitles});
  }
 }
 const rows=[];
 const reasons=[];
 // Drop account (lib/selfheal/dropAccount.js): files the extract listed but
 // no CDN served as mp4 are `file-cdn` drops, so a run where every Telugu
 // file vanished reads dropped-all (or a dropped mp4 variant), not partial.
 const acct=createDropAccount('nexus',{tmdbId});
 const book=_deps.headerBook();
 const fail=(reason)=>{rows.upstreamError=reason;if(!reasons.includes(reason))reasons.push(reason);};
 const triedFallback=new Set();
 // One manifest read: {row}, or {drop} with the reason recorded. The reads
 // run in parallel, so the drop comes back with its own read.
 async function readOne(url,headers){
  const master=await read(url,{headers});
  if(master.status!==200){fail(`Nexus manifest HTTP ${master.status}`);return {drop:'master-http'};}
  const row=tagged.rowFromMaster(master.text,url,{provider:'nexus',display:'Nexus',headers})||mediaRow(master.text,url,headers);
  if(!row){fail('Nexus manifest format unavailable');return {drop:'no-variants'};}
  return {row};
 }
 // A file's first bytes are its check, and its header gives the picture
 // size. Read without quota(): a CDN refusal is this file's, not Nexus-wide.
 // headerProfile: the host's learned Referer profile first; a 403/429 tries
 // the other one once and learns it. The headers that worked go on the row.
 async function fileHead(url,headers){
  const left=deadline-_deps.now();if(left<=0)return {reason:'Nexus budget spent',drop:'budget'};
  try{
   const get=(u,init)=>_deps.read(u,{...init,maxBytes:4096,bytes:true}).then(r=>({...r,ok:r.status>=200&&r.status<300}));
   const p=await headerProfile.fetchProfiled(get,url,headers,{book,init:{headers:{Range:'bytes=0-1023'},signal:AbortSignal.any([signal,AbortSignal.timeout(Math.min(6000,left))])}});
   const r=p.res;
   if(r.status!==200&&r.status!==206)return {reason:`Nexus file HTTP ${r.status}`,drop:'file-cdn'};
   if(!/ftyp/.test(String(r.text||'').slice(0,64)))return {reason:'Nexus file not mp4',drop:'file-cdn'};
   return {dims:mp4Dimensions(r.bytes||r.text),headers:p.headers};
  }catch{return {reason:'Nexus file unreachable',drop:'network'};}
 }
 const listedFiles=files.slice(0,12);
 if(listedFiles.length)acct.found(listedFiles.length,'mp4');
 const listedHls=candidates.slice(0,6);
 if(listedHls.length)acct.found(listedHls.length,'hls');
 // Files and HLS servers are checked at the same time: neither depends on the
 // other. Prod 2026-12-24 1417487: the HLS servers ran after the files, one
 // by one (7 files 624 ms, then 346 + 337 ms of "OK" bodies).
 const filesDone=Promise.all(listedFiles.map(async(file)=>{
  let drop=null;
  for(const url of fileUrls(file.url,cdn)){
   const head=await fileHead(url,file.headers);
   if(!head.reason)return fileRow(url,file.label,file.quality,head.headers||file.headers,head.dims,file.subtitles);
   fail(head.reason);drop=head.drop;
  }
  acct.drop(drop||'file-cdn','mp4');
  return null;
 }));
 // The HLS servers stay one after the other: their reads go through quota(),
 // and a quota answer must stop the reads not yet made.
 let stopped=null;
 const hlsDone=(async()=>{
  const out=[];
  for(let i=0;i<listedHls.length;i++){
   const candidate=listedHls[i];
   try{
    let drop=null;
    const one=async(u)=>{const r=await readOne(u,candidate.headers);if(!r.row)drop=r.drop;return r.row||null;};
    let row=await one(candidate.url);
    if(!row&&candidate.fallback&&candidate.fallback!==candidate.url&&!triedFallback.has(candidate.fallback)){
     triedFallback.add(candidate.fallback);
     row=await one(candidate.fallback);
    }
    if(row){acct.keep(row,'hls');out.push({...withSubtitles(row,candidate.subtitles),providerGroup:'MultiMovies',serverLabel:'Nexus'});}
    else acct.drop(drop||'no-variants','hls');
   }catch(error){
    fail('Nexus manifest discovery incomplete');
    acct.drop(error.status===429?'http':'network','hls');
    if(error.status===429||signal.aborted||_deps.now()>=deadline){
     if(listedHls.length-i-1>0)acct.drop('budget','hls',listedHls.length-i-1);
     stopped=error;break;
    }
   }
  }
  return out;
 })();
 const [fileRows,hlsRows]=await Promise.all([filesDone,hlsDone]);
 mark('media');
 for(const row of fileRows)if(row){acct.keep(row,'mp4');rows.push({...row,providerGroup:'MultiMovies',serverLabel:'Nexus'});}
 for(const row of hlsRows)if(row)rows.push(row);
 console.log(`[nexus] steps ${tmdbId} ${steps.join(' ')} total=${Date.now()-t0} files=${listedFiles.length} hls=${listedHls.length} rows=${rows.length}`);
 if(stopped&&!rows.length)throw stopped;
 const summary=recordDrops(acct.summary(rows));
 // Every listed file or manifest dropped by our side (file-cdn): dropped-all,
 // an empty answer the registry keeps out of the breaker and the canary
 // reads as drift. The reasons stay in the log line.
 if(!rows.length&&summary.state==='dropped-all'){
  console.log(`[nexus] dropped-all ${tmdbId}: ${reasons.join(', ')}`.slice(0,300));
  return attach([],summary);
 }
 // The manifest reasons go into the error: the bare message hid them.
 if(!rows.length)throw new Error(`Nexus returned no supported media manifests${reasons.length?` (${reasons.join(', ')})`:''}`.slice(0,300));
 return attach(rows,summary);
 }
}
const UPSTREAM={name:'nexus',seed:ROOT,verifyTitle:{tmdbId:'579974',mediaType:'movie'},
 healRun:require('../lib/selfheal/candidates').candidateRun('nexus',{seed:ROOT,tmdbId:'579974'})};
// Late-bound, so a replaced getNexusStreams (tests, fixture capture) is the one called.
const resolve=require('../lib/providers/contract').fromLegacy((...a)=>module.exports.getNexusStreams(...a));
module.exports={getNexusStreams,resolve,UPSTREAM,decodeUrl,tokenData,solve,mp4Dimensions,serverSubtitles,ROOT,_deps,_reset(){blockedUntil=0;learnedRoot=null;lastGoodExtract.clear();},CANARY_TITLE:{tmdbId:'579974',mediaType:'movie'},
 // Rate-limit state in and out of an admin test child (lib/providers/throttles.js).
 throttle:{get:()=>({until:blockedUntil}),absorb(o){if(o&&o.until>blockedUntil)blockedUntil=o.until;}}};
