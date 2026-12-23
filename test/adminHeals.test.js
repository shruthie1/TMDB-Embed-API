'use strict';
// Admin problems view and heal undo (routes/admin.js /api/admin/heals*,
// lib/selfheal/needs.js). Temp data dir; no real store, no outbound requests.
const { test } = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-heals-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
const adminAuth = require('./_adminAuth').setupAdminAuth();
const express = require('express');
const { openStore, _setStore } = require('../utils/store');
const { humanAction } = require('../lib/selfheal/needs');

test('humanAction names what a human must do', () => {
    a.equal(humanAction({ name: 'x', enabled: false }).severity, 'off');
    a.equal(humanAction({ name: 'x', ledger: { state: 'ok' }, canary: { state: 'ok' } }).severity, 'ok');
    const cf = humanAction({ name: 'x', ledger: { state: 'failing', last_error: 'HTTP 403 Just a moment...' }, canary: { state: 'blocked' } });
    a.equal(cf.severity, 'act');
    a.match(cf.action, /^blocked: Cloudflare/);
    a.match(humanAction({ name: 'x', ledger: { state: 'failing', last_error: 'captcha required' } }).action, /^blocked: captcha/);
    a.match(humanAction({ name: 'x', ledger: { state: 'failing', last_error: 'MPD has DRM' } }).action, /^blocked: DRM/);
    a.match(humanAction({ name: 'nexus', ledger: { state: 'failing', last_error: 'Nexus token HTTP 404' } }).action, /needs new action id: set nexus\.nextAction/);
    const q = humanAction({ name: 'nexus', ledger: { state: 'quarantined', failed: 6, last_error: 'getaddrinfo ENOTFOUND www.moviesnexus.fun' }, canary: { state: 'host', fails: 683 } });
    a.equal(q.severity, 'act');
    a.match(q.action, /^quarantined/);
    a.equal(humanAction({ name: 'x', ledger: { state: 'failing', last_error: 'error code: 1027' } }).severity, 'wait');
    a.equal(humanAction({ name: 'x', ledger: { state: 'throttled' } }).severity, 'wait');
    a.match(humanAction({ name: 'x', ledger: { state: 'drift', last_error: 'unexpected shape' } }).action, /^parser drift/);
    a.equal(humanAction({ name: 'x', ledger: { state: 'healing' } }).severity, 'watch');
});

const NAMES = ['nexus', 'vidrift', 'castletv'];
function app() {
    const store = openStore(':memory:');
    _setStore(store);
    require('../utils/upstreamBase')._reset();
    const cloud = require('../lib/selfheal/cloudConfig');
    cloud.enqueue = () => {};
    const t = Date.now();
    store.healLedgerPut({ provider: 'nexus', state: 'quarantined', kind: 'host', attempts: 9, failed: 6, waits: 0,
        fail_since: t - 3 * 86400000, last_result: 'no-candidate', last_error: 'getaddrinfo ENOTFOUND www.moviesnexus.fun',
        last_attempt_at: t - 3600000, next_allowed_at: t + 3600000, last_ok_at: null, quarantined_at: t - 86400000, heal_how: null });
    store.canaryPut('nexus', { state: 'host', kind: 'host', last_run_at: t - 600000, last_ok_at: t - 4 * 86400000,
        next_due_at: t + 3600000, last_error: 'getaddrinfo ENOTFOUND www.moviesnexus.fun', telugu_ok: null, heal_how: null, heal_at: null, runs: 700, fails: 683 });
    const registry = { listProviders: () => NAMES.map((name) => ({ name, enabled: true })) };
    const hist = { start() {}, flush() {}, providerWindows: () => ({}), emptyWindow: () => ({}), recentErrors: () => [], timeseries: () => [], onCall: () => () => {} };
    const e = express();
    e.use(express.json());
    require('../routes/admin').registerAdminRoutes(e, { registry, store, history: hist, startHistory: false });
    return { e, store };
}
async function listen(e) {
    const server = e.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    return { base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}

test('GET /api/admin/heals shows nexus quarantined with its canary fails and the action', async () => {
    const { e, store } = app();
    const s = await listen(e);
    try {
        a.equal((await fetch(`${s.base}/api/admin/heals`)).status, 401);
        const r = await fetch(`${s.base}/api/admin/heals`, { headers: adminAuth.headers() });
        a.equal(r.status, 200);
        const j = await r.json();
        const n = j.providers.find((p) => p.name === 'nexus');
        a.equal(n.state, 'quarantined');
        a.equal(n.severity, 'act');
        a.equal(n.canaryFails, 683);
        a.equal(n.consecutiveFails, 6);
        a.ok(n.failingSince > 0);
        a.match(n.lastError, /ENOTFOUND/);
        a.match(n.action, /^quarantined/);
        // Problems first.
        a.equal(j.providers[0].name, 'nexus');
    } finally { s.close(); store.close(); }
});

test('POST /api/admin/heals/undo restores the earlier value and shows in the provider history', async () => {
    const { e, store } = app();
    const up = require('../utils/upstreamBase');
    up.setField('vidrift', 'moviePath', '/good/{id}', 'titlepage');
    up.setField('vidrift', 'moviePath', '/bad/{id}', 'titlepage');
    up.setField('castletv', 'key', 'SECRETKEYVALUE0123456789abcdefABCDEF', 'bundle');
    const s = await listen(e);
    try {
        const h = { ...adminAuth.headers(), 'content-type': 'application/json' };
        a.equal((await fetch(`${s.base}/api/admin/heals/undo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
        // A form post (no JSON content type) is refused: no cross-site undo.
        a.equal((await fetch(`${s.base}/api/admin/heals/undo`, { method: 'POST', headers: adminAuth.headers(), body: 'provider=vidrift&field=moviePath' })).status, 415);
        a.equal((await fetch(`${s.base}/api/admin/heals/undo`, { method: 'POST', headers: h, body: JSON.stringify({ provider: 'vidrift', field: 'nothing' }) })).status, 404);
        const r = await fetch(`${s.base}/api/admin/heals/undo`, { method: 'POST', headers: h, body: JSON.stringify({ provider: 'vidrift', field: 'moviePath' }) });
        a.equal(r.status, 200);
        const j = await r.json();
        a.equal(j.ok, true);
        a.equal(j.restored, '/good/{id}');
        a.equal(up.getField('vidrift', 'moviePath').value, '/good/{id}');
        const d = await (await fetch(`${s.base}/api/admin/heals/vidrift`, { headers: adminAuth.headers() })).json();
        a.equal(d.history[0].status, 'undone');
        a.equal(d.history[0].how, `undo by ${adminAuth.user}`);
        a.equal(d.current.find((c) => c.field === 'moviePath').value, '/good/{id}');
        const k = await (await fetch(`${s.base}/api/admin/heals/castletv`, { headers: adminAuth.headers() })).json();
        a.equal(JSON.stringify(k).includes('SECRETKEYVALUE'), false);
        a.match(k.current.find((c) => c.field === 'key').value, /^sha256:/);
        a.equal((await fetch(`${s.base}/api/admin/heals/notaprovider`, { headers: adminAuth.headers() })).status, 404);
    } finally { s.close(); store.close(); }
});
