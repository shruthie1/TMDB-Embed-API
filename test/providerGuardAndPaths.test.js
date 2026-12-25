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
