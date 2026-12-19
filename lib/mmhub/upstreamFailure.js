'use strict';
const {explain}=require('../selfheal/classify');

// Preserve cooldown instructions as seconds, including HTTP-date headers.
function retryAfterSeconds(value, now=Date.now()) {
 if(value==null||String(value).trim()==='')return null;
 const text=String(value).trim();
 const seconds=/^\d+$/.test(text)?Number(text):Math.ceil((Date.parse(text)-now)/1000);
 return Number.isSafeInteger(seconds)&&seconds>0?seconds:null;
}

function quotaError(response,label='MultiMovies',now=Date.now()) {
 const result=explain({status:response.status,body:response.text});
 if(result.rule!=='quota'&&result.rule!=='throttle')return null;
 const retryAfter=retryAfterSeconds(response.retryAfter,now)||(result.rule==='quota'?3600:900);
 return Object.assign(new Error(`${label} upstream ${result.rule==='quota'?'quota reached':'rate limited'}`),
  {status:429,upstreamStatus:response.status,retryAfter,retryable:true,...result});
}
// The back-off window a provider error asks for, in seconds, or null. Only a
// 429 with a window that the provider marks throttleScope 'provider' counts:
// its whole upstream is limiting us (Nexus). A linked page's 429 may be one
// third-party host for one title and must not park the provider. Capped at a
// day so a bad header cannot park a provider for good.
function throttleSeconds(err) {
 if(!err||Number(err.status)!==429||err.throttleScope!=='provider')return null;
 const s=Math.ceil(Number(err.retryAfter));
 return Number.isFinite(s)&&s>0?Math.min(86400,s):null;
}
module.exports={quotaError,retryAfterSeconds,throttleSeconds};
