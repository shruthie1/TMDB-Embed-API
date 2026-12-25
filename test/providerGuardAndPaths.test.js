'use strict';
// Review 2026-12-26 round 3, findings 3 and 7, on the real modules.
//   3  every connection a provider makes is refused for a private address, at
//      connect time, whatever client it uses; a name with no DNS answer is
//      refused at save.
//   7  the multimovies path rules of the form are the provider's own: what
//      saves is what the provider uses, and nothing else saves.
// Only loopback listeners; nothing leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-guard-'));
process.env.TMDB_STORE_PATH = path.join(dir, 'store.db');
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'heals.json');
process.env.CHITRAM_SUPABASE_URL = '';
process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY = '';

const guard = require('../lib/net/addressGuard');
const records = require('../lib/providers/records');
let conns = 0;
const srv = net.createServer((s) => { conns++; s.end('HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok'); });
let port;
test.before(async () => { await new Promise((r) => srv.listen(0, '127.0.0.1', r)); port = srv.address().port; });
test.after(() => { srv.close(); records.setOverlay([]); fs.rmSync(dir, { recursive: true, force: true }); });

test('finding 3: inside a provider run, plain fetch, axios, node-fetch and own agents cannot reach a private address', async () => {
    const axios = require('axios');
    const nodeFetch = require('node-fetch');
    const u = `http://127.0.0.1:${port}/`;
    const n = `http://localhost:${port}/`;
    // Outside a provider run nothing changes (the proxy and tests keep their own rules).
    assert.equal(await (await fetch(u)).text(), 'ok');
    const before = conns;
    const tries = {
        fetchLiteral: () => fetch(u),
        fetchName: () => fetch(n),
        axios: () => axios.get(u),
        axiosName: () => axios.get(n),
        nodeFetch: () => nodeFetch(u),
        ownAgent: () => nodeFetch(n, { agent: new http.Agent({ keepAlive: true }) }),
        rawHttp: () => new Promise((res, rej) => http.get(u, res).on('error', rej)),
    };
    for (const [name, fn] of Object.entries(tries)) {
        const err = await guard.asProvider(fn).then(() => null, (e) => e);
        assert.ok(err, `${name} must fail`);
    }
    assert.equal(conns, before, 'no connection reached the private listener');
});

test('finding 3: the request path and the admin test enter that scope (registry.runEngine)', async () => {
    const registry = require('../providers/registry');
    const info = registry.providerInfo('castletv');
    const before = conns;
    const module = { [info.functionName]: async () => [], resolve: async () => { await fetch(`http://127.0.0.1:${port}/x`); return { streams: [] }; } };
    await registry.runEngine(info, module, { type: 'movie', tmdbId: '27205', season: null, episode: null }).catch(() => {});
    assert.equal(conns, before);
});

test('finding 3: a name with no DNS answer, or a private one, cannot be saved', async () => {
    const schema = require('../lib/providers/schema');
    guard._setLookupForTests((host, opts, cb) => (host === 'ok.example' ? cb(null, [{ address: '93.184.215.14', family: 4 }], 4)
        : host === 'inside.example' ? cb(null, [{ address: '10.0.0.5', family: 4 }], 4)
            : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }))));
    try {
        const v = (id, changes) => schema.validateChanges(records.get(id), changes, { shipped: true });
        let r = await v('castletv', { config: { bases: ['https://r3-nxdomain-proof.invalid'] } });
        assert.equal(r.ok, false); assert.match(JSON.stringify(r.errors), /does not resolve/);
        r = await v('hubcloud', { config: { base: 'https://r3-nxdomain-proof.invalid/x?y=1' } });
        assert.equal(r.ok, false); assert.match(JSON.stringify(r.errors), /does not resolve/);
        r = await v('castletv', { config: { bases: ['https://inside.example'] } });
        assert.equal(r.ok, false); assert.match(JSON.stringify(r.errors), /not a public address/);
        r = await v('castletv', { config: { bases: ['https://ok.example'] } });
        assert.equal(r.ok, true, JSON.stringify(r.errors));
    } finally { guard._setLookupForTests(null); }
});

test('finding 7: multimovies paths save only when the provider uses them, and the provider uses what saves', () => {
    const cf = require('../lib/providers/configFields');
    const mm = require('../providers/multimovies');
    const field = (k) => cf.FIELDS.multimovies.find((f) => f.key === k);
    const use = (config) => { records.setOverlay([{ id: 'multimovies', changes: { config } }]); };
    const samples = {
        resolvePath: ['/api/resolve', '/api/resolve2', '/v2/api/resolve.php', '/api/resolve?src=2', '/api/{id}', '//x', 'api', '/a b', '/' + 'a'.repeat(250)],
        playerPath: ['/movie/{id}', '/watch/{id}/play', '/player/watch', '/movie/{id}?a=1', '/m/{id}/{id}', 'movie/{id}', '/m/{id}#x'],
    };
    try {
        for (const v of samples.resolvePath) {
            const saves = !cf.check(field('resolvePath'), v).error;
            use({ resolvePath: v });
            const used = mm._internal.resolveUrl('27205', 'movie').includes(`${v}?type=movie`);
            assert.equal(saves, used, `resolvePath ${JSON.stringify(v)}: saves ${saves}, used ${used}`);
            // Installed apps read resolvePath (ResolveConfig.kt o.path: starts with "/"): every saved value passes.
            if (saves) assert.ok(v.startsWith('/'));
        }
        for (const v of samples.playerPath) {
            const saves = !cf.check(field('playerPath'), v).error;
            use({ playerPath: v });
            const used = mm._internal.playerPath('27205') === v.replace('{id}', '27205');
            assert.equal(saves, used, `playerPath ${JSON.stringify(v)}: saves ${saves}, used ${used}`);
        }
        assert.ok(cf.check(field('resolvePath'), '/api/resolve?src=2').error, 'the reviewer case is refused');
        assert.ok(cf.check(field('playerPath'), '/player/watch').error, 'the reviewer case is refused');
    } finally { records.setOverlay([]); }
});

// ---- round 4, items D, E, F -------------------------------------------------------------

// A keep-alive server on loopback: sockets stay open for reuse.
async function keepAliveServer() {
    const s = http.createServer((req, res) => res.end('ok'));
    s.keepAliveTimeout = 10000;
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    return s;
}

test('round 4 D: a pooled http socket refused on reuse is a normal rejected request, never an uncaught exception', async () => {
    const s = await keepAliveServer();
    const uncaught = [];
    const onUncaught = (e) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    try {
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
        const get = () => new Promise((res, rej) => http.get(`http://127.0.0.1:${s.address().port}/`, { agent }, (r) => { r.resume(); r.on('end', () => res(r.statusCode)); }).on('error', rej));
        assert.equal(await get(), 200, 'outside a provider run');
        const err = await guard.asProvider(get).then(() => null, (e) => e);
        assert.ok(err && guard.isRefusal(err), `the request is refused with the guard's error, got ${err && err.message}`);
        await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(uncaught, []);
        assert.equal(Object.values(agent.freeSockets).flat().length, 0, 'the refused socket is not handed out again');
        agent.destroy();
    } finally { process.off('uncaughtException', onUncaught); s.close(); }
});

test('round 4 D: our own media route reads inside a provider run work every time (pooled sockets)', async () => {
    const s = await keepAliveServer();
    const nodeFetch = require('node-fetch');
    guard.setOwnPort(s.address().port);
    try {
        const url = `http://127.0.0.1:${s.address().port}/mm/hls/x.m3u8`;
        const agent = guard.agentPicker({ http: new http.Agent(), https: new http.Agent() });
        for (let i = 0; i < 4; i++) {
            assert.equal((await guard.asProvider(() => nodeFetch(url, { agent }))).status, 200, `node-fetch read ${i + 1}`);
            assert.equal((await guard.asProvider(() => guard.guardedFetch(url))).status, 200, `fetch read ${i + 1}`);
        }
    } finally { guard.setOwnPort(null); s.close(); }
});

test('round 4 E: an undici socket opened outside the scope is checked when reused inside it', async () => {
    const s = await keepAliveServer();
    const { Agent } = require('undici');
    const dispatcher = new Agent({ keepAliveTimeout: 10000 });
    try {
        const url = `http://127.0.0.1:${s.address().port}/`;
        let sockets = 0;
        s.on('connection', () => { sockets++; });
        const settle = () => new Promise((r) => setTimeout(r, 50)); // the socket goes back to the pool
        assert.equal(await (await fetch(url, { dispatcher })).text(), 'ok', 'outside a provider run');
        await settle();
        assert.equal(await (await fetch(url, { dispatcher })).text(), 'ok');
        assert.equal(sockets, 1, 'control: the pool reuses its socket');
        await settle();
        const err = await guard.asProvider(() => fetch(url, { dispatcher }).then((r) => r.text())).then(() => null, (e) => e);
        assert.ok(err, 'the reused socket to a private address is refused');
        assert.equal(sockets, 1);
    } finally { await dispatcher.close(); s.close(); }
});

test('round 4 F: a host with public and private answers is reached on the public ones; NAT64 is judged by the IPv4 inside', async () => {
    const answers = { mixed: [{ address: '10.0.0.1', family: 4 }, { address: '93.184.215.14', family: 4 }], priv: [{ address: '10.0.0.1', family: 4 }] };
    guard._setLookupForTests((h, o, cb) => cb(null, answers[h.split('.')[0]]));
    try {
        const ask = (h, opts) => new Promise((r) => guard.guardedLookup(h, opts, (e, a, f) => r({ e, a, f })));
        assert.deepEqual((await ask('mixed.example', {})).a, '93.184.215.14');
        assert.deepEqual((await ask('mixed.example', { all: true })).a, [{ address: '93.184.215.14', family: 4 }]);
        assert.ok(guard.isRefusal((await ask('priv.example', {})).e), 'refused only when no answer is public');
        assert.equal(await guard.saveProblem('https://mixed.example/'), null);
    } finally { guard._setLookupForTests(null); }
    assert.equal(guard.isPublicAddress('64:ff9b::5db8:d70e'), true, 'NAT64 of 93.184.215.14');
    assert.equal(guard.isPublicAddress('64:ff9b::7f00:1'), false, 'NAT64 of 127.0.0.1');
    assert.equal(guard.isPublicAddress('64:ff9b::a00:1'), false, 'NAT64 of 10.0.0.1');
    assert.equal(guard.isPublicAddress('::ffff:127.0.0.1'), false);
});

test('round 4 J: an admin nexus root beats the root learned from the MultiMovies page; a root learned after the save is used', async () => {
    const lf = require.resolve('../lib/linkfinder/multimovies');
    const realLf = require.cache[lf];
    let moved = 'https://moved-one.example';
    require.cache[lf] = { id: lf, filename: lf, loaded: true, exports: { server: async () => ({ status: 'listed', server: { url: `${moved}/` } }) } };
    const nexus = require('../providers/nexus');
    const asked = [];
    const realRead = nexus._deps.read;
    nexus._deps.read = async (url) => { asked.push(new URL(url).origin); throw new Error('down'); };
    const firstAsked = async () => { asked.length = 0; await nexus.getNexusStreams('27205', 'movie').catch(() => {}); return asked[0]; };
    try {
        nexus._reset();
        const shippedRoot = new URL(nexus.ROOT).origin;
        assert.equal(await firstAsked(), shippedRoot, 'first call: the configured root');
        assert.equal(await firstAsked(), 'https://moved-one.example', 'later calls: the learned root');
        records.setOverlay([{ id: 'nexus', changes: { source: { root: 'https://admin-root.example' } }, isCustom: false, revision: 1, deletedAt: null }]);
        assert.equal(await firstAsked(), 'https://admin-root.example', 'an admin root saved later beats the learned root');
        moved = 'https://moved-two.example';
        await firstAsked(); // the admin root fails: the page names a new root over it
        assert.equal(await firstAsked(), 'https://moved-two.example', 'a root learned after the save is used, like a heal');
    } finally {
        nexus._deps.read = realRead; nexus._reset(); records.setOverlay([]);
        if (realLf) require.cache[lf] = realLf; else delete require.cache[lf];
    }
});

test('round 4 A: the rate limits of netmirror, multimovies, hubcloud and nexus go into a test child and come back', () => {
    const throttles = require('../lib/providers/throttles');
    const later = Date.now() + 3600e3;
    for (const f of ['../providers/multimovies', '../providers/hubcloud', '../providers/nexus']) require(f);
    throttles.absorb({ multimovies: { until: later }, hubcloud: { 'https://hub.example': later }, nexus: { until: later },
        netmirror: { v: 1, throttle: { until: later, nextMs: 1200000, reason: 'test' }, newtv: { blockedUntil: later, reason: 'test' }, bucket: { tokens: 0, at: Date.now() } } });
    const s = throttles.snapshot();
    assert.equal(s.multimovies.until, later);
    assert.equal(s.hubcloud['https://hub.example'], later);
    assert.equal(s.nexus.until, later);
    assert.equal(s.netmirror.throttle.until, later);
    assert.equal(s.netmirror.newtv.blockedUntil, later);
    assert.ok(s.netmirror.bucket.tokens < 1);
    assert.deepEqual(s.netmirror.cache, {}, 'cached answers stay out: a draft asks its own address');
    assert.equal(throttles.blockedUntil('netmirror'), later);
    assert.equal(throttles.blockedUntil('nexus'), later);
    assert.equal(throttles.blockedUntil('multimovies'), 0, 'multimovies only slows VidBolt: still testable');
    throttles.absorb({ nexus: { until: Date.now() - 1 } });
    assert.equal(throttles.snapshot().nexus.until, later, 'the later limit is kept');
    require('../providers/nexus')._reset(); require('../providers/hubcloud')._reset();
    require('../utils/netmirrorGuard').guard.reset();
});
