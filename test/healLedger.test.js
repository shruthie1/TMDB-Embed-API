'use strict';
// Heal ledger (2026-12-19 self-heal audit items 2, 3, 7): one persisted row
// per provider with heal attempts, last result, next allowed time,
// exponential back-off and quarantine. Prod 2026-12-12..19: 151 rediscover
// runs, 1 adopt; the cooldown was a fixed 30 min held in memory.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createLedger, backoffMs, QUARANTINE_AFTER } = require('../lib/selfheal/ledger');
const { openStore } = require('../utils/store');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function setup(store = openStore(':memory:'), opts = {}) {
    let t = Date.UTC(2026, 11, 19, 12);
    const lines = [];
    const ledger = createLedger({ store, now: () => t, log: (l) => lines.push(l), ...opts });
    return { ledger, store, lines, advance: (ms) => { t += ms; }, now: () => t };
}

test('back-off doubles from 30 min and caps at 24 h', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(backoffMs),
        [30 * MIN, HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR, 16 * HOUR, 24 * HOUR, 24 * HOUR]);
    assert.equal(QUARANTINE_AFTER, 6);
});

test('a failed heal sets the next allowed time; inside it no attempt is allowed', () => {
    const s = setup();
    assert.equal(s.ledger.canAttempt('vidrift'), true);
    const r = s.ledger.recordFail('vidrift', { kind: 'host', result: 'none' });
    assert.equal(r.failed, 1);
    assert.equal(r.attempts, 1);
    assert.equal(r.state, 'failing');
    assert.equal(r.next_allowed_at, s.now() + 30 * MIN);
    assert.equal(s.ledger.canAttempt('vidrift'), false);
    s.advance(30 * MIN);
    assert.equal(s.ledger.canAttempt('vidrift'), true);
    const r2 = s.ledger.recordFail('vidrift', { kind: 'host', result: 'none' });
    assert.equal(r2.next_allowed_at, s.now() + HOUR);
});

test('the ledger survives a restart (file-backed store, new ledger instance)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
    const file = path.join(dir, 'learning.sqlite');
    const a = setup(openStore(file));
    a.ledger.recordFail('vidrift', { kind: 'host', result: 'none', error: 'no candidate' });
    a.store.close();
    const b = setup(openStore(file));
    const row = b.ledger.get('vidrift');
    assert.equal(row.failed, 1);
    assert.equal(row.last_result, 'none');
    assert.equal(row.last_error, 'no candidate');
    assert.equal(b.ledger.canAttempt('vidrift'), false);
    b.store.close();
});

test('six failed heals quarantine the provider; one verified pass brings it back and resets', () => {
    const s = setup();
    for (let i = 1; i < QUARANTINE_AFTER; i++) {
        s.ledger.recordFail('nexus', { kind: 'down', result: 'reverify-failed' });
        assert.equal(s.ledger.isQuarantined('nexus'), false, `after ${i}`);
    }
    const q = s.ledger.recordFail('nexus', { kind: 'down', result: 'reverify-failed' });
    assert.equal(q.state, 'quarantined');
    assert.equal(s.ledger.isQuarantined('nexus'), true);
    assert.ok(s.lines.some((l) => /^\[heal\] nexus quarantine after 6 failed heals/.test(l)), s.lines.join('\n'));
    // A request-path success cannot release it: only a verified check can.
    s.ledger.recordOk('nexus', 'request');
    assert.equal(s.ledger.isQuarantined('nexus'), true);
    const ok = s.ledger.recordOk('nexus', 'canary-pass');
    assert.equal(ok.state, 'ok');
    assert.equal(ok.failed, 0);
    assert.equal(ok.next_allowed_at, null);
    assert.equal(ok.quarantined_at, null);
    assert.equal(s.ledger.isQuarantined('nexus'), false);
    assert.ok(s.lines.some((l) => /^\[heal\] nexus released from quarantine/.test(l)));
});

test('a real request hit after the failure streak started resets the streak (no quarantine on a canary false negative)', () => {
    const s = setup();
    // kind host: drift no longer counts at all (review 2026-12-19 finding 5).
    for (let i = 0; i < 5; i++) s.ledger.recordFail('castletv', { kind: 'host', result: 'reverify-failed' });
    s.advance(MIN);
    s.store.saveProviderHealth('castletv', { last_ok_at: s.now() });
    s.advance(MIN);
    const r = s.ledger.recordFail('castletv', { kind: 'host', result: 'reverify-failed' });
    assert.equal(r.failed, 1);
    assert.notEqual(r.state, 'quarantined');
});

test('netmirror and mapple (never canaried) are never quarantined: nothing could release them', () => {
    const s = setup();
    for (let i = 0; i < 10; i++) s.ledger.recordFail('mapple', { kind: 'host', result: 'none' });
    assert.equal(s.ledger.isQuarantined('mapple'), false);
    assert.equal(s.ledger.get('mapple').failed, 10);
});

test('drift is recorded as heal-needed once; it counts no heal and writes no row per request', () => {
    const s = setup();
    let puts = 0;
    const real = s.store.healLedgerPut;
    s.store.healLedgerPut = (row) => { puts++; return real(row); };
    for (let i = 0; i < 5; i++) s.ledger.noteDrift('vidrift', { rule: 'unexpected', error: 'orion parse' });
    assert.equal(puts, 1);
    const r = s.ledger.get('vidrift');
    assert.equal(r.state, 'drift');
    assert.equal(r.failed, 0);
    assert.equal(r.attempts, 0);
});

test('an applied heal is healing, not ok, until a rerun passes', () => {
    const s = setup();
    s.ledger.recordFail('showsst', { kind: 'host', result: 'none' });
    const h = s.ledger.recordApplied('showsst', { how: 'host:redirect' });
    assert.equal(h.state, 'healing');
    assert.equal(h.attempts, 2);
    assert.equal(h.last_result, 'applied');
    const ok = s.ledger.recordOk('showsst', 'request');
    assert.equal(ok.state, 'ok');
    assert.equal(ok.last_result, 'verified:request');
});

test('a throttle wait does not count toward quarantine and waits for the window', () => {
    const s = setup();
    const until = s.now() + 3 * HOUR;
    const r = s.ledger.recordWait('nexus', { until });
    assert.equal(r.state, 'throttled');
    assert.equal(r.failed, 0);
    assert.equal(r.next_allowed_at, until);
    // No known window: the back-off of consecutive waits (30 min, 1 h, ...).
    const r2 = s.ledger.recordWait('nexus', {});
    assert.equal(r2.next_allowed_at, s.now() + HOUR);
});

test('snapshot lists every provider row and the quarantined names', () => {
    const s = setup();
    for (let i = 0; i < QUARANTINE_AFTER; i++) s.ledger.recordFail('hubcloud', { kind: 'host', result: 'reverify-failed' });
    s.ledger.noteDrift('vidrift', { rule: 'unexpected' });
    const v = s.ledger.snapshot();
    assert.deepEqual(v.quarantined, ['hubcloud']);
    assert.equal(v.providers.hubcloud.state, 'quarantined');
    assert.equal(v.providers.hubcloud.failedHeals, QUARANTINE_AFTER);
    assert.equal(typeof v.providers.hubcloud.nextAllowedAt, 'string');
    assert.equal(v.providers.vidrift.state, 'drift');
});

test('JSON fallback backend keeps the same ledger calls', () => {
    const s = setup(openStore(':memory:', { backend: 'json' }));
    s.ledger.recordFail('vidrift', { kind: 'host', result: 'none' });
    assert.equal(s.store.healLedgerGet('vidrift').failed, 1);
    assert.equal(s.store.healLedgerAll().length, 1);
});
