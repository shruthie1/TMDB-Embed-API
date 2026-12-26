'use strict';

// Admin API: per-provider live status, analytics and metrics (docs/api/admin.md).
//
// Every route is under /api/admin, behind requireAuth (401 JSON without a
// valid `session` cookie) and answered with Cache-Control: no-store. The
// operator detail that used to sit on the public /api/health and /api/status
// (breakers, heal ledger, upstream error text, MultiMovies servers, process
// errors) is served here as /api/admin/health and /api/admin/status.

const os = require('os');
const express = require('express');
const { requireAuth, getSession } = require('../utils/auth');
const { metrics } = require('../lib/runtime/metrics');
const { history: historyOf, RANGES } = require('../lib/metrics/history');
const B = require('../lib/metrics/buckets');

const DAY_MS = 86400000;
const ANALYTICS_RANGES = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS };
const mb = (n) => Math.round(n / 1048576);

function memory() {
    const m = process.memoryUsage();
    return { rssMB: mb(m.rss), heapUsedMB: mb(m.heapUsed), externalMB: mb(m.external), arrayBuffersMB: mb(m.arrayBuffers) };
}

/**
 * Verdict for an on-device provider from device stats: resolves
 * (device_provider_stats, lifetime) and plays (source_stats). Same words and
 * cut-offs as lib/runtime/providerVerdict: every play failing is 'failing',
 * no resolve hit is 'failing' (errors) or 'dead', under half ok is 'degraded'.
 */
function deviceVerdict({ resolve: r, plays }) {
    const calls = r.ok + r.empty + r.error + r.timeout;
    if (!calls && !plays.ok && !plays.fail) return 'unknown';
    if (plays.fail > 0 && !plays.ok) return 'failing';
    if (calls && !r.ok) return r.error + r.timeout > 0 ? 'failing' : 'dead';
    if ((calls && r.ok / calls < 0.5) || plays.fail > plays.ok) return 'degraded';
    return 'healthy';
}

function createAdmin({ processErrors = () => null, store: storeArg = null, registry: registryArg = null,
    history: historyArg = null, now = Date.now } = {}) {
    const storeOf = () => storeArg || require('../utils/store').getStore();
    const registry = () => registryArg || require('../providers/registry');
    const hist = () => historyArg || historyOf();
    const safe = (fn, fallback = null) => { try { const v = fn(); return v === undefined ? fallback : v; } catch { return fallback; } };

    function providerNames() {
        return safe(() => registry().listProviders(), []).map((p) => ({ name: p.name, enabled: p.enabled !== false }));
    }

    function breakerOf(name, at) {
        const h = metrics.providerHealth[name];
        const row = h ? null : safe(() => storeOf().providerHealth(name));
        const trippedUntil = h ? h.trippedUntil : row && row.tripped_until;
        const throttledUntil = h ? h.throttledUntil : null;
        return {
            open: Boolean((trippedUntil && at < trippedUntil) || (throttledUntil && at < throttledUntil)),
            misses: (h ? h.consecutiveMisses : row && row.consecutive_misses) || 0,
            trips: (h ? h.trips : row && row.trips) || 0,
            throttles: (h && h.throttles) || 0,
        };
    }

    function canaryOf(name) {
        const r = safe(() => storeOf().canaryGet(name)) || {};
        return {
            state: r.state ?? null, lastRun: r.last_run_at ?? null, lastOk: r.last_ok_at ?? null,
            lastError: r.last_error ?? null,
            teluguOk: r.telugu_ok === null || r.telugu_ok === undefined ? null : r.telugu_ok === 1,
            runs: r.runs || 0, fails: r.fails || 0,
        };
    }

    function healOf(name) {
        const r = safe(() => storeOf().healLedgerGet(name)) || {};
        return {
            state: r.state ?? null, attempts: r.attempts || 0, failed: r.failed || 0,
            nextAllowedAt: r.next_allowed_at ?? null, quarantinedAt: r.quarantined_at ?? null,
        };
    }

    function deviceOf(name, rows) {
        const r = (rows ? rows.find((x) => x.provider === name) : safe(() => storeOf().deviceProviderGet(name))) || {};
        return { ok: r.ok || 0, empty: r.empty || 0, error: r.error || 0, timeout: r.timeout || 0, lastAt: r.last_at ?? null };
    }

    function providerObject(p, at, windows, deviceRows) {
        const heal = healOf(p.name);
        return {
            name: p.name,
            enabled: p.enabled,
            quarantined: heal.state === 'quarantined',
            breaker: breakerOf(p.name, at),
            canary: canaryOf(p.name),
            heal,
            device: deviceOf(p.name, deviceRows),
            window24h: windows[p.name] || hist().emptyWindow(),
        };
    }

    function totals() {
        return {
            requests: metrics.requestsTotal,
            streamRequests: metrics.streamRequests,
            providerCalls: Object.values(metrics.providerCalls || {}).reduce((s, n) => s + (Number(n) || 0), 0),
        };
    }

    function storeInfo() {
        return safe(() => {
            const s = storeOf();
            const mode = s.inMemoryOnly ? 'memory' : (s.backend === 'sqlite' ? 'sqlite' : 'json-fallback');
            return { mode, schemaVersion: s.userVersion() };
        }, { mode: 'error', schemaVersion: null });
    }

    function overview() {
        const at = now();
        const windows = hist().providerWindows(at - DAY_MS, at);
        const deviceRows = safe(() => storeOf().deviceProviderAll(), []);
        return {
            now: at,
            uptimeSec: Math.round(process.uptime()),
            memory: memory(),
            store: storeInfo(),
            history: hist().status(),
            totals: totals(),
            providers: providerNames().map((p) => providerObject(p, at, windows, deviceRows)),
        };
    }

    function compactOverview() {
        const o = overview();
        return {
            now: o.now, uptimeSec: o.uptimeSec, memory: o.memory, totals: o.totals,
            providers: o.providers.map((p) => ({
                name: p.name, enabled: p.enabled, quarantined: p.quarantined, breakerOpen: p.breaker.open,
                canaryState: p.canary.state, healState: p.heal.state,
                window24h: { calls: p.window24h.calls, ok: p.window24h.ok, error: p.window24h.error,
                    timeout: p.window24h.timeout, teluguRows: p.window24h.teluguRows, p95Ms: p.window24h.p95Ms },
            })),
        };
    }

    function provider(name) {
        const key = String(name || '').toLowerCase();
        const p = providerNames().find((x) => x.name === key);
        if (!p) return null;
        const at = now();
        const windows = hist().providerWindows(at - DAY_MS, at);
        return {
            ...providerObject(p, at, windows, null),
            recentErrors: hist().recentErrors(key),
            timeseries: hist().timeseries({ provider: key, range: '24h', at }),
            // Centralised routes: web/apk route, proxyReason, checkedAt, stale after 14 days.
            route: safe(() => require('../lib/routing/providerRoutes').routeInfo(key, at)),
            // Selfheal A/B/F: the latest drop account from the server and the
            // APK (found, kept, usable, state, drops by reason) and the learned
            // variant order. dropped-all is our filter, not a dead provider.
            selfheal: {
                drops: safe(() => storeOf().selfhealDropsFor(key), []),
                variants: safe(() => storeOf().selfhealVariantList(key), []),
            },
            // What a human must do, and the repair history with the live heals.
            problem: problemOf(p),
            repairs: { current: currentHeals(key), history: healHistory(key, 100), app: appRepairsOf(key) },
        };
    }

    // ---- Problems and repairs (2026-12-23). No alerts: this page is the only
    // place a provider's trouble shows (owner rule). lib/selfheal/needs.js
    // says what a human must do; lib/selfheal/history.js is the repair history.
    const SEVERITY_RANK = { act: 0, watch: 1, wait: 2, ok: 3, off: 4 };
    const historyRow = (r) => ({ id: r.id, status: r.status, field: r.field, old: r.old_value, new: r.new_value,
        how: r.how, proof: r.proof, revision: r.revision, at: r.at });
    const healHistory = (provider, limit) => safe(() => require('../lib/selfheal/history').history().list({ provider, limit }), []).map(historyRow);

    function problemOf(p) {
        const l = safe(() => storeOf().healLedgerGet(p.name)) || {};
        const c = safe(() => storeOf().canaryGet(p.name)) || {};
        const b = breakerOf(p.name, now());
        const need = safe(() => require('../lib/selfheal/needs').humanAction({ name: p.name, enabled: p.enabled, ledger: l, canary: c, breaker: b }))
            || { severity: 'ok', state: l.state || c.state || 'unknown', action: null };
        const last = healHistory(p.name, 1)[0] || null;
        const failing = need.severity !== 'ok' && need.severity !== 'off';
        return {
            name: p.name, enabled: p.enabled, state: need.state, severity: need.severity, action: need.action,
            // The ledger's streak start; else, for a canary-only failure, its last pass.
            failingSince: failing ? (l.fail_since ?? (c.state && c.state !== 'ok' ? c.last_ok_at ?? null : null)) : null,
            consecutiveFails: l.failed || 0, requestMisses: b.misses || 0,
            canaryRuns: c.runs || 0, canaryFails: c.fails || 0, canaryState: c.state ?? null,
            lastError: (l.last_error || c.last_error) ? String(l.last_error || c.last_error).slice(0, 300) : null,
            lastRunAt: c.last_run_at ?? null, nextAttemptAt: l.next_allowed_at ?? null, quarantinedAt: l.quarantined_at ?? null,
            lastHeal: last,
        };
    }

    // App failures and app path repairs (lib/selfheal/deviceRepair.js).
    const repairsOf = (provider = null) => safe(() => require('../lib/selfheal/deviceRepair').deviceRepair().list({ provider }), null);
    function appsBlock() {
        const r = repairsOf();
        if (!r) return { mode: null, rows: [] };
        return { mode: r.mode, rows: require('../lib/selfheal/needs').appRows(r) };
    }
    function repairs() {
        const r = repairsOf();
        if (!r) throw new Error('app repairs unavailable');
        const { all: _all, ...rest } = r;
        return { now: now(), ...rest };
    }

    function heals() {
        const providers = providerNames().map(problemOf)
            .sort((x, y) => (SEVERITY_RANK[x.severity] ?? 9) - (SEVERITY_RANK[y.severity] ?? 9) || x.name.localeCompare(y.name));
        return { now: now(), providers, history: healHistory(null, 50), apps: appsBlock() };
    }

    // The app repairs block of one provider page, or null when it takes none.
    function appRepairsOf(key) {
        const dr = safe(() => require('../lib/selfheal/deviceRepair'));
        const fields = dr ? dr.fieldsOf(key) : [];
        if (!fields.length) return null;
        const r = repairsOf(key);
        if (!r) return null;
        const { all: _all, ...rest } = r;
        return { ...rest, deviceFields: fields };
    }

    // The heals live now for one provider, values redacted like the history.
    function currentHeals(name) {
        const { redact } = require('../lib/selfheal/history');
        const up = require('../utils/upstreamBase');
        const e = safe(() => up.document()[name]) || {};
        const out = [];
        if (e.base && e.base.base) {
            out.push({ field: 'base', value: e.base.base, how: e.base.how || null, at: e.base.updatedAt ?? null,
                previous: e.base.previous || null, legacy: Boolean(e.base.legacy), live: !e.base.legacy });
        }
        for (const [field, h] of Object.entries(e.fields || {})) {
            if (!h) continue;
            out.push({ field, value: redact(field, h.value), how: h.how || null, at: h.verifiedAt ?? null, expiresAt: h.expiresAt ?? null,
                previous: h.previous ? redact(field, h.previous.value) : null, live: Boolean(safe(() => up.getField(name, field))) });
        }
        return out;
    }

    function healDetail(name) {
        const key = String(name || '').toLowerCase();
        if (!/^[a-z0-9_-]{1,40}$/.test(key)) return null;
        const current = currentHeals(key);
        const history = healHistory(key, 100);
        const known = providerNames().some((p) => p.name === key);
        if (!known && !current.length && !history.length) return null;
        return { name: key, current, history };
    }

    function analytics(range) {
        const span = ANALYTICS_RANGES[range];
        const at = now();
        const since = at - span;
        const h = hist();
        const req = h.requestTotals(since, at);
        const windows = h.providerWindows(since, at);
        const rowsTotal = Object.values(windows).reduce((s, w) => s + w.streams, 0);
        const providerShare = Object.entries(windows)
            .map(([provider, w]) => ({ provider, rows: w.streams, share: rowsTotal ? w.streams / rowsTotal : 0 }))
            .sort((a, b) => b.rows - a.rows);
        const plays = safe(() => storeOf().playbackSince(since), []);
        const startups = plays.map((r) => Number(r.startup_ms)).filter((v) => Number.isFinite(v) && v > 0);
        const deviceRows = safe(() => storeOf().deviceProviderAll(), []);
        const names = new Set([...deviceRows.map((r) => r.provider), ...Object.keys(windows)]);
        const deviceVsServer = [...names].sort().map((provider) => {
            const d = deviceRows.find((r) => r.provider === provider) || {};
            const dTotal = (d.ok || 0) + (d.empty || 0) + (d.error || 0) + (d.timeout || 0);
            const w = windows[provider];
            return { provider, deviceOkRate: dTotal ? (d.ok || 0) / dTotal : null, serverOkRate: w && w.calls ? w.ok / w.calls : null };
        });
        return {
            range,
            since,
            requests: req.requests,
            streamRequests: req.stream_requests,
            titles: h.titleCount(since),
            teluguHitRate: req.stream_requests ? req.telugu_hits / req.stream_requests : null,
            cacheHitRate: req.cache_lookups ? req.cache_hits / req.cache_lookups : null,
            ...(req.cache_lookups ? {} : { cacheHitRateReason: 'no /api/streams memo lookups in range (refresh=1 requests skip the memo)' }),
            providerShare,
            playback: {
                reports: plays.length,
                startupP50Ms: B.percentileOf(startups, 0.5),
                startupP95Ms: B.percentileOf(startups, 0.95),
                failRate: plays.length ? plays.filter((r) => (r.play_fails || 0) > 0).length / plays.length : null,
                stalls: plays.reduce((s, r) => s + (Number(r.stall_count) || 0), 0),
            },
            deviceVsServer,
            history: h.status(),
            notes: [
                'titles counts distinct titles per UTC day, so a range starts at the first UTC day it touches',
                'playback counts sources whose last report landed in range (source_stats keeps the latest report per source)',
                'deviceOkRate is lifetime (device_provider_stats is cumulative); serverOkRate covers the range',
            ],
        };
    }

    function system() {
        const versions = { api: safe(() => require('../package.json').version), node: process.versions.node,
            v8: process.versions.v8, betterSqlite3: safe(() => require('better-sqlite3/package.json').version) };
        return {
            memory: memory(),
            loadavg: os.loadavg(),
            cpuCount: (os.cpus() || []).length,
            // A count (the dashboard prints a number); the detail object as before.
            processErrors: safe(() => { const e = processErrors() || {}; return (e.uncaughtException || 0) + (e.unhandledRejection || 0); }, 0),
            processErrorsDetail: processErrors(),
            nodeVersion: process.version,
            configRevision: safe(() => require('./resolveConfig').currentRevision()),
            versions,
            store: storeInfo(),
            history: hist().status(),
        };
    }

    // The full operator detail that used to be on the public /api/health.
    function healthDetail() {
        const at = now();
        const m = process.memoryUsage();
        const breakers = {};
        for (const [name, h] of Object.entries(metrics.providerHealth || {})) {
            const tripped = Boolean(h.trippedUntil && at < h.trippedUntil);
            const isThrottled = Boolean(h.throttledUntil && at < h.throttledUntil);
            const open = tripped || isThrottled;
            const until = Math.max(tripped ? h.trippedUntil : 0, isThrottled ? h.throttledUntil : 0);
            breakers[name] = { open, consecutiveMisses: h.consecutiveMisses || 0, trips: h.trips || 0, throttles: h.throttles || 0,
                ...(open ? { reason: tripped ? 'misses' : 'throttle', reopensInS: Math.ceil((until - at) / 1000) } : {}) };
        }
        return {
            ok: true, service: 'tmdb-embed-api', time: new Date(at).toISOString(),
            uptimeS: Math.round(process.uptime()),
            memory: { ...memory(), heapTotalMB: mb(m.heapTotal) },
            openBreakers: Object.keys(breakers).filter((n) => breakers[n].open),
            breakers,
            multimovies: safe(() => require('../lib/mmhub/state').snapshot()),
            heal: safe(() => require('../lib/selfheal/ledger').ledger().snapshot()),
            ...safe(() => require('../utils/store').storeStatus(), {}),
            processErrors: processErrors(),
        };
    }

    // The full provider detail that used to be on the public /api/status.
    function statusDetail() {
        const { config } = require('../utils/config');
        const canaryMod = require('../lib/selfheal/canary');
        const { providerVerdict } = require('../lib/runtime/providerVerdict');
        const onDevice = (name) => safe(() => require('../lib/routing/providerRoutes').surfaceOnDevice(name), false);
        const deviceRows = safe(() => storeOf().deviceProviderAll(), []) || [];
        const playRows = safe(() => storeOf().playStatsByProvider(), []) || [];
        const providers = providerNames().map((p) => {
            const h = metrics.providerHealth[p.name] || null;
            const heal = safe(() => canaryMod.healStatus(storeOf(), p.name));
            // Review 2026-12-20: a provider the APK resolves on the device
            // (web off, apk device: mapple, vaplayer) is not run by the VM, so
            // its VM counts are stale (vaplayer 0 of 84, from before the
            // 2026-11-22 rule). Its verdict comes from what devices saw.
            if (onDevice(p.name)) {
                const d = deviceOf(p.name, deviceRows);
                const pl = playRows.find((r) => String(r.provider || '').toLowerCase() === p.name) || {};
                const device = { resolve: { ok: d.ok, empty: d.empty, error: d.error, timeout: d.timeout }, lastAt: d.lastAt,
                    plays: { ok: Number(pl.ok) || 0, fail: Number(pl.fail) || 0 } };
                return { name: p.name, enabled: p.enabled, verdict: deviceVerdict(device), verdictSource: 'device', device, health: h, heal };
            }
            return { name: p.name, enabled: p.enabled, verdict: providerVerdict(h, heal), verdictSource: 'server', health: h, heal };
        });
        return {
            success: true, providerCheckTmdbId: config.providerCheckTmdbId,
            metrics: {
                uptimeSeconds: Math.round((now() - metrics.startTime) / 1000),
                requestsTotal: metrics.requestsTotal, streamRequests: metrics.streamRequests,
                providerCalls: metrics.providerCalls, streamsReturned: metrics.streamsReturned,
                tmdbToImdbLookups: metrics.tmdbToImdbLookups, lastRequestAt: metrics.lastRequestAt,
                ptsRebase: safe(() => require('../utils/ptsRebase').stats),
                memoryMB: mb(process.memoryUsage().rss),
                providerHealth: metrics.providerHealth,
            },
            providers,
        };
    }

    return { overview, compactOverview, provider, analytics, system, healthDetail, statusDetail, heals, healDetail, repairs };
}

/**
 * Mount /api/admin/*. opts: processErrors() getter from apiServer.js, plus
 * test knobs (liveIntervalMs, heartbeatMs, maxLiveClients). Starts the
 * history flush/prune timers (unref'd) and flushes on process exit.
 */
function registerAdminRoutes(app, opts = {}) {
    const admin = createAdmin(opts);
    const liveIntervalMs = opts.liveIntervalMs || Number(process.env.ADMIN_LIVE_INTERVAL_MS) || 5000;
    const heartbeatMs = opts.heartbeatMs || Number(process.env.ADMIN_LIVE_HEARTBEAT_MS) || 15000;
    const maxLiveClients = opts.maxLiveClients || Number(process.env.ADMIN_LIVE_MAX_CLIENTS) || 10;
    const hist = () => opts.history || historyOf();
    const live = new Set();

    if (opts.startHistory !== false) {
        hist().start();
        process.once('exit', () => { try { hist().flush(); } catch { /* exiting */ } });
    }

    const router = express.Router();
    router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    router.use(requireAuth);
    // Provider records: list, create, edit, test, undo (routes/providerAdmin.js).
    require('./providerAdmin').registerProviderAdminRoutes(router, opts);

    const send = (res, fn) => {
        try { res.json(fn()); }
        catch (e) {
            if (e && e.code === 'BAD_RANGE') return res.status(400).json({ success: false, error: 'BAD_RANGE', message: e.message });
            console.error(`[admin] ${e && e.stack || e}`);
            res.status(500).json({ success: false, error: 'INTERNAL_ERROR' });
        }
    };

    router.get('/overview', (req, res) => send(res, () => admin.overview()));
    router.get('/providers/:name', (req, res) => {
        const p = (() => { try { return admin.provider(req.params.name); } catch (e) { return e; } })();
        if (p instanceof Error) return send(res, () => { throw p; });
        if (!p) return res.status(404).json({ success: false, error: 'PROVIDER_NOT_FOUND' });
        res.json(p);
    });
    router.get('/timeseries', (req, res) => {
        const range = String(req.query.range || '24h');
        if (!RANGES[range]) return res.status(400).json({ success: false, error: 'BAD_RANGE', allowed: Object.keys(RANGES) });
        send(res, () => hist().timeseries({ provider: String(req.query.provider || 'all').toLowerCase(), range }));
    });
    router.get('/analytics', (req, res) => {
        const range = String(req.query.range || '24h');
        if (!ANALYTICS_RANGES[range]) return res.status(400).json({ success: false, error: 'BAD_RANGE', allowed: Object.keys(ANALYTICS_RANGES) });
        send(res, () => admin.analytics(range));
    });
    // Play counts (lib/plays, docs/api/admin.md "Plays"). Async: titles are
    // resolved from TMDB lazily here, never on play ingest.
    router.get('/plays', async (req, res) => {
        const range = String(req.query.range || '24h');
        // Own keys only: ?range=constructor must not pass (review 2026-12-19 L8).
        if (!Object.hasOwn(ANALYTICS_RANGES, range)) return res.status(400).json({ success: false, error: 'BAD_RANGE', allowed: Object.keys(ANALYTICS_RANGES) });
        try {
            res.json(await require('../lib/plays/report').playsAnswer({
                store: () => opts.store || require('../utils/store').getStore(),
                titles: () => opts.titles || require('../lib/plays/titles').titles(),
                range, at: Date.now(),
                // Sessions not counted because an IP spent its new-session
                // budget since this process started (lib/plays/counter.js, review M2).
                capped: (opts.counter || require('../lib/plays/counter').plays()).stats().capped,
            }));
        } catch (e) {
            console.error(`[admin] ${e && e.stack || e}`);
            res.status(500).json({ success: false, error: 'INTERNAL_ERROR' });
        }
    });
    router.get('/system', (req, res) => send(res, () => admin.system()));
    // Problems and repairs (lib/selfheal/needs.js, lib/selfheal/history.js).
    router.get('/heals', (req, res) => send(res, () => admin.heals()));
    router.get('/heals/:name', (req, res) => {
        let d;
        try { d = admin.healDetail(req.params.name); } catch (e) { return send(res, () => { throw e; }); }
        if (!d) return res.status(404).json({ success: false, error: 'PROVIDER_NOT_FOUND' });
        res.json(d);
    });
    // Undo one heal: the earlier value comes back and the undone value is
    // refused by later heals (utils/upstreamBase.js undo). JSON only: a
    // cross-site form cannot send application/json without a CORS preflight,
    // and the session cookie is SameSite=Lax.
    router.post('/heals/undo', express.json({ limit: '4kb' }), (req, res) => {
        if (!req.is('application/json')) return res.status(415).json({ success: false, error: 'JSON_REQUIRED' });
        const provider = String((req.body && req.body.provider) || '').toLowerCase();
        const field = String((req.body && req.body.field) || '');
        if (!/^[a-z0-9_-]{1,40}$/.test(provider) || !/^[A-Za-z0-9_.-]{1,60}$/.test(field)) {
            return res.status(400).json({ success: false, error: 'BAD_REQUEST' });
        }
        try {
            const r = require('../utils/upstreamBase').undo(provider, field, { by: (req.session && req.session.u) || 'admin' });
            if (!r.ok) return res.status(404).json({ success: false, error: r.error || 'NO_HEAL' });
            console.warn(`[admin] heal undo ${provider}.${field} by ${(req.session && req.session.u) || 'admin'}`);
            res.json({ success: true, ...r, restored: field === 'base' ? r.restored : require('../lib/selfheal/history').redact(field, r.restored) });
        } catch (e) {
            console.error(`[admin] ${e && e.stack || e}`);
            res.status(500).json({ success: false, error: 'INTERNAL_ERROR' });
        }
    });
    // App path repairs (client self-heal, lib/selfheal/deviceRepair.js): the
    // list, and accept / reject / undo of one candidate. JSON only, the same
    // guard as /heals/undo.
    router.get('/repairs', (req, res) => send(res, () => admin.repairs()));
    router.post('/repairs/:action', express.json({ limit: '4kb' }), (req, res) => {
        const action = String(req.params.action);
        if (!['accept', 'reject', 'undo'].includes(action)) return res.status(404).json({ success: false, error: 'NOT_FOUND' });
        if (!req.is('application/json')) return res.status(415).json({ success: false, error: 'JSON_REQUIRED' });
        const id = String((req.body && req.body.id) || '');
        if (!/^dr-[a-f0-9]{12}$/.test(id)) return res.status(400).json({ success: false, error: 'BAD_REQUEST' });
        const by = (req.session && req.session.u) || 'admin';
        try {
            const r = require('../lib/selfheal/deviceRepair').deviceRepair()[action](id, { by });
            if (!r.ok) return res.status(r.status || 409).json({ success: false, error: r.error || 'REFUSED' });
            console.warn(`[admin] app repair ${action} ${id} by ${by}`);
            res.json({ success: true, ...r });
        } catch (e) {
            console.error(`[admin] ${e && e.stack || e}`);
            res.status(500).json({ success: false, error: 'INTERNAL_ERROR' });
        }
    });
    router.get('/health', (req, res) => send(res, () => admin.healthDetail()));
    router.get('/status', (req, res) => send(res, () => admin.statusDetail()));

    router.get('/live', (req, res) => {
        if (live.size >= maxLiveClients) {
            res.set('Retry-After', '30');
            return res.status(503).json({ success: false, error: 'TOO_MANY_LIVE_CLIENTS', max: maxLiveClients });
        }
        // no-transform keeps compression() from buffering the stream;
        // X-Accel-Buffering: no does the same for nginx.
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        const write = (chunk) => { try { res.write(chunk); if (res.flush) res.flush(); } catch { /* closed */ } };
        const event = (name, data) => write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
        const client = { res };
        live.add(client);
        const overview = () => {
            // The cookie was checked once at connect; a session that expires
            // mid-stream ends the stream instead of streaming forever.
            if (!getSession(req)) { event('auth', { error: 'AUTH_REQUIRED' }); return cleanup(true); }
            try { event('overview', admin.compactOverview()); } catch (e) { event('error', { error: 'OVERVIEW_FAILED' }); }
        };
        const offCall = hist().onCall((c) => event('call', c));
        const tick = setInterval(overview, liveIntervalMs);
        const beat = setInterval(() => write(`: heartbeat ${Date.now()}\n\n`), heartbeatMs);
        let done = false;
        function cleanup(end) {
            if (done) return;
            done = true;
            clearInterval(tick); clearInterval(beat); offCall(); live.delete(client);
            if (end) { try { res.end(); } catch { /* closed */ } }
        }
        req.on('close', () => cleanup(false));
        write('retry: 5000\n\n');
        overview();
    });

    app.use('/api/admin', router);
    return { admin, liveClients: () => live.size };
}

module.exports = { registerAdminRoutes, createAdmin, deviceVerdict };
