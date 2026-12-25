'use strict';
// The records replaced about 20 hand-kept lists. provider-tables-before.json is
// those lists as they were on 2026-12-25, before the change. A deliberate edit
// of a record later updates the matching value there, in the same commit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const records = require('../lib/providers/records');
const { configDoc, providerList, withProviders } = require('../lib/providers/clientDoc');
const before = require('./fixtures/provider-tables-before.json');

const plain = (v) => (v instanceof RegExp ? { $re: v.source } : Array.isArray(v) ? v.map(plain)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v);

test('the same 15 providers and entry functions, each with a module that exports it', () => {
    assert.deepEqual(records.mapOf((r) => r.entry), before.functionMap);
    for (const r of records.all()) assert.equal(typeof require(`../providers/${r.id}`)[r.entry], 'function', r.id);
});

test('routes and device-only surfaces are unchanged', () => {
    assert.deepEqual(plain(records.routeTable()), before.routes);
    assert.deepEqual(records.deviceSurfaces(), before.surfaces);
});

test('the client config document is unchanged, section for section', () => {
    assert.deepEqual(configDoc(), before.resolveConfig);
});

test('client flags are unchanged', () => {
    const ids = (f) => records.idsWhere(f).sort();
    assert.deepEqual(ids((r) => !r.surfaces.web), before.web.apkOnly);
    assert.deepEqual(ids((r) => r.client.muxedTs), before.web.muxedTs);
    assert.deepEqual(ids((r) => !r.client.race), before.web.neverRaced);
});

test('ids are permanent keys, and a proxy always has a reason', () => {
    const ids = records.all().map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const r of records.all()) {
        assert.match(r.id, /^[a-z0-9]{2,30}$/);
        assert.ok(['off', 'testing', 'on'].includes(r.state), r.id);
        if (r.needsProxy.web || r.needsProxy.apk) assert.ok(r.proxyReason && r.proxyReason.code && r.proxyReason.note, r.id);
    }
});

test('the public list carries no config, note or key', () => {
    for (const p of providerList()) {
        assert.deepEqual(Object.keys(p).sort(), ['client', 'group', 'id', 'label', 'needsProxy', 'order', 'resolveOn', 'state', 'surfaces']);
    }
});

test('off by config or by server flag is off in both places a client looks', () => {
    const doc = { ...configDoc(), nexus: { enabled: false } };
    const out = withProviders(doc, (id) => id !== 'vidrock');
    const state = Object.fromEntries(out.providers.map((p) => [p.id, p.state]));
    assert.equal(state.nexus, 'off');
    assert.equal(state.vidrock, 'off');
    assert.equal(out.vidrock.enabled, false);
    assert.deepEqual(out.vidrock.bases, doc.vidrock.bases, 'the rest of the section stays');
    assert.equal(state.castletv, 'on');
    assert.deepEqual(out.castletv, doc.castletv, 'an active section is untouched');
    assert.equal(doc.vidrock.enabled, undefined, 'the input is not changed');
});

test('an unknown provider is not on', () => {
    assert.equal(records.isOn('nosuch'), false);
    assert.equal(records.isOn('CastleTV'), true);
});

test('generated files are current', { skip: !fs.existsSync(path.join(__dirname, '..', 'android')) }, () => {
    assert.deepEqual(require('../tools/build-provider-files').stale(), [], 'run: node tools/build-provider-files.js');
});
