'use strict';
// Stored provider rows (docs/provider-engine-spec.md section 1, review schema.md F8 and F10):
// schemaVersion and the migration at load, rows that cannot run kept and
// listed as broken (never served, never dropped), undo re-validated, shipped
// rows merging only the fields an admin may set. SQLite in memory, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStore } = require('../utils/store');
const records = require('../lib/providers/records');
const { createProviderStore } = require('../lib/providers/store');
const { createProviderAdmin } = require('../lib/providers/admin');
const tests = require('../lib/providers/adminTest');


test.afterEach(() => records.setOverlay([]));

const quiet = () => {};
function setup() {
    const local = openStore(':memory:');
    const store = createProviderStore({ store: local, credentials: () => ({}), log: quiet });
    const admin = createProviderAdmin({ store, tester: async () => ({}) });
    return { local, store, admin };
}
const source = (extra = {}) => ({
    engine: 1, accepts: { movie: true, tv: false, id: 'imdb' }, base: 'https://orbit.example',
    requestUrls: { movie: '{base}/watch/{imdb}' }, pick: { item: 'film', titleId: 'imdb' }, output: 'master', fields: { url: 'stream.m3u8' }, ...extra,
});
const row = (id, changes, extra = {}) => ({ id, changes, isCustom: true, revision: 1, updatedBy: 't', updatedAt: 1, deletedAt: null, ...extra });
const custom = (id, src = source(), extra = {}) => ({ type: 'json-source', label: id, state: 'off', source: src, ...extra });

test('a row with no schemaVersion is migrated 0 -> 1 at load and served', () => {
    const { local, store } = setup();
    local.providerAdminWrite(row('orbit', custom('orbit')), null, null);
    store.load();
    const r = records.get('orbit');
    assert.ok(r, 'served');
    assert.equal(r.schemaVersion, 1);
    assert.equal(records.overlayOf('orbit').changes.schemaVersion, 1);
    assert.deepEqual(records.brokenRows(), []);
    assert.equal(local.providerAdminRows()[0].changes.schemaVersion, undefined, 'the load does not rewrite the stored row');
});

test('a row from a newer server is kept, listed as broken, not served, and not editable here', async () => {
    const { local, store, admin } = setup();
    local.providerAdminWrite(row('future', { ...custom('future'), schemaVersion: 7 }), null, null);
    store.load();
    assert.equal(records.get('future'), null, 'never served');
    assert.deepEqual(records.brokenRows(), [{ id: 'future', error: 'newer schema 7', schemaVersion: 7 }]);
    const list = admin.list();
    assert.deepEqual(list.broken.map(({ provider, ...b }) => b), [{ id: 'future', error: 'newer schema 7', schemaVersion: 7 }]);
    assert.deepEqual(list.broken[0].provider.broken, { id: 'future', error: 'newer schema 7', schemaVersion: 7 });
    assert.equal(list.providers.some((p) => p.id === 'future'), false, 'listed once, in broken');
    await assert.rejects(admin.patch('future', { revision: 1, reason: 'x', changes: { label: 'Y' } }, 'me'), (e) => e.status === 409 && e.error === 'NEWER_SCHEMA');
    assert.equal(local.providerAdminRows().length, 1, 'kept in the store');
});

test('a row that fails assertRunnable is kept and listed, never served, and an edit repairs it', async () => {
    const { local, store, admin } = setup();
    local.providerAdminWrite(row('renamed', { ...custom('renamed', { ...source(), colour: 'x' }), schemaVersion: 1 }), null, null);
    store.load();
    assert.equal(records.get('renamed'), null);
    assert.equal(records.all().some((r) => r.id === 'renamed'), false);
    const b = admin.list().broken;
    assert.equal(b.length, 1);
    assert.equal(b[0].id, 'renamed');
    assert.equal(b[0].schemaVersion, 1);
    assert.match(b[0].error, /source\.colour: unknown field/);

    // The edit is checked against the stored row; a fixed source loads.
    const { guard, restore } = fakeDns();
    let fixed;
    try {
        fixed = await admin.patch('renamed', { revision: 1, reason: 'drop the renamed key', changes: { source: { colour: null } } }, 'me');
    } finally { restore(guard); }
    assert.equal(fixed.broken, null);
    assert.ok(records.get('renamed'), 'served once fixed');
    assert.equal(local.providerAdminRows()[0].changes.schemaVersion, 1);
    assert.deepEqual(records.brokenRows(), []);
});

test('every write stores the current schemaVersion; it does not change the content hash', async () => {
    const { local, admin } = setup();
    const { guard, restore } = fakeDns();
    try {
        await admin.create({ id: 'neworb', ...custom('neworb'), revision: 0, reason: 'new' }, 'me');
    } finally { restore(guard); }
    assert.equal(local.providerAdminRows()[0].changes.schemaVersion, records.SCHEMA_VERSION);
    const r = records.get('neworb');
    const { schemaVersion, ...rest } = r;
    assert.equal(schemaVersion, 1);
    assert.equal(tests.contentHash(r), tests.contentHash(rest));
});

test('undo re-validates: a restore that cannot run is refused with UNDO_INVALID', async () => {
    const { local, store, admin } = setup();
    const good = { ...custom('undoer'), schemaVersion: 1 };
    const bad = { ...custom('undoer', { ...source(), colour: 'x' }) };
    local.providerAdminWrite(row('undoer', good, { revision: 2 }), {
        id: 'a2', providerId: 'undoer', revision: 2, action: 'update', actor: 'me', reason: 'edit', at: Date.now(),
        before: { changes: bad, isCustom: true, deletedAt: null }, after: { changes: good, isCustom: true, deletedAt: null }, testResult: null, pushed: false,
    }, null);
    store.load();
    assert.ok(records.get('undoer'));
    await assert.rejects(admin.undo('undoer', { revision: 2, reason: 'undo' }, 'me'),
        (e) => e.status === 409 && e.error === 'UNDO_INVALID' && /source\.colour/.test(e.message));
    assert.equal(local.providerAdminRows()[0].revision, 2, 'nothing written');
    assert.ok(records.get('undoer'), 'still served');
});

test('undo of a row from a newer server is refused', async () => {
    const { local, store, admin } = setup();
    const good = { ...custom('undonew'), schemaVersion: 1 };
    local.providerAdminWrite(row('undonew', good, { revision: 2 }), {
        id: 'b2', providerId: 'undonew', revision: 2, action: 'update', actor: 'me', reason: 'edit', at: Date.now(),
        before: { changes: { ...good, schemaVersion: 9 }, isCustom: true, deletedAt: null }, after: { changes: good, isCustom: true, deletedAt: null }, testResult: null, pushed: false,
    }, null);
    store.load();
    await assert.rejects(admin.undo('undonew', { revision: 2, reason: 'undo' }, 'me'), (e) => e.error === 'UNDO_INVALID' && /newer schema 9/.test(e.message));
});

test('F10: a stored shipped row merges only the fields an admin may set', () => {
    const shippedId = records.all().find((r) => records.isShipped(r.id)).id;
    const shipped = records.shippedOf(shippedId);
    records.setOverlay([{ id: shippedId, changes: { label: 'Renamed', type: 'json-source', resolveOn: 'device', heal: { auto: ['x'] } }, isCustom: false, revision: 1 }]);
    const r = records.get(shippedId);
    assert.equal(r.label, 'Renamed');
    assert.equal(r.type, shipped.type);
    assert.equal(r.resolveOn, shipped.resolveOn);
    assert.deepEqual(r.heal, shipped.heal);
    assert.equal(r.schemaVersion, undefined, 'a shipped record keeps its shape');
    assert.deepEqual(Object.keys(records.overlayOf(shippedId).changes).sort(), ['label', 'schemaVersion']);
});

test('a broken shipped row leaves the shipped record serving as shipped', () => {
    const shippedId = records.all().find((r) => records.isShipped(r.id)).id;
    records.setOverlay([{ id: shippedId, changes: { label: 'Renamed', schemaVersion: 5 }, isCustom: false, revision: 1 }]);
    assert.equal(records.get(shippedId).label, records.shippedOf(shippedId).label);
    assert.deepEqual(records.brokenOf(shippedId), { id: shippedId, error: 'newer schema 5', schemaVersion: 5 });
});

// Names ending in .example resolve to a public address; nothing connects.
function fakeDns() {
    const guard = require('../lib/net/addressGuard');
    guard._setLookupForTests((host, opts, cb) => (/\.example$/.test(host)
        ? cb(null, opts && opts.all ? [{ address: '93.184.215.14', family: 4 }] : '93.184.215.14', 4)
        : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }))));
    return { guard, restore: (g) => g._setLookupForTests(null) };
}
