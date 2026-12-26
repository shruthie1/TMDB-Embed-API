'use strict';
// Client self-heal S6 (spec 5.2): /api/admin/repairs*, the JSON-only guard,
// accept, reject and undo, and the Attention rows on /api/admin/heals.
const { test } = require('node:test');
const a = require('node:assert/strict');
const adminAuth = require('./_adminAuth').setupAdminAuth();
const express = require('express');
const { harness, NEW, WAS, MAPPLE } = require('./_deviceRepairHarness');
const dr = require('../lib/selfheal/deviceRepair');
const history = require('../lib/selfheal/history');

const STATUSES = new Set(['applied', 'replaced', 'expired', 'undone']);

async function setup(mode = 'review') {
    const h = harness({ mode });
    dr._use(h.repairs);
    const registry = { listProviders: () => [{ name: 'mapple', enabled: true }, { name: 'vaplayer', enabled: true }] };
    const hist = { start() {}, flush() {}, providerWindows: () => ({}), emptyWindow: () => ({}), recentErrors: () => [], timeseries: () => [], onCall: () => () => {} };
    const e = express();
    e.use(express.json());
    require('../routes/admin').registerAdminRoutes(e, { registry, store: h.store, history: hist, startHistory: false });
    const server = e.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (p) => fetch(base + p, { headers: adminAuth.headers() });
    const post = (p, body, type = 'application/json') => fetch(base + p, { method: 'POST', headers: { ...adminAuth.headers(), 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return { h, base, get, post, close: () => { server.closeAllConnections?.(); server.close(); dr._use(null); h.close(); } };
}

test('GET /api/admin/repairs needs a session and answers mode, alerts, pending, shared, history', async () => {
    const s = await setup();
    try {
        a.equal((await fetch(`${s.base}/api/admin/repairs`)).status, 401);
        s.h.alert();
        s.h.report('192.0.2.10');
        const r = await s.get('/api/admin/repairs');
        a.equal(r.status, 200);
        a.equal(r.headers.get('cache-control'), 'no-store');
        const j = await r.json();
        a.equal(j.mode, 'review');
        a.equal(j.alerts.length, 1);
        a.equal(j.alerts[0].severity, 'act');
        a.equal(j.pending.length, 1);
        a.deepEqual(j.pending[0].paths, NEW);
        a.deepEqual(j.pending[0].was, WAS);
        a.equal(j.shared.length, 0);
        a.ok(Array.isArray(j.history));
    } finally { s.close(); }
});

test('POST actions are JSON only and check the id', async () => {
    const s = await setup();
    try {
        a.equal((await s.post('/api/admin/repairs/accept', 'id=x', 'application/x-www-form-urlencoded')).status, 415);
        a.equal((await s.post('/api/admin/repairs/accept', { id: '../x' })).status, 400);
        a.equal((await s.post('/api/admin/repairs/accept', { id: 'dr-000000000000' })).status, 404);
        a.equal((await s.post('/api/admin/repairs/nope', { id: 'dr-000000000000' })).status, 404);
    } finally { s.close(); }
});

test('accept shares a pending set at once (1 reporter), undo puts the old value back and blocks it', async () => {
    const s = await setup();
    try {
        s.h.report('192.0.2.10');
        const id = (await (await s.get('/api/admin/repairs')).json()).pending[0].id;
        const acc = await s.post('/api/admin/repairs/accept', { id });
        a.equal(acc.status, 200);
        a.equal((await acc.json()).state, 'shared');
        a.equal(s.h.served().sessionPath, NEW.sessionPath);
        let j = await (await s.get('/api/admin/repairs')).json();
        a.equal(j.shared.length, 1);
        a.equal(j.shared[0].decidedBy, `admin:${adminAuth.user}`);
        a.ok(j.history.some((x) => x.status === 'applied' && /^device-repair admin-accepted/.test(x.how)));
        a.equal((await s.post('/api/admin/repairs/accept', { id })).status, 409, 'already shared');
        const und = await s.post('/api/admin/repairs/undo', { id });
        a.equal(und.status, 200);
        const uj = await und.json();
        a.equal(uj.restored.sessionPath, MAPPLE.sessionPath);
        a.equal(s.h.served().sessionPath, MAPPLE.sessionPath);
        a.equal(history.history().blocked('mapple', 'sessionPath', NEW.sessionPath), true);
        j = await (await s.get('/api/admin/repairs')).json();
        a.equal(j.shared.length, 0);
        a.ok(j.history.every((x) => STATUSES.has(x.status)));
        a.ok(j.history.some((x) => x.status === 'undone'));
    } finally { s.close(); }
});

test('reject marks the set rejected and refuses its values for 30 days', async () => {
    const s = await setup('auto');
    try {
        s.h.report('192.0.2.10');
        const id = (await (await s.get('/api/admin/repairs')).json()).pending[0].id;
        const rej = await s.post('/api/admin/repairs/reject', { id });
        a.equal(rej.status, 200);
        a.equal(history.history().blocked('mapple', 'sessionPath', NEW.sessionPath), true);
        a.equal(history.history().blocked('mapple', 'encryptPath', NEW.encryptPath), true);
        s.h.alert();
        s.h.report('198.51.100.20');
        a.equal(s.h.served().sessionPath, MAPPLE.sessionPath);
        const j = await (await s.get('/api/admin/repairs')).json();
        a.equal(j.pending.length, 0);
        a.ok(history.history().list({ provider: 'mapple' }).every((x) => STATUSES.has(x.status)));
    } finally { s.close(); }
});

test('GET /api/admin/heals carries the app alert and the pending repair as Attention rows', async () => {
    const s = await setup();
    try {
        s.h.alert();
        s.h.report('192.0.2.10');
        const j = await (await s.get('/api/admin/heals')).json();
        a.equal(j.apps.mode, 'review');
        const rows = j.apps.rows;
        a.equal(rows.length, 2);
        const al = rows.find((x) => x.kind === 'alert');
        a.equal(al.severity, 'act');
        a.equal(al.provider, 'mapple');
        a.match(al.text, /^Apps: mapple fails at session \(HTTP 403\) on 2 networks/);
        const p = rows.find((x) => x.kind === 'repair');
        a.equal(p.severity, 'act');
        a.match(p.action, /Accept or Reject/);
        a.match(p.text, /sessionPath/);
    } finally { s.close(); }
});

test('the provider detail carries the app repairs block', async () => {
    const s = await setup();
    try {
        s.h.report('192.0.2.10');
        const j = await (await s.get('/api/admin/providers/mapple')).json();
        a.equal(j.repairs.app.mode, 'review');
        a.equal(j.repairs.app.pending.length, 1);
        a.equal(j.repairs.app.deviceFields.includes('sessionPath'), true);
    } finally { s.close(); }
});
