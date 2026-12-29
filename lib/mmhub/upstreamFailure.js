'use strict';
const {explain,isDailyQuota,nextUtcMidnight}=require('../selfheal/classify');

// Preserve cooldown instructions as seconds, including HTTP-date headers.
function retryAfterSeconds(value, now=Date.now()) {
 if(value==null||String(value).trim()==='')return null;
 const text=String(value).trim();
 const seconds=/^\d+$/.test(text)?Number(text):Math.ceil((Date.parse(text)-now)/1000);
 return Number.isSafeInteger(seconds)&&seconds>0?seconds:null;
}

// label: the caller's page or record label (linkedResolver passes its catalogue page's).
function quotaError(response,label,now=Date.now()) {
 const who=label?`${label} `:'';
 const result=explain({status:response.status,body:response.text});
 if(result.rule!=='quota'&&result.rule!=='throttle')return null;
 // Retry-After wins. A daily plan limit (Cloudflare 1027, Nexus 2026-12-19:
 // limited from 07:53-15:38 UTC to midnight every day) waits for 00:00 UTC.
 const daily=result.rule==='quota'&&isDailyQuota({status:response.status,body:response.text});
 const retryAfter=retryAfterSeconds(response.retryAfter,now)||(daily?Math.ceil((nextUtcMidnight(now)-now)/1000):(result.rule==='quota'?3600:900));
 if(daily)console.warn(`[selfheal] ${who}daily quota (1027): back off ${retryAfter}s until 00:00 UTC`);
 return Object.assign(new Error(`${who}upstream ${result.rule==='quota'?'quota reached':'rate limited'}`),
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
/**
 * The provider answered 404 for this one title (hubcloud player page,
 * onetouchtv episode): a miss in the counts, not a provider error. Other
 * titleEmpty errors (a server not heard, a 429) stay errors. The error is still
 * thrown, so the miss is never cached as "no streams".
 */
function isTitleMiss(err) {
    return Boolean(err && err.titleEmpty === true && err.status === 404);
}

module.exports={quotaError,retryAfterSeconds,throttleSeconds,isTitleMiss};
