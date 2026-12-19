'use strict';
// Key heals on the shared heal ledger (lib/selfheal/ledger.js), audit
// 2026-12-19: keys.js kept its own 30-min in-memory cooldown, so a restart
// reset the back-off and a key heal never reached quarantine. And a canary
// key heal that started during a request-path key heal counted one failure
// twice (canary heal-none + the run's host fallback). In-memory store, stubbed
// extract/verify/fallback, no network.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'keyledger-'));
process.env.UPSTREAM_BASES_FILE = path.join(tmp, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(tmp, 'resolve-config.remote.json');
delete process.env.RESOLVE_CONFIG_URL;

const stores = require('../utils/store');
const ledgerMod = require('../lib/selfheal/ledger');
const { createCanary } = require('../lib/selfheal/canary');
const { classify, explain } = require('../lib/selfheal/classify');

const KEY_ERR = 'vidrock: decrypt failed on all 2 server(s) for 1: Unsupported state or unable to authenticate data';

function freshKeys() {
    delete require.cache[require.resolve('../lib/selfheal/keys')];
    return require('../lib/selfheal/keys');
}

function useStore(s) { stores._setStore(s); ledgerMod._reset(); return s; }

function deferred() { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; }

test('race: a canary key heal during a request-path key heal counts one failure once', async () => {
    const store = useStore(stores.openStore(':memory:'));
    const keys = freshKeys();
    const L = ledgerMod.ledger();
    const gate = deferred();
    let extracts = 0; let fallbacks = 0;
    // The request-path run: the bundle has no key, so it falls back to one
    // host rediscover, which writes the ledger itself (upstreamBase
    // triggerRediscover recordFail kind=host).
    const opts = {
        extract: async () => { extracts++; await gate.p; return null; },
        verify: async () => true,
        fallback: async () => { fallbacks++; L.recordFail('vidrock', { kind: 'host', result: 'none' }); return { applied: false }; },
    };
    for (let i = 0; i < keys.KEY_STREAK - 1; i++) assert.equal(keys.noteKeyFail('vidrock', opts), null);
    const run = keys.noteKeyFail('vidrock', opts);
    assert.ok(run, 'the 3rd key failure started the request-path run');

    const canary = createCanary({
        providers: () => [{ name: 'vidrock', enabled: true, resolve: async () => { throw new Error(KEY_ERR); } }],
        store, classify: (i) => classify(i), explain,
        // registry.healNow key branch
        heal: async (name) => { const ok = await keys.healNow(name, opts); return { applied: ok === true || ok === 'host' }; },
        recordOutcome: () => {}, log: () => {}, ledger: L,
    });
    const tick = canary.tick();
    await new Promise((r) => setImmediate(r));
    gate.resolve();
    await Promise.all([run, tick]);

    assert.equal(extracts, 1, 'one key run');
    assert.equal(fallbacks, 1, 'one host fallback');
    const row = L.get('vidrock');
    assert.equal(row.failed, 1, `one underlying failure counted once (ledger failed=${row.failed}, attempts=${row.attempts})`);
    assert.equal(row.attempts, 1);
});

test('race: a rejected key (no fallback) is recorded once by the run, the joined canary adds nothing', async () => {
    const store = useStore(stores.openStore(':memory:'));
    const keys = freshKeys();
    const L = ledgerMod.ledger();
    const gate = deferred();
    const opts = { extract: async () => { await gate.p; return { key: 'k1' }; }, verify: async () => false };
    keys.noteKeyFail('vidrock', opts); keys.noteKeyFail('vidrock', opts);
    const run = keys.noteKeyFail('vidrock', opts);
    const canary = createCanary({
        providers: () => [{ name: 'vidrock', enabled: true, resolve: async () => { throw new Error(KEY_ERR); } }],
        store, classify: (i) => classify(i), explain,
        heal: async (name) => { const ok = await keys.healNow(name, opts); return { applied: ok === true || ok === 'host' }; },
        recordOutcome: () => {}, log: () => {}, ledger: L,
    });
    const tick = canary.tick();
    await new Promise((r) => setImmediate(r));
    gate.resolve();
    await Promise.all([run, tick]);
    const row = L.get('vidrock');
    assert.equal(row.failed, 1);
    assert.equal(row.attempts, 1);
    assert.equal(row.kind, 'key');
});

test('restart: a fresh keys module (and ledger cache) keeps the key heal back-off', async () => {
    const file = path.join(tmp, 'restart.db');
    fs.rmSync(file, { force: true });
    useStore(stores.openStore(file));
    let keys = freshKeys();
    let extracts = 0;
    const opts = { extract: async () => { extracts++; return { key: 'k1' }; }, verify: async () => false };
    keys.noteKeyFail('vidrock', opts); keys.noteKeyFail('vidrock', opts);
    assert.equal(await keys.noteKeyFail('vidrock', opts), false);
    assert.equal(extracts, 1);
    const before = ledgerMod.ledger().get('vidrock');
    assert.equal(before.failed, 1);
    assert.ok(Number(before.next_allowed_at) > Date.now(), 'back-off set');

    // Restart: new store connection to the same file, fresh module state.
    useStore(stores.openStore(file));
    keys = freshKeys();
    for (let i = 0; i < keys.KEY_STREAK; i++) assert.equal(keys.noteKeyFail('vidrock', opts), null);
    assert.equal(await keys.healNow('vidrock', opts), false);
    assert.equal(extracts, 1, 'no key run inside the persisted back-off');
});

test('repeated key heal failures back off 30 min doubling and reach quarantine', async () => {
    const store = useStore(stores.openStore(':memory:'));
    let t = Date.UTC(2026, 11, 19, 12);
    const L = ledgerMod.createLedger({ store, now: () => t, log: () => {} });
    const keys = freshKeys();
    keys._setLedger(L);
    let extracts = 0;
    const opts = { extract: async () => { extracts++; return { key: 'k1' }; }, verify: async () => false };
    for (let i = 1; i <= ledgerMod.QUARANTINE_AFTER; i++) {
        assert.equal(await keys.healNow('vidrock', opts), false);
        assert.equal(extracts, i);
        const r = L.get('vidrock');
        assert.equal(r.failed, i);
        assert.equal(Number(r.next_allowed_at) - t, ledgerMod.backoffMs(i));
        // Inside the back-off: no run.
        assert.equal(await keys.healNow('vidrock', opts), false);
        assert.equal(extracts, i);
        t = Number(r.next_allowed_at);
    }
    assert.equal(L.get('vidrock').state, 'quarantined');
    assert.equal(L.isQuarantined('vidrock'), true);
});

test('a key adopted is recorded applied (healing), one attempt; next try after 30 min', async () => {
    const store = useStore(stores.openStore(':memory:'));
    let t = Date.UTC(2026, 11, 19, 12);
    const L = ledgerMod.createLedger({ store, now: () => t, log: () => {} });
    const keys = freshKeys();
    keys._setLedger(L);
    require('../utils/upstreamBase')._reset();
    const opts = { extract: async () => ({ key: 'k-new' }), verify: async () => true };
    assert.equal(await keys.healNow('vidrock', opts), true);
    const r = L.get('vidrock');
    assert.equal(r.state, 'healing');
    assert.equal(r.attempts, 1);
    assert.equal(r.heal_how, 'key:bundle');
    assert.equal(Number(r.next_allowed_at) - t, ledgerMod.BASE_MS);
    assert.equal(await keys.healNow('vidrock', opts), false, 'inside the 30-min wait');
});
