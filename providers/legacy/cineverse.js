// Frozen copy of providers/cineverse.js at 8bff891, before the shared types. Runs only when the provider's engine is
// `legacy` (providers/registry.js engineOf). Delete once the new path has proven itself in production.
'use strict';
const {resolveLinked}=require('../../lib/mmhub/linkedResolver');
const page=require('../../lib/mmhub/page');
const _deps={read:page.read,resolveLinked};
async function getCineverseStreams(tmdbId,mediaType='movie',season=null,episode=null){
 if(mediaType!=='movie'&&!(season&&episode))return Object.assign([],{notListed:true});
 const signal=AbortSignal.timeout(16000);
 const ctx={tmdbId:String(tmdbId),type:mediaType==='movie'?'movie':'tv',season,episode};
 let siteError=null;
 const catalog=await _deps.read(ctx,{signal,onSiteFailure:e=>{siteError=e;}});
 // The site's reason (e.g. "HTTP 301 moved to <host>") reaches the admin page.
 if(!catalog)throw new Error(`Cineverse: catalog lookup unavailable${siteError?`: ${siteError.message}`:''}`);
 const server=catalog.servers.find(s=>/^cineverse$/i.test(s.name));
 if(!server)return Object.assign([],{notListed:true});
 return _deps.resolveLinked(server.url,ctx,{provider:'cineverse',display:'Cineverse',signal});
}
module.exports={getCineverseStreams,_deps,CANARY_TITLE:{tmdbId:'579974',mediaType:'movie'}};
