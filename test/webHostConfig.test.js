'use strict';
// Review F4 (2026-12-29, owner hard rule): the web host follows the admin.
// It reads on/off, admin order, favourites and moved addresses from the
// config the VM serves (GET /api/resolve-config, the same document web and
// APK read), read only, with a short cache. The shipped copy is the fallback.
// An "off" this host has seen holds while our server is down: the last seen
// document stays in memory and in a temp file.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const records = require('../lib/providers/records');
const selfheal = require('../lib/selfheal/config');
const { ownServerIds, vmGapIds } = require('../lib/web/ownStreams');
const { createHostConfig, applyServedConfig } = require('../lib/web/hostConfig');

const SHIPPED_VERSION = records.configVersion;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'host-config-')), 'last-seen.json');

/** A served document as /api/resolve-config sends it (lib/providers/clientDoc.js withProviders). */
function served({ off = [], order = {}, favourite = [], sections = {} } = {}) {
    const providers = records.all().map((r) => ({
        id: r.id, label: r.label, group: r.group, order: order[r.id] ?? null,
        state: off.includes(r.id) ? 'off' : r.state, surfaces: { web: r.surfaces.web, apk: r.surfaces.apk },
        resolveOn: r.resolveOn, needsProxy: r.needsProxy, client: r.client,
        ...(favourite.includes(r.id) ? { favourite: true } : {}),
    }));
    const doc = { version: SHIPPED_VERSION, ttlSec: 300, providers, revision: 'abc' };
    for (const id of off) doc[id] = { ...(doc[id] || {}), enabled: false };
    for (const [id, s] of Object.entries(sections)) doc[id] = { ...(doc[id] || {}), ...s };
    return doc;
}

function fakeFetch(answers) {
    const calls = [];
    const fn = async (url, init) => {
        calls.push({ url: String(url), init: init || {} });
        const a = answers.length > 1 ? answers.shift() : answers[0];
        if (a instanceof Error) throw a;
        return new Response(JSON.stringify(a.body), { status: a.status || 200, headers: { 'content-type': 'application/json' } });
    };
    fn.calls = calls;
    return fn;
}

const learn = { tmdbId: '1', type: 'movie' };
const rows = () => [
    { provider: 'hubcloud', url: 'https://a.example/1.mp4', quality: '1080p', languages: ['tel'], title: 'x' },
    { provider: 'vidout', url: 'https://b.example/2.m3u8', quality: '1080p', languages: ['tel'], title: 'x' },
];
const sortRows = () => require('../lib/pipeline/engineCore').streamsRoutes.sortStreamsCanonically(rows(), learn).map((r) => r.provider);

beforeEach(() => applyServedConfig(null));

test('an admin off, order and favourite on the VM reach the web host', async () => {
    const before = sortRows();
    assert.ok(ownServerIds().has('hubcloud'));
    const fetchImpl = fakeFetch([{ body: served({ off: ['showsst'], order: { [before[1]]: 1 }, favourite: [before[1]] }) }]);
    const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), log: () => {} });
    await hc.refresh();
    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(fetchImpl.calls[0].url, 'http://vm.test/api/resolve-config');
    assert.equal(ownServerIds().has('showsst'), false, 'off server still own');
    assert.equal(records.get('showsst').state, 'off');
    assert.deepEqual(sortRows(), [before[1], before[0]], 'admin favourite and order not applied to the sort');
    assert.equal(hc.current().source, 'served');
});

test('read only: one GET, no body, no credential', async () => {
    const fetchImpl = fakeFetch([{ body: served() }]);
    await createHostConfig({ origin: 'http://vm.test/', fetchImpl, file: tmpFile(), log: () => {} }).refresh();
    const { init } = fetchImpl.calls[0];
    assert.ok(!init.method || init.method === 'GET');
    assert.equal(init.body, undefined);
    assert.equal(JSON.stringify(init.headers || {}).toLowerCase().includes('authorization'), false);
    assert.equal(JSON.stringify(init.headers || {}).toLowerCase().includes('apikey'), false);
});

test('a short cache: one fetch inside the window, a fresh one after it', async () => {
    let t = 1000;
    const fetchImpl = fakeFetch([{ body: served() }]);
    const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), ttlMs: 60000, now: () => t, log: () => {} });
    await hc.refresh();
    await Promise.all([hc.refresh(), hc.refresh()]);
    assert.equal(fetchImpl.calls.length, 1);
    t += 60001;
    await hc.refresh();
    assert.equal(fetchImpl.calls.length, 2);
});

test('off holds with our server down: from memory, then from the temp file on a new instance', async () => {
    let t = 0;
    const file = tmpFile();
    const fetchImpl = fakeFetch([{ body: served({ off: ['hubcloud'] }) }, new Error('connect ECONNREFUSED')]);
    const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl, file, ttlMs: 1000, now: () => t, log: () => {} });
    await hc.refresh();
    assert.equal(ownServerIds().has('hubcloud'), false);
    t += 5000;
    await hc.refresh();
    assert.equal(fetchImpl.calls.length, 2);
    assert.equal(ownServerIds().has('hubcloud'), false, 'off lost when the VM went down');
    assert.equal(hc.current().source, 'memory');

    // A cold start of this host (the module state is gone, /tmp is not).
    applyServedConfig(null);
    const down = fakeFetch([new Error('connect ECONNREFUSED')]);
    const cold = createHostConfig({ origin: 'http://vm.test', fetchImpl: down, file, log: () => {} });
    await cold.refresh();
    assert.equal(ownServerIds().has('hubcloud'), false, 'off lost on a cold start with the VM down');
    assert.equal(cold.current().source, 'file');
});

// Recheck N4: a cold instance with our server down and no data cache entry
// starts from the served config as of the deploy (the build snapshot,
// web/next.config.mjs). Without a snapshot (next dev), the shipped copy.
test('never seen and our server down: the build snapshot, then the first served answer', async () => {
    let t = 0;
    const snapshotFile = tmpFile();
    fs.writeFileSync(snapshotFile, JSON.stringify(served({ off: ['hubcloud'] })));
    const fetchImpl = fakeFetch([new Error('down'), { body: served({ off: ['showsst'] }) }]);
    const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), snapshotFile, ttlMs: 10, now: () => t, log: () => {} });
    await hc.refresh();
    assert.equal(hc.current().source, 'build');
    assert.equal(ownServerIds().has('hubcloud'), false, 'an off in the build snapshot did not hold');
    assert.ok(ownServerIds().has('vidout'), 'the web host must still stand alone');
    t += 100;
    await hc.refresh();
    assert.equal(hc.current().source, 'served');
    assert.ok(ownServerIds().has('hubcloud'));
    assert.equal(ownServerIds().has('showsst'), false);
});

test('never seen, our server down, no snapshot (or a bad one): the shipped copy', async () => {
    const bad = tmpFile();
    fs.writeFileSync(bad, '{"hello":1}');
    for (const snapshotFile of [path.join(os.tmpdir(), 'no-such-snapshot.json'), bad]) {
        applyServedConfig(null);
        const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl: fakeFetch([new Error('down')]), file: tmpFile(), snapshotFile, log: () => {} });
        await hc.refresh();
        assert.equal(hc.current().source, 'shipped');
        assert.ok(ownServerIds().has('hubcloud'));
    }
});

// Recheck N4: instances share the last served answer through Next's data cache
// (fetch with next.revalidate; Vercel keeps it across instances). no-store would skip it.
test('the served config is read through the shared data cache, never no-store', async () => {
    const fetchImpl = fakeFetch([{ body: served() }]);
    await createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), ttlMs: 60000, log: () => {} }).refresh();
    const { init } = fetchImpl.calls[0];
    assert.equal(init.cache, undefined);
    assert.deepEqual(init.next, { revalidate: 60 });
});

// Recheck N3: address (source), hostRoutes and time limits are server only in
// the served records. The VM serves them, only for records an admin changed
// them on, in `recordChanges`; a record with a private field never.
const NEW_BASE = 'https://player.silverline-moved.example';
const adminRow = (id, changes) => ({ id, changes: { schemaVersion: records.SCHEMA_VERSION, ...changes }, isCustom: false,
    revision: 1, updatedBy: 'admin', updatedAt: 1, deletedAt: null });
// App stand-alone (refs/chitram-snap/app-servers-2, R1/R6): `providers` carries the source of each
// record the app runs itself, an admin change included (clientDoc.publicRecord, secretsPublic). That
// list is the app's, not the web host's: these checks read the rest of the document, and check that
// `providers` carries such a source exactly as publicRecord gives it.
const withoutApp = (doc) => JSON.stringify({ ...doc, providers: undefined });
const appEntry = (doc, id) => doc.providers.find((p) => p.id === id);

function vmServes(rows) {
    const { _servedDoc } = require('../routes/resolveConfig');
    records.setOverlay(rows);
    try { return JSON.parse(JSON.stringify(_servedDoc())); } finally { records.setOverlay([]); }
}

test('no admin change to source, hostRoutes or limits: the served doc is as before (no recordChanges)', () => {
    const doc = vmServes([adminRow('hubcloud', { state: 'off' })]);
    assert.equal('recordChanges' in doc, false);
});

test('an admin address, hostRoutes or limits change reaches the web host; a private-field record is never served', () => {
    const copy = (id) => JSON.parse(JSON.stringify(records.shippedOf(id).source));
    const doc = vmServes([
        adminRow('silverline', { source: { ...copy('silverline'), base: NEW_BASE },
            hostRoutes: [{ host: 'media.silverline-moved.example', needsProxy: { web: false, apk: false }, why: 'moved' }] }),
        adminRow('atlantic', { limits: { budgetMs: 4321 } }),
        adminRow('castletv', { source: { ...copy('castletv'), base: 'https://castle-moved.example' }, limits: { budgetMs: 1234 } }),
    ]);
    assert.deepEqual(Object.keys(doc.recordChanges).sort(), ['atlantic', 'silverline']);
    assert.deepEqual(Object.keys(doc.recordChanges.silverline).sort(), ['hostRoutes', 'source']);
    assert.deepEqual(Object.keys(doc.recordChanges.atlantic), ['limits']);
    assert.equal(withoutApp(doc).includes('castle-moved'), false);
    assert.equal(JSON.stringify(doc.recordChanges).includes('privateFields'), false);
    // The app list carries the moved address with the private field as its placeholder only.
    const castle = appEntry(doc, 'castletv');
    if (castle.source) assert.equal(JSON.stringify(castle.source).includes('{private.'), true);

    applyServedConfig(doc);
    assert.equal(records.get('silverline').source.base, NEW_BASE);
    assert.deepEqual(records.get('silverline').hostRoutes.map((h) => h.host), ['media.silverline-moved.example']);
    assert.equal(records.get('atlantic').limits.budgetMs, 4321);
    assert.equal(records.get('castletv').source.base, records.shippedOf('castletv').source.base);
    assert.equal(selfheal.snapshot().recordChanges, undefined, 'recordChanges is no config section');
});

// Review N11 (rev-web REVIEW.md "Recheck 2"): a record with source.secrets is
// server only, as publicRecord keeps it. An admin change to it never puts its
// source (recipe, hosts, env names) on the public document. It is listed as
// changed only, and the web host leaves it to our server (a gap).
test('N11: a changed record with secrets is listed as changed only, and the web host makes it a gap', () => {
    const secretIds = records.all().filter((r) => r.type === 'json-source' && r.source && r.source.secrets).map((r) => r.id);
    assert.ok(secretIds.includes('hubcloud'));
    const envNames = secretIds.flatMap((id) => Object.values(records.shippedOf(id).source.secrets).map((s) => s && s.env).filter(Boolean));
    assert.ok(envNames.length);
    const copy = (id) => JSON.parse(JSON.stringify(records.shippedOf(id).source));
    applyServedConfig(null);
    assert.ok(ownServerIds().has('hubcloud'), 'hubcloud is own before the change');
    const doc = vmServes([
        adminRow('hubcloud', { source: { ...copy('hubcloud'), base: 'https://hub-moved.example' } }),
        adminRow('vidrock', { limits: { budgetMs: 2222 } }),
        adminRow('onetouchtv', { hostRoutes: [{ host: 'otv-moved.example', needsProxy: { web: false, apk: false }, why: 'moved' }] }),
    ]);
    assert.deepEqual(doc.recordChanges, { hubcloud: { changed: true }, onetouchtv: { changed: true }, vidrock: { changed: true } });
    const text = withoutApp(doc);
    assert.equal(text.includes('hub-moved'), false);
    // Host routes are public in `routes` already (parent 7647b6b too); recordChanges adds none.
    assert.equal(JSON.stringify(doc.recordChanges).includes('otv-moved'), false);
    for (const name of envNames) assert.equal(text.includes(name), false, `env name ${name} served`);

    applyServedConfig(doc);
    for (const id of ['hubcloud', 'vidrock', 'onetouchtv']) {
        assert.equal(ownServerIds().has(id), false, `${id} not own after its change`);
        if (records.get(id).state === 'on' && records.get(id).surfaces.web) assert.ok(vmGapIds().has(id), `${id} is a gap`);
    }
    applyServedConfig(null);
    assert.ok(ownServerIds().has('hubcloud'), 'the shipped copy is own again');
});

test('a bad recordChanges entry is ignored field by field', () => {
    const doc = served();
    doc.recordChanges = { atlantic: { limits: 'x', hostRoutes: {}, source: [] }, nosuch: { limits: { budgetMs: 1 } }, silverline: 'x' };
    applyServedConfig(doc);
    assert.deepEqual(records.get('atlantic').limits, records.shippedOf('atlantic').limits);
    assert.deepEqual(records.get('atlantic').hostRoutes, records.shippedOf('atlantic').hostRoutes);
});

test('a bad answer (500, not a config, an older version) keeps the last good one', async () => {
    let t = 0;
    const fetchImpl = fakeFetch([{ body: served({ off: ['hubcloud'] }) }, { status: 500, body: { error: 'x' } },
        { body: { hello: 1 } }, { body: { ...served(), version: SHIPPED_VERSION - 1 } }]);
    const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), ttlMs: 10, now: () => t, log: () => {} });
    for (let i = 0; i < 4; i++) { await hc.refresh(); t += 100; }
    assert.equal(fetchImpl.calls.length, 4);
    assert.equal(ownServerIds().has('hubcloud'), false);
});

test('a slow VM is cut at the timeout; the last seen state stands', async () => {
    const file = tmpFile();
    fs.writeFileSync(file, JSON.stringify({ at: 1, doc: served({ off: ['hubcloud'] }) }));
    const slow = (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
    const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl: slow, file, timeoutMs: 50, log: () => {} });
    const t0 = Date.now();
    await hc.refresh();
    assert.ok(Date.now() - t0 < 1000);
    assert.equal(ownServerIds().has('hubcloud'), false);
});

test('a moved address reaches the engine config', async () => {
    const fetchImpl = fakeFetch([{ body: served({ sections: { hubcloud: { base: 'https://moved.example' } } }) }]);
    await createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), log: () => {} }).refresh();
    assert.equal(selfheal.cfg('hubcloud', 'base'), 'https://moved.example');
    applyServedConfig(null);
    assert.notEqual(selfheal.cfg('hubcloud', 'base'), 'https://moved.example');
});

test('gap servers follow the served on/off too', async () => {
    assert.ok(vmGapIds().has('multimovies'));
    const fetchImpl = fakeFetch([{ body: served({ off: ['multimovies'] }) }]);
    await createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), log: () => {} }).refresh();
    assert.equal(vmGapIds().has('multimovies'), false);
});

test('the newest served answer wins: an admin turning a server back on reaches the host', async () => {
    let t = 0;
    const fetchImpl = fakeFetch([{ body: served({ off: ['hubcloud'] }) }, { body: served() }]);
    const hc = createHostConfig({ origin: 'http://vm.test', fetchImpl, file: tmpFile(), ttlMs: 10, now: () => t, log: () => {} });
    await hc.refresh();
    assert.equal(ownServerIds().has('hubcloud'), false);
    t += 100;
    await hc.refresh();
    assert.equal(ownServerIds().has('hubcloud'), true, 'an admin turning it back on must reach the host too');
});
