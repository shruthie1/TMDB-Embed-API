'use strict';
// A stored row that cannot run (ENGINE2-SPEC section 1), through the admin
// routes on a bare Express app and SQLite in memory:
//   - GET /providers lists it once, in `broken`, with the provider row the
//     admin page needs for its actions; never in `providers`.
//   - DELETE works on it, and undo of that delete gives the stored row back,
//     still broken and never served.
// No request leaves this process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { openStore } = require('../utils/store');
const records = require('../lib/providers/records');
const { createProviderStore } = require('../lib/providers/store');
const { registerProviderAdminRoutes } = require('../routes/providerAdmin');

let server; let base; let local; let store;
test.before(async () => {
    local = openStore(':memory:');
    store = createProviderStore({ store: local, credentials: () => ({}), log: () => {} });
    const app = express();
    const router = express.Router();
    registerProviderAdminRoutes(router, { providerStore: store, tester: async () => ({}), health: () => null, heal: () => null, healRestore: () => false });
    app.use('/api/admin', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); records.setOverlay([]); });

const call = async (method, p, body) => {
    const res = await fetch(`${base}/api/admin${p}`, { method, headers: { 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
};

const source = (extra = {}) => ({
    engine: 1, accepts: { movie: true, tv: false, id: 'imdb' }, base: 'https://orbit.example',
    requestUrls: { movie: '{base}/watch/{imdb}' }, pick: { item: 'film', titleId: 'imdb' }, output: 'master', fields: { url: 'stream.m3u8' }, ...extra,
});
const row = (id, changes) => ({ id, changes, isCustom: true, revision: 1, updatedBy: 't', updatedAt: 1, deletedAt: null });
const custom = (id, src) => ({ type: 'json-source', label: `Label ${id}`, state: 'off', source: src, schemaVersion: 1 });

for (const [name, id, changes, error] of [
    ['a row that fails the row check', 'badfield', custom('badfield', source({ colour: 'x' })), /source\.colour: unknown field/],
    ['a row from a newer server', 'future', { ...custom('future', source()), schemaVersion: 7 }, /^newer schema 7$/],
]) {
    test(`${name}: listed only in broken, deleted, and the delete undone`, async () => {
        local.providerAdminWrite(row(id, changes), null, null);
        store.load();
        assert.equal(records.get(id), null, 'never served');

        let r = await call('GET', '/providers');
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.providers.some((p) => p.id === id), false, 'not in providers');
        const b = r.body.broken.filter((x) => x.id === id);
        assert.equal(b.length, 1, 'once in broken');
        assert.match(b[0].error, error);
        assert.equal(b[0].provider.id, id, 'carries the provider row for the actions');
        assert.equal(b[0].provider.revision, 1);
        assert.equal(b[0].provider.custom, true);

        r = await call('DELETE', `/providers/${id}`, { revision: 1, reason: 'remove the broken row' });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.provider.deleted, true);
        assert.equal(records.get(id), null);
        r = await call('GET', '/providers');
        assert.equal(r.body.broken.some((x) => x.id === id), false, 'a deleted row is not broken');
        assert.equal(r.body.providers.find((p) => p.id === id).deleted, true, 'listed as deleted');

        r = await call('POST', `/providers/${id}/undo`, { revision: 2, reason: 'bring it back' });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.body.provider.deleted, false);
        assert.equal(records.get(id), null, 'still not served');
        r = await call('GET', '/providers');
        assert.equal(r.body.providers.some((p) => p.id === id), false);
        const again = r.body.broken.find((x) => x.id === id);
        assert.ok(again, 'broken again after the undo');
        assert.match(again.error, error);
        // The stored row is the one that was there: content and schemaVersion unchanged.
        const stored = local.providerAdminRows().find((x) => x.id === id);
        assert.equal(stored.deletedAt, null);
        assert.deepEqual(stored.changes, changes);
    });
}
