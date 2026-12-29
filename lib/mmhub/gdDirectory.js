'use strict';
const {stringAt}=require('./embedded');
const {quotaError}=require('./upstreamFailure');
const {publicBase}=require('./publishedSources');

// The current published directory uses bare DNS names; older pages used full
// origins. Normalize data only, retaining the same public-HTTPS restrictions as
// the actual transport. Never accept URL credentials, paths or custom ports.
function directoryOrigin(value,fallback){
 const raw=String(value||fallback||'').trim();
 const candidate=raw.includes('://')?raw:`https://${raw}`;
 const origin=publicBase(candidate);
 if(!origin)throw new Error('GD directory host URL unavailable');
 return origin;
}
function variables(html){
 const result={};
 // epname: the series page's episode variable (2026-12-21); its templates use ${epname}.
 for(const name of ['FinalID','idType','myKey','player_base','api_url','season','episode','epname']){
  const re=new RegExp('\\b(?:let|var|const)\\s+'+name+'\\s*=\\s*','g');const m=re.exec(html);if(!m)continue;
  const str=stringAt(html,m.index+m[0].length);
  if(str)result[name]=str.value;else {const number=/^\d+/.exec(html.slice(m.index+m[0].length));if(number)result[name]=number[0];}
 }
 return result;
}
// The page picks one list: `fallbackLinks = idType === "imdbid" ? [A] : [B]`.
// GD mirror test 2026-12-21: reading both lists, and `//` commented entries,
// fed a TMDB id to IMDb-only embeds (Dhootha: autoembed, multiembed, vidsrc.cc)
// that spent the 16 s budget before Vidrift (Telugu) was reached. Returns the
// [start,end) of the list the page uses, or null when the shape is not found.
function closeBracket(html,open){
 let depth=0;
 for(let i=open;i<html.length;i++){const c=html[i];if(c==='[')depth++;else if(c===']'&&--depth===0)return i+1;}
 return -1;
}
function activeList(html,idType){
 const m=/\bidType\s*===\s*["'](imdbid|tmdbid)["']\s*\?\s*/.exec(html);
 if(!m||!idType)return null;
 const aStart=m.index+m[0].length;if(html[aStart]!=='[')return null;
 const aEnd=closeBracket(html,aStart);if(aEnd<0)return null;
 const colon=/^\s*:\s*/.exec(html.slice(aEnd));if(!colon)return null;
 const bStart=aEnd+colon[0].length;if(html[bStart]!=='[')return null;
 const bEnd=closeBracket(html,bStart);if(bEnd<0)return null;
 return m[1]===idType?[aStart,aEnd]:[bStart,bEnd];
}
function templates(html,vars){
 const out=[];
 const span=activeList(html,vars.idType);
 for(const match of html.matchAll(/\blink\s*:\s*`([^`]+)`/g)){
  if(span&&(match.index<span[0]||match.index>=span[1]))continue;
  const lineStart=html.lastIndexOf('\n',match.index)+1;
  if(/^\s*\/\//.test(html.slice(lineStart,match.index)))continue;
  const url=match[1].replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,(_m,key)=>vars[key]??'${'+key+'}');
  if(!url.includes('${')&&/^https?:\/\//.test(url))out.push({url,label:'Published fallback',kind:'embed'});
 }
 return out;
}
function fileList(value){
 if(Array.isArray(value))return value;
 if(!value||typeof value!=='object')return [];
 for(const key of ['data','files','results','sources'])if(Array.isArray(value[key]))return value[key];
 return [];
}
function decodeCodes(value){
 if(value&&typeof value==='object')return value;
 if(typeof value!=='string'||value.length>512000)return {};
 for(const s of [value,Buffer.from(value,'base64').toString('utf8')]){try{const p=JSON.parse(s);if(p&&typeof p==='object')return p;}catch{/* The directory publishes both plain and base64 JSON; try the next form. */}}
 return {};
}
function mirrors(reply){
 const sources=reply?.sources||{},codes=decodeCodes(reply?.mresult),out=[];
 for(const [key,raw]of Object.entries(sources)){
  const site=typeof raw==='string'?raw:raw?.siteUrl||raw?.site_url||raw?.url;
  const code=codes[key];if(!site||typeof site!=='string')continue;
  let url=site;
  if(typeof code==='string'&&/^https?:\/\//.test(code))url=code;
  else if(typeof code==='string'){url=site.includes('{id}')?site.replace('{id}',encodeURIComponent(code)):site+code;}
  else if(code&&typeof code==='object'&&typeof code.url==='string')url=code.url;
  if(/^https?:\/\//.test(url))out.push({url,label:key,kind:'embed'});
 }
 return out;
}
// label: the directory record's label (linkedResolver), for the error texts.
async function links(html,page,ctx,{read,signal,label='GD directory',player:playerAddress=null}){
 if(signal?.aborted)throw signal.reason;
 const vars=variables(html),fallbacks=templates(html,vars);
 const out=[...fallbacks];
 function partial(error){
  if(signal?.aborted&&signal.reason?.name!=='TimeoutError')throw signal.reason;
  if(!out.length)throw error;
  out.upstreamError='GD directory discovery incomplete';return out;
 }
 if(!vars.FinalID||!['imdbid','tmdbid'].includes(vars.idType))return fallbacks;
 if(vars.idType==='tmdbid'&&String(ctx.tmdbId)!==vars.FinalID)throw new Error(`${label} title identity mismatch`);
 // Prod 2026-12-19 Saiyaara: the bare message could not say which side was
 // wrong. Name both ids and the page (no query); the check is unchanged.
 if(vars.idType==='imdbid'&&(!ctx.imdbId||ctx.imdbId!==vars.FinalID))throw new Error(`${label} IMDb identity not verified: page ${vars.FinalID}, TMDB ${ctx.imdbId||'none'} (${String(page).split(/[?#]/)[0]})`);
 let base;
 try{base=directoryOrigin(vars.api_url,new URL(page).origin);}catch(error){return partial(error);}
 const endpoint=new URL(ctx.type==='movie'?'/mymovieapi':'/myseriesapi',base);
 endpoint.searchParams.set(vars.idType,vars.FinalID);endpoint.searchParams.set('key',vars.myKey||'');
 if(ctx.type!=='movie'){endpoint.searchParams.set('season',String(ctx.season));endpoint.searchParams.set('epname',String(ctx.episode));}
 let response;
 try{response=await read(endpoint.href,{signal});}catch(e){return partial(e);}
 if(signal?.aborted)return partial(signal.reason);
 const limited=quotaError(response,label);if(limited)return partial(limited);
 if(response.status!==200)return partial(new Error(`GD directory HTTP ${response.status}`));
 let data;try{data=JSON.parse(response.text);}catch{return partial(new Error('GD directory format unavailable'));}
 for(const item of fileList(data).slice(0,3)){
  if(signal?.aborted)return partial(signal.reason);
  const slug=item?.fileslug||item?.slug||item?.file_slug||item?.id;if(!slug)continue;
  // The player address: the page's player_base, else the record's delegate.directoryPlayer.
  // Neither: the helper step is skipped (the page's own links stay), never a fixed host.
  if(!vars.player_base&&!playerAddress){out.upstreamError='GD directory discovery incomplete';break;}
  let player;
  try{player=directoryOrigin(vars.player_base,playerAddress);}catch(error){return partial(error);}
  const body=new URLSearchParams({sid:String(slug),UserFavSite:'',currentDomain:JSON.stringify([new URL(base).hostname,new URL(player).hostname])});
  try {
   const r=await read(`${player}/embedhelper2.php`,{signal,method:'POST',body:body.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded',Referer:page}});
   if(signal?.aborted)return partial(signal.reason);
   const limited=quotaError(r,`${label} helper`);if(limited)return partial(limited);
   if(r.status!==200){out.upstreamError='GD directory discovery incomplete';continue;}
   try{out.push(...mirrors(JSON.parse(r.text)));}catch{out.upstreamError='GD directory discovery incomplete';}
  }catch(error){
   if(signal?.aborted||error.status===429)return partial(error);
   out.upstreamError='GD directory discovery incomplete';
  }
 }
 const result=[...new Map(out.map(x=>[x.url,x])).values()].slice(0,16);
 if(out.upstreamError)result.upstreamError=out.upstreamError;
 return result;
}
module.exports={variables,templates,fileList,mirrors,links,directoryOrigin};
