'use strict';
// Engine 2 fix brief B1 on the public API (review REPORT.md B1, apiServer
// providerError and the provider failure path): an error that holds a known
// secret value of that server (env PROVIDER_SECRET_<its ref>) never reaches the answer, the health
// record (lastErr) or a log line. Stub registry; no request leaves.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SECRET = 'ApiLeakProbe-77abc';
// Fix brief R3: an error is scrubbed with its own server's secrets. The stub
// provider leakprov names LEAKPROV_KEY.
process.env.PROVIDER_SECRET_LEAKPROV_KEY = SECRET;
const records = require('../lib/providers/records');
const realGet = records.get;
records.get = (id) => (String(id).toLowerCase() === 'leakprov' ? { id: 'leakprov', source: { secrets: { k: 'LEAKPROV_KEY' } } } : realGet(id));
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const NAMES = ['leakprov'];
const fake = { leakprov: { name: 'leakprov', enabled: true, fetch: async () => { throw new Error(`request to https://x.example/f?k=${SECRET} failed, reason: socket hang up`); } } };
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    PROVIDER_DEADLINE_MS: 20000,
});
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

const { metrics } = require('../lib/runtime/metrics');
const app = require('../apiServer');

let base; let server;
const lines = [];
const keep = { log: console.log, warn: console.warn, error: console.error };
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
    console.log = console.warn = console.error = (...a) => lines.push(a.map(String).join(' '));
});
test.after(() => { Object.assign(console, keep); server.close(); records.get = realGet; delete process.env.PROVIDER_SECRET_LEAKPROV_KEY; });

test('B1: the single-provider answer, lastErr and the logs hold no secret', async () => {
    const res = await fetch(`${base}/api/streams/leakprov/movie/4242`);
    const text = await res.text();
    assert.match(text, /providerError/);
    assert.match(text, /socket hang up/, 'the reason is still there');
    assert.ok(!text.includes(SECRET), `answer: ${text}`);
    const h = metrics.providerHealth.leakprov || {};
    assert.ok(!String(h.lastErr || '').includes(SECRET), `lastErr: ${h.lastErr}`);
    const leaked = lines.filter((l) => l.includes(SECRET));
    assert.deepEqual(leaked, []);
});

test('B1: the aggregate answer holds no secret', async () => {
    const res = await fetch(`${base}/api/streams/movie/4243`);
    const text = await res.text();
    assert.ok(!text.includes(SECRET), `answer: ${text}`);
    assert.deepEqual(lines.filter((l) => l.includes(SECRET)), []);
});
