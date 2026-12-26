'use strict';
// Centralised routes (2026-12-19, docs/diagnostics/2026-12-19-direct-first.md
// "Centralised routes"): lib/routing/providerRoutes.js is the only place a
// route is written. The server serves the effective table (after remote
// overrides) as `routes` in /api/resolve-config, and the APK bakes the
// generated copy (lib/routing/provider-routes.generated.json) as its fallback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

delete process.env.RESOLVE_CONFIG_URL;
process.env.RESOLVE_CONFIG_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-')), 'remote.json');
const selfheal = require('../lib/selfheal/config');
selfheal.shared._setRemote(null);
const R = require('../lib/routing/providerRoutes');

const ROOT = path.join(__dirname, '..');
const GENERATED = path.join(ROOT, 'lib', 'routing', 'provider-routes.generated.json');
const PROVIDERS = ['atlantic', 'castletv', 'cineverse', 'gdmirror', 'hubcloud', 'mapple', 'multimovies', 'netmirror',
    'onetouchtv', 'showsst', 'silverline', 'vaplayer', 'vidout', 'vidrift', 'vidrock'];

// BEFORE: routeFor() of the uncommitted direct-first code, captured before
// this change (provider, host, web, apk). Every row must answer the same after.
const BEFORE = [
    ['castletv', 'img1.hscow.com', 'direct', 'direct'],
    ['cineverse', 's36.velvetbloomart.shop', 'proxy', 'direct'],
    ['cineverse', 'hazel9.grey58.top', 'proxy', 'direct'],
    // 2026-12-20 web direct with our origin as Referer (web-slow.md section 5).
    ['gdmirror', 'globalexportgoods.shop', 'direct', 'direct'],
    ['hubcloud', 'neopulse.vip', 'proxy', 'direct'],
    // 2026-12-26: Atlantic files and Silverline media play direct with no Referer.
    ['atlantic', 'bcdnt.hakunaymatata.com', 'direct', 'direct'],
    ['atlantic', 'stream.hls.lol', 'direct', 'direct'],
    ['silverline', 'media.silverlinehub.org', 'direct', 'direct'],
    ['mapple', 'proxy2.jordanblackwell.bid', 'proxy', 'direct'],
    ['multimovies', 'proxy.vidbolt.xyz', 'proxy', 'direct'],
    ['multimovies', 'dash-hls-bridge.johndoesdmc.workers.dev', 'direct', 'direct'],
    ['multimovies', 'dash-hls-bridge.johndoesjkc.workers.dev', 'direct', 'direct'],
    ['multimovies', 'dash-hls-bridge.john1mc.workers.dev', 'direct', 'direct'],
    ['multimovies', 'dash-hls-bridge.other.workers.dev', 'proxy', 'direct'],
    ['multimovies', 'gzip.rousav.tech', 'proxy', 'direct'],
    ['multimovies', 'a.gzip.rousav.tech', 'proxy', 'direct'],
    ['multimovies', 'img.rousav.tech', 'proxy', 'direct'],
    ['netmirror', 'bcdnxw.hakunaymatata.com', 'proxy', 'direct'],
    ['onetouchtv', 'devcorp.me', 'proxy', 'direct'],
    ['onetouchtv', 'te.elechnologlovin.store', 'proxy', 'direct'],
    ['showsst', 'x.surrealviews.com', 'proxy', 'direct'],
    ['vaplayer', 'example.com', 'proxy', 'direct'],
    // 2026-12-20 web direct with our origin as Referer (web-slow.md section 5).
    ['vidout', 'globalexportgoods.shop', 'direct', 'direct'],
    ['vidrift', 'embed.vidrift.net', 'proxy', 'direct'],
    ['vidrift', 'hazel9.grey58.top', 'proxy', 'direct'],
    // 2026-12-20 measured web direct (docs/diagnostics/2026-12-19-web-slow.md).
    ['vidrock', 'img1.hscow.com', 'direct', 'direct'],
    ['vidrock', 'vercetti.org', 'proxy', 'proxy'],
    ['vidrock', 'cdn.vercetti.org', 'proxy', 'proxy'],
    ['vidrock', 'evilvercetti.org', 'proxy', 'direct'],
    ['unknownprov', 'example.com', 'proxy', 'direct'],
];
// netmirror: app only since 2026-12-26 (newtv refuses the VM, no CORS for a browser); its row routes are unchanged.
const SURFACES_BEFORE = { mapple: [false, true], vaplayer: [false, true], netmirror: [false, true] }; // [web allowed, apk on-device]

test('before/after: routeFor answers the same for all 15 providers and their hosts', () => {
    const after = BEFORE.map(([p, h]) => { const r = R.routeFor(p, `https://${h}/a.m3u8`); return [p, h, r.web, r.apk]; });
    assert.deepEqual(after, BEFORE);
    for (const p of PROVIDERS) assert.ok(BEFORE.some((r) => r[0] === p), `${p} covered`);
    for (const p of PROVIDERS) {
        const [web, dev] = SURFACES_BEFORE[p] || [true, false];
        assert.equal(R.surfaceAllows(p, 'web'), web, `${p} web surface`);
        assert.equal(R.surfaceOnDevice(p), dev, `${p} on-device`);
    }
});

test('table: every provider has a row with proxyReason and an ISO checkedAt', () => {
    for (const p of PROVIDERS) {
        const row = R.PROVIDER_ROUTES[p];
        assert.ok(row, `${p} has a row`);
        assert.ok(row.proxyReason === null || (typeof row.proxyReason === 'string' && row.proxyReason.length > 0), `${p} proxyReason`);
        assert.match(String(row.checkedAt), /^\d{4}-\d{2}-\d{2}$/, `${p} checkedAt`);
        assert.ok(!Number.isNaN(Date.parse(row.checkedAt)), `${p} checkedAt parses`);
    }
    // A provider that any surface proxies says why.
    for (const p of PROVIDERS) {
        const row = R.PROVIDER_ROUTES[p];
        if (row.web === 'proxy' || row.apk === 'proxy') assert.ok(row.proxyReason, `${p} is proxied somewhere: proxyReason required`);
    }
    assert.ok(R.PROVIDER_ROUTES.vidrock.hosts['vercetti.org'].proxyReason, 'vercetti.org proxy-only says why');
});

test('builtInRoutesTable: JSON, all 15 providers, surfaces as off/device, regex as source', () => {
    const t = R.builtInRoutesTable();
    assert.deepEqual(JSON.parse(JSON.stringify(t)), t, 'plain JSON');
    assert.deepEqual(Object.keys(t).sort(), PROVIDERS);
    assert.equal(t.mapple.web, 'off');
    assert.equal(t.mapple.apk, 'device');
    assert.equal(t.vaplayer.apk, 'device');
    assert.equal(t.castletv.web, 'direct');
    assert.equal(t.hubcloud.apk, 'direct');
    assert.deepEqual(t.vidrock.hosts['vercetti.org'].apk, 'proxy');
    assert.equal(typeof t.multimovies.hostPatterns[0].re, 'string');
    assert.ok(new RegExp(t.multimovies.hostPatterns[0].re).test('dash-hls-bridge.john1mc.workers.dev'));
    for (const p of PROVIDERS) assert.match(t[p].checkedAt, /^\d{4}-\d{2}-\d{2}$/);
});

test('routesTable: effective table follows a remote override', (t) => {
    const warn = console.warn;
    console.warn = () => {};
    t.after(() => { selfheal.shared._setRemote(null); console.warn = warn; });
    assert.deepEqual(R.routesTable(), R.builtInRoutesTable(), 'no remote: built-in');
    selfheal.shared._setRemote({ routes: { hubcloud: { apk: 'proxy' }, castletv: { apk: 'device' }, vidrock: { hosts: { 'x.example': { web: 'proxy', apk: 'proxy' } } } } });
    const eff = R.routesTable();
    assert.equal(eff.hubcloud.apk, 'proxy');
    assert.equal(R.routeFor('hubcloud', 'https://neopulse.vip/a').apk, 'proxy', 'same answer as routeFor');
    assert.equal(eff.castletv.apk, 'device');
    assert.deepEqual(Object.keys(eff.vidrock.hosts), ['x.example'], 'remote hosts replace built-in, as routeFor');
    assert.equal(R.routeFor('vidrock', 'https://vercetti.org/a').apk, 'direct');
});

test('drift guard: the generated APK fallback equals builtInRoutesTable()', () => {
    const gen = JSON.parse(fs.readFileSync(GENERATED, 'utf8'));
    assert.deepEqual(gen.routes, R.builtInRoutesTable(), 'stale: run `node scripts/gen-provider-routes.js`');
    assert.equal(fs.readFileSync(GENERATED, 'utf8'), require('../scripts/gen-provider-routes').render(), 'byte-identical to the generator output');
});

test('gradle bakes the generated file as BuildConfig.PROVIDER_ROUTES', () => {
    const g = fs.readFileSync(path.join(ROOT, 'android', 'app', 'build.gradle.kts'), 'utf8');
    assert.match(g, /lib\/routing\/provider-routes\.generated\.json/);
    assert.match(g, /buildConfigField\("String", "PROVIDER_ROUTES"/);
    const kt = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'chitram', 'app', 'player', 'DirectRoute.kt'), 'utf8');
    assert.doesNotMatch(kt, /PROXY_ONLY\s*:/, 'no hand-written PROXY_ONLY map');
    assert.doesNotMatch(kt, /vercetti/, 'no host written in the APK');
});

async function serve() {
    const app = express();
    require('../routes/resolveConfig').registerResolveConfigRoute(app);
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    try {
        const r = await fetch(`http://127.0.0.1:${server.address().port}/api/resolve-config`);
        return JSON.parse(await r.text());
    } finally { server.close(); }
}

test('/api/resolve-config serves `routes` = routesTable(); revision covers it; static files carry none', async (t) => {
    const { revisionOf, currentRevision } = require('../routes/resolveConfig');
    const doc = await serve();
    assert.deepEqual(doc.routes, R.routesTable());
    assert.equal(doc.revision, revisionOf(doc));
    assert.equal(currentRevision(), doc.revision);
    const warn = console.warn;
    console.warn = () => {};
    t.after(() => { selfheal.shared._setRemote(null); console.warn = warn; });
    selfheal.shared._setRemote({ routes: { hubcloud: { apk: 'proxy' } } });
    const over = await serve();
    assert.equal(over.routes.hubcloud.apk, 'proxy');
    assert.equal(over.routes.vidrock.hosts['vercetti.org'].apk, 'proxy', 'full table, not only the override');
    assert.notEqual(over.revision, doc.revision);
    for (const f of ['routes/resolve-config.json', 'web/public/resolve-config.json']) {
        assert.ok(!('routes' in JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'))), `${f}: a static routes block would feed cfg('routes') as built-in overrides`);
    }
});

test('routeInfo: admin view with stale flag after 14 days', () => {
    const day = 86400000;
    const fresh = R.routeInfo('vidrock', Date.parse(R.PROVIDER_ROUTES.vidrock.checkedAt) + 14 * day);
    assert.equal(fresh.web, 'proxy');
    assert.equal(fresh.apk, 'direct');
    assert.ok(fresh.proxyReason);
    assert.equal(fresh.stale, false);
    assert.ok(fresh.hosts['vercetti.org']);
    const old = R.routeInfo('vidrock', Date.parse(R.PROVIDER_ROUTES.vidrock.checkedAt) + 15 * day);
    assert.equal(old.stale, true);
    assert.equal(old.staleAfterDays, 14);
    assert.equal(R.routeInfo('nope', Date.now()).checkedAt, null);
    assert.equal(R.routeInfo('nope', Date.now()).stale, true, 'never checked is stale');
});
