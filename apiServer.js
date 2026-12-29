require('dotenv').config();
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const { compressFilter } = require('./proxy/playlistCompression');
const { config, saveConfigPatch, OVERRIDE_PATH } = require('./utils/config');
const { requireAuth, getSession } = require('./utils/auth');
const { registerAuthRoutes } = require('./routes/auth');
const path = require('path');
const { paths: appPaths } = require('./lib/runtime/paths');
const { metrics, recordProviderOutcome, requestCounter } = require('./lib/runtime/metrics');
const { getStore, mediaIdentityOf } = require('./utils/store');
const filmIdentity = require('./lib/media/filmIdentity');
const runtime = require('./lib/runtime/environment');
const { listProviders, getProvider } = require('./providers/registry');
const deadHosts = require('./lib/media/deadHosts');
const { createProxyRoutes } = require('./proxy/proxyServer');
const canaryMod = require('./lib/selfheal/canary');
// MultiMovies hub (lib/mmhub): last-known-good Telugu rows.
const lastKnownGood = require('./lib/mmhub/lastKnownGood');
const { searchTitles } = require('./utils/tmdb');

const app = express();
app.set('trust proxy', 1);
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

// Home top10 ranking signal: asks and languages that played well, per title.
require('./routes/rowsSignal').registerRowsSignalRoute(app);
// Seek-bar thumbnails for the browser (docs/api/thumbnails.md): serves only
// URLs a row we answered with named. Never on the /api/streams path.
// The engine owns the instance: its routeStreamsForBrowser remembers the urls.
const engine = require('./lib/pipeline/engineCore');
const seekThumbs = engine.seekThumbs;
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
  // A shorter copy refused only because the same-name lookup was unsettled is
  // no proof against the file: not stored, nothing evicted (filmIdentity.unsettledRefusal).
  if (filmIdentity.unsettledRefusal(r)) {
    console.log(`[learn] playback-report unsettled ${r.type}/${r.tmdbId} provider=${r.provider} reason="${String(r.reason).slice(0, 60)}" - same-name state ${filmIdentity.state(r.type, r.tmdbId)}, not stored`);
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

// Single provider info
app.get('/api/providers/:name', (req,res) => {
  const p = getProvider(req.params.name);
  if (!p) return res.status(404).json({ success:false, error:'PROVIDER_NOT_FOUND' });
  res.json({ success:true, provider:{ name: p.name, enabled: p.enabled } });
});

// The streams engine (provider runs, caches, memo, ranking, the /api/streams
// routes) lives in lib/pipeline/engineCore.js, shared with the web's own host.
const { evictReportedRow } = engine;
engine.startPrune();
// A record change that matters (content, off/on) moves providerRevision(),
// which every cache of rows carries as its version; nothing to drop here.
// Admin changes from SQLite at once; Supabase joins in start() (real server only).
require('./lib/providers/store').providerStore().load();


// CastleTV demux (one muxed TS -> an HLS master with per-language audio)
// lives in lib/media/republish.js. Routes are registered rather than bound
// at import time so the module can be loaded without starting a server.
const { registerCastleDemuxRoutes } = require('./lib/media/republish');
registerCastleDemuxRoutes(app);

// Hybrid streams: video from one provider, audio renditions from another.
// Same registration pattern - the app stays the composition root.
const { registerHybridRoutes, registerRebaseRoute, registerPairRoute } = require('./lib/media/hybridRoutes');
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
// The general inline playlist route (media.route.inlinePlaylist, lib/media/routes/inlineRoute.js). The old
// route above stays for installed apps and saved links. A text gone after 30 minutes is asked again from the
// record (providers/types/jsonSourceInline.js): enabled records with inline rows and names they ask only.
app.use('/media/inline', createRateLimit({ max: 60 }));
require('./lib/media/routes/inlineRoute').registerRoutes(app, { refetch: (where) => require('./providers/types/jsonSourceInline').refetch(where) });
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


// The streams routes (lib/pipeline/streamsRoutes.js) come built from the
// engine, so the web's own backend (lib/web/ownHost.js) runs the same aggregate.
const { streamsRoutes } = engine;
app.locals.streamsRoutes = streamsRoutes;

app.get('/api/streams/:type/:tmdbId', (req, res) => streamsRoutes.aggregate(req, res));

// Provider-specific streams
app.get('/api/streams/:provider/:type/:tmdbId', (req, res) => streamsRoutes.provider(req, res));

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
