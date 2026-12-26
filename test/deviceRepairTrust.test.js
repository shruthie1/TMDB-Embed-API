'use strict';
// Client self-heal S3 (spec 4.2 to 4.5): who is trusted, when a repair set is
// shared, and when it is held for the admin.
const { test } = require('node:test');
const a = require('node:assert/strict');
const { harness, NEW, WAS, MAPPLE } = require('./_deviceRepairHarness');

const HOUR = 3600000;
const one = (h, state) => h.repairs.list().all.filter((r) => !state || r.state === state);
const status = (h) => h.store.deviceHealHints().filter((x) => x.field === 'paths').map((x) => x.status);

test('1 net is held at 1 reporter, even with an alert', () => {
    const h = harness({ autoProof: true });
    try {
        h.alert();
        h.report('192.0.2.10');
        h.report('192.0.2.11');
        const [r] = one(h);
        a.equal(r.state, 'pending');
        a.equal(r.reporters, 1);
        a.deepEqual(r.paths, NEW);
        a.equal(h.served().sessionPath, MAPPLE.sessionPath);
    } finally { h.close(); }
});

test('2 nets plus an act alert share the set (mode auto)', () => {
    const h = harness({ autoProof: true });
    try {
        h.alert();
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        const [r] = one(h);
        a.equal(r.state, 'shared');
        a.equal(r.reporters, 2);
        a.equal(r.decidedBy, 'auto');
        a.equal(r.live, true);
        a.equal(h.served().sessionPath, NEW.sessionPath);
        a.equal(h.served().encryptPath, NEW.encryptPath);
        const rows = require('../lib/selfheal/history').history().list({ provider: 'mapple' });
        a.equal(rows.filter((x) => x.status === 'applied').length, 2);
        a.ok(rows.every((x) => /^device-repair 2 nets/.test(x.how)), rows.map((x) => x.how).join());
        a.ok(rows.every((x) => /579974/.test(x.proof)));
    } finally { h.close(); }
});

test('2 nets with no alert are held for review', () => {
    const h = harness({ autoProof: true });
    try {
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        const [r] = one(h);
        a.equal(r.state, 'pending');
        a.equal(r.reporters, 2);
        a.equal(h.served().sessionPath, MAPPLE.sessionPath);
    } finally { h.close(); }
});

test('mode review holds even a set that passes every gate; mode off records nothing', () => {
    const h = harness({ mode: 'review' });
    try {
        h.alert();
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        a.equal(one(h)[0].state, 'pending');
        a.equal(h.served().sessionPath, MAPPLE.sessionPath);
        h.setMode('off');
        h.report('203.0.113.9', { sessionPath: '/api/other' }, { sessionPath: MAPPLE.sessionPath });
        a.equal(one(h).length, 1);
        a.equal(h.store.deviceHealHints().find((x) => x.value.includes('/api/other')).status, 'off');
    } finally { h.close(); }
});

test('relayed (x-vercel-id) reports add no reporter and no row', () => {
    const h = harness({ autoProof: true });
    try {
        h.alert();
        h.report('203.0.113.1', NEW, WAS, { shared: true });
        h.report('198.51.100.2', NEW, WAS, { shared: true });
        a.deepEqual(one(h), []);
        h.report('192.0.2.50');
        a.equal(one(h)[0].reporters, 1);
        a.equal(one(h)[0].state, 'pending');
    } finally { h.close(); }
});

test('a stale `was` is not counted and, never seen before, writes no row', () => {
    const h = harness({ autoProof: true });
    try {
        h.alert();
        h.report('192.0.2.10', NEW, { encryptPath: '/api/encrypt', sessionPath: '/api/ui/session' });
        h.report('198.51.100.20', NEW, { encryptPath: '/api/encrypt', sessionPath: '/api/ui/session' });
        a.deepEqual(one(h), []);
        a.deepEqual(status(h), ['stale']);
        a.equal(h.served().sessionPath, MAPPLE.sessionPath);
    } finally { h.close(); }
});

test('a report of the served set is a renewal', () => {
    const h = harness({ autoProof: true });
    try {
        h.report('192.0.2.10', WAS, WAS);
        a.equal(one(h).length, 0);
        a.equal(status(h)[0], 'renewed');
    } finally { h.close(); }
});

test('conflict: a second set for an overlapping field never replaces a live one', () => {
    const h = harness({ autoProof: true });
    try {
        h.alert();
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        const other = { sessionPath: '/api/ui/begin' };
        h.report('192.0.2.30', other, { sessionPath: NEW.sessionPath });
        h.report('198.51.100.40', other, { sessionPath: NEW.sessionPath });
        const b = one(h).find((r) => r.paths.sessionPath === '/api/ui/begin');
        a.equal(b.state, 'conflict');
        a.equal(h.served().sessionPath, NEW.sessionPath);
    } finally { h.close(); }
});

test('conflict: of two pending sets the first to pass is shared, the other is flagged', () => {
    const h = harness({ autoProof: true });
    try {
        const other = { sessionPath: '/api/ui/begin' };
        h.report('192.0.2.10', other, { sessionPath: WAS.sessionPath });
        h.report('192.0.2.10');
        h.alert();
        h.report('198.51.100.20');
        const rows = one(h);
        a.equal(rows.find((r) => r.paths.encryptPath).state, 'shared');
        a.equal(rows.find((r) => r.paths.sessionPath === '/api/ui/begin').state, 'conflict');
    } finally { h.close(); }
});

test('a value an admin undid in the last 30 days is refused', () => {
    const h = harness({ autoProof: true });
    try {
        const hist = require('../lib/selfheal/history').history();
        hist.record({ provider: 'mapple', field: 'sessionPath', status: 'undone', oldValue: NEW.sessionPath, newValue: WAS.sessionPath, how: 'undo by admin' });
        h.alert();
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        a.equal(one(h).length, 0);
        a.equal(status(h)[0], 'refused');
        a.equal(h.served().sessionPath, MAPPLE.sessionPath);
    } finally { h.close(); }
});

test('at most 1 auto-share per provider per 24 h, and a different set within 7 days goes to review', () => {
    const h = harness({ autoProof: true });
    try {
        h.alert();
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        a.equal(one(h)[0].state, 'shared');
        const id = one(h)[0].id;
        a.equal(h.repairs.withdraw(id, 'test').ok, true);
        h.advance(2 * HOUR);
        h.alert();
        const other = { sessionPath: '/api/ui/begin' };
        h.report('192.0.2.60', other, { sessionPath: WAS.sessionPath });
        h.report('198.51.100.60', other, { sessionPath: WAS.sessionPath });
        a.equal(one(h).find((r) => r.paths.sessionPath === '/api/ui/begin').state, 'pending');
        h.advance(3 * 24 * HOUR);
        h.alert();
        const third = { sessionPath: '/api/ui/third' };
        h.report('192.0.2.70', third, { sessionPath: WAS.sessionPath });
        h.report('198.51.100.70', third, { sessionPath: WAS.sessionPath });
        a.equal(one(h).find((r) => r.paths.sessionPath === '/api/ui/third').state, 'pending', 'a different set within 7 days');
    } finally { h.close(); }
});

test('a server-proven heal on the same field fresher than 24 h holds the repair', () => {
    const h = harness({ autoProof: true });
    try {
        require('../utils/upstreamBase').setField('mapple', 'sessionPath', '/api/ui/server', 'server heal');
        h.alert();
        h.report('192.0.2.10', { sessionPath: '/api/ui/start' }, { sessionPath: WAS.sessionPath });
        h.report('198.51.100.20', { sessionPath: '/api/ui/start' }, { sessionPath: WAS.sessionPath });
        a.equal(one(h)[0].state, 'pending');
    } finally { h.close(); }
});

test('reporter networks are never written to the store', () => {
    const h = harness({ autoProof: true });
    try {
        h.alert();
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        const text = JSON.stringify([h.store.deviceRepairList({ limit: 200 }), h.store.deviceFailSince(0)]);
        a.ok(!/192\.0\.2|198\.51\.100/.test(text), text);
    } finally { h.close(); }
});
