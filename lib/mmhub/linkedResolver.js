'use strict';
const parser=require('./embedded');
const {fetchPublic}=require('./publishedSources');
const {rowFromMaster}=require('../media/masterRow');
const {remaining}=require('./extractorConfig');
const {knownLanguage}=require('../../utils/streamSchema');
const {quotaError}=require('./upstreamFailure');
const {extractorFor}=require('../providers/shared/hostTable');
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// A service's label is its provider record's label.
const labelOf=(service)=>{const r=require('../providers/records').get(service);return r?r.label:undefined;};
// A row's group is its own provider record's group (identity.metadata).
const groupOf=(provider)=>require('./identity').metadata(provider).providerGroup;
// Servers a linked page may hand to: their own code builds the rows. Which
// link goes to which is the one mmhub `servers` table (lib/providers/shared/
// hostTable.js), the live setting plus the built-in entries, so a host the
// table always knew is never lost to a served copy that lacks it.
// The default hand-over of a linked page (a record without delegate.handTo / directoryOf)
// is the link finder's record: records.json linkFinder.handTo and linkFinder.directoryOf.
const finderRecord=require('../providers/records').linkFinder;
const CHILD_EXTRACTORS=Object.freeze([...(finderRecord.handTo||[])]);
const DIRECTORY_OF=finderRecord.directoryOf||null;
function serviceFor(url,platform='',extractors=CHILD_EXTRACTORS){
 const page=require('./page');
 let list=[];try{list=page.liveCfg().servers;}catch{list=[];}
 // engine3 SPEC 10 R21: a built-in owner (host, then name) is matched first; a served
 // entry may add a host none of them matches, never take one over.
 const builtIn=extractorFor(url,platform,{list:page.DEFAULTS.servers,extractors});
 return builtIn||extractorFor(url,platform,{list,extractors});
}
const unlistedDirectoryHosts=new Set();
// A child row the registry already normalised (it has `languages`) keeps its
// own languages, audio, languageSource and audioTagsOnly: rebuilding them from
// audio tags dropped a Vidrift muxed master's page-stated Telugu and turned a
// "Telugu 5.1" track name into the language "Telugu 5.1" (2026-12-26). Only a
// row with no language of its own is read from its audio tags.
function taggedChild(row,provider,label){
 const audio=(row.audio||[]).map(a=>({...a,tagged:true,language:knownLanguage(a.languageCode)}));
 if(row.languages?.length||(Array.isArray(row.languages)&&!audio.some(a=>a.language)))return {...row,provider,serverLabel:label,providerGroup:groupOf(provider)};
 return {...row,provider,serverLabel:label,providerGroup:groupOf(provider),audioTagsOnly:true,audio,languages:[...new Set(audio.map(a=>a.language).filter(Boolean))]};
}
async function resolveLinked(start,ctx,{provider,display,pageLabel,budgetMs=16000,read=fetchPublic,resolveService=require('./resolveContext').resolve,seedText=null,headers={},signal,children=CHILD_EXTRACTORS,directoryOf=DIRECTORY_OF,directoryPlayer=null,runtimeMinutes=id=>require('../selfheal/proof').runtimeMinutes(id)}={}){
 const errors=[];
 // Use the same verified mapping as catalog discovery. The current directory
 // moved off iqsmartgames; a hard-coded old domain silently skipped its API.
 const directoryHosts=new Set(require('./page').liveCfg().servers
  .filter(server=>server.extractor===directoryOf).flatMap(server=>server.hosts||[]).map(host=>String(host).toLowerCase()));
 const deadline=Date.now()+budgetMs,seen=new Set(),services=new Set(),urls=new Set(),out=[],empty=[];
 const requestHeaders={'User-Agent':UA,Referer:new URL(start).origin+'/',...headers};
 async function bounded(promise) {
  const left=remaining(deadline,budgetMs);let timer;
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Linked source budget spent')),left);})]);}finally{clearTimeout(timer);}
 }
 async function visit(url,depth,text=null){
  if(signal?.aborted)throw signal.reason;
  try{const normalized=new URL(url);normalized.hash='';url=normalized.href;}catch{return;}
  if(depth>4||seen.size>=8||seen.has(url))return;
  seen.add(url);remaining(deadline,8000);
  let body=text;
  if(body==null){const response=await read(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(remaining(deadline,8000))]):AbortSignal.timeout(remaining(deadline,8000)),headers:requestHeaders});
   if(signal?.aborted)throw signal.reason;
   const limited=quotaError(response,pageLabel);if(limited)throw limited;
   if(response.status>=300&&response.status<400&&response.location){await visit(new URL(response.location,url).href,depth+1);return;}
   if(response.status!==200){errors.push(`linked-http-${response.status}`);return;}body=response.text;
  }
  if(String(body).trimStart().startsWith('#EXTM3U')){
   const row=rowFromMaster(body,url,{provider,display,headers:requestHeaders});
   if(row&&ctx.type==='movie') {
    const minutes=await bounded(runtimeMinutes(ctx.tmdbId));
    if(minutes>0){const result=await require('../media/masterRow').runtimeCheck(body,url,minutes,u=>read(u,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(remaining(deadline,8000))]):AbortSignal.timeout(remaining(deadline,8000)),headers:requestHeaders}));
     if(result.verdict==='mismatch'){errors.push('runtime-mismatch');return;}}
   }
   if(signal?.aborted)throw signal.reason;
   if(row&&!urls.has(url)){urls.add(url);out.push({...row,serverLabel:display,providerGroup:groupOf(provider)});}return;
  }
  const decoded=parser.unpack(body),content=body+'\n'+decoded;
  for(const link of parser.mediaLinks(content,url)){
   if(urls.has(link))continue;await visit(link,depth+1);
  }
  const pageHost=new URL(url).hostname.toLowerCase(),hasFinalId=/\bFinalID\s*=/.test(content);
  // Review 2026-12-19 finding 9: say once per host when a directory page sits
  // on a host the gdmirror config does not list (its rows are skipped).
  if(hasFinalId&&!directoryHosts.has(pageHost)&&!unlistedDirectoryHosts.has(pageHost)){
   if(unlistedDirectoryHosts.size>=256)unlistedDirectoryHosts.clear();
   unlistedDirectoryHosts.add(pageHost);
   console.warn(`[mmhub] gd directory page on unlisted host ${pageHost}: skipped (add it to the ${directoryOf} server hosts)`);
  }
  const directory = directoryHosts.has(pageHost) && hasFinalId
    ? await require('./gdDirectory').links(content,url,ctx,{signal,label:(directoryOf&&labelOf(directoryOf))||directoryOf||undefined,player:directoryPlayer,read:async(u,opts)=>read(u,{...opts,headers:{...requestHeaders,...opts.headers},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(remaining(deadline,8000))]):AbortSignal.timeout(remaining(deadline,8000))})}) : [];
  if(directory.upstreamError)errors.push('directory-partial');
  const listed=[...directory,...parser.serverItems(content,url),...parser.embedLinks(content,url)];
  // GD mirror test 2026-12-21: known services (Vidrift, VidBolt, VIDOUT,
  // Insertunit) go before unknown embed pages. Those pages (vidrock.net,
  // vsembed.ru, vidnest.fun) gave no rows and spent up to 8 s each, so the
  // budget ran out before Vidrift: 1709391 lost its Vidrift row. Order is
  // otherwise kept.
  const known=link=>{try{return Boolean(serviceFor(link.url,link.platform,children));}catch{return false;}};
  const candidates=[...listed.filter(known),...listed.filter(link=>!known(link))];
  for(const link of candidates.slice(0,16)){
   if(signal?.aborted)throw signal.reason;
   const sameProxy=new URL(link.url).origin===new URL(url).origin && /proxy|embed|player|stream/i.test(new URL(link.url).pathname);
   const service=serviceFor(link.url,link.platform,children);
   if(sameProxy&&link.url!==url){await visit(link.url,depth+1);continue;}
   if(service){
    if(services.has(service))continue;services.add(service);
    let rows;try{rows=await bounded(resolveService(service,ctx));}catch(error){if(signal?.aborted)throw signal.reason;errors.push(`${service}: ${String(error?.message||error).slice(0,80)}`);continue;}
    if(signal?.aborted)throw signal.reason;
    if(rows?.upstreamError||rows?.timedOut)errors.push(`${service}-partial`);
    else if(!rows?.length)empty.push(`${service}: ${rows?.notListed?'not listed':rows?.titleEmpty?'title empty':'no rows'}`);
    for(const row of rows||[])if(row.url&&!urls.has(row.url)){urls.add(row.url);out.push(taggedChild(row,provider,`${display} / ${labelOf(service)}`));}
   }else if((link.kind==='embed'||new URL(link.url).origin===new URL(url).origin && /proxy|embed|player|stream/i.test(new URL(link.url).pathname)) && !/\.(?:js|css|png|jpe?g|gif|svg|webp|ico|woff2?)$/i.test(new URL(link.url).pathname)){
    try{await visit(link.url,depth+1);}catch(error){if(signal?.aborted||error.status===429)throw error;errors.push('linked-page');}
   }
  }
 }
 try { await visit(start,0,seedText); }
 catch(error) {
  // A deadline ends discovery, not the validity of rows already resolved.
  // Viewer cancellation must still propagate, even after a row was found.
  const cancelled=signal?.aborted&&signal.reason?.name!=='TimeoutError';
  if(!out.length||cancelled)throw error;
  errors.push('discovery-incomplete');
 }
 // Say which child said what: "Cineverse: no supported playable sources"
 // alone hid that its only server, Vidrift, answered not-listed (2026-12-19).
 const why=[...new Set([...errors,...empty])].join(', ').slice(0,240);
 // Review 2026-12-20: no child errored and every child said not-listed or
 // gave no rows (Cineverse -> Vidrift on Dhootha). That is an empty answer,
 // not an outage: throwing kept mm:cineverse degraded for good.
 if(!out.length&&!errors.length&&empty.length){
  const result=Object.assign([],{emptyReason:why});
  if(empty.every(e=>/: (not listed|title empty)$/.test(e)))result.notListed=true;
  return result;
 }
 if(!out.length)throw new Error(`${display}: no supported playable sources in published embed${why?` (${why})`:''}`);
 if(errors.length)out.upstreamError=`Some linked services failed: ${[...new Set(errors)].join(', ')}`.slice(0,300);
 return out;
}
module.exports={resolveLinked,serviceFor,taggedChild,labelOf,UA};
