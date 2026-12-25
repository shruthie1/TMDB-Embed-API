// Frozen copy of providers/gdmirror.js at 8bff891, before the shared types. Runs only when the provider's engine is
// `legacy` (providers/registry.js engineOf). Delete once the new path has proven itself in production.
'use strict';
const {resolveLinked}=require('../../lib/mmhub/linkedResolver');
const page=require('../../lib/mmhub/page');
const _deps={read:page.read,resolveLinked,imdbOf:(type,id)=>require('../../utils/tmdb').resolveImdbId(type,id)};
async function getGdMirrorStreams(tmdbId,mediaType='movie',season=null,episode=null){
 if(mediaType!=='movie'&&!(season&&episode))return Object.assign([],{notListed:true});
 const signal=AbortSignal.timeout(16000);
 const ctx={tmdbId:String(tmdbId),type:mediaType==='movie'?'movie':'tv',season,episode};
 let siteError=null;
 const catalog=await _deps.read(ctx,{signal,onSiteFailure:e=>{siteError=e;}});
 // The site's reason (e.g. "HTTP 301 moved to <host>") reaches the admin page.
 if(!catalog)throw new Error(`GD mirror: catalog lookup unavailable${siteError?`: ${siteError.message}`:''}`);
 const server=catalog.servers.find(s=>/^gd mirror$/i.test(s.name));
 if(!server){
  // Prod 2026-12-19: 7 runs said only "returned 0 streams". Name the empty.
  console.warn(`[gdmirror] ${ctx.tmdbId} not listed: ${catalog.notListed||!catalog.path?'MultiMovies catalogue has no page for the title':`MultiMovies page ${catalog.path} has no GD mirror server`}`);
  return Object.assign([],{notListed:true});
 }
 ctx.imdbId=await _deps.imdbOf(ctx.type,ctx.tmdbId);
 return _deps.resolveLinked(server.url,ctx,{provider:'gdmirror',display:'GD mirror',signal});
}
module.exports={getGdMirrorStreams,_deps,CANARY_TITLE:{tmdbId:'579974',mediaType:'movie'}};
