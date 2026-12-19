'use strict';
// Heal state on /api/health (2026-12-19 audit item 10): the ledger per
// provider and the quarantined names. Before this, /api/health showed no
// canary, heal or quarantine state at all.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('providers/registry.js', {
    listProviders: () => [],
    getProvider: () => null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});

const { ledger, QUARANTINE_AFTER } = require('../lib/selfheal/ledger');
const { providerVerdict } = require('../lib/runtime/providerVerdict');
// Operator detail lives behind admin auth (routes/admin.js).
const adminAuth = require('./_adminAuth').setupAdminAuth();
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('/api/admin/health shows the heal ledger and the quarantined providers', async () => {
    const warn = console.warn; console.warn = () => {};
    try {
        for (let i = 0; i < QUARANTINE_AFTER; i++) ledger().recordFail('hubcloud', { kind: 'host', result: 'reverify-failed', error: 'HTTP 404' });
        ledger().noteDrift('vidrift', { rule: 'empty' });
    } finally { console.warn = warn; }
    const h = await (await fetch(`${base}/api/admin/health`, { headers: adminAuth.headers() })).json();
    assert.deepEqual(h.heal.quarantined, ['hubcloud']);
    assert.equal(h.heal.providers.hubcloud.state, 'quarantined');
    assert.equal(h.heal.providers.hubcloud.failedHeals, QUARANTINE_AFTER);
    assert.equal(h.heal.providers.vidrift.state, 'drift');
    assert.equal(h.heal.quarantineAfter, QUARANTINE_AFTER);
});

test('/api/status verdict says quarantined when the ledger does', () => {
    const h = { hit: 10, empty: 0, error: 0, timeout: 0, consecutiveMisses: 0 };
    assert.equal(providerVerdict(h, { state: 'drift', quarantined: true }), 'quarantined');
    assert.equal(providerVerdict(h, null), 'healthy');
});
