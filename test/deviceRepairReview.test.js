'use strict';
// Independent review 2026-12-26 (scratchpad heal-review p1, p2, p4, p6): each
// proven defect of the device repair change, as a test.
const { test } = require('node:test');
const a = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { harness, NEW, WAS } = require('./_deviceRepairHarness');
const dr = require('../lib/selfheal/deviceRepair');
const up = require('../utils/upstreamBase');

const HOUR = 3600000;
const rows = (h, state) => h.repairs.list().all.filter((r) => !state || r.state === state);
const rate = (h, ip, o) => h.send(ip, { kind: 'provider', provider: 'mapple', outcome: 'error', note: 'x', fail: { step: 'session', code: 429, cls: 'rate' } }, o);

function acceptNew(h) {
    h.report('203.0.113.5');
    const [r] = rows(h, 'pending');
    a.equal(h.repairs.accept(r.id, { by: 'owner' }).ok, true);
    h.advance(HOUR);
    return r.id;
}
function autoShare(h) {
    h.alert();
    h.report('192.0.2.10');
    h.report('198.51.100.20');
    const [r] = rows(h, 'shared');
    a.ok(r, 'auto shared');
    h.advance(HOUR);
    return r.id;
}

// ---- 1. relayed requests and per-network limits ----

test('relayed: requests with x-vercel-id from 3 networks give 0 failure networks and 0 reporters', () => {
    const h = harness({ mode: 'review' });
    try {
        for (const ip of ['192.0.2.1', '198.51.100.1', '203.0.113.1']) h.fail(ip, 'session', 403, { shared: true });
        a.equal(h.store.deviceFailSince(0).length, 0);
        a.deepEqual(h.repairs.alerts(), []);
        for (const ip of ['192.0.2.1', '198.51.100.1', '203.0.113.1']) h.report(ip, NEW, WAS, { shared: true });
        a.deepEqual(rows(h), []);
        // Still stored for analytics: the heal hint (one row per value), status relayed.
        const hints = h.store.deviceHealHints().filter((x) => x.field === 'paths');
        a.equal(hints.length, 1);
        a.equal(hints[0].status, 'relayed');
    } finally { h.close(); }
});

test('relayed: a direct request with a faked x-vercel-id gives 0 networks (real route)', async () => {
    const h = harness({ mode: 'review' });
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    require('../routes/events').registerEventRoutes(app, { rateLimit: (q, s, n) => n(), ingest: h.ingest });
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    let n = 0;
    const post = (addr, ev) => new Promise((res) => {
        const body = JSON.stringify({ v: 1, app: '1.2.109', events: [{ id: `evt-${String(++n).padStart(8, '0')}-relay1`, at: h.now(), ...ev }] });
        const r = http.request({ port: srv.address().port, method: 'POST', path: '/api/events',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': addr, 'x-vercel-id': 'bom1::fake', 'content-length': Buffer.byteLength(body) } },
        (x) => { x.resume(); x.on('end', res); });
        r.end(body);
    });
    try {
        await post('192.0.2.1', { kind: 'provider', provider: 'mapple', outcome: 'error', note: 'mapple session: HTTP 403' });
        await post('198.51.100.1', { kind: 'heal', provider: 'mapple', field: 'paths', paths: NEW, was: WAS, proofTitle: 1 });
        a.equal(h.store.deviceFailSince(0).length, 0);
        a.deepEqual(rows(h), []);
    } finally { srv.close(); h.close(); }
});

test('one IPv6 /64 with many addresses is one network, capped at 4 provider events an hour', () => {
    const h = harness({ mode: 'review' });
    try {
        for (let i = 1; i <= 8; i++) h.fail(`2001:db8:1:2::${i}`);
        const [r] = h.store.deviceFailSince(0);
        a.equal(r.events, 4);
        a.equal(r.nets, 1);
        a.equal(h.repairs.alerts()[0].severity, 'watch');
    } finally { h.close(); }
});

test('one network holds reporter slots in at most 3 candidate sets', () => {
    const h = harness({ mode: 'review' });
    try {
        for (let i = 0; i < 6; i++) h.report(`2001:db8:3::${i + 1}`, { sessionPath: `/api/s${i}`, encryptPath: '/api/e' }, WAS);
        a.equal(rows(h).length, 3);
    } finally { h.close(); }
});

// ---- 2. withdrawal ----

test('an admin-accepted repair is never auto-withdrawn: an admin alert shows instead', () => {
    const h = harness({ mode: 'review' });
    try {
        const id = acceptNew(h);
        h.fail('2001:db8:9:9::1'); h.fail('192.0.2.1'); h.fail('198.51.100.1');
        a.equal(rows(h).find((x) => x.id === id).state, 'shared');
        a.equal(h.served().sessionPath, NEW.sessionPath);
        const al = h.repairs.alerts().find((x) => x.repairId === id);
        a.ok(al, JSON.stringify(h.repairs.alerts()));
        a.equal(al.severity, 'act');
        a.match(al.text, /accepted repair/);
        // Shown once: the plain alert for the same step gives way to it.
        a.equal(h.repairs.alerts().filter((x) => x.step === al.step).length, 1);
        const [row] = require('../lib/selfheal/needs').appRows({ alerts: [al] });
        a.equal(row.state, 'app repair failing');
        a.match(row.action, /accepted repair/);
    } finally { h.close(); }
});

test('an auto-shared repair is withdrawn only by path failures, not rate or captcha', () => {
    const h = harness({ mode: 'auto', autoProof: true });
    try {
        const id = autoShare(h);
        rate(h, '192.0.2.1'); rate(h, '192.0.2.2'); rate(h, '198.51.100.1');
        a.equal(rows(h).find((x) => x.id === id).state, 'shared');
        h.fail('192.0.2.3'); h.fail('192.0.2.4'); h.fail('198.51.100.2');
        a.equal(rows(h).find((x) => x.id === id).state, 'withdrawn');
    } finally { h.close(); }
});

// ---- 3. fake ok events ----

test('ok events from one network do not clear an alert; from 2 networks they do', () => {
    const h = harness({ mode: 'review' });
    try {
        h.alert();
        h.ok('2001:db8:5::1'); h.ok('2001:db8:5::2'); h.ok('2001:db8:5::3');
        a.equal(h.repairs.alerts().length, 1);
        h.ok('203.0.113.9');
        a.equal(h.repairs.alerts().length, 0);
    } finally { h.close(); }
});

test('an ok from one network does not block withdrawal of an auto-shared repair', () => {
    const h = harness({ mode: 'auto', autoProof: true });
    try {
        const id = autoShare(h);
        h.ok('2001:db8:5::1');
        h.fail('192.0.2.1'); h.fail('192.0.2.2'); h.fail('198.51.100.1');
        a.equal(rows(h).find((x) => x.id === id).state, 'withdrawn');
    } finally { h.close(); }
});

test('renewal needs ok from 2 networks', () => {
    const h = harness({ mode: 'review' });
    try {
        acceptNew(h);
        h.ok('2001:db8:5::1'); h.ok('2001:db8:5::2');
        h.advance(2 * HOUR);
        a.equal(h.repairs.tick({ renew: true }).renewed, 0);
        h.ok('203.0.113.9');
        h.advance(HOUR);
        a.equal(h.repairs.tick({ renew: true }).renewed, 1);
    } finally { h.close(); }
});

// ---- 4. rows ----

test('a flood of pending sets never prunes a shared row', () => {
    const h = harness({ mode: 'review' });
    try {
        const id = acceptNew(h);
        for (let i = 0; i < 260; i++) h.report(`2001:db8:${(i + 16).toString(16)}::1`, { sessionPath: `/api/a${i}` }, { sessionPath: WAS.sessionPath });
        h.repairs.tick({ renew: false });
        a.ok(rows(h).find((x) => x.id === id && x.state === 'shared'));
        a.equal(h.served().sessionPath, NEW.sessionPath);
    } finally { h.close(); }
});

test('store prune keeps shared rows (sqlite and json)', () => {
    const { openStore } = require('../utils/store');
    const os = require('node:os');
    const path = require('node:path');
    const fs = require('node:fs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drprune-'));
    for (const s of [openStore(':memory:'), openStore(path.join(dir, 's.json'), { backend: 'json' })]) {
        const base = { provider: 'mapple', paths_json: '{}', was_json: '{}', reporters: 1, conflict: 0, proof_title: 1, first_at: 1, shared_at: null, decided_by: null };
        s.deviceRepairPut({ ...base, id: 'dr-aaaaaaaaaaaa', state: 'shared', last_at: 1 });
        s.deviceRepairPut({ ...base, id: 'dr-bbbbbbbbbbbb', state: 'pending', last_at: 2 });
        s.deviceRepairPut({ ...base, id: 'dr-cccccccccccc', state: 'pending', last_at: 3 });
        s.deviceRepairPrune({ before: 2, max: 1 });
        a.deepEqual(s.deviceRepairList({}).map((r) => r.id).sort(), ['dr-aaaaaaaaaaaa', 'dr-cccccccccccc']);
        s.close();
    }
});

test('a stale set never seen before writes no row', () => {
    const h = harness({ mode: 'review' });
    try {
        h.report('192.0.2.1', NEW, { sessionPath: '/x', encryptPath: '/y' });
        a.deepEqual(rows(h), []);
    } finally { h.close(); }
});

// ---- 5. reporters map ----

test('reporters map holds at most 500 sets, and a flood never evicts a set that has a reporter', () => {
    const h = harness({ mode: 'review' });
    try {
        h.report('192.0.2.10');
        for (let i = 0; i < 700; i++) h.report(`2001:db8:${(i + 16).toString(16)}::1`, { sessionPath: `/api/f${i}` }, { sessionPath: WAS.sessionPath });
        a.ok(h.repairs.stats().candidates <= 500, String(h.repairs.stats().candidates));
        h.report('198.51.100.20');
        const real = rows(h).find((r) => r.id === dr.idOf('mapple', NEW));
        a.equal(real.reporters, 2);
    } finally { h.close(); }
});

// ---- 6. mode off, clock, admin words ----

test('mode off: no renewals', () => {
    const h = harness({ mode: 'review' });
    try {
        acceptNew(h);
        h.ok('203.0.113.9'); h.ok('198.51.100.9');
        h.setMode('off');
        const before = up.getField('mapple', 'sessionPath').expiresAt;
        h.advance(2 * HOUR);
        a.equal(h.repairs.tick({ renew: true }).renewed, 0);
        a.equal(up.getField('mapple', 'sessionPath').expiresAt, before);
    } finally { h.close(); }
});

test('decide uses the injected clock for server heal freshness', () => {
    const h = harness({ mode: 'auto', autoProof: true });
    try {
        up.setField('mapple', 'sessionPath', '/api/ui/server', 'server heal');
        h.advance(25 * HOUR);
        h.alert();
        h.report('192.0.2.10', { sessionPath: '/api/ui/start' }, { sessionPath: WAS.sessionPath });
        h.report('198.51.100.20', { sessionPath: '/api/ui/start' }, { sessionPath: WAS.sessionPath });
        a.equal(rows(h)[0].state, 'shared');
    } finally { h.close(); }
});

// ---- 7. auto acts as review ----

test('DEVICE_REPAIRS=auto acts as review and logs one warning, while AUTO_PROOF is off', () => {
    a.equal(dr.AUTO_PROOF, false);
    const h = harness({ mode: 'auto' });
    try {
        h.alert();
        h.report('192.0.2.10');
        h.report('198.51.100.20');
        a.equal(rows(h)[0].state, 'pending');
        a.equal(h.repairs.mode(), 'review');
        h.repairs.list();
        a.equal(h.logs.filter((l) => /DEVICE_REPAIRS=auto/.test(l)).length, 1);
        a.equal(dr.servedBlock('auto').mode, 'review');
    } finally { h.close(); }
});
