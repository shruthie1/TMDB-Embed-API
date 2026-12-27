'use strict';
// A record whose state is not 'on' stops that provider on the server: not in
// the all-providers fan-out, 503 on its own route, off in /api/providers.
// Every provider module is a stub, so no request leaves this process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const shipped = JSON.parse(JSON.stringify(require('../lib/providers/records.json')));
const OFF = 'onetouchtv';
shipped.providers.find((r) => r.id === OFF).state = 'off';
stub('lib/providers/records.json', shipped);

const calls = {};
const counter = (id) => async () => { calls[id] = (calls[id] || 0) + 1; return []; };
for (const r of shipped.providers) {
    if (r.entry !== null) stub(`providers/${r.id}.js`, { [r.entry]: counter(r.id) });
}
// Data-only records (entry null) run through the json-source engine: stub it.
const jsonSource = require('../providers/types/json-source');
const contract = require('../lib/providers/contract');
stub('providers/types/json-source.js', { ...jsonSource, create: (rec) => { const fn = counter(rec.id); return { resolveTitle: fn, resolve: contract.fromLegacy(fn) }; } });
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

const records = require('../lib/providers/records');
const registry = require('../providers/registry');
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('the stubbed record is off, and only it', () => {
    assert.equal(records.isOn(OFF), false);
    assert.equal(registry.getProvider(OFF).enabled, false);
    assert.equal(registry.getProvider('castletv').enabled, true);
    assert.deepEqual(registry.listProviders().filter((p) => !p.enabled).map((p) => p.name), [OFF]);
});

test('/api/providers reports it off', async () => {
    const body = await (await fetch(`${base}/api/providers`)).json();
    assert.equal(body.providers.find((p) => p.name === OFF).enabled, false);
    assert.equal(body.providers.find((p) => p.name === 'castletv').enabled, true);
    const one = await (await fetch(`${base}/api/providers/${OFF}`)).json();
    assert.equal(one.provider.enabled, false);
});

test('its own route answers 503 and never calls it', async () => {
    const res = await fetch(`${base}/api/streams/${OFF}/movie/4001`);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, 'PROVIDER_DISABLED');
    assert.equal(calls[OFF], undefined);
});

test('the all-providers route asks the others and never it', async () => {
    const res = await fetch(`${base}/api/streams/movie/4002`);
    assert.equal(res.status, 200);
    assert.equal(calls[OFF], undefined);
    assert.ok(calls.castletv >= 1, 'an on provider ran');
    assert.ok(calls.atlantic >= 1, 'a data-only record ran through the stubbed engine');
});
