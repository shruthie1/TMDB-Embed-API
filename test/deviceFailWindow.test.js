'use strict';
// Client self-heal S1 (spec 5.1): device_fail_window rows, the hourly gate in
// ingest, the net count, the 14-day prune, note parsing for old APKs, and the
// alert rule.
const { test } = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
const { openStore, _setStore } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');
const dr = require('../lib/selfheal/deviceRepair');

const HOUR = 3600000;
const T0 = 1766730000000 - (1766730000000 % HOUR) + 60000;

test('parseFailNote reads the 2026-12 StepException notes of old APKs', () => {
    a.deepEqual(dr.parseFailNote('mapple session: HTTP 403 {"success":false}'), { step: 'session', code: 403, cls: 'path' });
    a.deepEqual(dr.parseFailNote('mapple encrypt: HTTP 404'), { step: 'encrypt', code: 404, cls: 'path' });
    a.deepEqual(dr.parseFailNote('mapple session: HTTP 429'), { step: 'session', code: 429, cls: 'rate' });
    a.deepEqual(dr.parseFailNote('mapple watch: HTTP 503'), { step: 'watch', code: 503, cls: 'down' });
    a.deepEqual(dr.parseFailNote('mapple session: HTTP 403 Just a moment...'), { step: 'session', code: 403, cls: 'blocked' });
    a.deepEqual(dr.parseFailNote('vaplayer va_src: HTTP 405'), { step: 'va_src', code: 405, cls: 'path' });
    a.deepEqual(dr.parseFailNote('mapple media: timeout'), { step: 'media', code: 0, cls: 'down' });
    a.deepEqual(dr.parseFailNote('something else entirely'), { step: 'other', code: 0, cls: 'other' });
    a.deepEqual(dr.parseFailNote(null), { step: 'other', code: 0, cls: 'other' });
});

function setup() {
    const store = openStore(':memory:');
    _setStore(store);
    let t = T0;
    const repairs = dr.createDeviceRepair({ store: () => store, now: () => t, log: () => {} });
    const ingest = createEventIngest({ store: () => store, now: () => t, log: () => {}, timer: false,
        knownProvider: () => true, repairs });
    let n = 0;
    const send = (ip, ev, { shared = false } = {}) => ingest(parseBatch({ v: 1, app: '1.2.108', events: [{ id: `evt-${String(++n).padStart(8, '0')}`, at: t, kind: 'provider', provider: 'mapple', ...ev }] }, { now: t }), { ip, shared });
    return { store, repairs, send, at: (x) => { t = x; } };
}
const err403 = { outcome: 'error', note: 'mapple session: HTTP 403 Forbidden' };

test('one device adds at most one row event per hour (the ingest gate)', () => {
    const { store, repairs, send } = setup();
    for (let i = 0; i < 5; i++) send('192.0.2.10', err403);
    const rows = store.deviceFailSince(0);
    a.equal(rows.length, 1);
    a.equal(rows[0].events, 1);
    a.equal(rows[0].nets, 1);
    a.equal(rows[0].step, 'session');
    a.equal(rows[0].cls, 'path');
    a.equal(rows[0].code, 403);
    a.equal(repairs.alerts().length, 0);
});

test('nets: two addresses in one /24 are one net; relayed (x-vercel-id) requests are no net and no event', () => {
    const { store, send } = setup();
    send('192.0.2.10', err403);
    send('192.0.2.11', err403);
    send('203.0.113.5', err403, { shared: true });
    send('198.51.100.7', err403, { shared: true });
    const r = store.deviceFailSince(0)[0];
    a.equal(r.events, 2);
    a.equal(r.nets, 1);
});

test('alert: 3 errors from 2 nets is act; from 1 net is watch; 2 ok from 2 nets clear it', () => {
    const s = setup();
    s.send('192.0.2.10', err403);
    s.send('192.0.2.11', err403);
    s.send('192.0.2.12', err403);
    let al = s.repairs.alerts();
    a.equal(al.length, 1);
    a.equal(al[0].severity, 'watch');
    s.send('198.51.100.7', err403);
    al = s.repairs.alerts();
    a.equal(al[0].severity, 'act');
    a.equal(al[0].provider, 'mapple');
    a.equal(al[0].step, 'session');
    a.equal(al[0].code, 403);
    a.equal(al[0].nets, 2);
    a.equal(al[0].errors, 4);
    a.match(al[0].text, /^Apps: mapple fails at session \(HTTP 403\) on 2 networks/);
    a.ok(al[0].since >= T0);
    s.send('203.0.113.1', { outcome: 'ok' });
    a.equal(s.repairs.alerts().length, 1, 'one ok is not enough');
    s.send('203.0.113.2', { outcome: 'ok' });
    a.equal(s.repairs.alerts().length, 1, 'two ok from one net are not enough');
    s.send('198.51.100.60', { outcome: 'ok' });
    a.equal(s.repairs.alerts().length, 0);
});

test('alert: errors older than 6 h no longer count; the window spans hours', () => {
    const s = setup();
    s.send('192.0.2.10', err403);
    s.at(T0 + HOUR);
    s.send('192.0.2.10', err403);
    s.at(T0 + 2 * HOUR);
    s.send('198.51.100.7', err403);
    a.equal(s.repairs.alerts()[0].severity, 'act');
    s.at(T0 + 9 * HOUR);
    a.equal(s.repairs.alerts().length, 0);
});

test('a provider fail field wins over the note', () => {
    const s = setup();
    s.send('192.0.2.10', { outcome: 'error', note: 'whatever', fail: { step: 'encrypt', code: 404, cls: 'path' } });
    const r = s.store.deviceFailSince(0)[0];
    a.equal(r.step, 'encrypt');
    a.equal(r.code, 404);
});

test('prune keeps 14 days', () => {
    const s = setup();
    s.send('192.0.2.10', err403);
    s.at(T0 + 15 * 24 * HOUR);
    s.send('198.51.100.7', err403);
    s.repairs.prune();
    const rows = s.store.deviceFailSince(0);
    a.equal(rows.length, 1);
    a.ok(rows[0].hour * HOUR >= T0 + 14 * 24 * HOUR);
});

test('the JSON fallback store keeps the same rows', () => {
    const file = path.join(dir, 'learning.json');
    const store = openStore(file, { backend: 'json' });
    a.equal(store.backend, 'json');
    store.deviceFailAdd({ provider: 'mapple', step: 'session', cls: 'path', code: 403, hour: 5, nets: 1 });
    store.deviceFailAdd({ provider: 'mapple', step: 'session', cls: 'path', code: 403, hour: 5, nets: 2 });
    const r = store.deviceFailSince(0)[0];
    a.equal(r.events, 2);
    a.equal(r.nets, 2);
    store.close();
});
