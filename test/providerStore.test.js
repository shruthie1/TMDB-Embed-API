'use strict';
// lib/providers/store.js: SQLite always, Supabase when configured and its
// tables exist. The change and its audit row count together or not at all.
// Supabase is a fake fetch here: no request leaves this process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStore } = require('../utils/store');
const records = require('../lib/providers/records');
const { createProviderStore } = require('../lib/providers/store');

const creds = () => ({ url: 'https://example.supabase.co', key: 'service-key' });
const row = (rev, changes = { label: 'X' }) => ({ id: 'castletv', changes, isCustom: false, revision: rev, deletedAt: null, updatedBy: 'admin', updatedAt: 1 });
const audit = (rev) => ({ id: `a${String(rev).padStart(31, '0')}`, providerId: 'castletv', revision: rev, action: 'update', actor: 'admin', reason: 'r', before: null, after: null, at: 1 });
const reply = (status, body = null) => ({ status, text: async () => (body === null ? '' : JSON.stringify(body)) });
test.afterEach(() => records.setOverlay([]));

test('not configured: SQLite only, and the answer says so', async () => {
    const s = createProviderStore({ store: openStore(':memory:'), credentials: () => ({}), log: () => {} });
    assert.equal((await s.sync()).remote, 'unconfigured');
    await s.write(row(1), audit(1), 0);
    assert.equal(records.get('castletv').label, 'X');
    assert.equal(s.status().backend, 'sqlite');
    assert.match(s.status().note, /not configured/);
    assert.equal(s.history('castletv').length, 1);
    assert.equal(s.history('castletv')[0].pushed, false, 'kept in the outbox');
});

test('tables missing: the server runs from SQLite', async () => {
    const s = createProviderStore({ store: openStore(':memory:'), credentials: creds, log: () => {},
        fetch: async () => reply(404, { code: 'PGRST205', message: 'not found' }) });
    assert.equal((await s.sync()).remote, 'missing');
    assert.match(s.status().note, /tables are missing/);
    await s.write(row(1), audit(1), 0);
    assert.equal(records.get('castletv').label, 'X');
});

test('Supabase in use: one RPC; when it fails nothing is saved anywhere', async () => {
    const local = openStore(':memory:');
    const calls = [];
    let rpc = reply(200, 1);
    const s = createProviderStore({ store: local, credentials: creds, log: () => {}, fetch: async (url, init) => {
        calls.push(`${init.method || 'GET'} ${new URL(url).pathname}`);
        if (url.includes('/rpc/')) return rpc;
        return reply(200, []);
    } });
    assert.equal((await s.sync()).remote, 'on');
    await s.write(row(1), audit(1), 0);
    assert.ok(calls.includes('POST /rest/v1/rpc/chitram_provider_write'));
    assert.equal(local.providerAdminRows()[0].revision, 1);
    assert.equal(s.history('castletv')[0].pushed, true);

    rpc = reply(500, { message: 'boom' });
    await assert.rejects(s.write(row(2, { label: 'Y' }), audit(2), 1), (e) => e.code === 'STORE_UNAVAILABLE');
    assert.equal(local.providerAdminRows()[0].revision, 1, 'SQLite unchanged');
    assert.equal(s.history('castletv').length, 1, 'no audit row');
    assert.equal(records.get('castletv').label, 'X', 'live record unchanged');

    rpc = reply(400, { code: '40001', message: 'revision mismatch: have 3, expected 1' });
    await assert.rejects(s.write(row(2, { label: 'Y' }), audit(2), 1), (e) => e.code === 'REVISION');
});

test('SQLite: a stale revision writes neither the row nor its audit row', async () => {
    const local = openStore(':memory:');
    local.providerAdminWrite(row(1), audit(1), 0);
    assert.throws(() => local.providerAdminWrite(row(2), audit(2), 0), (e) => e.code === 'REVISION');
    assert.equal(local.providerAdminAudit('castletv').length, 1);
    assert.equal(local.providerAdminRows()[0].revision, 1);
});

test('sync: the higher revision wins, a local row ahead is pushed', async () => {
    const local = openStore(':memory:');
    local.providerAdminWrite({ ...row(3, { label: 'Local' }), id: 'netmirror' }, null, null);
    const pushed = [];
    const s = createProviderStore({ store: local, credentials: creds, log: () => {}, fetch: async (url, init) => {
        if ((init.method || 'GET') === 'POST') { pushed.push(JSON.parse(init.body)); return reply(201); }
        if (url.includes('chitram_provider?')) {
            return reply(200, [{ id: 'castletv', changes: { label: 'Remote' }, is_custom: false, revision: 2, updated_at: new Date().toISOString() },
                { id: 'netmirror', changes: { label: 'Old' }, is_custom: false, revision: 1 }]);
        }
        return reply(200, []);
    } });
    const r = await s.sync();
    assert.equal(r.remote, 'on');
    assert.equal(records.get('castletv').label, 'Remote');
    assert.equal(records.get('netmirror').label, 'Local');
    assert.equal(pushed[0][0].id, 'netmirror');
});
