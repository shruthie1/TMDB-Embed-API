const { config } = require('../utils/config');
const path = require('path');
const fs = require('fs');
const records = require('../lib/providers/records');
const contract = require('../lib/providers/contract');
const { normaliseStreams } = require('../utils/streamSchema');

// Lazy load cache for providers
const providerCache = new Map();

// Which providers exist, and each one's entry function: lib/providers/records.js.
// One module per record id (providers/<id>.js). Run order is records.serverOrder(),
// by id; it can decide ties.
// A custom record (admin-made, data type) has no file: `custom:<id>`, built
// from the record by its type's create() (customModule below).
// A record with no code file: admin-made, or a shipped record of a type that
// runs from data alone (json-source: providers/types/json-source.js).
const FILELESS_TYPES = Object.freeze(['json-source']);
const fileless = (id) => records.isCustom(id) || FILELESS_TYPES.includes((records.get(id) || {}).type);
function getProviderFiles() {
  return records.serverOrder().map((id) => (fileless(id)
    ? { name: id, file: `custom:${id}`, functionName: 'resolveTitle', custom: true }
    : { name: id, file: `${id}.js`, functionName: records.get(id).entry }));
}
// The list follows admin changes (records.live): the same list while none lands.
const providerInfos = records.live(getProviderFiles);

// Custom providers fetch only through the address guard, https only, at every
// redirect (lib/providers/safeFetch.js). The TMDB lookups are the shared ones.
function customDeps(record) {
  const safe = require('../lib/providers/safeFetch');
  const step = (record.limits && record.limits.stepTimeoutMs) || 6000;
  return {
    fetchText: (url, headers, timeoutMs = step) => safe.fetchText(url, headers, timeoutMs),
    imdbOf: (type, tmdbId) => require('../utils/tmdb').resolveImdbId(type, tmdbId),
    runtimeMinutes: (tmdbId) => require('../lib/selfheal/proof').runtimeMinutes(tmdbId),
    fetchPage: (url, options = {}) => safe.fetchPage(url, options),
    read: (url, options = {}) => safe.read(url, options),
  };
}
const CUSTOM_TYPES = Object.freeze(['embed-hls', 'catalogue-hls', 'linked', 'json-source']);
/** The resolver of a data-type record ({ resolve, resolveTitle }), built by its type. Throws on a bad record. */
function customResolver(record, opts = {}) {
  if (!CUSTOM_TYPES.includes(record.type)) throw new Error(`${record.id}: type ${record.type} cannot run from a record`);
  // sandbox: admin patterns run in the pattern worker with a hard time limit.
  // trial: an admin test; nothing it learns or counts reaches the live provider.
  // A shipped json-source record: its patterns are the shipped ones (no worker), and it reads the live record.
  const shipped = records.isShipped(record.id);
  return require(`./types/${record.type}`).create(record, { deps: opts.deps || customDeps(record), sandbox: !shipped, trial: Boolean(opts.trial),
    ...(opts.current ? { current: opts.current } : {}), ...(opts.limits ? { limits: opts.limits } : {}) });
}
const customCache = new Map();
function keptHealOf(id) {
  const file = path.join(__dirname, 'legacy', `${id}.js`);
  if (!/^[a-z0-9-]+$/.test(id) || !fs.existsSync(file)) return null;
  const m = require(file);
  const out = {};
  if (m && m.UPSTREAM) out.UPSTREAM = m.UPSTREAM;
  if (m && typeof m.keyHeal === 'function') out.keyHeal = m.keyHeal;
  // The canary's explore (every source once) stays the kept code's until the engine has one.
  if (m && typeof m.exploreVariants === 'function') out.exploreVariants = m.exploreVariants;
  return Object.keys(out).length ? out : null;
}

function customModule(id) {
  const record = records.get(id);
  if (!record || !fileless(id)) return null;
  const hit = customCache.get(id);
  if (hit && hit.record === record) return hit.module;
  let module = null;
  try {
    const r = customResolver(record, records.isShipped(id) ? { current: () => records.get(id) } : {});
    module = { resolve: r.resolve, resolveTitle: r.resolveTitle };
    // A moved server keeps its heal facts in its kept file (providers/legacy/<id>.js): the
    // upstream it heals and its key heal (wave 2, moves/wave2/keys.md "Switch back").
    const kept = keptHealOf(id);
    if (kept) Object.assign(module, kept);
    records.noteBuild(id, record, null);
  } catch (e) {
    console.error(`Failed to build custom provider ${id}:`, e.message);
    // Fix brief G1: shown in the admin list, not only logged.
    records.noteBuild(id, record, `build failed: ${e.message}`);
  }
  customCache.set(id, { record, module });
  return module;
}

// Load a provider module
function loadProvider(providerFile) {
  if (String(providerFile).startsWith('custom:')) return customModule(String(providerFile).slice(7));
  if (!providerCache.has(providerFile)) {
    try {
      providerCache.set(providerFile, require(path.join(__dirname, providerFile)));
    } catch (e) {
      console.error(`Failed to load provider ${providerFile}:`, e.message);
      return null;
    }
  }
  return providerCache.get(providerFile);
}

// Domain self-healing (utils/upstreamBase.js) for providers that export
// UPSTREAM. A throw, a timeout, or an empty answer on a title every source
// should carry counts toward the streak; an empty answer on any other title
// is a catalogue gap and counts for nothing. Crossing the streak starts a
// rediscover in the background; this request is never held for it.
const upstream = require('../utils/upstreamBase');
const { classify, classifyAndLog, shouldHeal, healRoute } = require('../lib/selfheal/classify');
const healLedger = () => require('../lib/selfheal/ledger').ledger();
const keys = require('../lib/selfheal/keys');
const proof = require('../lib/selfheal/proof');
// ott tierprobe TIER_TITLES: Inception, Dune 2, Breaking Bad.
const MAINSTREAM_IDS = new Set(['27205', '693134', '1396']);
const VERIFY_TITLE = { tmdbId: '27205', mediaType: 'movie' };

/**
 * The verify a candidate host must pass before adoption (review I3):
 *   1. the provider's cheap validator, when it has one (run.validate);
 *   2. the provider's own resolve of its validation title, pinned to the
 *      candidate (one budget GET; run.ownResolve when the run must pin more);
 *   3. proof that the answer is THAT film: run.titleProven (provider-side id
 *      or title match on the candidate itself), else the HLS duration of one
 *      row against the TMDB runtime (lib/selfheal/proof.js). The answer's
 *      shape alone never adopts a host.
 */
function makeVerify(u, fn, run, budget) {
  const verifyTitle = u.verifyTitle || VERIFY_TITLE;
  return (candidate, ctx) => upstream.withBase(u.name, candidate, async () => {
    if (run && run.validate && !(await run.validate(candidate, ctx))) return false;
    if (!budget.charge(1)) {
      console.warn(`[heal] ${u.name} reject ${candidate} cap ${budget.max} GETs`);
      return false;
    }
    const r = run && typeof run.ownResolve === 'function'
      ? await run.ownResolve(candidate, fn, verifyTitle)
      : await fn(verifyTitle.tmdbId, verifyTitle.mediaType, null, null);
    if (!(Array.isArray(r) && r.length > 0)) {
      console.warn(`[heal] ${u.name} reject ${candidate} own-resolve-empty`);
      return false;
    }
    if (run && typeof run.titleProven === 'function') {
      const p = await run.titleProven(candidate, ctx, r);
      if (p === true) {
        console.warn(`[heal] ${u.name} title-proof ${candidate} ok by provider`);
        return true;
      }
      if (p === false) {
        console.warn(`[heal] ${u.name} reject ${candidate} title-mismatch`);
        return false;
      }
    }
    // The rows came from the provider's own fetch (global fetch), so the
    // proof reads them the same way; node-fetch drew HTTP 403 from the
    // vidrock and vaplayer CDNs (laptop, 2026-11-21 17:43Z).
    return proof.titleProof(u.name, candidate, r, verifyTitle.tmdbId, budget.wrap(proof.proofFetch()));
  }, ctx?.candidate?.player);
}

// Review I4: a host imported from the legacy data/provider-bases.json is
// held back until it passes this provider's verify once (first use).
function checkLegacy(providerInfo, module) {
  const u = module && module.UPSTREAM;
  if (!u || !upstream.legacyPending(u.name)) return;
  const run = typeof u.healRun === 'function' ? u.healRun() : null;
  const budget = (run && run.budget) || proof.createBudget();
  console.warn(`[heal] ${u.name} legacy-verify start`);
  upstream.verifyLegacy(u.name, makeVerify(u, servingFunction(providerInfo, module), run, budget))
    .catch((e) => console.warn(`[heal] ${u.name} legacy-verify failed: ${e.message}`));
}

// Task 6: the key heal run for a provider that exports keyHeal (vidrock,
// onetouchtv). Built only when a run starts. The found key is checked by the
// same verify as a host (own resolve + title proof) on the current host,
// under a trial (lib/selfheal/keys.js withTrial), before it is saved.
function keyHealFactory(providerInfo, module) {
  return () => {
    const u = module.UPSTREAM;
    const run = typeof u.healRun === 'function' ? u.healRun() : null;
    const budget = (run && run.budget) || proof.createBudget();
    const kh = module.keyHeal(budget.wrap(proof.proofFetch()));
    const verify = makeVerify(u, servingFunction(providerInfo, module), run, budget);
    // Review I1: no new key -> one host rediscover (null inside its cooldown).
    return { ...kh, verify: () => verify(upstream.getBase(u.name, u.seed), {}), fallback: () => startRediscover(providerInfo, module) };
  };
}

function noteUpstream(providerInfo, module, outcome, ctx, err = null, { notListed = false } = {}) {
  const u = module && module.UPSTREAM;
  if (!u) return;
  if (outcome === 'ok') { upstream.noteOk(u.name); keys.noteKeyOk(u.name); return; }
  // A failing child (err.failedProvider, linked providers) is not this
  // provider's host failing: no host streak, no rediscover.
  if (outcome === 'fail' && err && err.failedProvider && err.failedProvider !== providerInfo.name) return;
  // Soak 1 (2026-11-22 09:12:54Z): a provider error marked titleEmpty (the
  // host answered, its page parsed, the title has no rows: vidrift
  // orionStreams null, VidBolt 2xx with no source) is an empty, not a fail.
  // It never feeds the host streak or a rediscover, except on the provider's
  // own validation title (the empty rule below).
  if (outcome === 'fail' && err && err.titleEmpty === true) {
    console.warn(`[heal] ${u.name} title-empty ${ctx.tmdbId} not a host fail`);
    outcome = 'empty';
    err = null;
  }
  // A key failure (GCM tag, CBC padding) is not a move: it counts toward the
  // key streak (3) only, never the host streak.
  if (err && typeof module.keyHeal === 'function') {
    if (classify({ message: err.message, status: err.status }) === 'key') {
      keys.noteKeyFail(u.name, keyHealFactory(providerInfo, module));
      return;
    }
    keys.noteKeyOk(u.name);
  }
  // Empty answers count only on the provider's own validation title (review
  // M8: a provider that never carries Inception must not count it), or on
  // the mainstream titles when the provider names none.
  const countsEmpty = u.verifyTitle
    ? String(ctx.tmdbId) === String(u.verifyTitle.tmdbId)
    : MAINSTREAM_IDS.has(String(ctx.tmdbId));
  if (outcome === 'empty' && !countsEmpty) return;
  // An empty answer on the validation title: the host answered with nothing.
  // The canary calls that drift (rule empty); so does the request path now.
  // Prod 2026-12-12..19: vidrift's 103 rediscovers came from these empties.
  // Exception, same rule as the canary (lib/selfheal/canary.js SECOND_TITLE):
  // ShowsSt answering HTTP 200 JSON source:null (notListed) is upstream-empty,
  // not drift. The canary checks a second title; one request cannot, so no
  // ledger write here. Any other empty or page shape stays drift.
  if (outcome === 'empty' && notListed && require('../lib/selfheal/canary').SECOND_TITLE[providerInfo.name]) {
    console.warn(`[heal] ${u.name} upstream-empty on validation title ${ctx.tmdbId} (source null): no drift, no rediscover`);
    return;
  }
  if (outcome === 'empty') {
    console.warn(`[heal] ${u.name} empty on validation title ${ctx.tmdbId}: drift, no rediscover`);
    healLedger().noteDrift(u.name, { rule: 'empty', error: `0 rows for ${ctx.tmdbId}` });
    return;
  }
  // Review I1: a Cloudflare challenge (blocked, incl. HTTP 403), a throttle
  // (HTTP 429) or a 5xx is not a move: rediscovering only spends requests.
  // A timeout or a reset streak may be a move, so it heals (the old rule).
  // 2026-12-19 audit item 1: drift (the host answers, the parser or the
  // catalogue does not) is never a host move. It is recorded heal-needed in
  // the heal ledger and re-verified by the canary on back-off; the request
  // path no longer loops rediscovery on it (vidrift: 103 runs, 0 adopts).
  if (err) {
    const r = classifyAndLog(u.name, { message: err.message, status: err.status, base: err.hostFailure === true }, { full: true });
    if (healRoute(r) === 'drift') {
      console.warn(`[heal] ${u.name} skip rediscover (${r.kind} ${r.rule}): heal-needed, canary re-verifies`);
      healLedger().noteDrift(u.name, { rule: r.rule, error: err.message });
      return;
    }
    if (!shouldHeal(r)) {
      console.warn(`[heal] ${u.name} skip rediscover (${r.kind} ${r.rule})`);
      return;
    }
  }
  // Quota/blocked/5xx observations must not seed a later host-failure streak.
  if (upstream.noteFail(u.name) < upstream.FAIL_STREAK) return;
  const already = upstream.pending(u.name);
  const run = startRediscover(providerInfo, module);
  // One line per real run; inside the ledger back-off nothing is logged.
  if (run && run !== already) console.warn(`[registry] ${providerInfo.name} failed ${upstream.failStreak(u.name)}x in a row on ${upstream.getBase(u.name, u.seed)} - rediscovering`);
}

// One host rediscover with this provider's heal run. Returns the run's
// promise, or null inside the heal-ledger back-off (upstreamBase).
function startRediscover(providerInfo, module) {
  const u = module.UPSTREAM;
  const fn = servingFunction(providerInfo, module);
  const current = upstream.getBase(u.name, u.seed);
  // A provider-specific heal run (extra config hosts, lazy trails, a cheap
  // validator that runs before the full resolve). See lib/selfheal/vidbolt.js.
  const run = typeof u.healRun === 'function' ? u.healRun() : null;
  // One 12-GET budget for the whole run (review M6): redirects, player scans,
  // trails, validation, each own resolve and the title proof.
  const budget = (run && run.budget) || proof.createBudget();
  return upstream.triggerRediscover(u.name, {
    seed: u.seed,
    player: u.player ? u.player(current) : undefined,
    aggregatorSlug: u.aggregatorSlug,
    extra: run ? run.extra : u.extra,
    trails: run ? run.trails : undefined,
    budget,
    // Pending path heals are saved only after their host passed (review I2).
    onApplied: run && typeof run.onApplied === 'function' ? run.onApplied : undefined,
    verify: makeVerify(u, fn, run, budget),
  });
}

// A3 (VM 2026-11-21..22): vidrift's masters answered 404 on /m3u8-proxy for
// ~16 h after a host move, while its resolves were classed title-empty, so
// the request-path streak never filled and the heal came 14 h late. A master
// 404/410 seen by the proxy on a provider's current base host now counts on a
// separate streak (a resolve ok does not reset it; a proxy 2xx on that host
// does). Crossing FAIL_STREAK starts the same rediscover, under its cooldown.
const proxyStreak = new Map();
function hostOfUrl(u) { try { return new URL(u).host; } catch { return null; } }
function noteProxyStatus(url, status) {
  const host = hostOfUrl(url);
  if (!host) return;
  const s = Number(status) || 0;
  const gone = s === 404 || s === 410;
  const ok = s >= 200 && s < 300;
  if (!gone && !ok) return;
  for (const info of providerInfos()) {
    const module = loadProvider(info.file);
    const u = module && module.UPSTREAM;
    if (!u) continue;
    const base = upstream.getBase(u.name, u.seed);
    if (hostOfUrl(base) !== host) continue;
    if (ok) { proxyStreak.delete(u.name); continue; }
    const n = (proxyStreak.get(u.name) || 0) + 1;
    proxyStreak.set(u.name, n);
    if (n < upstream.FAIL_STREAK) continue;
    proxyStreak.delete(u.name);
    console.warn(`[registry] ${info.name} proxy master ${s} x${n} on ${base} - rediscovering`);
    startRediscover(info, module);
  }
}

/**
 * The canary's heal (Task 7/8): one run for a host or key failure, under the
 * same heal-ledger back-off and the same verify as the request path. A key
 * failure on a provider with no keyHeal is a host heal, as on the request
 * path (noteUpstream). Returns { applied, how }. Logs `[heal] <name> canary <kind> ...`.
 */
function healNow(name, kind) {
  return require('../lib/net/addressGuard').asProvider(() => healNowIn(name, kind));
}
async function healNowIn(name, kind) {
  const info = providerInfos().find((p) => p.name === String(name).toLowerCase());
  const module = info && loadProvider(info.file);
  const u = module && module.UPSTREAM;
  if (!u) { console.warn(`[heal] ${name} canary ${kind} skip (no UPSTREAM)`); return { applied: false }; }
  if (kind === 'key' && typeof module.keyHeal !== 'function') kind = 'host';
  if (kind === 'host') {
    const p = startRediscover(info, module);
    if (!p) { console.warn(`[heal] ${name} canary host skip (ledger back-off or running)`); return { applied: false }; }
    const r = await p;
    const c = r && r.applied && (r.candidates || []).find((x) => x.url === r.applied);
    console.warn(`[heal] ${name} canary host ${r && r.applied ? `applied ${r.applied}` : 'none'}`);
    return { applied: Boolean(r && r.applied), how: c ? `host:${c.how}` : (r && r.applied ? 'host' : null) };
  }
  if (kind === 'key' && typeof module.keyHeal === 'function') {
    const ok = await keys.healNow(u.name, keyHealFactory(info, module));
    if (ok === 'host') return { applied: true, how: 'host:key-fallback' };
    return { applied: ok === true, how: ok === true ? 'key:bundle' : null };
  }
  console.warn(`[heal] ${name} canary ${kind} skip (no heal for this kind)`);
  return { applied: false };
}

/**
 * UPSTREAM.verifyTitle for name, else its CANARY_TITLE (a provider with no
 * heal, insertunit/vidout), or null (the canary's validation title).
 */
function verifyTitleOf(name) {
  const info = providerInfos().find((p) => p.name === String(name).toLowerCase());
  const module = info && loadProvider(info.file);
  // A record with no code file names its title in checks.verifyTitle (wave 1).
  const own = (records.get(name) || {}).checks;
  return (module && module.UPSTREAM && module.UPSTREAM.verifyTitle) || (module && module.CANARY_TITLE) || (own && own.verifyTitle) || null;
}

/**
 * Selfheal B/D: the provider's explore hook (module.exploreVariants), which
 * asks every source variant once with no segment reads, or null. The canary
 * calls it at most once per run when the main path kept nothing playable.
 */
function exploreOf(name) {
  const info = providerInfos().find((p) => p.name === String(name).toLowerCase());
  const module = info && loadProvider(info.file);
  return module && typeof module.exploreVariants === 'function' ? module.exploreVariants : null;
}

// Which code answers for a provider (docs/provider-architecture.md, section 4).
//   contract  the module's own resolve(ctx), or its older function through the bridge
//   legacy    the older function, called as before the redesign; a provider whose code
//             moved into a shared type has its old file in providers/legacy/
// The record's `engine` decides (default contract). PROVIDER_ENGINE_LEGACY, a
// comma list of ids or `all`, puts a provider back without a code change.
function engineOf(name) {
  const forced = String(process.env.PROVIDER_ENGINE_LEGACY || '').toLowerCase().split(',').map((x) => x.trim());
  if (forced.includes('all') || forced.includes(name)) return 'legacy';
  return (records.get(name) || {}).engine === 'legacy' ? 'legacy' : 'contract';
}
const TMDB_LOOKUPS = {
  imdbId: (type, tmdbId) => require('../utils/tmdb').resolveImdbId(type, tmdbId),
  about: async (type, tmdbId) => {
    const d = await require('../utils/tmdb').getDetails(type, tmdbId) || {};
    const year = Number(String(d.release_date || d.first_air_date || '').slice(0, 4)) || null;
    return { name: d.title || d.name || null, originalName: d.original_title || d.original_name || null, year, runtimeMinutes: Number(d.runtime) || null };
  },
};
/** One run as the array with marks the code below reads, or a throw. */
// Every connection a provider makes goes through the address guard
// (lib/net/addressGuard asProvider): request path, admin test, heals.
function runEngine(info, module, title) {
  return require('../lib/net/addressGuard').asProvider(() => runEngineIn(info, module, title));
}
const legacyMissing = new Set();
// The older function a switched-back provider runs: a record with no code file (json-source) has it in
// providers/legacy/<id>.js, function record.entry or resolveTitle (null when none is kept); a code file
// provider in providers/legacy/<file>, else its own function.
function keptFunction(info, module) {
  if (info.custom) {
    const rec = records.get(info.name) || {};
    const keptFile = path.join(__dirname, 'legacy', `${info.name}.js`);
    const fn = records.isShipped(info.name) && require('fs').existsSync(keptFile) ? require(keptFile)[rec.entry || 'resolveTitle'] : null;
    return typeof fn === 'function' ? fn : null;
  }
  const kept = path.join(__dirname, 'legacy', info.file);
  return require('fs').existsSync(kept) ? require(kept)[info.functionName] : module[info.functionName];
}
// The function that answers for a provider now: a heal verify must run the code that serves.
function servingFunction(info, module) {
  const kept = engineOf(info.name) === 'legacy' ? keptFunction(info, module) : null;
  return kept || module[info.functionName];
}
async function runEngineIn(info, module, title) {
  const old = module[info.functionName];
  if (engineOf(info.name) === 'legacy') {
    // None kept for a record with no code file: one log line, the engine runs.
    const fn = keptFunction(info, module);
    if (fn) return fn(title.tmdbId, title.type, title.season, title.episode);
    if (!legacyMissing.has(info.name)) { legacyMissing.add(info.name); console.warn(`legacy ${info.name}: no kept file`); }
  }
  const resolve = typeof module.resolve === 'function' ? module.resolve : contract.fromLegacy(old);
  const ctx = contract.createContext({ title, record: records.get(info.name), lookups: TMDB_LOOKUPS });
  return contract.toLegacy(await resolve(ctx));
}

// Create fetch function for a provider. wrapProviderFetch counts every call
// for the admin API (lib/metrics/history.js) and changes nothing else.
function createFetchFunction(providerInfo) {
  const guard = require('../lib/net/addressGuard');
  return require('../lib/metrics/history').wrapProviderFetch(providerInfo.name, (ctx) => guard.asProvider(() => fetchOnce(ctx)));
  async function fetchOnce(ctx) {
    const module = loadProvider(providerInfo.file);
    if (!module) return [];

    const funcName = providerInfo.functionName;
    if (!module[funcName]) {
      console.error(`Provider ${providerInfo.name} does not export ${funcName}`);
      return [];
    }

    checkLegacy(providerInfo, module);
    try {
      const mediaType = ctx.type === 'movie' ? 'movie' : 'tv';
      const t0 = Date.now();

      // Standard provider call, under a wall-clock cap.
      //
      // Providers already run concurrently, so total resolve time is set by
      // the SLOWEST one, not the sum. Without a cap a single unreachable
      // origin holds up every other provider's results. Measured 2026-09-23
      // on 628241: castletv 616ms, netmirror 1ms, onetouchtv 281ms, showsst
      // 650ms, mapple 2578ms - all done inside 2.6s - while vaplayer sat at
      // 8577ms waiting on a host that answers 522, making the request 10.1s.
      //
      // A provider that exceeds the cap yields nothing rather than delaying
      // everyone. It is a LATENCY bound, not a correctness one: a slow
      // provider's streams are dropped for this request only, and the fast
      // providers' results still reach the player.
      const pending = Promise.resolve(runEngine(providerInfo, module, { type: mediaType, tmdbId: ctx.tmdbId, season: ctx.season || null, episode: ctx.episode || null }));
      const result = await withDeadline(
        pending,
        PROVIDER_DEADLINE_MS,
        providerInfo.name);

      const durationMs = Date.now() - t0;
      console.log(`[registry] ${providerInfo.name} fetch duration ${durationMs}ms`);

      // The aggregate route records this as a 'timeout', not an 'empty'.
      if (result === TIMED_OUT) {
        noteUpstream(providerInfo, module, 'fail', ctx, new Error(`timeout after ${PROVIDER_DEADLINE_MS}ms`));
        // settled: how the overdue call ends, for apiServer rememberLateMiss.
        const out = []; out.timedOut = true; out.settled = pending; return out;
      }

      if (!Array.isArray(result)) return [];
      if (result.obsolete) throw Object.assign(new Error(result.upstreamError || 'provider configuration changed'), { obsolete: true });
      // Drop accounting (lib/selfheal/dropAccount.js): the upstream listed
      // candidates and our filter kept none. Not an empty answer, not a host
      // move, not drift on the validation title: logged and stored by the
      // provider, and the caller keeps it out of the breaker and the empty cache.
      const droppedAll = result.length === 0 && result.drops && result.drops.state === 'dropped-all';
      if (droppedAll) console.warn(`[heal] ${providerInfo.name} dropped-all ${ctx.tmdbId}: found=${result.drops.found}, our filter kept none; no drift, no rediscover`);
      else if (!(result.upstreamError && result.length === 0)) {
        noteUpstream(providerInfo, module, result.length ? 'ok' : 'empty', ctx, null, { notListed: result.notListed === true });
      }

      // A provider marks `upstreamError` on its result when part of its
      // upstream failed. With no rows that is a failure, not an empty; with
      // rows the marker must survive normalisation so the caller does not
      // cache an incomplete answer.
      if (result.upstreamError && result.length === 0) {
        throw Object.assign(new Error(String(result.upstreamError)), result.titleEmpty === true ? { titleEmpty: true } : {},
          result.failedProvider ? { failedProvider: result.failedProvider } : {});
      }

      // Add provider name if not present, then normalise to the canonical
      // stream contract (utils/streamSchema.js) so every provider's output
      // is shaped identically regardless of what that provider emits.
      const out = normaliseStreams(result.map(s => ({ ...s, provider: s.provider || providerInfo.name })));
      if (result.upstreamError) out.upstreamError = result.upstreamError;
      // The failing child a linked provider named (gdmirror, cineverse):
      // apiServer charges the child, not this provider.
      if (result.failedProvider) out.failedProvider = result.failedProvider;
      if (result.drops) out.drops = result.drops;
      if (droppedAll) out.droppedAll = true;
      // `notListed`: the provider's catalogue answered that it lacks this
      // title. The caller keeps such an empty out of the breaker count.
      if (result.notListed === true && out.length === 0) out.notListed = true;
      return out;

    } catch (e) {
      if (e && e.obsolete) throw e;
      // Known secret values never reach a log, a health record or an answer (engine 2 review B1);
      // only this provider's own secrets are scrubbed from its error (fix brief R3).
      require('../lib/providers/secretScrub').scrubError(e, [], { provider: providerInfo.name });
      // Rethrow. The caller records a provider failure as an 'error' and
      // does not cache it; returning [] here made every upstream outage look
      // like "this title has no streams" for PROVIDER_EMPTY_TTL_MS.
      console.error(`[registry] ${providerInfo.name} fetch error:`, e.message);
      noteUpstream(providerInfo, module, 'fail', ctx, e);
      throw e;
    }
  }
}

// Cap how long any one provider may hold up a resolve.
//
// Sized off MEASURED cold-cache work, not a round number. Measured 2026-09-23:
// onetouchtv 99ms, showsst 252ms, castletv 485-1541ms, mapple 1160-3214ms,
// vaplayer 2822ms (after its probe fix), netmirror 7330-9226ms cold / ~0ms warm
// - netmirror is genuinely slow because it ffprobes the mp4 for audio language.
//
// A first pass at 6000ms cut netmirror off and silently dropped the Telugu
// track it exists to provide, which is a correctness loss dressed up as a
// speed win. The cap must sit ABOVE the slowest honest provider and only catch
// origins that are hung.
// 12000ms was still cutting it fine: netmirror measured 9226ms cold on 912649,
// and a cold ffprobe plus a slow mirror can exceed that. Dropping the provider
// there does not just cost a stream, it costs the AUDIO LANGUAGE on a stream we
// would otherwise have - so the cap is set above the worst measured cold run
// with headroom, and exists only to catch an origin that is genuinely hung.
const PROVIDER_DEADLINE_MS = Number(process.env.PROVIDER_DEADLINE_MS) || 20000;
const TIMED_OUT = Symbol('timedOut');

// Resolves to [] if the provider overruns. The underlying promise is NOT
// cancellable, so it is left to settle on its own; attaching a catch here
// keeps an late rejection from surfacing as an unhandled rejection.
function withDeadline(promise, ms, name) {
  let timer;
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[registry] ${name} exceeded ${ms}ms deadline - dropping its results for this request`);
      resolve(TIMED_OUT);
    }, ms);
  });
  promise.catch(() => {});
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

// Initialize providers - always load all; enabled state is checked dynamically from live config.
// The list follows the records: a custom provider added, edited or deleted by
// an admin is in (or out of) the next call. One fetch function per name and entry.
const fetchers = new Map();
const providersNow = records.live(() => providerInfos().map((providerInfo) => {
  const key = `${providerInfo.name}|${providerInfo.file}|${providerInfo.functionName}`;
  if (!fetchers.has(key)) {
    fetchers.set(key, createFetchFunction(providerInfo));
    console.log(`[registry] ${providerInfo.name} provider loaded`);
  }
  return { name: providerInfo.name, fetch: fetchers.get(key) };
}));
providersNow();

// On only when the record says `on` AND neither enable flag says off.
function isProviderEnabled(name) {
  if (!records.isOn(name)) return false;
  const flag = `enable${name.charAt(0).toUpperCase() + name.slice(1)}Provider`;
  return config[flag] !== false && require('../lib/selfheal/config').cfg(name, 'enabled', true) !== false;
}

function listProviders() { return providersNow().map(p => ({ name: p.name, enabled: isProviderEnabled(p.name) })); }
function getProvider(name) {
  const p = providersNow().find(p => p.name === String(name).toLowerCase());
  if (!p) return null;
  // Heal ledger quarantine (lib/selfheal/ledger.js): out of the request
  // fan-out until one verified canary pass. listProviders keeps the config
  // flag only, so the canary still picks and probes it.
  const quarantined = isQuarantined(p.name);
  return { ...p, enabled: isProviderEnabled(p.name) && !quarantined, ...(quarantined ? { quarantined: true } : {}) };
}
function isQuarantined(name) {
  try { return healLedger().isQuarantined(name); } catch { return false; }
}


module.exports = { engineOf, runEngine, listProviders, getProvider, customResolver, providerInfo: (name) => providerInfos().find((p) => p.name === String(name).toLowerCase()) || null, loadProvider, PROVIDER_DEADLINE_MS, healNow, verifyTitleOf, exploreOf, noteProxyStatus, _resetProxyStreaks: () => proxyStreak.clear(), _noteUpstream: noteUpstream, _checkLegacy: checkLegacy, _makeVerify: makeVerify, _servingFunction: servingFunction };
