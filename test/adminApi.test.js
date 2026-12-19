'use strict';
// Admin API (routes/admin.js, docs/api/admin.md): auth on every route, login
// cookie, session secret persisted across a restart, the login limiter keyed
// on req.ip, overview shape, SSE, and the public endpoints no longer carrying
// operator detail.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const { wrapProviderFetch } = require('../lib/metrics/history');
const NAMES = ['castletv', 'netmirror'];
const teluguRow = (provider) => ({ provider, name: provider, title: `${provider} Telugu`, quality: '1080p',
    url: `https://cdn.example/${provider}/t.mp4`, container: 'mp4', languages: ['Telugu'] });
const fake = {
    castletv: { name: 'castletv', enabled: true, fetch: wrapProviderFetch('castletv', async () => [teluguRow('CastleTV')]) },
    netmirror: { name: 'netmirror', enabled: true, fetch: wrapProviderFetch('netmirror', async (ctx) => {
        // Only title 7002 fails: a provider error keeps an answer out of the memo.
        if (String(ctx.tmdbId) === '7002') throw new Error('upstream https://secret-host.example/x 503');
        return [];
    }) },
};
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
delete process.env.PRIMARY_PROVIDERS;
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
    return Promise.reject(new Error(`outbound fetch blocked in test: ${u}`));
};
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

const adminAuth = require('./_adminAuth').setupAdminAuth();
const { metrics } = require('../lib/runtime/metrics');
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections?.(); server.close(); });

const ADMIN_ROUTES = ['/api/admin/overview', '/api/admin/providers/castletv', '/api/admin/timeseries?provider=all&range=1h',
    '/api/admin/analytics?range=24h', '/api/admin/system', '/api/admin/live', '/api/admin/health', '/api/admin/status'];

test('every admin route answers 401 JSON, no-store, without a session', async () => {
    for (const p of ADMIN_ROUTES) {
        const r = await fetch(`${base}${p}`);
        assert.equal(r.status, 401, p);
        assert.equal(r.headers.get('cache-control'), 'no-store', p);
        assert.deepEqual(await r.json(), { success: false, error: 'AUTH_REQUIRED' }, p);
    }
    const forged = await fetch(`${base}/api/admin/overview`, { headers: { cookie: 'session=eyJ1IjoiYWRtaW4iLCJleHAiOjk5OTk5OTk5OTk5OTl9.forged' } });
    assert.equal(forged.status, 401);
    assert.equal((await fetch(`${base}/api/metrics`)).status, 401, '/api/metrics is admin only');
});

test('login sets an HttpOnly SameSite=Lax cookie that opens the admin API; Secure behind https', async () => {
    require('../routes/auth')._resetLoginAttempts();
    const r = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: adminAuth.user, password: adminAuth.password }) });
    assert.equal(r.status, 200);
    const set = r.headers.get('set-cookie');
    assert.match(set, /^session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=43200$/);
    const cookie = set.split(';')[0];
    for (const p of ADMIN_ROUTES.filter((x) => !x.endsWith('/live'))) {
        const a = await fetch(`${base}${p}`, { headers: { cookie } });
        assert.equal(a.status, 200, p);
        assert.equal(a.headers.get('cache-control'), 'no-store', p);
    }
    const s = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({ username: adminAuth.user, password: adminAuth.password }) });
    assert.match(s.headers.get('set-cookie'), /; HttpOnly; Secure; SameSite=Lax;/);
    const out = await fetch(`${base}/auth/logout`, { method: 'POST' });
    assert.match(out.headers.get('set-cookie'), /^session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0$/);
});

test('login limiter keys on req.ip: a new leading x-forwarded-for entry does not reset it', async () => {
    const auth = require('../routes/auth');
    auth._resetLoginAttempts();
    const attempt = (xff) => fetch(`${base}/auth/login`, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': xff },
        body: JSON.stringify({ username: adminAuth.user, password: 'wrong-password' }) });
    const codes = [];
    // nginx appends the real peer, so the rightmost entry is the client;
    // the leading entries are whatever the client sent.
    for (let i = 0; i < 6; i++) codes.push((await attempt(`10.0.0.${i}, 203.0.113.9`)).status);
    assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
    const locked = await attempt('198.51.100.1, 203.0.113.9');
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    // A different client is not locked out.
    assert.equal((await attempt('203.0.113.10')).status, 401);
    // Wrong types are a 400, not a crash.
    const bad = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({ username: adminAuth.user, password: { a: 1 } }) });
    assert.equal(bad.status, 400);
    auth._resetLoginAttempts();
});

test('a session survives a restart: the secret is persisted in a 0600 file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-secret-'));
    const file = path.join(dir, 'session.secret');
    const authPath = require.resolve('../utils/auth');
    const saved = require.cache[authPath];
    const prevFile = process.env.SESSION_SECRET_FILE;
    const prevEnv = process.env.SESSION_SECRET;
    delete process.env.SESSION_SECRET;
    const boot = (secretFile) => {
        delete require.cache[authPath];
        process.env.SESSION_SECRET_FILE = secretFile;
        return require('../utils/auth');
    };
    try {
        const first = boot(file);
        const token = first.issueSession(adminAuth.user);
        assert.equal(first.sessionSecretSource(), 'file');
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
        const req = { headers: { cookie: `session=${token}` } };
        const second = boot(file); // "restart": fresh module, same file
        assert.equal(second.getSession(req).u, adminAuth.user);
        const other = boot(path.join(dir, 'other.secret')); // a different secret rejects it
        assert.equal(other.getSession(req), null);
        process.env.SESSION_SECRET = 'x'.repeat(40);
        const fromEnv = boot(file);
        assert.equal(fromEnv.sessionSecretSource(), 'env');
        assert.equal(fromEnv.getSession(req), null);
    } finally {
        if (prevFile === undefined) delete process.env.SESSION_SECRET_FILE; else process.env.SESSION_SECRET_FILE = prevFile;
        if (prevEnv === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevEnv;
        require.cache[authPath] = saved;
    }
});

test('overview has the contract shape; a streams request feeds the provider windows and analytics', async () => {
    const s1 = await (await fetch(`${base}/api/streams/movie/7001`)).json();
    assert.ok(s1.streams.length >= 1);
    const s2 = await (await fetch(`${base}/api/streams/movie/7001`)).json();
    assert.equal(s2.cached, true);
    await fetch(`${base}/api/streams/movie/7002?refresh=1`);
    const h = adminAuth.headers();
    const o = await (await fetch(`${base}/api/admin/overview`, { headers: h })).json();
    assert.deepEqual(Object.keys(o.memory).sort(), ['arrayBuffersMB', 'externalMB', 'heapUsedMB', 'rssMB']);
    assert.equal(o.store.mode, 'sqlite');
    assert.equal(o.store.schemaVersion, require('../utils/store').MIGRATIONS.length);
    for (const k of ['requests', 'streamRequests', 'providerCalls']) assert.equal(typeof o.totals[k], 'number', k);
    assert.deepEqual(o.providers.map((p) => p.name), NAMES);
    const c = o.providers.find((p) => p.name === 'castletv');
    assert.deepEqual(Object.keys(c).sort(), ['breaker', 'canary', 'device', 'enabled', 'heal', 'name', 'quarantined', 'window24h']);
    assert.deepEqual(Object.keys(c.breaker).sort(), ['misses', 'open', 'throttles', 'trips']);
    assert.deepEqual(Object.keys(c.canary).sort(), ['fails', 'lastError', 'lastOk', 'lastRun', 'runs', 'state', 'teluguOk']);
    assert.deepEqual(Object.keys(c.heal).sort(), ['attempts', 'failed', 'nextAllowedAt', 'quarantinedAt', 'state']);
    assert.deepEqual(Object.keys(c.device).sort(), ['empty', 'error', 'lastAt', 'ok', 'timeout']);
    assert.deepEqual(Object.keys(c.window24h).sort(), ['calls', 'empty', 'error', 'ok', 'p50Ms', 'p95Ms', 'streams', 'teluguRows', 'timeout']);
    assert.equal(c.window24h.calls, 2, 'the memo hit did not call the provider again');
    assert.equal(c.window24h.ok, 2);
    assert.equal(c.window24h.teluguRows, 2);
    const n = o.providers.find((p) => p.name === 'netmirror');
    assert.equal(n.window24h.error, 1);
    assert.equal(n.window24h.empty, 1);

    const detail = await (await fetch(`${base}/api/admin/providers/netmirror`, { headers: h })).json();
    assert.equal(detail.recentErrors.length, 1);
    assert.match(detail.recentErrors[0].message, /secret-host/);
    assert.equal(detail.timeseries.step, 300);
    assert.equal(detail.timeseries.points.length, 288);
    // Centralised routes: the provider page shows the route row from providerRoutes.js.
    assert.equal(detail.route.web, 'proxy');
    assert.equal(detail.route.apk, 'direct');
    assert.match(detail.route.checkedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(typeof detail.route.stale, 'boolean');
    assert.ok(detail.route.proxyReason);
    assert.equal((await fetch(`${base}/api/admin/providers/nope`, { headers: h })).status, 404);
    assert.equal((await fetch(`${base}/api/admin/timeseries?range=2y`, { headers: h })).status, 400);

    const a = await (await fetch(`${base}/api/admin/analytics?range=24h`, { headers: h })).json();
    assert.equal(a.streamRequests, 3);
    assert.equal(a.titles, 2);
    assert.equal(a.teluguHitRate, 1);
    assert.equal(a.cacheHitRate, 0.5, 'refresh=1 is not a memo lookup');
    assert.deepEqual(a.providerShare, [{ provider: 'castletv', rows: 2, share: 1 }, { provider: 'netmirror', rows: 0, share: 0 }]);
    assert.deepEqual(Object.keys(a.playback).sort(), ['failRate', 'reports', 'stalls', 'startupP50Ms', 'startupP95Ms']);
    assert.ok(Array.isArray(a.deviceVsServer));

    const sys = await (await fetch(`${base}/api/admin/system`, { headers: h })).json();
    for (const k of ['memory', 'loadavg', 'cpuCount', 'processErrors', 'nodeVersion', 'configRevision', 'versions']) assert.ok(k in sys, k);
    assert.equal(typeof sys.processErrors, 'number');
    assert.equal(typeof sys.versions.api, 'string');
});

test('public /api/health and /api/status no longer carry operator detail', async () => {
    metrics.providerHealth.castletv = { ...(metrics.providerHealth.castletv || {}), lastErr: 'GET https://leaky-host.example/api 500' };
    const { ledger } = require('../lib/selfheal/ledger');
    const warn = console.warn; console.warn = () => {};
    try { ledger().recordFail('castletv', { kind: 'host', result: 'reverify-failed', error: 'HTTP 404 https://leaky-host.example/' }); }
    finally { console.warn = warn; }
    const hText = await (await fetch(`${base}/api/health`)).text();
    const h = JSON.parse(hText);
    assert.deepEqual(Object.keys(h).sort(), ['ok', 'service', 'time', 'uptimeS']);
    assert.equal(h.ok, true);
    const sText = await (await fetch(`${base}/api/status`)).text();
    const s = JSON.parse(sText);
    for (const text of [hText, sText]) {
        assert.doesNotMatch(text, /leaky-host|lastErr|lastError|breakers|"heal"|providerHealth/);
    }
    assert.equal(s.success, true);
    assert.deepEqual(Object.keys(s.providers[0]).sort(), ['cookieOk', 'cookieRequired', 'enabled', 'name']);
    assert.ok(Array.isArray(s.endpoints));
    assert.ok('providerCheckTmdbId' in s);
    // The detail is still there for the admin.
    const full = await (await fetch(`${base}/api/admin/health`, { headers: adminAuth.headers() })).json();
    assert.equal(full.heal.providers.castletv.lastError, 'HTTP 404 https://leaky-host.example/');
});

function openSse(url, headers) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, { headers }, (res) => {
            let buf = '';
            const waiters = [];
            res.setEncoding('utf8');
            res.on('data', (c) => {
                buf += c;
                for (const w of [...waiters]) if (w.re.test(buf)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(buf); }
            });
            resolve({ res, req, text: () => buf,
                waitFor: (re, ms = 3000) => new Promise((ok, no) => {
                    if (re.test(buf)) return ok(buf);
                    const t = setTimeout(() => no(new Error(`timeout waiting for ${re}; got: ${buf.slice(0, 300)}`)), ms);
                    waiters.push({ re, resolve: (b) => { clearTimeout(t); ok(b); } });
                }) });
        });
        req.on('error', reject);
    });
}

test('SSE /api/admin/live sends an overview at once and a call event per provider call', async () => {
    const s = await openSse(`${base}/api/admin/live`, adminAuth.headers());
    try {
        assert.equal(s.res.statusCode, 200);
        assert.match(s.res.headers['content-type'], /^text\/event-stream/);
        assert.equal(s.res.headers['cache-control'], 'no-cache, no-transform');
        assert.equal(s.res.headers['x-accel-buffering'], 'no');
        assert.equal(s.res.headers['content-encoding'], undefined);
        const first = await s.waitFor(/event: overview\ndata: (.+)\n\n/);
        const ov = JSON.parse(/event: overview\ndata: (.+)\n\n/.exec(first)[1]);
        assert.deepEqual(ov.providers.map((p) => p.name), NAMES);
        await fake.castletv.fetch({ tmdbId: '7100', type: 'movie', filters: {} });
        const after = await s.waitFor(/event: call\ndata: (.+)\n\n/);
        const call = JSON.parse(/event: call\ndata: (.+)\n\n/.exec(after)[1]);
        assert.equal(call.provider, 'castletv');
        assert.equal(call.outcome, 'ok');
        assert.equal(call.streams, 1);
        assert.equal(call.telugu, 1);
        assert.equal(typeof call.ms, 'number');
        assert.equal(typeof call.ts, 'number');
    } finally { s.req.destroy(); }
});

test('SSE caps concurrent clients and sends heartbeats', async () => {
    const express = require('express');
    const { registerAdminRoutes } = require('../routes/admin');
    const { createHistory } = require('../lib/metrics/history');
    const { openStore } = require('../utils/store');
    const h = createHistory({ store: openStore(':memory:') });
    const app2 = express();
    registerAdminRoutes(app2, { history: h, startHistory: false, maxLiveClients: 1, heartbeatMs: 50, liveIntervalMs: 60000,
        registry: { listProviders: () => [] }, store: openStore(':memory:') });
    const srv = app2.listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const url = `http://127.0.0.1:${srv.address().port}/api/admin/live`;
    const a = await openSse(url, adminAuth.headers());
    try {
        await a.waitFor(/: heartbeat \d+\n\n/);
        const b = await fetch(url, { headers: adminAuth.headers() });
        assert.equal(b.status, 503);
        assert.equal((await b.json()).error, 'TOO_MANY_LIVE_CLIENTS');
    } finally {
        a.req.destroy();
        srv.closeAllConnections?.();
        srv.close();
    }
});
