'use strict';
// The Vidrift host heal as the server runs it: providers/vidrift.js UPSTREAM.healRun (the title-page
// trail, lib/selfheal/vidrift.js) and the registry's verify (providers/registry.js makeVerify) with the
// function that serves Vidrift, the shared engine on the Vidrift record. Every request (title page,
// candidate page, master, DNS) is answered by the fixture layer (tools/provider-fixtures/intercept.js,
// synthetic mode): no network.
const assert = require('node:assert');
const { test, beforeEach, before, after } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrheal-engine-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'remote.json');
delete process.env.RESOLVE_CONFIG_URL;
delete process.env.VIDRIFT_BASE;

const config = require('../lib/selfheal/config');
const up = require('../utils/upstreamBase');
const titlePage = require('../lib/selfheal/titlePage');
const registry = require('../providers/registry');
const vidrift = require('../providers/vidrift');
const { createSession } = require('../tools/provider-fixtures/intercept');

const FX = path.join(__dirname, 'fixtures', 'selfheal');
const TITLE = fs.readFileSync(path.join(FX, 'mm-title.html'), 'utf8');
const RRR = fs.readFileSync(path.join(FX, 'vidrift-rrr.html'), 'utf8');
const SEED = 'https://embed.vidrift.net';
const NEW = 'https://embed.vidrift.new';
const SITE = 'https://multimovies.test';
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",DEFAULT=YES,URI="a.m3u8"\n'
    + '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="hvc1.1.6.L120.90,mp4a.40.2",AUDIO="a"\nv.m3u8\n';
const LANDING = '<a href="https://m9.multimovies.test/">home</a><a href="https://m9.multimovies.test/x">x</a>';
const SEARCH = '<a href="/movie/inception-8559">Inception</a>';

let routes = {};
let session;
const notFound = (u) => Object.assign(new Error(`getaddrinfo ENOTFOUND ${new URL(u).host}`), { code: 'ENOTFOUND' });
before(() => {
    session = createSession({ mode: 'synthetic', handler: async ({ url }) => {
        const u = String(url).split('?')[0];
        const r = routes[u];
        if (r === undefined) throw notFound(u);
        return typeof r === 'number' ? { status: r, body: '' } : { status: 200, body: r };
    } });
    session.install();
});
after(() => session.uninstall());

// The title page names Vidrift at `origin` with `pathPart` (the recorded page says /embed/movie).
function titleRoutes(origin = NEW, pathPart = '/embed/movie') {
    const page = TITLE.split('https://embed.vidrift.new/embed/movie/27205').join(`${origin}${pathPart}/27205`)
        .split('https:\\/\\/embed.vidrift.new\\/embed\\/movie\\/27205').join(`${origin}${pathPart}/27205`.split('/').join('\\/'));
    return { [`${SITE}/`]: LANDING, 'https://m9.multimovies.test/search': SEARCH, 'https://m9.multimovies.test/movie/inception-8559': page };
}
const hostRoutes = (h, page = RRR, pathPart = '/embed/movie') => ({ [`${h}${pathPart}/579974`]: page, [`${h}/orion/36c0c007/master.m3u8`]: MASTER });
const realCfg = config.cfg;
const cfg = (p, f, d) => (p === 'multimovies' && f === 'sites' ? [SITE] : p === 'multimovies' && f === 'scrapers' ? [] : realCfg(p, f, d));

function captureLogs() {
    const lines = [];
    const orig = { warn: console.warn, log: console.log };
    console.warn = (...a) => lines.push(a.join(' '));
    console.log = (...a) => lines.push(a.join(' '));
    return { lines, restore: () => Object.assign(console, orig) };
}

// The heal's own GETs (probe, title page, candidate checks) take this fetch, as the registry hands the run
// one: a host with no route fails as DNS does. The engine's reads go through the fixture layer above.
async function healFetch(url) {
    const u = String(url).split('?')[0];
    const r = routes[u];
    if (r === undefined) throw notFound(u);
    const status = typeof r === 'number' ? r : 200;
    const body = typeof r === 'number' ? '' : r;
    return { status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: async () => body, body: { resume() {} } };
}

// One heal run, as providers/registry.js startRediscover runs it.
async function heal() {
    const info = registry.providerInfo('vidrift');
    const fn = registry._servingFunction(info, registry.loadProvider(info.file));
    const u = vidrift.UPSTREAM;
    const run = (() => { config.cfg = cfg; try { return u.healRun(); } finally { config.cfg = realCfg; } })();
    const logs = captureLogs();
    try {
        const out = await up.rediscover('vidrift', {
            seed: u.seed, extra: run.extra, trails: run.trails, onApplied: run.onApplied,
            verify: registry._makeVerify(u, fn, run, run.budget),
        }, { fetch: healFetch, budgetMs: 20000 });
        return { out, run, lines: logs.lines };
    } finally { logs.restore(); }
}
const has = (r, p) => assert.ok(r.lines.some((l) => l.includes(p)), `missing ${p}\n${r.lines.join('\n')}`);

beforeEach(() => {
    const stores = require('../utils/store');
    stores._setStore(stores.openStore(':memory:'));
    up._reset(); titlePage._reset(); config.shared._setRemote(null); config.setHeals({});
    for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n), { force: true });
    // Both shipped hosts are gone; the title page is the only trail.
    routes = { ...titleRoutes() };
});

test('heal success: the title page names a new host that serves RRR; the engine finds rows there; adopted', async () => {
    Object.assign(routes, hostRoutes(NEW));
    const r = await heal();
    assert.strictEqual(r.out.applied, NEW, r.lines.join('\n'));
    assert.strictEqual(up.getBase('vidrift', SEED), NEW);
    has(r, `[heal] vidrift adopt ${NEW} via titlepage`);
});

test('wrong film: the new host answers another film on the RRR address; refused, the host stays', async () => {
    Object.assign(routes, hostRoutes(NEW, RRR.replace('"tmdbId":579974', '"tmdbId":27205')));
    const r = await heal();
    assert.strictEqual(r.out.applied, null, r.lines.join('\n'));
    assert.strictEqual(up.getBase('vidrift', SEED), SEED);
    has(r, '[heal] vidrift reject embed.vidrift.new title-mismatch tmdbId 27205');
});

test('dead candidate: the named host answers 404; refused, the host stays', async () => {
    routes[`${NEW}/embed/movie/579974`] = 404;
    const r = await heal();
    assert.strictEqual(r.out.applied, null, r.lines.join('\n'));
    assert.strictEqual(up.getBase('vidrift', SEED), SEED);
    has(r, '[heal] vidrift reject embed.vidrift.new http 404');
});

test('no rows: page and first master answer, but no master has a picture; the engine finds no rows; refused', async () => {
    Object.assign(routes, hostRoutes(NEW), { [`${NEW}/orion/36c0c007/master.m3u8`]: '#EXTM3U\n' });
    const r = await heal();
    assert.strictEqual(r.out.applied, null, r.lines.join('\n'));
    assert.strictEqual(up.getBase('vidrift', SEED), SEED);
});

// A loopback address skips the fixture layer, so the engine's real address guard (lib/net/addressGuard.js)
// answers it, before any connection.
test('private address: the title page names a loopback host; the engine may not read it; refused, the host stays', async () => {
    const PRIV = 'https://127.0.0.1';
    routes = { ...titleRoutes(PRIV), ...hostRoutes(PRIV) };
    const r = await heal();
    assert.strictEqual(r.out.applied, null, r.lines.join('\n'));
    assert.strictEqual(up.getBase('vidrift', SEED), SEED);
});

test('host and path moved: the new host serves RRR on the new path and on the record path; adopted, path saved', async () => {
    routes = { ...titleRoutes(NEW, '/e/movie'), ...hostRoutes(NEW), ...hostRoutes(NEW, RRR, '/e/movie') };
    const r = await heal();
    assert.strictEqual(r.out.applied, NEW, r.lines.join('\n'));
    assert.strictEqual(up.getField('vidrift', 'moviePath').value, '/e/movie/{id}');
});

test('host and path moved: the new host serves RRR only on the new path; adopted, path saved', async () => {
    routes = { ...titleRoutes(NEW, '/e/movie'), ...hostRoutes(NEW, RRR, '/e/movie') };
    const r = await heal();
    assert.strictEqual(r.out.applied, NEW, r.lines.join('\n'));
    assert.strictEqual(up.getField('vidrift', 'moviePath').value, '/e/movie/{id}');
});

test('host and path moved, no rows: the new path answers RRR but its master has no picture; refused, nothing saved', async () => {
    routes = { ...titleRoutes(NEW, '/e/movie'), ...hostRoutes(NEW, RRR, '/e/movie'), [`${NEW}/orion/36c0c007/master.m3u8`]: '#EXTM3U\n' };
    const r = await heal();
    assert.strictEqual(r.out.applied, null, r.lines.join('\n'));
    assert.strictEqual(up.getField('vidrift', 'moviePath'), null);
});

test('path moved on the current host: its root answers, the record path is 404, the new path serves RRR; path saved', async () => {
    routes = { ...titleRoutes(SEED, '/e/movie'), [`${SEED}/`]: 'ok', [`${SEED}/embed/movie/579974`]: 404, ...hostRoutes(SEED, RRR, '/e/movie') };
    const r = await heal();
    has(r, '[heal] vidrift probe https://embed.vidrift.net drift rule=path-404');
    assert.strictEqual(up.getField('vidrift', 'moviePath').value, '/e/movie/{id}');
});

test('path moved on the current host, wrong film: the new path answers another film; nothing saved', async () => {
    routes = { ...titleRoutes(SEED, '/e/movie'), [`${SEED}/`]: 'ok', [`${SEED}/embed/movie/579974`]: 404,
        ...hostRoutes(SEED, RRR.replace('"tmdbId":579974', '"tmdbId":27205'), '/e/movie') };
    const r = await heal();
    assert.strictEqual(up.getField('vidrift', 'moviePath'), null);
    has(r, '[heal] vidrift reject embed.vidrift.net title-mismatch tmdbId 27205');
});
