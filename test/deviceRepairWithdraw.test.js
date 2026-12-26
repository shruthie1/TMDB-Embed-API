'use strict';
// Client self-heal S4 (spec 4.7, 4.8): automatic withdrawal on app failures
// at a repaired step, with no 30-day block, and the daily renewal.
const { test } = require('node:test');
const a = require('node:assert/strict');
const { harness, NEW, MAPPLE } = require('./_deviceRepairHarness');
const up = require('../utils/upstreamBase');
const history = require('../lib/selfheal/history');

const HOUR = 3600000;
function shareNew(h) {
    h.alert();
    h.report('192.0.2.10');
    h.report('198.51.100.20');
    const [r] = h.repairs.list().all;
    a.equal(r.state, 'shared');
    h.advance(HOUR); // past the hourly ingest gate of the alert senders
    return r;
}

test('3 errors from 2 nets in 2 h at a repaired step withdraw it, with no block', () => {
    const h = harness({ autoProof: true });
    try {
        const r = shareNew(h);
        h.fail('192.0.2.1', 'encrypt', 404);
        h.fail('192.0.2.2', 'encrypt', 404);
        a.equal(h.served().encryptPath, NEW.encryptPath, '2 errors are not enough');
        h.fail('198.51.100.1', 'encrypt', 404);
        a.equal(h.served().encryptPath, MAPPLE.encryptPath);
        a.equal(h.served().sessionPath, MAPPLE.sessionPath, 'the whole set goes');
        const row = h.repairs.list().all.find((x) => x.id === r.id);
        a.equal(row.state, 'withdrawn');
        const rows = history.history().list({ provider: 'mapple' }).filter((x) => x.status === 'expired');
        a.equal(rows.length, 2);
        a.ok(rows.every((x) => /^withdrawn: 3 app failures/.test(x.how)));
        a.equal(history.history().blocked('mapple', 'encryptPath', NEW.encryptPath), false, 'a site outage must not ban the value');
    } finally { h.close(); }
});

test('errors from 1 net never withdraw; the alert shows instead', () => {
    const h = harness({ autoProof: true });
    try {
        shareNew(h);
        h.fail('192.0.2.1', 'encrypt', 404);
        h.fail('192.0.2.2', 'encrypt', 404);
        h.fail('192.0.2.3', 'encrypt', 404);
        a.equal(h.served().encryptPath, NEW.encryptPath);
        const al = h.repairs.alerts().find((x) => x.step === 'encrypt');
        a.equal(al.severity, 'watch');
    } finally { h.close(); }
});

test('errors at an unrepaired step, or with ok from 2 nets in the window, do not withdraw', () => {
    const h = harness({ autoProof: true });
    try {
        shareNew(h);
        h.fail('192.0.2.1', 'master', 404);
        h.fail('192.0.2.2', 'master', 404);
        h.fail('198.51.100.1', 'master', 404);
        a.equal(h.served().encryptPath, NEW.encryptPath);
        h.ok('203.0.113.1');
        h.ok('198.51.100.60');
        h.fail('192.0.2.5', 'encrypt', 404);
        h.fail('192.0.2.6', 'encrypt', 404);
        h.fail('198.51.100.5', 'encrypt', 404);
        a.equal(h.served().encryptPath, NEW.encryptPath);
    } finally { h.close(); }
});

test('renewal: ok from 2 nets in the last 24 h re-verifies the live repair with no new history row', () => {
    const h = harness({ autoProof: true });
    try {
        shareNew(h);
        const before = up.getField('mapple', 'sessionPath').verifiedAt;
        const rows = history.history().list({ provider: 'mapple' }).length;
        h.ok('203.0.113.1');
        h.ok('198.51.100.60');
        const wait = Date.now() + 5;
        while (Date.now() < wait) { /* let the wall clock move */ }
        a.equal(h.repairs.tick().renewed, 1);
        a.ok(up.getField('mapple', 'sessionPath').verifiedAt > before);
        a.equal(history.history().list({ provider: 'mapple' }).length, rows);
    } finally { h.close(); }
});

test('renewal: no ok in 24 h, no renewal', () => {
    const h = harness({ autoProof: true });
    try {
        shareNew(h);
        h.advance(25 * HOUR);
        a.equal(h.repairs.tick().renewed, 0);
    } finally { h.close(); }
});
