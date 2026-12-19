'use strict';
// Supabase is the durable shared record; SQLite holds the cache/outbox.
// Never called as a blocking step in a provider resolve.
const SLOT = 'chitram-supabase-config';
const same = (a,b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Key order free: Supabase jsonb returns keys in its own order, so a document
// just published must not look changed on the next poll.
const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v==='object'
 ? Object.fromEntries(Object.keys(v).sort().map((k)=>[k,canonical(v[k])])) : v;
const digest = (v) => require('crypto').createHash('sha256').update(JSON.stringify(canonical(v ?? null))).digest('hex');
// A field heal past its own expiresAt is never served (upstreamBase.fieldFresh)
// and is dropped here, on load and before every sync. Prod 2026-12-19: the
// mmhub site lease that expired 2026-12-08 was still stored and published.
// Host bases and fields without expiresAt are kept: a stale base stays a
// rediscover candidate (upstreamBase TTL_MS).
function pruneExpired(doc, now = Date.now()) {
 const out=structuredClone(doc || {});
 for(const [provider,entry] of Object.entries(out)) {
  if(!entry || typeof entry!=='object') continue;
  if(entry.fields && typeof entry.fields==='object') {
   for(const [field,h] of Object.entries(entry.fields)) if(h && h.expiresAt && now>=Number(h.expiresAt)) delete entry.fields[field];
   if(!Object.keys(entry.fields).length) delete entry.fields;
  }
  if(!Object.keys(entry).length) delete out[provider];
 }
 return out;
}
function mergeHeals(base, local, remote) {
 const out=structuredClone(remote || {});
 for(const provider of new Set([...Object.keys(base || {}),...Object.keys(local || {})])) {
  const before=base?.[provider] || {}, after=local?.[provider] || {};
  const target=out[provider] ||= {};
  for(const field of new Set([...Object.keys(before.fields || {}),...Object.keys(after.fields || {})])) {
   const b=before.fields?.[field], l=after.fields?.[field], r=target.fields?.[field];
   if(same(b,l)) continue;
   target.fields ||= {};
   if(l && (!r || same(r,b) || Number(l.verifiedAt)>=Number(r.verifiedAt))) target.fields[field]=structuredClone(l);
   else if(!l && same(r,b)) delete target.fields[field];
  }
  if(!same(before.base,after.base)) {
   const r=target.base,l=after.base;
   if(l && (!r || same(r,before.base) || Number(l.checkedAt || l.updatedAt)>=Number(r.checkedAt || r.updatedAt))) target.base=structuredClone(l);
   else if(!l && same(r,before.base)) delete target.base;
  }
  if(target.fields && !Object.keys(target.fields).length) delete target.fields;
  if(!Object.keys(target).length) delete out[provider];
 }
 return out;
}
function createCloud(deps = {}) {
 const store = () => deps.store || require('../../utils/store').getStore();
 const credentials = () => deps.credentials?.() || {
  url: process.env.CHITRAM_SUPABASE_URL, key: process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY,
 };
 const builtin = () => deps.builtin?.() || JSON.parse(require('fs').readFileSync(require('path').join(__dirname,'../../routes/resolve-config.json'),'utf8'));
 const apply = (config, heals) => {
  if (deps.apply) return deps.apply(config, heals);
  require('./config').shared.setCloud(config);
  require('../../utils/upstreamBase').replaceFromCloud(heals);
 };
 let state, running = null, timer = null, stopped = false;
 // Digests of what this process last applied locally and last observed in
 // Supabase. An unchanged poll then writes nothing and posts nothing; a new
 // process (fresh VM) has none, so its first sync restores from Supabase.
 let appliedDigest = null, observedDigest = null;
 const applyOnce = (config, heals) => {
  const d=digest({config,heals});
  if (d===appliedDigest) return false;
  apply(config,heals);appliedDigest=d;return true;
 };
 const load = () => state ||= store().healsGet(SLOT) || { revision:0, seq:0, pending:null, config:null, heals:{} };
 const save = () => store().healsPut(SLOT,state);
 const enabled = () => { const c=credentials();return Boolean(c.url && c.key); };
 function enqueue(doc) {
  if (!enabled()) return;
  load();state.pending=structuredClone(doc);state.seq++;
  try { save(); } finally { schedule(500); }
 }
 function schedule(ms) {
  if (stopped || timer) return;
  timer=setTimeout(()=>{timer=null;sync().catch(()=>{});},ms);timer.unref?.();
 }
 async function request(path, options={}) {
  const c=credentials(), url=new URL(c.url);
  if (url.protocol!=='https:' || url.username || url.password || url.pathname!=='/') throw new Error('Invalid Supabase origin');
  const r=await (deps.fetch || globalThis.fetch)(url.origin+path,{
   ...options,redirect:'error',signal:AbortSignal.timeout(4000),
   headers:{apikey:c.key,Authorization:`Bearer ${c.key}`,'Content-Type':'application/json'},
  });
  // Do not log response bodies, URLs or credentials on failures.
  if (!r.ok) { await r.body?.cancel?.();throw new Error(`Supabase HTTP ${r.status}`); }
  const text=await require('../mmhub/boundedText').boundedText(r);
  if (Buffer.byteLength(text)>262144) throw new Error('Supabase config too large');
  return JSON.parse(text);
 }
 async function perform() {
  if (!enabled()) return { skipped:true };
  let seq;
  try {
   load();seq=state.seq;
   const rows=await request('/rest/v1/chitram_provider_config?id=eq.production&select=revision,config,verified_heals&limit=1');
   if (!Array.isArray(rows) || rows.length>1) throw new Error('Invalid Supabase config response');
   const row=rows[0], shipped=builtin();
   if (row && (!row.config || typeof row.config!=='object' || Array.isArray(row.config) || !row.verified_heals || typeof row.verified_heals!=='object' || Array.isArray(row.verified_heals) || !Number.isSafeInteger(row.revision) || row.revision<1)) throw new Error('Invalid Supabase config row');
   const config=row && Number(row.config.version)>=Number(shipped.version) ? row.config : shipped;
   const doc=pruneExpired(state.pending !== null ? mergeHeals(state.heals,state.pending,row?.verified_heals || {}) : row?.verified_heals ?? (deps.local?.() || require('../../utils/upstreamBase').document()));
   let revision=row?.revision || 0, published=false;
   if (state.pending!==null || !row || !same(config,row.config) || !same(doc,row.verified_heals)) {
    // Compare-and-swap. Conflict keeps the durable outbox for the next attempt.
    const result=await request('/rest/v1/rpc/chitram_publish_provider_config',{method:'POST',body:JSON.stringify({p_expected_revision:revision,p_config:config,p_heals:doc})});
    if (!Number.isSafeInteger(result) || result<=revision) throw new Error('Supabase revision conflict');
    revision=result;published=true;
   }
   // Apply the local document before acknowledging it. A crash can then only
   // replay the same/newer findings, never mistake an old local copy for an edit.
   const stored=digest(state);
   let applied=false;
   if (state.seq===seq) applied=applyOnce(config,doc);
   else {
    // Incorporate cloud-only siblings into the newer local snapshot before its
    // merge baseline advances; absence must not become an accidental deletion.
    const rebased=pruneExpired(mergeHeals(state.heals,state.pending,doc));
    applied=applyOnce(config,rebased);
    state.pending=rebased;
   }
   state.revision=revision;state.config=structuredClone(config);state.heals=structuredClone(doc);
   // A heal accepted while HTTP was pending is never cleared by an old response.
   if (state.seq===seq) state.pending=null;
   // Write the cache only when it changed (a new revision with equal content still counts).
   if (digest(state)!==stored) save();
   if (published || applied) {
    console.log(`[selfheal-cloud] sync ok rev=${revision} published=${published} applied=${applied}`);
   }
   if (deps.runtime) {
    const observed=deps.runtime();
    const d=digest({revision,observed});
    if (d!==observedDigest) {
     const accepted=await request('/rest/v1/rpc/chitram_observe_provider_runtime',{method:'POST',body:JSON.stringify({
      p_expected_revision:revision,p_effective_config:observed.effective_config,p_providers:observed.providers,
     })});
     if (accepted!==true) throw new Error('Supabase observation revision conflict');
     observedDigest=d;
    }
   }
   schedule(state.pending ? 500 : 60000);
   return {ok:true,revision,pending:state.pending!==null};
  } catch (e) {
   schedule(30000);
   console.warn(`[selfheal-cloud] sync deferred (${String(e.message).startsWith('Supabase HTTP')?e.message:'network, revision or storage failure'}); local configuration retained`);
   return {ok:false,pending:Boolean(state?.pending)};
  }
 }
 function sync() { if (running) return running;running=perform().finally(()=>{running=null;});return running; }
 function start() {
  stopped=false;if (!enabled()) return;
  try {
  load();
  const local=deps.local?.() || require('../../utils/upstreamBase').document();
  // Recover a local mirror accepted just before a crash/outbox-write failure.
  if(state.pending===null && !same(local,state.heals)) enqueue(local);
  if (state.config) {
   const shipped=builtin();
   applyOnce(Number(state.config.version)>=Number(shipped.version)?state.config:shipped,pruneExpired(state.pending ?? state.heals));
  }
  } catch { console.warn('[selfheal-cloud] cached configuration unavailable; retaining current local config'); }
  sync().catch(()=>{});
 }
 function stop() { stopped=true;if(timer)clearTimeout(timer);timer=null; }
 return {enqueue,sync,start,stop,status:()=>({enabled:enabled(),revision:load().revision,pending:load().pending!==null})};
}
const shared=createCloud({runtime:()=>require('./runtimeSnapshot').capture()});
module.exports={createCloud,mergeHeals,pruneExpired,...shared};
