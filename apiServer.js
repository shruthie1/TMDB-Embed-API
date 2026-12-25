require('dotenv').config();
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const { compressFilter } = require('./proxy/playlistCompression');
const os = require('os');
const { config, saveConfigPatch, OVERRIDE_PATH } = require('./utils/config');
const { requireAuth, getSession } = require('./utils/auth');
const { registerAuthRoutes } = require('./routes/auth');
const path = require('path');
const { paths: appPaths } = require('./lib/runtime/paths');
const { metrics, recordProviderOutcome, recordProviderThrottle, throttled, throttledUntil, breakerOpen, budgetFor, latencyEwma, requestCounter } = require('./lib/runtime/metrics');
const { throttleSeconds, isTitleMiss } = require('./lib/mmhub/upstreamFailure');
const { getStore, mediaIdentityOf } = require('./utils/store');
const filmIdentity = require('./lib/media/filmIdentity');
const rowLength = require('./lib/media/rowLength');
const runtime = require('./lib/runtime/environment');
const { listProviders, getProvider, PROVIDER_DEADLINE_MS } = require('./providers/registry');
const { QUALITIES: STREAM_QUALITIES, normaliseStream, normaliseStreams } = require('./utils/streamSchema');
const { resolveMany } = require('./lib/media/capabilities');
const streamHeaders = require('./lib/media/streamHeaders');
const { verifyTopStreams, prewarmTopStreams, verifiable: verifiableRow, provenDead } = require('./lib/media/segmentVerify');
const guessRank = require('./lib/media/guessDemotion');
const deadHosts = require('./lib/media/deadHosts');
const { registerCapabilityRoutes } = require('./routes/capabilities');
const { createProxyRoutes, processStreamsForProxy, warmPlaylists } = require('./proxy/proxyServer');
const { routeStreams, routeFor, surfaceAllows, surfaceOf, surfaceOnDevice } = require('./lib/routing/providerRoutes');
const canaryMod = require('./lib/selfheal/canary');
// MultiMovies hub (lib/mmhub): per-server health, canary, learned ranking,
// last-known-good Telugu rows.
const mmState = require('./lib/mmhub/state');
const mmHub = require('./lib/mmhub/hub');
const mmRanking = require('./lib/mmhub/ranking');
const lastKnownGood = require('./lib/mmhub/lastKnownGood');
const { resolveImdbId, searchTitles } = require('./utils/tmdb');
const { applyFilters } = require('./utils/streamFilters');
const castleDemux = require('./utils/castleDemux');

const app = express();
app.set('trust proxy', 1);
const { publicBase } = require('./lib/runtime/publicBase');
const { requestIdMiddleware, patchConsole } = require('./lib/runtime/requestId');
const { createRateLimit } = require('./lib/runtime/rateLimit');
const { installGracefulShutdown } = require('./lib/runtime/shutdown');
const { checkStartupConfig } = require('./lib/runtime/startupCheck');

// Every log line a request causes carries its id (see lib/runtime/requestId).
patchConsole();
app.use(requestIdMiddleware);

// Per-IP limit on the open media proxy routes, mounted before them.
const proxyRateLimit = createRateLimit({
  max: process.env.PROXY_RATE_LIMIT_PER_MIN === undefined ? 600 : Number(process.env.PROXY_RATE_LIMIT_PER_MIN) || 0,
});
app.use(['/m3u8-proxy', '/ts-proxy', '/sub-proxy', '/api/thumbs'], proxyRateLimit);

// Mount proxy routes early so downstream handlers can use them.
//
// `enableProxy` is a ROUTING policy - "send every stream through our proxy" -
// and it is off by default because the proxy costs 13-22x in latency and
// inflates bodies ~6x (measured 2026-09-23 across CastleTV/showsst). It is NOT
// a statement about whether the endpoint should exist.
//
// The two were the same switch until 2026-09-23, and unmounting the endpoint
// broke every hybrid pairing: a fused master pairs a remote picture with local
// audio, and the remote variant MUST go through /m3u8-proxy because a browser
// cannot set the `Referer: https://mapple.fun/` that the origin demands. With
// the routes unmounted that variant returned:
//
//   video variant HTTP 404 149b   Cannot GET /m3u8-proxy
//   telugu audio  HTTP 200 312696b
//
// - an unplayable master with perfectly good audio. So the endpoint is always
// available, and `enableProxy` now only decides whether ORDINARY streams are
// rewritten to use it (see processStreamsForProxy below).
createProxyRoutes(app);
console.log(config.enableProxy
  ? '[startup] proxy routes mounted; enableProxy on: all streams routed through them'
  : '[startup] proxy routes mounted for hybrid pairing; enableProxy off: ordinary streams direct');

// Guard against premature process.exit from imported legacy modules, but allow controlled restarts
const realProcessExit = process.exit.bind(process);
let allowControlledExit = false;
process.exit = function(code){
  if (allowControlledExit) return realProcessExit(code);
  console.warn('[diagnostic] Intercepted process.exit with code', code, new Error('exit trace').stack);
  // keep process alive for debugging
};
setImmediate(()=>console.log('[diagnostic] post-start setImmediate fired'));
app.use(cors());
// gzip JSON and HLS text playlists only (proxy/playlistCompression.js). Media
// segments, HTML and any ranged response are left alone: the filter runs when
// headers go out, so segment routes stream exactly as before.
app.use(compression({ filter: compressFilter(compression) }));
app.use(express.json());
// Auth routes + login rate limiting live in routes/auth.js.
registerAuthRoutes(app);
// Admin API (/api/admin/*, behind requireAuth): routes/admin.js, docs/api/admin.md.
require('./routes/admin').registerAdminRoutes(app, { processErrors: () => processErrors });

// Protect config panel (HTML) explicitly before static middleware
app.get('/config.html', (req,res,next) => {
  const sess = getSession(req);
  if (!sess) return res.redirect(302, '/');
  res.setHeader('Cache-Control','no-store, must-revalidate');
  res.setHeader('Pragma','no-cache');
  res.setHeader('Expires','0');
  res.sendFile(path.join(appPaths.public,'config.html'));
});

// Explicit root handler for login page to ensure no-store
app.get('/', (req,res) => {
  res.setHeader('Cache-Control','no-store, must-revalidate');
  res.setHeader('Pragma','no-cache');
  res.setHeader('Expires','0');
  res.sendFile(path.join(appPaths.public,'index.html'));
});

// Diagnostics for unexpected exits
process.on('beforeExit', (code) => {
  console.log('[diagnostic] beforeExit code=', code);
});
process.on('exit', (code) => {
  console.log('[diagnostic] exit code=', code);
});
// Logged and counted, not fatal: one provider's stray rejection must not take
// down every viewer's stream. /api/health reports the counts.
const processErrors = { uncaughtException: 0, unhandledRejection: 0, last: null };
process.on('uncaughtException', (err) => {
  processErrors.uncaughtException++;
  processErrors.last = { kind: 'uncaughtException', at: new Date().toISOString(), message: String(err && err.message || err).slice(0, 300) };
  console.error('[diagnostic] uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  processErrors.unhandledRejection++;
  processErrors.last = { kind: 'unhandledRejection', at: new Date().toISOString(), message: String(reason && reason.message || reason).slice(0, 300) };
  console.error('[diagnostic] unhandledRejection', reason);
});


// --- Metrics (in-memory) ---

app.use(requestCounter);
// Serve static UI (login page at /)
// Default static serving sends an ETag with max-age=0, so the browser
// revalidates and gets a 304 - it keeps running the OLD file. During a
// debugging session that silently discards every client-side change: the
// console keeps printing the previous build's log lines and you chase a bug
// in code that is not running. etag/lastModified off + no-store makes a
// reload actually fetch the file.
app.use(express.static(appPaths.public, {
  etag: false,
  lastModified: false,
  setHeaders: (res) => res.set('Cache-Control', 'no-store'),
}));

// Config API
app.get('/api/config', requireAuth, (req,res) => {
  const fs = require('fs');
  let override = {};
  try { if (fs.existsSync(OVERRIDE_PATH)) override = JSON.parse(fs.readFileSync(OVERRIDE_PATH,'utf8')); } catch (e) {
    // ignore JSON parse or fs errors reading override; return base config
  }
  res.json({ success:true, merged: config, override, overridePath: OVERRIDE_PATH });
});
app.post('/api/config', requireAuth, (req,res) => {
  const patch = req.body || {};
  if (patch.port) {
    const p = Number(patch.port); if (!Number.isFinite(p) || p<=0 || p>65535) return res.status(400).json({ success:false, error:'INVALID_PORT'});
    patch.port = p;
  }
  if (patch.defaultProviders && !Array.isArray(patch.defaultProviders)) return res.status(400).json({ success:false, error:'DEFAULT_PROVIDERS_NOT_ARRAY'});
  const ok = saveConfigPatch(patch);
  res.json({ success: ok, merged: config });
});

// Restart endpoint (requires auth via session cookie on /config.html UI)
app.post('/api/restart', (req,res) => {
  const sess = getSession(req);
  if(!sess) return res.status(401).json({ success:false, error:'UNAUTHORIZED' });
  res.json({ success:true, message:'RESTARTING' });
  // Give the response a moment to flush
  setTimeout(()=>{
    try {
      const fs = require('fs');
      // The marker exists only to make nodemon restart a long-lived local
      // process. On serverless there is no process to restart and the bundle
      // is read-only, so writing it would just throw.
      if (runtime.features.configPersistence) {
        const restartMarker = require('path').join(appPaths.root, 'restart.trigger');
        fs.writeFileSync(restartMarker, String(Date.now()));
        console.warn('[control] wrote restart.trigger to notify nodemon');
      } else {
        console.warn('[control] restart marker skipped: no persistent filesystem in this runtime');
      }
    } catch (e) {
      console.warn('[control] failed to write restart marker:', e.message);
    }
    console.warn('[control] restarting process by exit(0)');
    // Let nodemon detect the file change and restart the app
    allowControlledExit = true;
    realProcessExit(0);
  }, 300);
});

// --- Basic informational endpoints ---
// --- Basic informational endpoints ---

// Public liveness probe. Every consumer reads only `ok` (web lib/backend.js,
// APK Api.kt health(), deploy-vm.sh, watchdog, uptime-monitor.yml, Docker
// HEALTHCHECK). Breakers, heal ledger, MultiMovies servers, memory and process
// errors moved to GET /api/admin/health (routes/admin.js): upstream error text
// can hold hosts and paths, and this route is public through the web rewrite.
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'tmdb-embed-api', time: new Date().toISOString(), uptimeS: Math.round(process.uptime()) });
});

// Server-side catalogue search; the TMDB key never reaches the browser.
app.get('/api/search', async (req, res) => {
  const query = String(req.query.q || '').trim();
  const type = ['movie', 'series', 'all'].includes(req.query.type) ? req.query.type : 'all';
  if (query.length < 2) return res.status(400).json({ success: false, error: 'QUERY_TOO_SHORT' });
  try {
    const results = await searchTitles(query, type);
    res.json({ success: true, query, type, results });
  } catch (error) {
    const missingKey = /TMDB_API_KEY missing/i.test(error.message);
    res.status(missingKey ? 503 : 502).json({ success: false, error: missingKey ? 'TMDB_API_KEY_MISSING' : 'TMDB_SEARCH_FAILED' });
  }
});

// Metrics endpoint. Admin only: no client reads it, and it carries config
// detail. The admin API (routes/admin.js) has the richer view.
app.get('/api/metrics', requireAuth, (req,res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    uptimeSeconds: Math.round((Date.now()-metrics.startTime)/1000),
    requestsTotal: metrics.requestsTotal,
    streamRequests: metrics.streamRequests,
    providerCalls: metrics.providerCalls,
    streamsReturned: metrics.streamsReturned,
    tmdbToImdbLookups: metrics.tmdbToImdbLookups,
    lastRequestAt: metrics.lastRequestAt,
    // Hybrid audio segments served UNSHIFTED because ffmpeg could not rebase
    // them (utils/ptsRebase.js; log prefix "[pts-rebase] FAILED").
    ptsRebase: require('./utils/ptsRebase').stats,
    memoryMB: Math.round(process.memoryUsage().rss/1024/1024),
    loadAvg: os.loadavg ? os.loadavg() : [],
    nodeVersion: process.version,
    configDefaults: {
      region: config.defaultRegion,
      providers: config.defaultProviders,
      minQualities: config.minQualities ? Object.keys(config.minQualities).length : 0,
      excludeCodecs: config.excludeCodecs ? Object.keys(config.excludeCodecs).filter(k=>config.excludeCodecs[k]).length : 0
    }
  });
});

// Consolidated status (metrics + providers + endpoints)
// Consolidated status, public. Keeps the fields its readers use: the legacy
// panel (public/index.js: success, metrics, providerCheckTmdbId, endpoints,
// providers[].name/enabled) and the APK half-open
// probe (Api.kt vmAnswers: any 2xx). Per-provider health, verdicts and heal
// rows (with upstream lastError text) moved to GET /api/admin/status.
app.get('/api/status', (req,res) => {
  const endpoints = [
    'GET /api/health',
    'GET /api/status',
    'GET /api/providers',
    'GET /api/providers/:name',
    'GET /api/streams/:type/:tmdbId',
    'GET /api/streams/:provider/:type/:tmdbId',
    'POST /api/config',
    'GET /api/config'
  ];
  const providers = listProviders().map(p => ({ name: p.name, enabled: p.enabled }));
  res.json({ success:true, providerCheckTmdbId: config.providerCheckTmdbId, metrics: {
    uptimeSeconds: Math.round((Date.now()-metrics.startTime)/1000),
    requestsTotal: metrics.requestsTotal,
    streamRequests: metrics.streamRequests,
    streamsReturned: metrics.streamsReturned,
    lastRequestAt: metrics.lastRequestAt,
  }, endpoints, providers });
});

// Playback capability routes (quality + audio menus) live in
// routes/capabilities.js.
registerCapabilityRoutes(app);
// Home top10 ranking signal: asks and languages that played well, per title.
require('./routes/rowsSignal').registerRowsSignalRoute(app);
// Seek-bar thumbnails for the browser (docs/api/thumbnails.md): serves only
// URLs a row we answered with named. Never on the /api/streams path.
const seekThumbs = require('./lib/media/seekThumbs').createSeekThumbs();
seekThumbs.register(app);

// Providers list
// Bound every field of a playback report (ott server.js /api/playback-report).
// The endpoint is unauthenticated and the browser is not trusted: a malformed
// report is refused or clamped, never stored as sent. Returns null when the
// report cannot be keyed to a title and provider.
const STARTUP_OUTLIER_MS = 120000;
function startupOf(value) {
  if (value == null || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  if (n < 0 || n > STARTUP_OUTLIER_MS) return null;
  return Math.round(n);
}
function clampPlaybackReport(b) {
  b = b && typeof b === 'object' ? b : {};
  const tmdbId = Number(b.tmdbId);
  if (!Number.isSafeInteger(tmdbId) || tmdbId < 1 || tmdbId > 1e9) return null;
  const provider = typeof b.provider === 'string' ? b.provider.trim().toLowerCase().slice(0, 40) : '';
  if (!/^[a-z0-9][a-z0-9+._ -]*$/.test(provider)) return null;
  const boundedInt = (value, max = 86400000) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0;
  };
  const small = (v) => boundedInt(v, 100000);
  const type = (b.type || b.mediaType) === 'tv' || (b.type || b.mediaType) === 'series' ? 'tv' : 'movie';
  const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  const lang = str(b.audioLang, 24);
  const identity = str(b.mediaIdentity, 300) || mediaIdentityOf(str(b.mediaUrl, 4000));
  return {
    tmdbId, type, provider,
    season: type === 'tv' ? small(b.season) : 0,
    episode: type === 'tv' ? small(b.episode) : 0,
    mediaIdentity: identity || '',
    // `ok` is the field the player has always sent; playedOk is the new name.
    ok: (b.playedOk ?? b.ok) === true,
    reason: str(b.reason, 60) || (b.ok === true || b.playedOk === true ? null : 'unknown'),
    // A4: VM 2026-11-20..24 had startups up to 687390 ms (a backgrounded or
    // paused player). Over 120 s or negative is an outlier, stored as null so
    // it never reads as a real startup. Missing stays 0 as before.
    startupMs: startupOf(b.startupMs),
    // Nullable: an older client sends no waitMs, and 0 would read as instant.
    waitMs: b.waitMs == null ? null : boundedInt(b.waitMs),
    stallCount: boundedInt(b.stallCount, 1000),
    stallMs: boundedInt(b.stallMs),
    recoveryCount: boundedInt(b.recoveryCount, 1000),
    device: str(b.device, 24),
    connection: str(b.connection, 24),
    audioLang: lang && /^[\p{L} ()-]+$/u.test(lang) ? lang : null,
    // Only an explicit boolean is a statement about the language.
    langOk: typeof b.langOk === 'boolean' ? b.langOk : null,
    // prefOk: the played row's own tags hold the preferred language (web
    // Player.jsx). A play without it never confirms the row (utils/store.js).
    noPreferred: require('./lib/events/ingest').playedWithoutPreferred((b.playedOk ?? b.ok) === true,
      typeof b.prefOk === 'boolean' ? b.prefOk : null, typeof b.langOk === 'boolean' ? b.langOk : null,
      lang && /^[\p{L} ()-]+$/u.test(lang) ? lang : null),
    // Main-thread stalls the player saw (web blockMs/longFrames, APK legacy body
    // freeze*): bounded, logged below, never stored (lib/plays/jank.js).
    jank: require('./lib/plays/jank').jankOf(b),
  };
}

// What a real device saw when it played a source - the only ground truth the
// ranking has. Fire-and-forget from the player (web/lib/api.js
// reportPlayback): it never starts a resolve, and a bad report is a 400, not
// an error. Feeds source_stats (G1 ranking) and audio_evidence (G10).
// Per-IP limit on the open device-report routes (docs/api/events.md): one
// client could otherwise inflate play_fails and evict good rows for any title.
// Old APKs and the web post through the Vercel rewrite (web/next.config.mjs),
// so at the VM many viewers share a few Vercel egress IPs (VM nginx log
// 2026-12-18..19: every report POST came from AWS ap-south-1 addresses).
// Nothing proves a Vercel hop (its egress IPs are not fixed), so the key stays
// req.ip and a request carrying Vercel's x-vercel-id gets a larger bucket. A
// client that forges the header gains that bucket on its own IP only.
const EVENTS_VERCEL_PER_MIN = process.env.EVENTS_RATE_LIMIT_VERCEL_PER_MIN === undefined ? 600
  : Number(process.env.EVENTS_RATE_LIMIT_VERCEL_PER_MIN) || 0;
const eventsRateLimit = createRateLimit({
  max: process.env.EVENTS_RATE_LIMIT_PER_MIN === undefined ? 120 : Number(process.env.EVENTS_RATE_LIMIT_PER_MIN) || 0,
  maxFor: (req) => (req.headers && req.headers['x-vercel-id'] ? EVENTS_VERCEL_PER_MIN : null),
});
// Review 2 2026-12-19 N2: one per-IP daily play budget for both open report
// routes, so one client cannot grow source_stats / audio_evidence without bound.
const playGuard = require('./lib/events/ingest').createPlayGuard();
// Play counts (lib/plays/counter.js): one session outcome per playId (web, and
// the APK legacy body since H2) or per IP + title in a fixed 30 min window
// (memory only). Runs BEFORE the report guard below: the counter has its own
// per-IP new-session budget (review 2026-12-19 M2). Never fails the report.
function countPlayReport(req, r) {
  try {
    const counter = require('./lib/plays/counter');
    const b = req.body || {};
    counter.plays().recordReport(r, { client: counter.clientOfReport(b, req.headers), ip: req.ip || 'unknown',
      playId: typeof b.playId === 'string' ? b.playId : null,
      prefOk: typeof b.prefOk === 'boolean' ? b.prefOk : null,
      shared: Boolean(req.headers['x-vercel-id']) });
  } catch (e) { console.log(`[plays] count failed: ${e.message}`); }
}
app.post('/api/playback-report', eventsRateLimit, (req, res) => {
  const r = clampPlaybackReport(req.body);
  if (!r) return res.status(400).json({ ok: false, error: 'tmdbId and provider required' });
  countPlayReport(req, r);
  if (!playGuard.take(req.ip || 'unknown', Date.now(), { shared: Boolean(req.headers['x-vercel-id']) })) {
    console.log(`[learn] playback-report dropped: per-IP daily cap (${r.type}/${r.tmdbId} provider=${r.provider})`);
    return res.json({ ok: true, stored: false });
  }
  try {
    const store = getStore();
    store.recordPlayback(r);
    // Review 2026-12-19 finding 1: the APK computes langOk from track tags
    // and this route is open, so a confirmation is positive manifest-grade
    // evidence (a later probe that reads `und` cannot erase it) and a
    // langOk=false is not stored: one report must never strip a label.
    // Device-grade (detail.by='device'): it can only name a track nothing
    // trusted names, never change or clear one (review 2 N1, mp4AudioProbe).
    if (r.langOk === true && r.audioLang && r.mediaIdentity) {
      store.putAudioEvidence({ tmdbId: r.tmdbId, type: r.type, season: r.season, episode: r.episode,
        provider: r.provider, mediaIdentity: r.mediaIdentity, lang: r.audioLang,
        source: 'manifest', detail: { by: 'device' } });
    }
    if (!r.ok) { evictReportedRow(r); lastKnownGood.evictReported(r); }
    else deadHosts.noteReport(r);
    console.log(`[learn] playback-report ${r.ok ? 'ok' : 'fail'} ${r.type}/${r.tmdbId} s${r.season}e${r.episode} `
      + `provider=${r.provider} identity=${r.mediaIdentity ? 'yes' : 'no'} startupMs=${r.startupMs === null ? `outlier(${String(req.body && req.body.startupMs).slice(0, 12)})` : r.startupMs}`
      + `${r.langOk === null ? '' : ` langOk=${r.langOk}`}${r.noPreferred ? ' noPreferred=1 (not confirmed)' : ''}`
      // The client's failure reason (web Player.jsx), URLs cut to their host: readable from the log.
      + (r.ok ? '' : ` reason="${String(r.reason || 'unknown').replace(/https?:\/\/([^/\s"]+)\S*/g, '$1').replace(/["\r\n]/g, ' ')}"`)
      + require('./lib/plays/jank').jankLine(r.jank));
    res.json({ ok: true });
  } catch (e) {
    console.error(`[learn] playback-report write failed: ${e.message}`);
    res.status(500).json({ ok: false, error: 'STORE_WRITE_FAILED' });
  }
});

// Batched device events v1 (docs/api/events.md, lib/events). Same store
// writes as /api/playback-report plus device provider outcomes and heal hints.
require('./routes/events').registerEventRoutes(app, {
  rateLimit: eventsRateLimit,
  ingest: require('./lib/events/ingest').createEventIngest({
    store: getStore,
    playGuard,
    plays: require('./lib/plays/counter').plays(),
    evict: (r) => { evictReportedRow(r); lastKnownGood.evictReported(r); },
    // Review 2026-12-19 finding 2: device offers are public https origins only
    // (a non-443 port only for a base the provider already has), capped per provider.
    // Review 2 N4: the reporter (memory only) - an offer needs a second,
    // distinct reporter before a heal run checks it.
    offerHeal: (provider, origin, { reporter = null } = {}) => {
      let known = [];
      try { known = require('./lib/selfheal/config').cfg(provider, 'bases', []) || []; } catch { /* none */ }
      require('./lib/selfheal/titlePage').offer(provider, origin, { from: 'device', known, reporter });
    },
  }),
  cfgRev: () => require('./routes/resolveConfig').currentRevision(),
});

app.get('/api/providers', (req,res) => {
  res.json({ success: true, providers: listProviders() });
});

// Debug environment/config endpoint (do not expose publicly in production)
app.get('/api/debug/env', requireAuth, (req,res) => {
  res.json({
    port: config.port,
    defaultProviders: config.defaultProviders,
    nodeVersion: process.version
  });
});

// Single provider info
app.get('/api/providers/:name', (req,res) => {
  const p = getProvider(req.params.name);
  if (!p) return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOUND' });
  res.json({ success:true, provider:{ name: p.name, enabled: p.enabled } });
});

// Aggregate streams across all enabled providers.
//
// Deadline model (one of each):
// - Per provider: PROVIDER_DEADLINE_MS in providers/registry.js (20s). An
//   overrun yields [] marked `timedOut`, recorded as a 'timeout' outcome.
//   This replaces a second 45s race here that could never fire before the
//   registry's 20s one.
// - Per request: a Telugu row in hand answers after FIRST_ANSWER_GRACE_MS
//   (floor EARLY_ANSWER_FLOOR_MS). Without one, the response waits for the
//   data-picked wait set (teluguWait below), then for a Telugu row or for
//   every provider that can still bring one, up to REQUEST_BUDGET_MS. Only
//   providers the data shows never return Telugu get SECONDARY_GRACE_MS.
//   656908 (2026-12-19): the old 1.5 s cut after castletv+netmirror sent
//   Russian and Hindi at +2.5 s; MultiMovies Telugu came at +3.35 s.
//   A provider still running keeps going in the background and fills
//   providerHitCache, so the next request for the title gets it at once.
// Off by default: with PRIMARY_PROVIDERS unset every provider counts as
// primary and the response waits for all of them (each still capped by the
// 20s deadline). Set PRIMARY_PROVIDERS=castletv,netmirror to turn the early
// answer on.
const PRIMARY_LIST = (process.env.PRIMARY_PROVIDERS || '')
  .split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const isPrimary = (name) => PRIMARY_LIST.length === 0 || PRIMARY_LIST.includes(name);
const SECONDARY_GRACE_MS = Number(process.env.SECONDARY_GRACE_MS) || 1500;
// The wait set is picked from measured data (lib/runtime/teluguWait.js):
// providers that delivered Telugu fast in the last 7 days, plus any provider
// that gave this title Telugu before. PRIMARY_PROVIDERS is the cold-start
// seed. TELUGU_WAIT=static keeps the PRIMARY_PROVIDERS list as the wait set.
const TELUGU_WAIT_ON = String(process.env.TELUGU_WAIT || '').toLowerCase() !== 'static';
const teluguWait = require('./lib/runtime/teluguWait').createTeluguWait({
  readRows: (from, to) => require('./lib/metrics/history').history().minuteRows(from, to),
  lkgFor: (title) => getStore().lkgFor(title),
  seed: PRIMARY_LIST,
});
const { answerGraceMs } = require('./lib/runtime/teluguWait');
// Measured playback per provider for preferred-language rows (source_stats,
// 7 days, 5+ reports): ranks fast, reliable Telugu rows first and lets their
// Telugu row skip EARLY_ANSWER_FLOOR_MS (lib/runtime/providerPrior.js).
const providerPrior = require('./lib/runtime/providerPrior').createProviderPrior({
  readRows: (since) => getStore().playbackSince(since),
  language: process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu',
});
// Once a preferred-language stream exists, how long the rest get before the
// answer goes out without them. Short: they keep running in the background.
const FIRST_ANSWER_GRACE_MS = Number(process.env.FIRST_ANSWER_GRACE_MS) || 400;
// An early answer never goes out before this long after the request started.
// The grace used to start after the castle gate, so a provider with a short
// settle cap (multimovies, 2 s) missed the first answer by tens of ms on every
// request (RRR 579974, 2026-11-21).
const EARLY_ANSWER_FLOOR_MS = Number(process.env.EARLY_ANSWER_FLOOR_MS) || 2500;
// Whole-request budget, from request start. Providers still running at the
// budget go out as late (partial, no-store); ?full=1 waits for them. Without
// it the castle gate, NetMirror and the breaker retry ran in series, each up
// to the 20 s registry deadline, past the APK's 22 s call timeout.
const REQUEST_BUDGET_MS = Number(process.env.REQUEST_BUDGET_MS) || 12000;
// How long NetMirror waits for the castle gate before it starts anyway.
const CASTLE_GATE_MAX_MS = Number(process.env.CASTLE_GATE_MAX_MS) || 3000;

// Per-provider result caches, keyed provider|title. Separate from the breaker:
// the breaker is about a provider's health, these are about one title.
// - hits: a provider's raw streams for 10 min (signed URLs outlive that).
// - empties: a provider that had nothing for a title is not asked again for
//   PROVIDER_EMPTY_TTL_MS. Kept short because an empty can be a transient
//   upstream failure (NetMirror reports resets as empty). ?refresh=1 skips both.
const { createTtlCache } = require('./lib/runtime/ttlCache');
// Config/verified-heal changes must invalidate CDN rows too, not just URLs
// containing the old API host. This also covers expiry and offline restores.
function providerRevision(name = null) {
  const all = require('./utils/upstreamBase').allFields();
  const config = require('./lib/selfheal/config').shared.snapshot();
  // Include server-only heals too; exclude verification timestamps so a
  // successful request renewing a heal does not invalidate itself.
  const heals = Object.fromEntries(Object.entries(all).filter(([key]) => !name || key === name).map(([key, entry]) => [key, {
    base: entry.base && { base: entry.base.base, player: entry.base.player, seed: entry.base.seed },
    fields: Object.fromEntries(Object.entries(entry.fields || {}).map(([field, h]) => [field, h.value])),
  }]));
  // The provider's content epoch (lib/providers/contentVersion.js): an admin
  // change of what finds the stream, or a turn off or on, retires its cached
  // rows; a label, group, order or favourite edit does not.
  const cv = require('./lib/providers/contentVersion');
  const content = name ? cv.epochOf(name) : cv.epochs();
  return require('crypto').createHash('sha256').update(JSON.stringify([name ? config[name] || {} : config, heals, content])).digest('hex');
}
const PROVIDER_HIT_TTL_MS = Number(process.env.PROVIDER_HIT_TTL_MS) || 30 * 60 * 1000;
const providerHitCache = createTtlCache({ ttlMs: PROVIDER_HIT_TTL_MS, maxEntries: 2000, version: (key) => providerRevision(key.split('|')[0]) });
// Signed URLs carry their own expiry (e=, expire=, internal_token). A cache
// entry lives at most until its first row's URL dies, and a read that finds an
// expired row drops the whole entry so the provider is asked again: serving
// the surviving rows alone could hide the expired one (often the Telugu row).
const urlExpiry = require('./lib/urlExpiry');
// A partial answer (part of the provider's upstream failed: a VidBolt server
// cut or paused, a master dropped) is cached for 5 min, the APK's TTL for an
// incomplete row: long enough that the next request does not rerun the
// provider from scratch (MultiMovies ~9.5 s, re-asking every VidBolt server),
// short enough that a missing row comes back soon. The entry carries
// `partialError`, so a hit is still reported and kept out of the memo.
const PROVIDER_PARTIAL_TTL_MS = 5 * 60 * 1000;
function providerHitSet(ck, rows, maxTtl = PROVIDER_HIT_TTL_MS) {
  const ttl = urlExpiry.cappedTtlMs(maxTtl, rows);
  if (ttl <= 0) return;
  // A partial entry says when it ends: until then a rebuild of the title
  // serves these same rows, so an answer built on them may be memoised that
  // long (memoUntilFor).
  if (rows && rows.partialError) rows.partialUntil = Date.now() + ttl;
  providerHitCache.set(ck, rows, ttl);
}
function providerHitGet(ck) {
  const rows = providerHitCache.get(ck);
  if (rows && urlExpiry.anyStreamExpired(rows)) {
    providerHitCache.delete(ck);
    console.log(`[api] url-expired cache=provider key=${ck} - re-resolving`);
    return undefined;
  }
  return rows;
}
const providerEmptyCache = createTtlCache({ version: (key) => providerRevision(key.split('|')[0]),
  ttlMs: Number(process.env.PROVIDER_EMPTY_TTL_MS) || 3 * 60 * 1000, maxEntries: 5000 });

// One upstream call per provider+title at a time. Without this, a second
// request for a title that arrived while the first was still fetching (the
// title-page warm-up then Play, a reload, the web's own NetMirror call after
// playback starts, or the follow-up for a partial answer) started the same
// provider again: two NetMirror probes in seconds, and NetMirror throttles per
// IP. Joiners get the same outcome; only the caller that started the fetch
// records it in the breaker and the caches.
// Fast start (2026-11-24): the playlists a player reads first for the top
// Telugu rows served through /m3u8-proxy are fetched into the proxy's
// playlist cache while the answer travels, so the open reads them from VM
// memory (proxy/proxyServer.js warmPlaylists). Background only, two rows max.
const WARM_ROWS = 2;
function warmTeluguPlaylists(streams, tmdbId) {
  if (process.env.NODE_TEST_CONTEXT) return;
  const rows = (streams || []).filter((s) => s && typeof s.url === 'string' && s.url.includes('/m3u8-proxy?')
    && lastKnownGood.isTelugu(s)).slice(0, WARM_ROWS);
  for (const s of rows) {
    const t0 = Date.now();
    warmPlaylists(s.url).then((n) => { if (n) console.log(`[warm] ${s.provider} ${tmdbId} playlists=${n} in ${Date.now() - t0}ms`); },
      () => {});
  }
}

const providerInflight = new Map();
function fetchProviderShared(prov, ck, ctx, { titleIsResolvable, titleKey }) {
  const name = prov.name;
  const revision = providerRevision(name);
  const running = providerInflight.get(ck);
  if (running && running.configRevision === revision) return running;
  const changed = () => ({ outcome: 'error', ms: null, streams: [], error: 'provider configuration changed during lookup' });
  // How a run ended: counted, cached and logged. Also used for a run that ends
  // after its probation cut.
  // `late` also names the cache entry seen when the run began: a full entry
  // written since then is newer than a late partial or empty end and stays.
  const settle = (r, t0, late = null) => {
    if (providerRevision(name) !== revision) return changed();
    if (r && r.timedOut) {
      // Unknown, not empty: never cached, and the caller keeps the whole
      // response out of the memo and the browser cache.
      recordProviderOutcome(name, 'timeout', Date.now()-t0, 0);
      console.log(`[api] provider-unknown ${name} tmdbId=${ctx.tmdbId} reason=timeout`);
      if (titleIsResolvable) rememberLateMiss(r.settled, { name, ck, revision, tmdbId: ctx.tmdbId });
      return { outcome: 'timeout', ms: null, streams: [], error: `timeout after ${Date.now()-t0}ms` };
    }
    const ms = Date.now()-t0;
    const n = Array.isArray(r) ? r.length : 0;
    const cachedNow = late ? providerHitCache.get(ck) : null;
    const superseded = Boolean(cachedNow && cachedNow !== late.entryAtStart && !cachedNow.partialError && (n === 0 || (r && r.upstreamError)));
    // Part of the provider's upstream failed (one language track, one
    // platform). Serve the rows it got and cache them for
    // PROVIDER_PARTIAL_TTL_MS only: the full TTL would hide the missing row
    // (often the Telugu one) for 30 min after a blip that lasted seconds.
    if (r && r.upstreamError) {
      recordProviderOutcome(name, n > 0 ? 'hit' : 'error', ms, n, titleIsResolvable, titleKey);
      console.log(`[api] provider-partial ${name} tmdbId=${ctx.tmdbId} rows=${n} reason=${String(r.upstreamError).slice(0, 120)}`);
      if (n > 0 && !superseded) {
        providerHitSet(ck, Object.assign([...r], { partialError: String(r.upstreamError).slice(0, 200) }),
          PROVIDER_PARTIAL_TTL_MS);
        console.log(`[api] provider-partial-cached ${name} tmdbId=${ctx.tmdbId} rows=${n} ttl=5min`);
      }
      return { outcome: 'partial', ms, streams: Array.isArray(r) ? r : [], error: String(r.upstreamError).slice(0, 200) };
    }
    // A provider's own "not in my catalogue" (r.notListed) is no evidence
    // about its health: it must not count toward the breaker.
    const notListed = n === 0 && r && r.notListed === true;
    // Dropped-all (lib/selfheal/dropAccount.js): the upstream listed
    // candidates, our filter kept none. Our side, not the provider's health
    // and not "this title has no streams": no breaker count, no empty cache.
    const droppedAll = n === 0 && r && r.droppedAll === true;
    recordProviderOutcome(name, n > 0 ? 'hit' : 'empty', ms, n, titleIsResolvable && !notListed && !droppedAll, titleKey);
    if (n > 0) providerHitSet(ck, r);
    else if (titleIsResolvable && !droppedAll && !superseded) providerEmptyCache.set(ck, true);
    if (droppedAll) console.log(`[api] provider-dropped-all ${name} tmdbId=${ctx.tmdbId}: not counted toward breaker, not cached empty`);
    console.log(`[api] provider ${name} returned ${n} streams`);
    return { outcome: n > 0 ? 'hit' : 'empty', ms, streams: Array.isArray(r) ? r : [] };
  };
  const failed = (e, t0) => {
    if (providerRevision(name) !== revision) return changed();
    console.error(`[api] provider ${name} failed:`, e.message);
    // Never cached in providerEmptyCache: an error says the provider is
    // down right now, not that the title is missing. titleKey keeps one
    // title's repeated failures from tripping the breaker for all titles.
    // An error marked titleEmpty (vidrift "orionStreams null", a multimovies
    // 429 back-off with no rows) is about this title, not the provider's
    // health: 11-24 it made 99 vidrift misses and both vidrift trips.
    const titleEmpty = !!(e && e.titleEmpty === true);
    // A provider-wide 429 with a window (Nexus, HubCloud) is back-off, not
    // a miss: skip the provider for Retry-After (lib/runtime/metrics.js).
    // titleEmpty wins: a MultiMovies per-server 429 is about one title.
    const throttleS = titleEmpty ? null : throttleSeconds(e);
    if (throttleS) recordProviderThrottle(name, throttleS, String(e.message || e));
    else recordProviderOutcome(name, isTitleMiss(e) ? 'empty' : 'error', Date.now()-t0, 0, titleIsResolvable && !titleEmpty, titleKey);
    if (titleEmpty) console.log(`[api] provider ${name} error is title-empty tmdbId=${ctx.tmdbId}: not counted toward breaker`);
    const h = metrics.providerHealth[name];
    if (h && !isTitleMiss(e)) h.lastErr = String(e.message || e).slice(0, 200);
    return { outcome: 'error', ms: null, streams: [], error: String(e && e.message || e).slice(0, 200) };
  };
  const p = (async () => {
    // Yield first so the map entry below exists before the finally can run,
    // even if prov.fetch throws synchronously.
    await null;
    metrics.providerCalls[name] = (metrics.providerCalls[name]||0)+1;
    const t0 = Date.now();
    const entryAtStart = providerHitCache.get(ck);
    try {
      console.log(`[api] invoking provider ${name} for tmdbId=${ctx.tmdbId}`);
      // Probation (ott budgetFor): a provider judged on >= 5 attempts that has
      // never once succeeded gets 8s, not the full deadline. Healthy and
      // unknown providers keep PROVIDER_DEADLINE_MS untouched.
      const budget = budgetFor(name, PROVIDER_DEADLINE_MS);
      let r;
      if (budget < PROVIDER_DEADLINE_MS) {
        let timer;
        const run = require('./lib/mmhub/resolveContext').run(name,ctx,()=>prov.fetch(ctx));
        run.catch(() => {});
        r = await Promise.race([run, new Promise((resolve) => {
          timer = setTimeout(() => { const out = []; out.timedOut = true; out.settled = run; out.probation = true; resolve(out); }, budget);
        })]).finally(() => clearTimeout(timer));
        if (r && r.probation) {
          // The run goes on to its own deadline and its end is the outcome:
          // counted once (a late hit ends probation), its rows cached for the
          // next open. Prod 2026-12-24 [80ec579d]: Nexus cut at 8000 ms, done
          // at 10331 ms with 7 rows (1 Telugu), all thrown away, and 171
          // attempts with 0 successes kept it on probation.
          console.log(`[api] provider-probation ${name} cut at ${budget}ms (never succeeded); its late end is counted and cached`);
          console.log(`[api] provider-unknown ${name} tmdbId=${ctx.tmdbId} reason=probation-cut`);
          r.settled.then((late) => settle(late, t0, { entryAtStart }), (e) => failed(e, t0)).then((o) => {
            console.log(`[api] probation-late ${name} tmdbId=${ctx.tmdbId} outcome=${o.outcome} rows=${o.streams.length} after ${Date.now()-t0}ms`);
          }, () => {});
          return { outcome: 'timeout', ms: null, streams: [], error: `probation cut after ${Date.now()-t0}ms` };
        }
      } else {
        r = await require('./lib/mmhub/resolveContext').run(name,ctx,()=>prov.fetch(ctx));
      }
      return settle(r, t0);
    } catch (e) {
      return failed(e, t0);
    } finally {
      if (providerInflight.get(ck) === p) providerInflight.delete(ck);
    }
  })();
  p.configRevision = revision;
  providerInflight.set(ck, p);
  return p;
}

// A provider cut at its deadline still finishes. Only its explicit "not in my
// catalogue" (notListed) is kept, as a normal per-title miss: 1619638
// (2026-12-22) ShowsSt said so 1 to 12 s after the deadline, it was thrown
// away, and every retry waited the full budget again. Rows, a plain [] or an
// error stay unknown, so the title is asked again.
function rememberLateMiss(settled, at) {
  if (!settled) return;
  Promise.resolve(settled).then((rows) => {
    if (rows && rows.settled) return rememberLateMiss(rows.settled, at);
    if (!Array.isArray(rows) || rows.length || rows.notListed !== true || rows.obsolete) return;
    if (providerRevision(at.name) !== at.revision) return;
    providerEmptyCache.set(at.ck, true);
    console.log(`[api] late-miss ${at.name} tmdbId=${at.tmdbId}: not in its catalogue, cached empty`);
  }, () => {});
}

// How long a browser may reuse an /api/streams response. Short enough that a
// title's streams stay fresh and signed URLs stay valid, long enough to absorb
// reloads and back-navigation during normal browsing.
const STREAMS_CACHE_SECONDS = Number(process.env.STREAMS_CACHE_SECONDS) || 300;

// Server-side result cache. The Cache-Control header below already stops ONE
// browser re-requesting, but it does nothing for a second client, a reload with
// devtools open, or the player asking again after a restart - each of those
// replayed the whole provider fan-out. Measured 2026-09-21: a cold aggregate
// call is 2.8-6.3s, almost all of it upstream wait.
//
// TTL is deliberately far under the upstream signature lifetime. Castle's
// `expire=` sits 180 min out, so a 10 min entry cannot outlive the URLs it
// holds. Keyed per title+episode; the payload carries signed per-session URLs,
// so this Map must stay process-local and never be shared between users.
const STREAMS_MEMO_MS = Number(process.env.STREAMS_MEMO_MS) || 30 * 60 * 1000;
// Capped: an unbounded Map grew with every distinct title+episode requested.
const streamsMemo = createTtlCache({
  version: () => providerRevision(), ttlMs: STREAMS_MEMO_MS, maxEntries: Number(process.env.STREAMS_MEMO_MAX) || 500 });

// `withCaps` is part of the key: the two variants return different payloads for
// the same title, so sharing one entry would serve a capabilities response to a
// plain caller (and, worse, a plain one to a UI that needs the ladders).
// The surface is part of it too: a web answer has no APK-only rows.
function memoKey(type, tmdbId, season, episode, withCaps, surface = null) {
  return `${type}:${tmdbId}:${season ?? ''}:${episode ?? ''}:${withCaps ? 'caps' : 'plain'}${surface ? `:${surface}` : ''}`;
}
function memoGet(key) {
  const payload = streamsMemo.get(key) || null;
  // An expired URL in the memo means the whole answer is stale: drop it so
  // the route rebuilds (and re-resolves) instead of serving a dead link.
  if (payload && urlExpiry.anyStreamExpired(payload.streams)) {
    streamsMemo.delete(key);
    console.log(`[api] url-expired cache=memo key=${key} - re-resolving`);
    return null;
  }
  // A short memo answer (memoUntilFor) lives only while a rebuild would give
  // it again: a provider whose breaker closed early (a hit elsewhere) or
  // whose partial entry healed or went is asked now, not at the memo's end.
  const back = payload && (payload[MEMO_UNKNOWN] || []).find(([name, partialUntil]) => {
    const u = memoUntilFor(name, key.split(':').slice(0, 4).join(':'), Date.now(), Boolean(partialUntil));
    // Another end time is another partial entry: newer rows than this memo's.
    return !u || (partialUntil && u.until !== partialUntil);
  });
  if (back) {
    streamsMemo.delete(key);
    console.log(`[api] memo-drop key=${key} why=${back[0]}-back - re-resolving`);
    return null;
  }
  return payload;
}
// A background file-tag probe relabelled rows of a title (lib/media/
// languagesLater.js): the memo answer was built without them. Drop it so the
// ?full=1 follow-up or the next request rebuilds from the provider cache,
// where languagesLater.apply() puts the tags on.
const languagesLater = require('./lib/media/languagesLater');
languagesLater.onChanged(({ provider, tmdbId }) => {
  const n = streamsMemo.deleteWhere((k) => k.split(':')[1] === tmdbId);
  console.log(`[lang-later] ${provider} ${tmdbId} languages landed: memo answers dropped=${n}`);
});
// A MultiMovies partial answer whose unheard VidBolt servers all answered in
// the background (lib/mmhub/partialHeal.js) is complete: the cached entry of
// that answer (it holds one of the heal's anchor urls) loses its partial
// label in place, so it keeps its 5 min expiry. A 0-row partial run is not
// cached; its late rows are cached for the same 5 min. A 429, a timeout or a
// master blip never heals, so those answers stay partial.
require('./lib/mmhub/partialHeal').onHealed((h) => {
  if (!h || h.provider !== 'multimovies') return;
  const types = h.type === 'tv' ? ['tv', 'series'] : [h.type];
  for (const t of types) {
    const ck = `multimovies|${t}:${h.tmdbId}:${h.season ?? ''}:${h.episode ?? ''}`;
    const hit = providerHitGet(ck);
    const anchors = new Set(h.anchors || []);
    if (hit && hit.partialError && hit.some((r) => r && anchors.has(r.url))) {
      console.log(`[api] provider-partial-healed multimovies key=${ck} rows=${hit.length} was=${String(hit.partialError).slice(0, 120)}`);
      delete hit.partialError;
    } else if (!hit && anchors.size === 0 && h.rows && h.rows.length && !providerInflight.has(ck)) {
      const rows = normaliseStreams(h.rows.map((s) => ({ ...s, provider: s.provider || 'multimovies' })));
      if (!rows.length) continue;
      providerHitSet(ck, rows, PROVIDER_PARTIAL_TTL_MS);
      console.log(`[api] provider-partial-healed multimovies key=${ck} 0-row run, late rows cached=${rows.length} ttl=5min`);
    }
  }
});
// An answer without a breaker-skipped provider: short, so that provider's rows
// are back soon after its breaker closes.
const SKIPPED_MEMO_MS = Math.min(STREAMS_MEMO_MS, 5 * 60 * 1000);
// Until when a rebuild of the title would give the same answer for a provider
// that is unknown in it, or null when it might not. A breaker or Retry-After
// skips the provider until it reopens; a cached partial is served as is until
// its entry ends. Prod VM1 2026-12-23 19:56 to 12-24 04:56 UTC: 0 memo hits
// in 23 lookups, 15 of them repeats; insertunit (HTTP 422 on every title,
// breaker open) blocked 14, a cached cineverse/gdmirror partial 2 more.
// usedPartial: the answer holds this provider's cached partial rows. Any
// other unknown provider gave the answer no rows, so cached rows of it (a late
// end that landed after its cut) make a rebuild differ: no memo. VM copy
// 2026-12-24 05:26: Nexus cut at 2 s, its 7 rows (1 Telugu) cached at 4.5 s,
// the answer without them memoised at 9.3 s and served on the next open.
function memoUntilFor(name, titleKey, now = Date.now(), usedPartial = false) {
  const hit = providerHitCache.get(`${name}|${titleKey}`);
  if (usedPartial) return hit && hit.partialError && hit.partialUntil > now ? { until: hit.partialUntil, why: 'partial' } : null;
  if (hit) return null;
  const h = metrics.providerHealth[name];
  const until = Math.max(h && h.trippedUntil > now ? h.trippedUntil : 0, throttledUntil(name) || 0);
  return until > now ? { until, why: 'breaker' } : null;
}
// The unknown providers of a short memo answer. Not enumerable: never sent.
const MEMO_UNKNOWN = Symbol('memoUnknown');
function memoSet(key, payload, ttlMs = STREAMS_MEMO_MS, unknown = []) {
  if (payload && unknown.length) Object.defineProperty(payload, MEMO_UNKNOWN, { value: [...unknown], enumerable: false });
  // Never cache an empty result: a transient upstream failure would otherwise
  // be pinned for the full TTL, turning one bad moment into ten dead minutes.
  if (!payload || !Array.isArray(payload.streams) || payload.streams.length === 0) return;
  const ttl = urlExpiry.cappedTtlMs(ttlMs, payload.streams);
  if (ttl > 0) streamsMemo.set(key, payload, ttl);
}
// Gap 11.8: a client reports a row failed. Drop that provider's kept rows for
// the title and every memo answer of the title, so the next request (any
// client) asks that provider again instead of serving the dead row for up to
// 30 min. Other providers' rows stay in providerHitCache: a rebuild is cheap.
// Nothing is dropped from an answer: an evicted provider is re-resolved.
function evictReportedRow(r) {
  // A failure that names HTTP 403/404/410 counts toward its host (lib/media/deadHosts).
  deadHosts.noteReport(r);
  // The streams routes key a show as `series`; a report says `tv`.
  const titleKey = `${r.type === 'tv' ? 'series' : r.type}:${r.tmdbId}:${r.season || ''}:${r.episode || ''}`;
  const hit = providerHitCache.delete(`${r.provider}|${titleKey}`);
  const memo = streamsMemo.deleteWhere((k) => k.startsWith(`${titleKey}:`));
  console.log(`[cache] playback-report fail ${r.provider} ${titleKey}: provider rows ${hit ? 'dropped' : 'none'}, memo answers dropped=${memo}`);
}
// A3: a heal that moves a provider's host drops the rows cached on the old
// one, and a master 404 the proxy sees on a provider's own host counts toward
// that provider's heal (providers/registry.js noteProxyStatus).
{
  const { evictHostRows } = require('./lib/selfheal/evictOnHeal');
  require('./utils/upstreamBase').onHostApplied((name, applied, previous) => {
    const n = evictHostRows({ providerHitCache, providerEmptyCache, streamsMemo }, name, previous);
    console.log(`[cache] heal ${name} ${previous} -> ${applied}: dropped rows=${n.hits} empties=${n.empties} memo=${n.memo}`);
  });
  require('./proxy/proxyServer').onUpstreamStatus((url, status) => require('./providers/registry').noteProxyStatus(url, status));
}
setInterval(() => {
  streamsMemo.prune(); providerHitCache.prune(); providerEmptyCache.prune();
}, 5 * 60 * 1000).unref();

// Deterministic ordering for the aggregate response. The user's standing
// requirement is Telugu audio: a stream whose canonical `languages` array
// (utils/streamSchema.js) contains the preferred language ranks above one
// that does not, tie-broken by quality (2160p > ... > Auto). This only
// reorders - it never drops or hides a stream.
const SORT_PREFERRED_LANGUAGE = String(process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu');
const QUALITY_RANK = new Map(STREAM_QUALITIES.map((q, i) => [q, i]));
function qualityRank(q) {
  const r = QUALITY_RANK.get(q);
  return r === undefined ? QUALITY_RANK.size : r;
}
function hasPreferredLanguage(stream) {
  return Array.isArray(stream && stream.languages) &&
    stream.languages.some(l => String(l).toLowerCase() === SORT_PREFERRED_LANGUAGE.toLowerCase());
}
// The quality to rank and display a stream by.
//
// A provider's own `quality` is a CLAIM, and several providers read it off the
// release filename rather than the media. Measured on Irumudi: VaPlayer claims
// 1080p while its manifest advertises heights [804, 536, 268] - really ~720p.
// Sorting on the claim put that stream above a genuine 720p, so "best first"
// was wrong on the surface the viewer actually picks from.
//
// When the capability layer has MEASURED the ladder from the manifest, that
// measurement wins. Otherwise the claim stands, so nothing regresses for
// streams we have not probed.
function effectiveQuality(stream) {
  const caps = stream && stream.capabilities;
  if (caps && caps.qualitySource === 'manifest' && caps.quality) return caps.quality;
  return stream && stream.quality;
}

// What a real browser saw, applied INSIDE a language group (ott RANK,
// resolver/index.js). Language stays the primary key; learning only reorders
// within it and sinks proven-bad rows. Nothing is ever dropped.
//
//   1. play_fails >= 2 sinks (it failed again after a success cleared it);
//      a "runtime mismatch" failure sinks and unconfirms on the first report
//   2. browser-confirmed (played_ok_at) before unconfirmed
//   3. score = 1.5*quality + speed + 1.5*startup, each in [0, 1]
//        quality = min(height, 2160) / 2160
//        speed   = clamp((30000 - provider latency EWMA) / 27000, 0, 1)
//        startup = clamp((30000 - startup_ms) / 27000, 0, 1)
//      an unknown term scores 0, as in ott.
//      + serverScore in [-0.5, 0.5] + DEVICE_SCORE_WEIGHT * deviceScore
//      (lib/mmhub/ranking.js). Device outcomes come from an open endpoint
//      (one per IP + provider per hour), so they are a low-weight signal:
//      at most +-0.1, below one quality step (review 2 2026-12-19 N5).
//
// `learn` names the title ({ tmdbId, type, season, episode }). Without it,
// rows have no browser history and only quality + speed apply.
const DEVICE_SCORE_WEIGHT = 0.2;
// Provider prior (lib/runtime/providerPrior.js), Telugu rows only. 1.0: a
// measured good provider (castletv 0.71 on the VM copy, 2026-12-19) outranks
// an unmeasured one by about three quality steps (1080p -> 720p is 0.25).
const PRIOR_WEIGHT = 1.0;
function heightOf(q) {
  const m = String(q || '').match(/(\d{3,4})p/);
  return m ? Number(m[1]) : 0;
}
function unit(ms) {
  return ms == null ? 0 : Math.max(0, Math.min(1, (30000 - ms) / 27000));
}
function learnedIndex(learn) {
  if (!learn || !learn.tmdbId) return null;
  try {
    const idx = new Map();
    for (const r of getStore().sourceStatsFor(learn)) idx.set(`${r.provider}|${r.media_identity}`, r);
    return idx;
  } catch (e) {
    console.warn(`[learn] source_stats read failed: ${e.message}`);
    return null;
  }
}
function learnedFacts(s, idx, ewmaCache) {
  const provider = String((s && s.provider) || '').toLowerCase();
  // Exact file first, then the provider-level row for this title (what a
  // client that does not send mediaIdentity reports against).
  const st = idx ? (idx.get(`${provider}|${mediaIdentityOf(s && s.url)}`) || idx.get(`${provider}|`) || null) : null;
  if (!ewmaCache.has(provider)) ewmaCache.set(provider, latencyEwma(provider));
  // A runtime mismatch is proof on the first report: a truncated or wrong
  // file never changes length, so it sinks and loses any earlier
  // confirmation at once (Krack 784572: 102.5m Castle Telugu vs 154m).
  const runtimeBad = Boolean(st && st.play_fails > 0
    && /^runtime mismatch/i.test(String(st.play_fail_reason || '')));
  const startup = st && st.played_ok_at && !st.play_fails ? st.startup_ms : null;
  return {
    // For lib/media/guessDemotion.js: failures since the last success, and a
    // play with no failure since.
    fails: st ? (st.play_fails || 0) : 0,
    failedAt: st && !runtimeBad ? (st.play_failed_at ?? null) : null,
    runtimeBad,
    playedOk: Boolean(st && st.played_ok_at && !st.play_fails),
    sink: st && (st.play_fails >= 2 || runtimeBad) ? 1 : 0,
    degraded: mmRanking.isDegraded(provider) ? 1 : 0,
    unconfirmed: st && st.played_ok_at && !runtimeBad ? 0 : 1,
    // serverScore: playback outcomes of this MultiMovies server across every
    // title, in [-0.5, 0.5]; 0 for any other provider. deviceScore: device
    // provider outcomes (device_provider_stats), same shape and bound; 0
    // below its minimum sample or when stale (lib/mmhub/ranking.js).
    // priorScore: measured startup and failure rate of this provider's
    // preferred-language plays across titles, in [-1, 1]; 0 below its
    // minimum sample and for any row without the preferred language.
    score: 1.5 * (Math.min(heightOf(effectiveQuality(s)), 2160) / 2160)
      + unit(ewmaCache.get(provider)) + 1.5 * unit(startup) + mmRanking.serverScore(provider)
      + DEVICE_SCORE_WEIGHT * mmRanking.deviceScore(provider)
      + (hasPreferredLanguage(s) ? PRIOR_WEIGHT * providerPrior.score(provider) : 0),
  };
}

// vidrock serves Castle CDN files (hscow/fcxmb). A single-variant one with no
// PMT tag read yet carries languages: [] while Castle's row for the SAME file
// knows them (27205 Solara/Altair, review 2026-12-20). Same file = same
// registrable domain + path; subdomain and query (signature) differ. Only a
// vidrock row with no languages takes them; nothing else changes.
function fileKeyOf(url) {
  try {
    const u = new URL(url);
    return `${u.hostname.split('.').slice(-2).join('.')}${u.pathname}`;
  } catch { return null; }
}
function vidrockLanguagesFromCastle(streams, tmdbId) {
  const castle = new Map();
  for (const s of streams) {
    if (!s || String(s.provider || '').toLowerCase() !== 'castletv') continue;
    if (!Array.isArray(s.languages) || !s.languages.length) continue;
    const k = fileKeyOf(s.url);
    if (k && !castle.has(k)) castle.set(k, s);
  }
  if (!castle.size) return streams;
  return streams.map((s) => {
    if (!s || String(s.provider || '').toLowerCase() !== 'vidrock') return s;
    if (Array.isArray(s.languages) && s.languages.length) return s;
    const c = castle.get(fileKeyOf(s.url));
    if (!c) return s;
    console.log(`[api] vidrock languages from castletv tmdbId=${tmdbId} file=${fileKeyOf(s.url)} langs=${c.languages.join('/')}`);
    return { ...s, languages: [...c.languages], ...(c.languageSource ? { languageSource: c.languageSource } : {}) };
  });
}

// Same-name films (lib/media/filmIdentity.js, docs/api/streams.md): a row
// known to be another film of the same name (lengthSuspect) goes below every
// row not known to be wrong, across language groups. Its Telugu label is
// worth nothing here. Never dropped. Otherwise durationSec orders rows only
// inside their language group (rowLength.lengthTiers, films only).
// Top-level `sameNameFilm: true` when the TMDB lookup has settled with a
// namesake; absent otherwise (false, unknown, late or failed). Never waited on.
function sameNameField(type, tmdbId, { log = false } = {}) {
  const info = filmIdentity.peek(type, tmdbId);
  if (log && info === undefined && filmIdentity.pending(type, tmdbId)) {
    console.log(`[same-name] late tmdbId=${tmdbId} - flag omitted from this answer`);
  }
  return info && info.sameNameFilm ? { sameNameFilm: true } : {};
}
const lengthLogged = new Map();
function logLengthSuspects(learn, rows, suspect) {
  if (!learn || !suspect.includes(true)) return;
  const line = rows.filter((_, i) => suspect[i]).map((r) => `${r.provider}:${r.durationSec ? `${r.durationSec}s` : 'report'}`).join(',');
  const k = `${learn.type}:${learn.tmdbId}`;
  if (lengthLogged.get(k) === line) return;
  if (lengthLogged.size >= 2000) lengthLogged.delete(lengthLogged.keys().next().value);
  lengthLogged.set(k, line);
  console.log(`[rank] length-suspect tmdbId=${learn.tmdbId} rows=${line} - another film of the same name, sorted last`);
}
// Admin order as a weight on top of today's order (lib/ordering/lift.js). Each
// row carries `rankFacts`, so web and APK weigh favourites and direct play with
// the same costs. The server never receives a viewer's favourites.
const lift = require('./lib/ordering/lift');
function rankFactsOf(e, tier) {
  const wrongFile = e.l.runtimeBad || tier === rowLength.TIER.SHORT || tier === rowLength.TIER.CUT || provenDead(e.s && e.s.byteCheck);
  const bad = lift.badPoints({ permanent: wrongFile, failing: e.l.fails > 0, failedAt: e.l.failedAt });
  const height = heightOf(effectiveQuality(e.s));
  const learned = e.l.score - 1.5 * (Math.min(height, 2160) / 2160) + (e.l.unconfirmed ? 0 : 0.5);
  return { bad: Math.max(bad, e.l.degraded ? 1.5 : 0), learned: Math.round(learned * 100) / 100, step: lift.qualityStep(height) };
}
function weightedOrder(entries, group, tierOf) {
  const { cfg } = require('./lib/selfheal/config');
  const weights = lift.weightsOf(Object.fromEntries(Object.keys(lift.DEFAULTS).map((k) => [k, cfg('ordering', k)])));
  const recs = require('./lib/providers/records');
  const admin = lift.adminLifts(recs.all(), weights);
  // Admin favourite (owner 2026-12-26): the server adds the favourite weight,
  // so installed apps that know nothing of favourites get it too.
  const liftOf = (id) => (admin.get(id) || 0) + ((recs.get(id) || {}).favourite === true ? weights.favourite : 0);
  const items = entries.map((e) => ({ group: group(e), facts: rankFactsOf(e, tierOf(e)),
    lift: liftOf(String((e.s && e.s.provider) || '').toLowerCase()) }));
  return lift.order(items, weights).map((i) => ({ ...entries[i], s: { ...entries[i].s, rankFacts: items[i].facts } }));
}
// Only `on` reaches viewers (lib/providers/records.js): a row of a provider
// that is off or testing is never served, from the memo, a late answer or
// last-known-good either. Rows named after no record are kept as before.
function servedByRecord(s) {
  const r = require('./lib/providers/records').get(String((s && s.provider) || '').toLowerCase());
  return !r || r.state === 'on';
}
// A record change that matters (content, off/on) moves providerRevision(),
// which every cache of rows carries as its version; nothing to drop here.
// Admin changes from SQLite at once; Supabase joins in start() (real server only).
require('./lib/providers/store').providerStore().load();
function sortStreamsCanonically(streams, learn = null) {
  const idx = learnedIndex(learn);
  const ewmaCache = new Map();
  const info = learn && learn.tmdbId ? filmIdentity.peek(learn.type, learn.tmdbId) : undefined;
  let store = null;
  try { store = getStore(); } catch { store = null; }
  const marked = rowLength.annotate(streams, learn, { store, info,
    reportOf: (s) => (idx ? idx.get(`${String((s && s.provider) || '').toLowerCase()}|${mediaIdentityOf(s && s.url)}`) || null : null) });
  streams = marked.rows;
  logLengthSuspects(learn, streams, marked.suspect);
  const entries = streams.map((s, i) => ({ s, i, l: learnedFacts(s, idx, ewmaCache) }));
  // Measured length inside a language group, films only (lib/media/rowLength.js lengthTiers).
  const tiers = rowLength.lengthTiers(streams, info, learn && learn.type);
  const rt = info && info.runtimeSec > 0 ? info.runtimeSec : 0;
  const knownFull = (e) => rt > 0 && Number(e.s && e.s.durationSec) >= filmIdentity.LENGTH_RATIO * rt;
  // A failed Telugu GUESS goes below a working untagged row, above every
  // other language (lib/media/guessDemotion.js). Groups: Telugu 0,
  // untagged-ok 1, guess-failed 2, the rest 3. No label: as before.
  const ranks = guessRank.guessDemotion(entries.map((e) => e.s), entries.map((e) => e.l), SORT_PREFERRED_LANGUAGE);
  const group = (e) => (marked.suspect[e.i] ? 4 : ranks[e.i] === guessRank.UNTAGGED_OK ? 1 : ranks[e.i] === guessRank.GUESS_FAILED ? 2
    : hasPreferredLanguage(e.s) ? 0 : 3);
  if (ranks.includes(guessRank.GUESS_FAILED) && learn) {
    const names = (k) => entries.filter((e) => ranks[e.i] === k).map((e) => e.s.provider).join(',');
    console.log(`[rank] guess-failed tmdbId=${learn.tmdbId} rows=${names(guessRank.GUESS_FAILED)} below untagged-ok=${names(guessRank.UNTAGGED_OK)}`);
  }
  const sorted = entries
    .sort((a, b) => {
      const pa = group(a);
      const pb = group(b);
      if (pa !== pb) return pa - pb;
      // A known fragment (under 0.6 of the runtime, or 40 min) sinks inside its group.
      const sa = tiers[a.i] === rowLength.TIER.SHORT ? 1 : 0;
      const sb = tiers[b.i] === rowLength.TIER.SHORT ? 1 : 0;
      if (sa !== sb) return sa - sb;
      // Proven dead bytes (lib/media/segmentVerify.js provenDead) sink inside
      // their language group. Never across it, and never out of the list.
      // A timeout or 5xx is slow, not dead: it keeps its place.
      const da = a.s && provenDead(a.s.byteCheck) ? 1 : 0;
      const db = b.s && provenDead(b.s.byteCheck) ? 1 : 0;
      if (da !== db) return da - db;
      if (a.l.sink !== b.l.sink) return a.l.sink - b.l.sink;
      // A MultiMovies server the hub canary marks degraded (lib/mmhub).
      if (a.l.degraded !== b.l.degraded) return a.l.degraded - b.l.degraded;
      if (a.l.unconfirmed !== b.l.unconfirmed) return a.l.unconfirmed - b.l.unconfirmed;
      if (Math.abs(a.l.score - b.l.score) > 1e-9) return b.l.score - a.l.score;
      const qa = qualityRank(effectiveQuality(a.s));
      const qb = qualityRank(effectiveQuality(b.s));
      if (qa !== qb) return qa - qb;
      return a.i - b.i; // stable tie-break: preserve original arrival order
    });
  // A known shorter copy (0.6-0.82 of the runtime) goes below the rows of its
  // group KNOWN to be full length; unknown rows keep their place.
  const base = rowLength.sinkCuts(sorted, group, (e) => tiers[e.i], knownFull);
  return weightedOrder(base, group, (e) => tiers[e.i])
    // langRank tells the web and the APK (their tiers); an old one is removed.
    .map(({ s, i }) => guessRank.withLangRank(s, ranks[i]));
}


// Caps how long one provider may hold up the whole fan-out. Lives here, with
// the streams routes that use it - it is not demux-specific.

// CastleTV demux (one muxed TS -> an HLS master with per-language audio)
// lives in lib/media/republish.js. Routes are registered rather than bound
// at import time so the module can be loaded without starting a server.
const { registerCastleDemuxRoutes, buildCastleDemuxEntry } = require('./lib/media/republish');
registerCastleDemuxRoutes(app);

// Hybrid streams: video from one provider, audio renditions from another.
// Same registration pattern - the app stays the composition root.
const hybridStream = require('./utils/hybridStream');
const { registerHybridRoutes, registerRebaseRoute, registerPairRoute, putJob: putHybridJob } = require('./lib/media/hybridRoutes');
registerHybridRoutes(app);
// Generic audio rebasing, for hybrid audio sources that are not castle-demux.
registerRebaseRoute(app);
// Pair a viewer-chosen video source with a viewer-chosen audio source.
registerPairRoute(app);
// Cast to a TV through Web Video Caster: long-lived single-audio masters.
require('./lib/media/castRoutes').registerCastRoutes(app);
// MultiMovies dash-direct: HLS playlists from a signed sacdn index.mpd
// (lib/media/mmDash.js), in place of the out-of-quota dash-hls-bridge.
require('./lib/media/mmDash').registerMmDashRoutes(app);
// ShowsSt playlists that arrive as text in its answer (lib/media/showsstManifest.js).
app.use('/showsst/m', createRateLimit({ max: 60 }));
require('./lib/media/showsstManifest').registerShowsstManifestRoutes(app);
// The Android app's resolver override config: built-in
// routes/resolve-config.json < remote RESOLVE_CONFIG_URL < verified heals
// (lib/selfheal/config.js). start() fetches the remote now and every ttlSec;
// with RESOLVE_CONFIG_URL unset it makes no request.
require('./routes/resolveConfig').registerResolveConfigRoute(app);
require('./lib/selfheal/config').start();
// In-app updates for the Chitram APK: the published manifest and the file
// (routes/appUpdate.js; files outside the code dir, scripts/publish-apk.sh).
require('./routes/appUpdate').registerAppUpdateRoutes(app);
// Daily top-title backup of play counts to Supabase (lib/plays/backup.js).
// Logs once and does nothing without credentials or the table.
if (require.main === module) require('./lib/plays/backup').createPlayBackup().start();

// The absolute base a player should call back on. Child URLs inside a hybrid
// master must be absolute, because hls.js resolves them against the master's
// own origin and these masters are assembled, not fetched from one.
function serverUrlFor(req) {
  return publicBase(req);
}

// Make a provider's streams playable: remember each url's request headers
// (for /hybrid/pair), proxy the rows that need it, and say per row whether a
// client may skip the proxy. Shared by the aggregate and the per-provider
// route - the per-provider route used to skip it and returned NetMirror's raw
// mp4, which its CDN refuses without a Referer (429 / ERR_BLOCKED_BY_ORB).
//
// Whether a client NEEDS the proxy is per-provider config, not "the row has
// headers" (owner 2026-11-21, routing-matrix.md): that rule sent CastleTV and
// the multimovies bridge through the VM for nothing. `url` stays proxied for
// old clients; see lib/routing/providerRoutes.js for the contract.
function routeStreamsForBrowser(streams, serverUrl) {
  // Allow /api/thumbs to serve the thumbnails these rows name (URLs only, no fetch).
  try { seekThumbs.remember(streams); } catch (e) { console.warn(`[thumbs] remember failed: ${e.message}`); }
  return routeStreams(streams, serverUrl, {
    enableProxy: config.enableProxy,
    processStreamsForProxy,
    rememberStreams: (s) => streamHeaders.rememberStreams(s),
  });
}

// season/episode are TMDB numbers: positive integers when given. Season 0
// (specials) or a non-integer used to reach the providers as `0 || null` or
// NaN, and several default a missing season to 1 - so S0E1 played S1E1 as if
// it were the requested episode. The web never asks for season 0.
function parseSeasonEpisode(query) {
  const one = (raw, label) => {
    if (raw === undefined || raw === '') return { v: null };
    const n = Number(raw);
    if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(n) || n < 1) return { bad: `INVALID_${label}` };
    return { v: n };
  };
  const s = one(query.season, 'SEASON');
  const e = one(query.episode, 'EPISODE');
  return { season: s.v, episode: e.v, badSeason: s.bad || e.bad || null };
}

app.get('/api/streams/:type/:tmdbId', async (req,res) => {
  const reqT0 = Date.now();
  const { type, tmdbId } = req.params;
  if (!['movie','series'].includes(type)) return res.status(400).json({ success:false, error:'INVALID_TYPE' });
  // A TMDB id is always a positive integer. Without this, "notanumber" ran the
  // full provider fan-out and returned 200 success:true with count:0 - several
  // seconds of upstream calls for an id that cannot exist, and worse, every
  // provider recorded a miss for it. Measured 2026-09-21: a handful of bogus
  // requests pushed onetouchtv to consecutiveMisses=5, one short of tripping
  // its breaker, purely from junk input.
  if (!/^\d+$/.test(String(tmdbId))) {
    return res.status(400).json({ success:false, error:'INVALID_TMDB_ID' });
  }
  const { season, episode, badSeason } = parseSeasonEpisode(req.query);
  if (badSeason) return res.status(400).json({ success:false, error: badSeason });
  try {
    metrics.streamRequests++;
    const wantCaps = req.query.capabilities === '1';
    const surface = surfaceOf(req.query);
    const mk = memoKey(type, tmdbId, season, episode, wantCaps, surface);
    const cached = req.query.refresh === '1' ? null : memoGet(mk);
    if (cached) {
      metrics.memoHits = (metrics.memoHits || 0) + 1;
      // A short memo answer still names its unknown providers: no browser
      // cache past the server's own short window.
      const unknown = Array.isArray(cached.providerErrors) && cached.providerErrors.length;
      res.set('Cache-Control', unknown ? 'no-store' : `private, max-age=${STREAMS_CACHE_SECONDS}`);
      console.log(`[api] memo-hit tmdbId=${tmdbId} key=${mk}${unknown ? ` unknown=${cached.providerErrors.join(',')}` : ''}`);
      // The memo holds the order from when it was built. Re-rank on every
      // read so a playback report that landed since takes effect now, not
      // after STREAMS_MEMO_MS.
      filmIdentity.start(type, tmdbId);
      const ranked = sortStreamsCanonically(cached.streams.filter(servedByRecord), { tmdbId, type, season, episode });
      warmTeluguPlaylists(ranked, tmdbId);
      const { sameNameFilm: _stale, ...rest } = cached;
      return res.json({ ...rest, streams: ranked, cached: true, ...sameNameField(type, tmdbId) });
    }
    metrics.memoMisses = (metrics.memoMisses || 0) + 1;
    // Same-name films (lib/media/filmIdentity.js): TMDB, cached 6 h, runs
    // beside the providers. The answer never waits for it (see sameNameField).
    filmIdentity.start(type, tmdbId);
    const tmdbType = type === 'movie' ? 'movie' : 'tv';
    const imdbId = await resolveImdbId(tmdbType, tmdbId); if (imdbId) metrics.tmdbToImdbLookups++;
    const selectedProviders = (config.defaultProviders.length ? config.defaultProviders : listProviders().map(p=>p.name))
      .filter((name) => surfaceAllows(name, surface))
      // Owner 2026-11-22: a provider the APK resolves ON DEVICE (mapple,
      // vaplayer: providerRoutes apk:on-device) is not run here for ANY
      // caller. The web never uses it (surfaceAllows) and the APK runs it
      // itself. On the VM mapple is Cloudflare-blocked: its error or late
      // answer only kept APK answers out of the memo. The single-provider
      // route below still runs it, for debugging.
      .filter((name) => !surfaceOnDevice(name))
      // Task 8: an APK-on-device provider the canary found blocked on this
      // server is left to the device until a canary pass.
      .filter((name) => !canaryMod.serveSkip(name, surface, getStore(), surfaceOnDevice));
    const providerTimings = {};
    const aggregateRevisions = new Map(selectedProviders.map((name) => [name, providerRevision(name)]));

    // CastleTV runs ahead of the pack, alone, because the answer it gives
    // decides whether another provider needs calling at all. Its muxed
    // language tracks can be split into a real audio menu (buildCastleDemuxEntry),
    // and when that works NetMirror has nothing left to contribute - it exists
    // in this list to supply alternate-language audio.
    //
    // Measured on tmdbId 1443136: castletv 3.1s, netmirror 22.1s (and it
    // returned zero streams). Paying Castle's 3.1s serially to skip NetMirror's
    // 22.1s is a large net win, and it spares a provider that rate limits per IP.
    const GATE_PROVIDER = 'castletv';
    const GATED_BY_DEMUX = ['netmirror'];

    // If TMDB knows nothing about this id, an empty provider result is a fact
    // about the title, not about the provider - see recordProviderOutcome.
    const titleIsResolvable = Boolean(imdbId);

    // Providers skipped by an open breaker on this request. If nothing else
    // returns a stream they are retried below: a breaker trades a provider's
    // latency for the others' results, and with no results there is nothing
    // to trade for. Prod 2026-11-15 19:01: one flaky NetMirror probe re-tripped
    // its breaker, so The Paradise (1376856) returned 0 streams instantly for
    // 10 minutes while /api/streams/netmirror/movie/1376856 returned 1.
    const skippedByBreaker = [];
    // Providers that threw on this request. The response is then not
    // memoized, or one short upstream blip would pin a result without that
    // provider for STREAMS_MEMO_MS.
    const erroredProviders = [];
    // Why each errored provider failed, for the MM hub's /api/health view.
    const providerErrorWhy = {};
    const refresh = req.query.refresh === '1';
    const titleKey = `${type}:${tmdbId}:${season ?? ''}:${episode ?? ''}`;
    // This request's provider runs, keyed like the provider caches.
    const requestRuns = new Map();
    // Providers whose rows in this answer are a cached or live partial.
    const partialFrom = new Set();
    const runProvider = async (name, { bypassBreaker = false } = {}) => {
      const prov = getProvider(name);
      if (!prov || !prov.enabled) return [];
      const ck = `${name}|${titleKey}`;
      if (!refresh) {
        const hit = providerHitGet(ck);
        if (hit) {
          providerTimings[name] = 0;
          // A cached partial stays partial: reported, and kept out of the memo.
          if (hit.partialError) partialFrom.add(name);
          if (hit.partialError && !erroredProviders.includes(name)) {
            erroredProviders.push(name);
            providerErrorWhy[name] = `cached partial: ${hit.partialError}`.slice(0, 120);
            console.log(`[api] provider-partial-hit ${name} tmdbId=${tmdbId} rows=${hit.length}`);
          }
          return languagesLater.apply([...hit]);
        }
        if (providerEmptyCache.has(ck)) { providerTimings[name] = 0; return []; }
      }
      // The empty-answer retry bypasses a health trip, never a Retry-After.
      if (!requestRuns.has(ck) && !providerInflight.has(ck) && (throttled(name) || (!bypassBreaker && breakerOpen(name)))) {
        providerTimings[name] = null;
        skippedByBreaker.push(name);
        return [];
      }
      // One run per provider per request. A linked provider (gdmirror,
      // cineverse) asks for its VidBolt/Vidrift child through resolveService;
      // when the fan-out's own run of that child already ended with a partial
      // answer (then not cached; now cached 5 min) the in-flight entry is gone, and the child ran
      // again with fresh upstream calls. Prod 2026-11-24 [47d21642] 811941:
      // multimovies ran twice in one request, re-asking every VidBolt server.
      let shared = requestRuns.get(ck);
      const firstRun = !shared;
      if (firstRun) {
        shared = fetchProviderShared(prov, ck,
          { tmdbId, type, season, episode, imdbId, filters:{ }, resolveService: async child => {
            const rows=await runProvider(child);
            if(providerErrorWhy[child])throw new Error(`MultiMovies child ${child} failed`);
            return rows;
          } }, { titleIsResolvable, titleKey });
        requestRuns.set(ck, shared);
      } else {
        console.log(`[api] provider-reuse ${name} tmdbId=${tmdbId}: this request's run shared`);
      }
      const o = await shared;
      providerTimings[name] = o.ms;
      if (o.outcome === 'partial' && o.streams.length) partialFrom.add(name);
      // error, timeout and partial all leave this title's answer UNKNOWN for
      // the provider, so the response must not be cached (see below).
      if (firstRun && o.outcome !== 'hit' && o.outcome !== 'empty') {
        erroredProviders.push(name);
        providerErrorWhy[name] = String(o.error || o.outcome).slice(0, 120);
      }
      return languagesLater.apply(urlExpiry.dropExpiredStreams(o.streams));
    };

    const serverUrlEarly = publicBase(req);
    let castleStreams = [];
    let demuxed = null;
    // The gate only holds while Castle actually covers the user's language.
    // NetMirror now reports its own languages (post.php carries a `lang` array),
    // so skipping it when Castle lacks the wanted language throws away the only
    // provider that has it - measured on Kuberaa, where Castle has no Tamil and
    // NetMirror does. Skip NetMirror only when Castle's demux already offers
    // the preferred language.
    const preferredLanguage = String(process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu');
    const preferredRe = new RegExp(preferredLanguage, 'i');
    // A row known (now) to be another film of the same name is no Telugu
    // evidence: it must not end the Telugu wait or skip NetMirror.
    const notSuspect = (s) => !rowLength.knownSuspect(s, filmIdentity.peek(type, tmdbId), getStore());
    const hasPreferred = (list) => Array.isArray(list)
      && list.some((s) => s && Array.isArray(s.languages) && s.languages.some((l) => preferredRe.test(l)) && notSuspect(s));
    // The castle demux offers Telugu only if Castle's file is not known to be
    // another film (the demux is built from Castle's rows).
    const demuxSuspect = (rows) => Array.isArray(rows) && rows.length > 0 && !rows.some(notSuspect);
    // Providers Castle does not gate start NOW, alongside Castle. They used to
    // start only after Castle (and its demux probe) finished, which put
    // Castle's ~3s in front of every other provider for no reason: the gate
    // only decides whether NetMirror runs.
    const early = new Map(selectedProviders
      .filter((name) => name !== GATE_PROVIDER && !GATED_BY_DEMUX.includes(name))
      .map((name) => [name, runProvider(name)]));
    // Byte-check prewarm. The answer is often ready long before
    // EARLY_ANSWER_FLOOR_MS (a Telugu row at 325-585 ms), and verifyTopStreams
    // after the floor used to add 0.3-1.0 s of master + segment reads. Start
    // the same checks on the best rows as they land, and again only when the
    // top rows change, so the call after the floor joins checks already
    // running or done (segmentVerify cachedVerify). It only warms that cache:
    // the rows, their order and their tags still come from the code below.
    const landed = new Map();
    let prewarmedTop = '';
    let prewarmOpen = typeof prewarmTopStreams === 'function';
    const prewarm = () => {
      if (!prewarmOpen) return;
      try {
        let rows = [...(landed.get(GATE_PROVIDER) || []),
          ...[...landed].filter(([n]) => n !== GATE_PROVIDER).flatMap(([, r]) => r)];
        rows = applyFilters(urlExpiry.dropExpiredStreams(rows), 'aggregate', config.minQualities, config.excludeCodecs);
        rows = sortStreamsCanonically(rows, { tmdbId, type, season, episode });
        const top = rows.filter((x) => verifiableRow(x, serverUrlEarly))
          .slice(0, 3).map((x) => x.url).join('\n');
        if (!top || top === prewarmedTop) return;
        prewarmedTop = top;
        const started = prewarmTopStreams(rows, { skipPrefix: serverUrlEarly });
        console.log(`[api] verify-prewarm tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms rows=${rows.length} checks=${started.length}`);
      } catch (e) {
        console.warn(`[api] verify-prewarm failed for ${tmdbId}: ${e.message}`);
      }
    };
    // Fast start: warm a Telugu row's playlists the moment its provider lands,
    // not when the answer goes out (first open after a restart, 2026-11-24:
    // RRR's insertunit row landed at +2.8 s, the answer left at +5.8 s, and
    // the player then waited 2.3 s on the same playlists).
    const warmLanded = (rows) => {
      try {
        const proxied = rows.filter((x) => x && typeof x.url === 'string' && x.headers && Object.keys(x.headers).length
          && lastKnownGood.isTelugu(x) && routeFor(x.provider, x.url).web !== 'direct')
          .map((x) => processStreamsForProxy([x], serverUrlEarly)[0]);
        warmTeluguPlaylists(proxied, tmdbId);
      } catch (e) { console.warn(`[warm] land failed ${tmdbId}: ${e.message}`); }
    };
    const onLanded = (name, p) => p.then((rows) => {
      if (Array.isArray(rows) && rows.length) { landed.set(name, rows); prewarm(); warmLanded(rows); }
    }, () => {});
    for (const [name, p] of early) onLanded(name, p);
    // ?full=1 is the web's follow-up to a partial answer: it waits for every
    // provider (each still capped by the registry deadline). The providers the
    // first answer left running are joined in flight, not started again.
    const wantFull = req.query.full === '1';
    const earlyAnswerOn = PRIMARY_LIST.length > 0 && !wantFull;
    // The gate is capped at CASTLE_GATE_MAX_MS. A slower Castle joins the
    // fan-out as an ordinary primary task and NetMirror starts at once.
    //
    // The gate exists to decide whether NetMirror runs (it is skipped when
    // Castle's demux already has the preferred language). It also held the
    // answer: Krack 784572 (2026-11-22) had a multimovies Telugu row at
    // 2440 ms, waited for the 3000 ms cap plus 400 ms grace, and went out at
    // 4.25 s with Castle still late. So once a non-gated provider has a
    // preferred-language row, the answer stops waiting on the gate
    // (castle-gate-release). Castle joins the fan-out as a primary task and
    // is in the first answer if it lands before EARLY_ANSWER_FLOOR_MS, else
    // it is late (partial) and the ?full=1 follow-up carries it. NetMirror's
    // start still waits for the gate decision (Castle's result or the cap),
    // so NetMirror is not called more often than before.
    let castleGate = null;
    let gateDecision = null; // the gate's NetMirror decision, after a release
    let gateReleased = false;
    if (selectedProviders.includes(GATE_PROVIDER)) {
      castleGate = (async () => {
        const rows = await runProvider(GATE_PROVIDER);
        onLanded(GATE_PROVIDER, Promise.resolve(rows));
        return { rows, demux: await buildCastleDemuxEntry(rows, serverUrlEarly) };
      })();
      let gateTimer;
      const capped = Promise.race([castleGate,
        new Promise((r) => { gateTimer = setTimeout(() => r(null), CASTLE_GATE_MAX_MS); })]);
      const RELEASE = Symbol('release');
      const release = earlyAnswerOn
        ? new Promise((r) => { for (const [, p] of early) p.then((rows) => { if (hasPreferred(rows)) r(RELEASE); }, () => {}); })
        : new Promise(() => {});
      const gate = await Promise.race([capped, release]);
      if (gate === RELEASE) {
        gateReleased = true;
        console.log(`[api] castle-gate-release tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms reason=preferred-row-elsewhere`
          + ` - answer no longer waits on ${GATE_PROVIDER}; ${GATED_BY_DEMUX.join(', ')} still waits for the gate`);
        gateDecision = capped.then((g) => {
          clearTimeout(gateTimer);
          if (!g) {
            console.log(`[api] castle-gate-cap ${GATE_PROVIDER} not done after ${CASTLE_GATE_MAX_MS}ms for ${tmdbId} - starting ${GATED_BY_DEMUX.join(', ')} anyway`);
            return false;
          }
          const holds = Boolean(g.demux) && new RegExp(preferredLanguage, 'i')
            .test(`${g.demux.name || ''} ${g.demux.language || ''}`) && !demuxSuspect(g.rows);
          console.log(holds
            ? `[api] castle demux available for ${tmdbId} (has ${preferredLanguage}) - skipping ${GATED_BY_DEMUX.join(', ')}`
            : `[api] castle for ${tmdbId} has no ${preferredLanguage} demux - still querying ${GATED_BY_DEMUX.join(', ')}`);
          return holds;
        }, () => false);
      } else {
        clearTimeout(gateTimer);
      }
      if (gateReleased) {
        // castleGate stays set: Castle is a fan-out task below.
      } else if (gate) {
        castleStreams = gate.rows;
        demuxed = gate.demux;
        castleGate = null;
      } else {
        console.log(`[api] castle-gate-cap ${GATE_PROVIDER} not done after ${CASTLE_GATE_MAX_MS}ms for ${tmdbId} - starting ${GATED_BY_DEMUX.join(', ')} anyway`);
      }
      if (demuxed) {
        const covered = new RegExp(preferredLanguage, 'i')
          .test(`${demuxed.name || ''} ${demuxed.language || ''}`);
        if (covered && demuxSuspect(castleStreams)) {
          demuxed.__keepGated = true;
          console.log(`[api] castle demux for ${tmdbId} is another film of the same name - still querying ${GATED_BY_DEMUX.join(', ')}`);
        } else if (!covered) {
          demuxed.__keepGated = true;
          console.log(`[api] castle demux for ${tmdbId} lacks ${preferredLanguage} - still querying ${GATED_BY_DEMUX.join(', ')}`);
        } else {
          console.log(`[api] castle demux available for ${tmdbId} (has ${preferredLanguage}) - skipping ${GATED_BY_DEMUX.join(', ')}`);
        }
      }
    }
    const gateHolds = Boolean(demuxed) && !demuxed.__keepGated;

    const remaining = selectedProviders.filter((name) =>
      name !== GATE_PROVIDER && !(gateHolds && GATED_BY_DEMUX.includes(name)));

    const tasks = remaining.map((name) => ({ name, p: early.get(name)
      || (gateDecision && GATED_BY_DEMUX.includes(name)
        ? gateDecision.then((holds) => (holds ? [] : runProvider(name)))
        : runProvider(name)) }));
    if (castleGate) tasks.push({ name: GATE_PROVIDER, p: castleGate.then((g) => g.rows) });
    for (const x of tasks) if (!early.has(x.name) && x.name !== GATE_PROVIDER) onLanded(x.name, x.p);
    // Answer early once a stream in the preferred language is in hand: the
    // viewer can start, and everything still running fills providerHitCache
    // for the next request. Without a preferred-language stream it keeps
    // waiting (CLAUDE.md rule 1): first for the wait set, then for a Telugu
    // row or for every provider that can still bring one. Opt-in with
    // PRIMARY_PROVIDERS, like the rest of the early answer.
    //
    // Wait set (lib/runtime/teluguWait.js): the providers that delivered
    // Telugu fast lately, plus the ones that gave this title Telugu before,
    // minus breaker-open or throttled ones. PRIMARY_PROVIDERS seeds a cold
    // start. noTelugu: providers the data shows never return Telugu.
    const tw = earlyAnswerOn && TELUGU_WAIT_ON
      ? teluguWait.forRequest({ tmdbId, type, season, episode },
        { skip: (n) => throttled(n) || breakerOpen(n), selected: selectedProviders })
      : null;
    if (tw) {
      console.log(`[api] telugu-wait tmdbId=${tmdbId} source=${tw.source} wait=${tw.order.join(',') || '-'}`
        + ` memory=${[...tw.memory].join(',') || '-'} noTelugu=${[...tw.noTelugu].join(',') || '-'}`);
    }
    let foundPreferred;
    let preferredFrom = null;
    const preferredFound = new Promise((r) => { foundPreferred = r; });
    // A Telugu row from a provider whose measured plays are fast and reliable
    // (providerPrior.good), whenever it lands. Prod 2026-12-19..21: 71 of 169
    // Telugu first answers held the 2.5 s floor although a Telugu row was in
    // hand at p50 +26 ms (a cached gdmirror row, no prior), so a good
    // provider's Telugu row landing later still waited for the floor.
    let foundGood;
    let goodFrom = null;
    const goodFound = new Promise((r) => { foundGood = r; });
    const primary = (name) => wantFull || (tw ? tw.wait.has(name) : isPrimary(name));
    if (earlyAnswerOn) {
      if (gateHolds || hasPreferred(castleStreams)) {
        preferredFrom = GATE_PROVIDER; foundPreferred(true);
        if (providerPrior.good(GATE_PROVIDER)) { goodFrom = GATE_PROVIDER; foundGood(true); }
      }
      for (const x of tasks) {
        x.p.then((r) => {
          if (!hasPreferred(r)) return;
          if (!preferredFrom) preferredFrom = x.name;
          foundPreferred(true);
          if (!goodFrom && providerPrior.good(x.name)) { goodFrom = x.name; foundGood(true); }
        }, () => {});
      }
    }
    const LATE = Symbol('late');
    // ?full=1 has no budget: it is the follow-up that collects late rows.
    // budgetFired: a timer can fire a millisecond before Date.now() agrees.
    let budgetTimer;
    let budgetFired = false;
    const budgetOver = wantFull ? new Promise(() => {}) : new Promise((r) => {
      budgetTimer = setTimeout(() => { budgetFired = true; r(LATE); },
        Math.max(0, REQUEST_BUDGET_MS - (Date.now() - reqT0)));
    });
    const budgetSpent = () => !wantFull && (budgetFired || Date.now() - reqT0 >= REQUEST_BUDGET_MS);
    const answeredEarly = await Promise.race([
      Promise.all(tasks.filter((x) => primary(x.name)).map((x) => x.p)).then(() => false),
      preferredFound,
      budgetOver.then(() => false),
    ]);
    // The wait set settled with no Telugu row. The old code gave the rest
    // SECONDARY_GRACE_MS (1.5 s) here, and 656908 went out with Russian and
    // Hindi while MultiMovies' Telugu row was 0.85 s away. Now: wait for a
    // Telugu row (then FIRST_ANSWER_GRACE_MS) or for every provider that can
    // still bring one, up to the request budget. Only providers the data shows
    // never return Telugu are cut at SECONDARY_GRACE_MS.
    let lateTelugu = false;
    if (earlyAnswerOn && !answeredEarly && !budgetSpent()) {
      const noTelugu = tw ? tw.noTelugu : new Set();
      const capable = tasks.filter((x) => !noTelugu.has(x.name));
      const waitT0 = Date.now();
      lateTelugu = await Promise.race([
        Promise.all(capable.map((x) => Promise.resolve(x.p).then(() => {}, () => {}))).then(() => false),
        preferredFound,
        budgetOver.then(() => false),
      ]);
      console.log(`[api] no-telugu-wait tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms waited=${Date.now() - waitT0}ms`
        + ` result=${lateTelugu ? `telugu from ${preferredFrom}` : (budgetSpent() ? 'budget' : 'all-settled')}`);
    }
    const teluguInHand = answeredEarly || lateTelugu;
    let grace;
    // Early-answer grace counts from request start, with a floor, so the
    // castle gate's time is not taken out of the other providers' time. A
    // Telugu row from a provider that gave this title Telugu before (a
    // repeat play) answers after FIRST_ANSWER_GRACE_MS, without the floor.
    // A Telugu row from a provider whose measured playback is fast and
    // reliable (providerPrior.good) skips the floor too.
    const repeatHit = Boolean(tw && preferredFrom && tw.memory.has(preferredFrom));
    const priorGood = Boolean(teluguInHand && preferredFrom && providerPrior.good(preferredFrom));
    const graceMs = answerGraceMs({ teluguInHand, repeatHit, priorGood, elapsedMs: Date.now() - reqT0,
      graceMs: FIRST_ANSWER_GRACE_MS, floorMs: EARLY_ANSWER_FLOOR_MS, secondaryMs: SECONDARY_GRACE_MS });
    if (teluguInHand) {
      console.log(`[api] answer-grace tmdbId=${tmdbId} at=+${Date.now() - reqT0}ms from=${preferredFrom || '-'}`
        + ` grace=${graceMs}ms floor=${repeatHit ? 'skip-repeat' : priorGood ? 'skip-prior' : 'kept'}`);
    }
    // The floor ends early once a good-prior provider's Telugu row is in hand:
    // FIRST_ANSWER_GRACE_MS after it lands, as when it lands first.
    let goodGrace;
    let floorDone = false;
    const floorHeld = teluguInHand && graceMs > FIRST_ANSWER_GRACE_MS;
    const goodOver = floorHeld
      ? goodFound.then(() => new Promise((r) => {
        if (floorDone) return;
        const at = Date.now() - reqT0;
        goodGrace = setTimeout(() => {
          console.log(`[api] answer-floor-cut tmdbId=${tmdbId} good=${goodFrom} landed=+${at}ms answer=+${Date.now() - reqT0}ms`);
          r(LATE);
        }, FIRST_ANSWER_GRACE_MS);
      }))
      : new Promise(() => {});
    const graceOver = Promise.race([budgetOver, goodOver, new Promise((r) => {
      grace = setTimeout(() => r(LATE), graceMs);
    })]);
    let results = await Promise.all(tasks.map((x) =>
      Promise.race([x.p, (primary(x.name) && !teluguInHand) ? budgetOver : graceOver])));
    clearTimeout(grace);
    clearTimeout(goodGrace);
    floorDone = true;
    prewarmOpen = false;
    const late = tasks.filter((x, i) => results[i] === LATE);
    results = results.map((r) => (r === LATE ? [] : r));
    if (late.length && castleStreams.length === 0 && results.every((r) => r.length === 0)) {
      // Nothing yet: an answer with streams is worth waiting for, up to the
      // request budget.
      const settled = await Promise.all(late.map((x) => Promise.race([x.p, budgetOver])));
      const still = late.filter((x, k) => settled[k] === LATE);
      late.forEach((x, k) => { if (settled[k] !== LATE) results[tasks.indexOf(x)] = settled[k]; });
      late.length = 0;
      late.push(...still);
    }
    clearTimeout(budgetTimer);
    // File tags that landed while the answer waited (lib/media/languagesLater.js)
    // go on now, not only on the next request.
    const tagsAppliedAt = Date.now();
    results = results.map((r) => languagesLater.apply(r));
    castleStreams = languagesLater.apply(castleStreams);
    if (budgetSpent() && late.length) {
      console.log(`[api] request-budget spent after ${Date.now() - reqT0}ms for ${tmdbId}; late: ${late.map((x) => x.name).join(', ')}`);
    }
    // A Castle that missed the gate cap but answered in time still gets its
    // demuxed audio menu.
    const castleTask = tasks.find((x) => x.name === GATE_PROVIDER);
    // MultiMovies hub: once each MM-server provider has settled (late ones
    // included), record its outcome per listed server. Background only.
    {
      const mmTasks = tasks.filter((x) => mmRanking.MM_PROVIDERS.has(x.name));
      if (mmTasks.length) {
        Promise.all(mmTasks.map((x) => Promise.resolve(x.p).then((rows) => rows, () => [])))
          .then((settled) => {
            const by = new Map(mmTasks.map((x, k) => [x.name, { rows: Array.isArray(settled[k]) ? settled[k] : [],
              // Breaker-skipped: never asked, so not an observation.
              skipped: skippedByBreaker.includes(x.name) && !providerErrorWhy[x.name],
              err: erroredProviders.includes(x.name) && !(settled[k] || []).length
                ? (providerErrorWhy[x.name] || 'provider error') : null }]));
            return mmHub.observe({ tmdbId, type, season, episode, imdbId }, by);
          })
          .catch((e) => console.warn(`[mm] observe failed ${tmdbId}: ${e.message}`));
      }
    }
    if (castleTask && castleGate && !late.includes(castleTask)) {
      const g = await castleGate;
      if (!demuxed) demuxed = g.demux;
      // After a gate release Castle's rows keep their usual place, first,
      // as when the gate itself returned them.
      if (gateReleased) {
        castleStreams = g.rows;
        results[tasks.indexOf(castleTask)] = [];
      }
    }
    for (const x of late) {
      providerTimings[x.name] = null;
      console.log(`[api] ${x.name} still running after grace for ${tmdbId}; on settle a complete result is cached 30 min, a partial one 5 min`);
      // What actually happened once it settles: the line above is a promise.
      const run = requestRuns.get(`${x.name}|${titleKey}`);
      if (run) run.then((o) => {
        const cached = o.outcome === 'hit' ? 'cached complete'
          : o.outcome === 'partial' && o.streams.length ? 'cached partial ttl=5min'
          : o.outcome === 'empty' ? 'cached empty' : 'not cached';
        console.log(`[api] late-settled ${x.name} tmdbId=${tmdbId} outcome=${o.outcome} rows=${o.streams.length} ${cached}`);
      }, () => {});
    }
    if (castleStreams.length === 0 && results.every((r) => r.length === 0) && skippedByBreaker.length
        && budgetSpent()) {
      console.log(`[api] request-budget spent after ${Date.now() - reqT0}ms for ${tmdbId}; skipping breaker retry: ${skippedByBreaker.join(', ')}`);
    } else if (castleStreams.length === 0 && results.every((r) => r.length === 0) && skippedByBreaker.length) {
      const retry = skippedByBreaker.splice(0);
      console.log(`[api] no streams for ${tmdbId}; retrying breaker-skipped providers: ${retry.join(', ')}`);
      if (retry.includes(GATE_PROVIDER)) {
        castleStreams = await runProvider(GATE_PROVIDER, { bypassBreaker: true });
        if (!demuxed) demuxed = await buildCastleDemuxEntry(castleStreams, serverUrlEarly);
      }
      const others = retry.filter((name) => name !== GATE_PROVIDER);
      results.push(...await Promise.all(others.map((name) => runProvider(name, { bypassBreaker: true }))));
    }
    // A provider still skipped by its breaker was never asked about this
    // title. Its answer is unknown, so this response must not be memoized as
    // complete for STREAMS_MEMO_MS or kept by the browser.
    // Except with a Telugu row in hand and a provider the data shows never
    // returns Telugu: named in providersSkipped, and the answer is kept for
    // SKIPPED_MEMO_MS. Prod 2026-12-21..23: Nexus (0 Telugu in 73 calls) made
    // 201 of 265 answers no-store, the memo had 0 hits, and clients sent 131
    // ?full=1 follow-ups.
    const quietSkips = [];
    const teluguRow = [...castleStreams, ...(demuxed && !demuxSuspect(castleStreams) ? [normaliseStream(demuxed)] : []), ...results.flat()]
      .some((x) => hasPreferredLanguage(x) && notSuspect(x));
    const neverTelugu = skippedByBreaker.length && teluguRow && TELUGU_WAIT_ON
      ? (tw || teluguWait.forRequest({ tmdbId, type, season, episode })).noTelugu : new Set();
    for (const name of skippedByBreaker) {
      const quiet = neverTelugu.has(name);
      console.log(`[api] provider-unknown ${name} tmdbId=${tmdbId} reason=breaker-open${quiet ? ' quiet=never-telugu' : ''}`);
      (quiet ? quietSkips : erroredProviders).push(name);
    }
    let streams = vidrockLanguagesFromCastle([...castleStreams, ...results.flat()], tmdbId);
    // A provider can hand back a URL already past its stated expiry; it would
    // only 403 on play.
    const liveCount = urlExpiry.dropExpiredStreams(streams).length;
    if (liveCount !== streams.length) {
      console.log(`[api] url-expired dropped=${streams.length - liveCount} tmdbId=${tmdbId}`);
      streams = urlExpiry.dropExpiredStreams(streams);
    }
    streams = applyFilters(streams, 'aggregate', config.minQualities, config.excludeCodecs);
    metrics.streamsReturned += streams.length;
    const serverUrl = serverUrlEarly;
    // Castle ships its language tracks muxed into one file; splitting them out
    // gives a real audio menu without depending on another provider. Built
    // above, before the fan-out, so its result could gate the other providers.
    if (demuxed) {
      delete demuxed.__keepGated;
      // buildCastleDemuxEntry hand-builds a raw stream (name/quality/url only);
      // normalise it too so it carries `languages`/`title`/`container`/etc
      // like every provider-sourced stream, and sorts correctly below.
      streams = [normaliseStream(demuxed), ...streams];
    }
    // Hybrid pairings: one provider's picture bound to another's audio
    // renditions (utils/hybridStream.js).
    //
    // OFF BY DEFAULT since 2026-09-22. The viewer picks video and audio
    // independently in the player instead of being handed a pre-fused
    // "showsst+CastleTV" row, so a combination chosen here would compete with
    // the one they chose there. The machinery stays - /hybrid/:id/master.m3u8
    // is exactly how a viewer-chosen pair is played - only the automatic
    // injection into the source list is gone.
    //
    // Set enableHybridStreams:true in user-config.json to restore the old
    // auto-paired behaviour.
    if (config.enableHybridStreams === true && streams.length > 1) {
      try {
        const plans = await hybridStream.planPairings(streams);
        if (plans.length) {
          const entries = hybridStream.describePlansAsStreams(plans, serverUrlFor(req));
          for (const entry of entries) {
            putHybridJob(entry.__hybrid.id, { plan: entry.__hybrid.plan, playlist: null });
            delete entry.__hybrid;
          }
          // Ranked above the originals: a merged entry is strictly better than
          // the video-only stream it was built from - same picture, plus
          // languages - so it should be what the player picks by default.
          streams = [...normaliseStreams(entries), ...streams];
          console.log(`[hybrid] offering ${entries.length} pairing(s) for ${tmdbId}`);
        }
      } catch (e) {
        // A hybrid is an enhancement. If it throws, the ordinary streams must
        // still be served rather than the whole request failing.
        console.error('[hybrid] planning failed:', e.message);
      }
    }

    const learn = { tmdbId, type, season, episode };
    // Last-known-good (owner go 2026-11-24): no live Telugu row, but one was
    // seen earlier and its URL is still inside its expiry -> one master +
    // first-segment check, then served tagged `lastKnownGood` with the tags
    // it had when live. A failed check evicts it.
    try {
      const kept = await lastKnownGood.serveIfMissing(learn, streams);
      if (kept.length) streams = [...streams, ...kept];
    } catch (e) {
      console.warn(`[lkg] serve failed ${tmdbId}: ${e.message}`);
    }
    streams = streams.filter(servedByRecord);
    // Byte checks the providers ran themselves (multimovies segment check)
    // count toward their host; then rows on a host proven dead lately, with
    // no check of their own, sink in their language group (lib/media/deadHosts).
    deadHosts.noteRows(streams, { skipPrefix: serverUrl });
    streams = deadHosts.annotate(streams, { skipPrefix: serverUrl, log: (m) => console.log(`[api] ${m} tmdbId=${tmdbId}`) });
    streams = sortStreamsCanonically(streams, learn);
    // Read the first bytes of the top candidates before serving them. Runs
    // before routeStreamsForBrowser, which strips the upstream headers the
    // origin needs. Failures are demoted by the re-sort, never removed.
    const verifyT0 = Date.now();
    const verified = await verifyTopStreams(streams, { skipPrefix: serverUrl });
    deadHosts.noteRows(verified, { skipPrefix: serverUrl });
    streams = sortStreamsCanonically(verified, learn);
    console.log(`[api] verify-top tmdbId=${tmdbId} at=+${verifyT0 - reqT0}ms took=${Date.now() - verifyT0}ms`);
    // Keep this answer's Telugu rows (any provider) before the routing below
    // strips the upstream headers they need.
    // Not rows of a provider whose content changed while this request ran.
    const revNow = new Map();
    const unchangedRows = streams.filter((x) => {
      const n = String((x && x.provider) || '').toLowerCase();
      if (!aggregateRevisions.has(n)) return true;
      if (!revNow.has(n)) revNow.set(n, providerRevision(n));
      return aggregateRevisions.get(n) === revNow.get(n);
    });
    try { lastKnownGood.remember(learn, unchangedRows, { skipPrefix: serverUrl }); } catch (e) {
      console.warn(`[lkg] remember failed ${tmdbId}: ${e.message}`);
    }
    streams = routeStreamsForBrowser(streams, serverUrl);
    // Every call here fans out to a dozen providers, and NetMirror rate limits
    // per IP ("Too Many Requests in Short Period of Time"). A plain page reload
    // re-ran the whole fan-out and burned another NetMirror probe even when the
    // viewer was about to play a CastleTV stream. Letting the browser reuse the
    // response for a few minutes removes that entirely, for every client, with
    // no cache bookkeeping of our own.
    //
    // `private` because the payload carries signed, per-session upstream URLs
    // that must never land in a shared cache. The TTL stays well under the
    // signature lifetime so a cached entry cannot outlive its own URLs.
    // ?capabilities=1 resolves every stream's real ladder and audio renditions
    // in the same round trip, so a UI can render both menus without a second
    // call per card. Off by default: it costs one manifest fetch per stream
    // (cached 5 min in lib/media/probe.js), which is wasted work for a caller
    // that only lists titles.
    if (wantCaps) {
      const caps = await resolveMany(streams);
      streams = streams.map((st, i) => {
        const c = caps[i];
        const st2 = { ...st, capabilities: c };
        // A measured ladder overrides the provider's claim on the top-level
        // `quality` field too, not just inside `capabilities`. A UI reads
        // `quality` for its label and its menu; leaving the claim there meant
        // the card said 1080p while the highest rendition the player could
        // actually select was 720p. `claimedQuality` keeps the original so the
        // disagreement stays visible rather than being quietly erased.
        if (c && c.qualitySource === 'manifest' && c.quality && c.quality !== st.quality) {
          st2.claimedQuality = st.quality;
          st2.quality = c.quality;
        }
        return st2;
      });
      // Re-sort: the ranking above ran on claimed values, and a correction may
      // have changed the order.
      streams = sortStreamsCanonically(streams, learn);
    }

    // A provider can finish before another one, then move while we await the
    // slower source or enrich metadata. Never stamp those rows as current.
    const changedProviders = selectedProviders.filter((name) => aggregateRevisions.get(name) !== providerRevision(name));
    if (changedProviders.length) {
      // Exact ids only, and never a blank answer (review 2026-12-19 finding 7):
      // Telugu rows of unchanged providers stay, hybrid or not.
      streams = require('./lib/runtime/changedProviderRows').dropChangedProviderRows(streams, changedProviders);
      for (const name of changedProviders) {
        if (!erroredProviders.includes(name)) erroredProviders.push(name);
        providerErrorWhy[name] = 'configuration changed during aggregate lookup';
      }
    }
    const payload = { success:true, tmdbId, imdbId, count: streams.length, providerTimings, streams,
      ...sameNameField(type, tmdbId, { log: true }) };
    // Tells a client cache not to keep this answer: a provider was still
    // running when it went out, and the next request will include it.
    if (late.length || changedProviders.length) payload.partial = true;
    // A provider that threw is down right now, not missing the title. The
    // browser must not keep this answer either (HTTP cache or the web app's
    // sessionStorage), or a short upstream blip hides that server for minutes.
    if (erroredProviders.length) payload.providerErrors = [...erroredProviders];
    if (quietSkips.length) payload.providersSkipped = quietSkips;
    // An error from a provider the APK resolves ON DEVICE (mapple, vaplayer:
    // providerRoutes surfaceOnDevice) hides nothing from a non-web caller: the
    // APK runs that provider itself. mapple errors on almost every VM call (the
    // VM is Cloudflare-blocked), so counting it kept every APK answer out of
    // the memo and every repeat play paid the floor again. It is still named
    // in providerErrors. The web never runs these providers (surfaceAllows).
    // Since 2026-11-22 the aggregate runs them for no caller (selectedProviders),
    // so this filter only guards a future caller that runs one anyway.
    const cacheBlockingErrors = erroredProviders.filter((name) =>
      surface === 'web' || !surfaceOnDevice(name));
    // A partial answer is missing a provider that is still running; any HTTP
    // cache that kept it (max-age=300) would hide that provider for 5 min.
    if (cacheBlockingErrors.length || late.length) {
      res.set('Cache-Control', 'no-store');
    } else {
      res.set('Cache-Control', `private, max-age=${STREAMS_CACHE_SECONDS}`);
    }
    // A response missing a late provider is not memoized, so the next request
    // rebuilds it and picks that provider up from providerHitCache.
    // A probe that landed after the tags were applied above: this answer
    // lacks them, so it is not memoised (the next request rebuilds).
    const langLanded = languagesLater.landedSince(String(tmdbId), tagsAppliedAt);
    // An unknown provider blocks the memo unless a rebuild before a known
    // time would give this same answer (memoUntilFor). Then the memo keeps it
    // until the earliest such time, at most SKIPPED_MEMO_MS, and the answer
    // stays marked (providerErrors, no-store).
    const memoNow = Date.now();
    const stable = cacheBlockingErrors.map((name) => [name, changedProviders.includes(name) ? null
      : memoUntilFor(name, titleKey, memoNow, partialFrom.has(name))]);
    const shortMemo = stable.length && stable.every(([, u]) => u) ? Math.min(SKIPPED_MEMO_MS, ...stable.map(([, u]) => u.until - memoNow)) : 0;
    const memoTtl = !cacheBlockingErrors.length ? (quietSkips.length ? SKIPPED_MEMO_MS : STREAMS_MEMO_MS) : shortMemo;
    const memoWhy = late.length ? `late=${late.map((x) => x.name).join(',')}` : langLanded ? 'lang-landed'
      : memoTtl > 0 ? null : `unknown=${stable.filter(([, u]) => !u).map(([n]) => n).join(',')}`;
    if (!memoWhy) memoSet(mk, payload, memoTtl, stable.map(([n, u]) => [n, u.why === 'partial' ? u.until : 0]));
    console.log(`[api] memo-${memoWhy ? 'skip' : 'store'} tmdbId=${tmdbId} key=${mk} at=+${memoNow - reqT0}ms`
      + (memoWhy ? ` why=${memoWhy}` : ` ttl=${Math.round(urlExpiry.cappedTtlMs(memoTtl, streams) / 1000)}s`)
      + (!memoWhy && stable.length ? ` short=${stable.map(([n, u]) => `${n}:${u.why}`).join(',')}` : ''));
    if (erroredProviders.length > cacheBlockingErrors.length) {
      console.log(`[api] memo-ondevice-error tmdbId=${tmdbId} ignored=${erroredProviders.filter((n) => !cacheBlockingErrors.includes(n)).join(',')}`
        + ` cached=${!late.length && !cacheBlockingErrors.length}`);
    }
    warmTeluguPlaylists(streams, tmdbId);
    res.json(payload);
  } catch (e) {
    metrics.lastError = e.message;
    res.status(500).json({ success:false, error:'INTERNAL_ERROR', message:e.message });
  }
});

// Provider-specific streams
app.get('/api/streams/:provider/:type/:tmdbId', async (req,res) => {
  const { provider, type, tmdbId } = req.params;
  if (!['movie','series'].includes(type)) return res.status(400).json({ success:false, error:'INVALID_TYPE' });
  const { season, episode, badSeason } = parseSeasonEpisode(req.query);
  if (badSeason) return res.status(400).json({ success:false, error: badSeason });
  const prov = getProvider(provider);
  if (!prov) return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOUND' });
  if (!surfaceAllows(prov.name, surfaceOf(req.query))) {
    return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOR_WEB' });
  }
  if (!prov.enabled) return res.status(503).json({ success:false, error:'PROVIDER_DISABLED' });
  if (!/^\d+$/.test(String(req.params.tmdbId))) {
    return res.status(400).json({ success:false, error:'INVALID_TMDB_ID' });
  }
  try {
    metrics.streamRequests++;
    const tmdbType = type === 'movie' ? 'movie' : 'tv';
    const imdbId = await resolveImdbId(tmdbType, tmdbId); if (imdbId) metrics.tmdbToImdbLookups++;
    const t0 = Date.now();
    // Shares the aggregate route's per-provider cache and in-flight call. The
    // web asks /api/streams/netmirror/... after every playback start; that
    // used to be a fresh NetMirror fetch each time even when the aggregate had
    // just fetched it (prod 2026-11-18..20: 43 NetMirror fetches, 21 from the
    // aggregate), and NetMirror throttles per IP.
    const titleKey = `${type}:${tmdbId}:${season ?? ''}:${episode ?? ''}`;
    const ck = `${prov.name}|${titleKey}`;
    const refresh = req.query.refresh === '1';
    let raw = refresh ? undefined : providerHitGet(ck);
    // A provider failure keeps this route's old contract (200, count 0) and
    // says why in providerError, instead of a 500.
    let providerError = raw && raw.partialError ? `cached partial: ${raw.partialError}` : null;
    if (!raw && !refresh && providerEmptyCache.has(ck)) raw = [];
    if (!raw) {
      const o = await fetchProviderShared(prov, ck, { tmdbId, type, season, episode, imdbId, filters:{} },
        { titleIsResolvable: Boolean(imdbId), titleKey });
      if (o.outcome !== 'hit' && o.outcome !== 'empty') providerError = o.error || o.outcome;
      raw = o.streams;
    }
    let streams = urlExpiry.dropExpiredStreams(raw);
    if (streams.length !== raw.length) {
      console.log(`[api] url-expired dropped=${raw.length - streams.length} provider=${prov.name} tmdbId=${tmdbId}`);
    }
    // File tags and late rows that landed after the provider answered
    // (lib/media/languagesLater.js), as the aggregate route's runProvider does.
    streams = languagesLater.apply(streams);
    const providerTimings = { [prov.name]: Date.now()-t0 };
    streams = applyFilters(streams, prov.name, config.minQualities, config.excludeCodecs);
    metrics.streamsReturned += streams.length;
    streams = sortStreamsCanonically(streams, { tmdbId, type, season, episode });
    streams = routeStreamsForBrowser(streams, publicBase(req));
    res.json({ success:true, provider: prov.name, tmdbId, imdbId, count: streams.length, providerTimings,
      ...(providerError ? { providerError } : {}), streams });
  } catch (e) {
    metrics.lastError = e.message;
    res.status(500).json({ success:false, error:'INTERNAL_ERROR', message:e.message });
  }
});

// Vercel imports this module as a serverless handler, while local/Docker runs
// execute it directly and need a normal listening server.
if (require.main === module) {
  const startup = checkStartupConfig(config, process.env, listProviders().map((p) => p.name));
  for (const w of startup.warnings) console.warn(`[startup][warning] ${w}`);
  if (startup.errors.length) {
    for (const e of startup.errors) console.error(`[startup][error] ${e}`);
    allowControlledExit = true;
    realProcessExit(1);
  }
  const PORT = config.port;
  const HOST = process.env.BIND_HOST || '0.0.0.0';
  // Our own media routes on http://127.0.0.1:<PORT> stay fetchable through
  // the proxy routes; every other loopback url is refused (lib/net/addressGuard).
  require('./lib/net/addressGuard').setOwnPort(PORT);
  const server = app.listen(PORT, HOST, () => {
    console.log(`TMDB Embed REST API listening on http://${HOST}:${PORT}`);
    if (HOST !== 'localhost') {
      console.log(`Local access (if running on your machine): http://localhost:${PORT}`);
    }
    console.log('Endpoints:');
    console.log('  GET  /api/health');
    console.log('  GET  /api/metrics');
    console.log('  GET  /api/providers');
    console.log('  GET  /api/streams/:type/:id');
    console.log('  POST /api/streams/:type/:id');
  });

  server.on('error', (err)=>{ console.error('[diagnostic] server error', err); });
  // Provider canary: one provider per 10 min, 6 h healthy / 30 min failing.
  // Drives auto-heal only (no alerts). Only in the real server process.
  canaryMod.startCanary({ registry: require('./providers/registry'), store: getStore(), recordOutcome: recordProviderOutcome });
  // MultiMovies hub per-server canary: 6 h, RRR / Pushpa 2 / one series.
  require('./lib/mmhub/canary').startMmCanary({ getProvider, store: getStore() });
  require('./lib/selfheal/titlePage').useCatalogReader(require('./lib/mmhub/page').read);
  // Provider admin changes: SQLite now, Supabase when configured and its tables exist.
  require('./lib/providers/store').providerStore().start();
  installGracefulShutdown(server, { exit: (code) => { allowControlledExit = true; realProcessExit(code); } });
}

module.exports = app;
