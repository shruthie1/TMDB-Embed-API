'use strict';
// Self-heal routing by failure class (2026-12-19 audit item 1) and the heal
// ledger on the request path (items 2, 3). Prod VM1 2026-12-12..19: vidrift
// ran 103 host rediscovers, 0 adopted, while its own probe said
// `drift rule=unexpected` every time (host fine, parser broke).
// No network: every rediscover is stubbed or has no candidates.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-routing-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'remote.json');
delete process.env.RESOLVE_CONFIG_URL;

const { explain, healRoute, shouldHeal } = require('../lib/selfheal/classify');
const store = require('../utils/store');
const ledgerMod = require('../lib/selfheal/ledger');
const up = require('../utils/upstreamBase');

function fresh(t) {
    const warn = console.warn;
    console.warn = () => {};
    store._setStore(store.openStore(':memory:'));
    ledgerMod._reset();
    up._reset();
    t.after(() => { console.warn = warn; up._reset(); });
}
const info = (name, fn) => ({ name, file: `${name}.js`, functionName: fn });

test('one route per failure class, shared by the request path and the canary', () => {
    const r = (input) => healRoute(explain(input));
    assert.equal(r({ message: 'getaddrinfo ENOTFOUND embed.vidrift.net' }), 'host');
    assert.equal(r({ message: 'vaplayer: no apiToken in player page' }), 'host');
    assert.equal(r({ message: 'timeout after 20000ms' }), 'host');
    assert.equal(r({ message: 'unable to authenticate data' }), 'key');
    assert.equal(r({ message: 'orionStreams parse failed' }), 'drift');
    assert.equal(r({ status: 200, message: 'HTTP 200' }), 'drift');
    assert.equal(r({ status: 404, base: true, hostAlive: true }), 'path');
    assert.equal(r({ message: 'HTTP 429' }), 'wait');
    assert.equal(r({ message: 'HTTP 503' }), 'wait');
    assert.equal(r({ message: 'HTTP 403' }), 'wait');
    // shouldHeal: a heal can help (host, key, path); drift with a live host cannot.
    assert.equal(shouldHeal(explain({ status: 200, message: 'HTTP 200' })), false);
    assert.equal(shouldHeal(explain({ status: 404, base: true, hostAlive: true })), true);
    assert.equal(shouldHeal(explain({ message: 'getaddrinfo ENOTFOUND x' })), true);
});

test('request path: a vidrift drift streak never starts a host rediscover; it records heal-needed drift', (t) => {
    fresh(t);
    const calls = [];
    const real = up.triggerRediscover;
    up.triggerRediscover = (name) => { calls.push(name); return null; };
    t.after(() => { up.triggerRediscover = real; });
    const { _noteUpstream } = require('../providers/registry');
    const mod = require('../providers/vidrift');
    for (let i = 0; i < 2 * up.FAIL_STREAK; i++) {
        _noteUpstream(info('vidrift', 'getVidriftStreams'), mod, 'fail', { tmdbId: '579974' }, new Error('vidrift: orionStreams parse failed'));
    }
    assert.equal(calls.length, 0);
    assert.equal(up.failStreak('vidrift'), 0);
    assert.equal(ledgerMod.ledger().get('vidrift').state, 'drift');
});

test('triggerRediscover: a failed run is persisted with back-off, resets the host streak, and blocks the next run after a restart', async (t) => {
    fresh(t);
    up._setDeps({ fetch: async () => { throw new Error('no network in tests'); } });
    const opts = { seed: 'https://s.example', verify: async () => false };
    for (let i = 0; i < 4; i++) up.noteFail('p');
    const a = up.triggerRediscover('p', opts);
    assert.ok(a);
    await a;
    const row = ledgerMod.ledger().get('p');
    assert.equal(row.failed, 1);
    assert.equal(row.last_result, 'no-candidate');
    assert.ok(row.next_allowed_at > Date.now() + 29 * 60 * 1000);
    assert.equal(up.failStreak('p'), 0, 'a failed run resets the host streak');
    // Restart: the ledger's in-memory cache is gone, its row is kept in the
    // store. (up._reset() is the test seam that also blanks the ledger.)
    ledgerMod._reset();
    assert.equal(up.triggerRediscover('p', opts), null);
    // Back-off over: the run is allowed again.
    store.getStore().healLedgerPut({ provider: 'p', next_allowed_at: Date.now() - 1 });
    ledgerMod._reset();
    const b = up.triggerRediscover('p', opts);
    assert.ok(b);
    await b;
    assert.equal(ledgerMod.ledger().get('p').failed, 2);
});

test('triggerRediscover: an applied host is healing (not ok) until a request on it succeeds', async (t) => {
    fresh(t);
    up._setDeps({ fetch: async () => { throw new Error('no network in tests'); } });
    const r = await up.triggerRediscover('q', { seed: 'https://s.example', extra: ['https://new.example'], verify: async (u) => u === 'https://new.example' });
    assert.equal(r.applied, 'https://new.example');
    assert.equal(ledgerMod.ledger().get('q').state, 'healing');
    up.noteOk('q');
    assert.equal(ledgerMod.ledger().get('q').state, 'ok');
    assert.equal(ledgerMod.ledger().get('q').last_result, 'verified:request');
});

test('quarantine takes a provider out of the request fan-out; the canary still sees it enabled', (t) => {
    fresh(t);
    const registry = require('../providers/registry');
    assert.equal(registry.getProvider('showsst').enabled, true);
    const L = ledgerMod.ledger();
    for (let i = 0; i < ledgerMod.QUARANTINE_AFTER; i++) L.recordFail('showsst', { kind: 'host', result: 'none' });
    const p = registry.getProvider('showsst');
    assert.equal(p.enabled, false);
    assert.equal(p.quarantined, true);
    assert.equal(registry.listProviders().find((x) => x.name === 'showsst').enabled, true, 'canary pick list keeps it');
    L.recordOk('showsst', 'canary-pass');
    assert.equal(registry.getProvider('showsst').enabled, true);
});

// Prod VM1 2026-12-12..19: the vidrift streak that started 103 rediscovers
// had only 2 classified errors behind it; the rest were empty answers on its
// own validation title (RRR 579974) while the host answered. The canary calls
// that `drift rule=empty`; the request path now agrees.
test('request path: empty answers on the validation title are drift, not a host streak', (t) => {
    fresh(t);
    const calls = [];
    const real = up.triggerRediscover;
    up.triggerRediscover = (name) => { calls.push(name); return null; };
    t.after(() => { up.triggerRediscover = real; });
    const { _noteUpstream } = require('../providers/registry');
    const mod = require('../providers/vidrift');
    for (let i = 0; i < 2 * up.FAIL_STREAK; i++) _noteUpstream(info('vidrift', 'getVidriftStreams'), mod, 'empty', { tmdbId: '579974' });
    assert.equal(calls.length, 0);
    assert.equal(up.failStreak('vidrift'), 0);
    const row = ledgerMod.ledger().get('vidrift');
    assert.equal(row.state, 'drift');
    assert.equal(row.failed, 0);
});

test('an HTML page where an API answer was expected is a host signal (parked domain), not drift', () => {
    assert.deepEqual(explain({ message: 'onetouchtv: upstream body is not ciphertext (html, 47 chars)' }), { kind: 'host', rule: 'html' });
    assert.deepEqual(explain({ message: "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON" }), { kind: 'host', rule: 'html' });
    // A Cloudflare challenge page stays blocked.
    assert.equal(explain({ message: 'HTTP 403 <!DOCTYPE html> Just a moment...' }).kind, 'blocked');
});
