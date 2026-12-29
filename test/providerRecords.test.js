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

test('the same 15 providers (Atlantic and Silverline replaced Nexus and InsertUnit) and entry functions, each with a module that exports it', () => {
    // null: a json-source record runs on the engine and has no entry function (every moved server, and Atlantic,
    // Silverline, VidOut, GD Mirror, Cineverse from the start). The same 15 ids; the code providers keep their entry.
    assert.deepEqual(Object.keys(records.mapOf(() => 1)).sort(), Object.keys(before.functionMap).sort());
    const codeIds = records.idsWhere((r) => r.type === 'code' || !r.type);
    assert.deepEqual(codeIds.sort(), ['mapple', 'netmirror', 'vaplayer']);
    assert.deepEqual(records.mapOf((r) => r.entry), Object.fromEntries(codeIds.map((id) => [id, before.functionMap[id]])));
    for (const r of records.all()) {
        // A json-source record has no code file and no entry: the engine runs it.
        if (r.entry === null) { assert.equal(r.type, 'json-source', r.id); continue; }
        assert.equal(typeof require(`../providers/${r.id}`)[r.entry], 'function', r.id);
    }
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
    // Wave 1: a json-source record the app may run (resolveOn device or both, no secrets) also
    // carries type and source for the Kotlin engine (clientDoc.publicRecord); VIDOUT is the first.
    const appRuns = (id) => { const r = records.get(id); return r.type === 'json-source' && ['device', 'both'].includes(r.resolveOn) && require('../lib/providers/clientDoc').secretsPublic(r.source); };
    for (const p of providerList()) {
        // F5: a record whose client opts in with engineLimits also carries its own limits for the app engine.
        const extra = appRuns(p.id) ? ['source', 'type', ...(records.get(p.id).client?.engineLimits === true ? ['limits'] : [])] : [];
        assert.deepEqual(Object.keys(p).sort(), ['client', 'group', 'id', 'label', 'needsProxy', 'order', 'resolveOn', 'state', 'surfaces', ...extra].sort());
    }
});

test('off by config or by server flag is off in both places a client looks', () => {
    const doc = { ...configDoc(), atlantic: { enabled: false } };
    const out = withProviders(doc, (id) => id !== 'vidrock');
    const state = Object.fromEntries(out.providers.map((p) => [p.id, p.state]));
    assert.equal(state.atlantic, 'off');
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

// Each server list that used to be written by hand, read from where it is used now.
const sorted = (xs) => [...xs].sort();

test('the server runs the same providers, in the old file order, with the same entry functions', () => {
    const order = sorted(Object.keys(before.functionMap));
    assert.deepEqual(records.serverOrder(), order);
    assert.deepEqual(require('../providers/registry').listProviders().map((p) => p.name), order);
    assert.deepEqual(require('../utils/config').getProviderNames(), order);
});

test('server route and surface tables are unchanged', () => {
    const R = require('../lib/routing/providerRoutes');
    assert.deepEqual(plain(R.PROVIDER_ROUTES), before.routes);
    assert.deepEqual(plain(R.PROVIDER_SURFACES), before.surfaces);
});

test('MultiMovies servers, labels and scored providers are unchanged; each server has its own group', () => {
    const identity = require('../lib/mmhub/identity');
    assert.deepEqual(identity.SERVERS, before.servers);
    // Since 2026-12-26 each MultiMovies server is its own group, named like its label.
    for (const [id, meta] of Object.entries(before.metadata)) {
        const want = meta.providerGroup === 'MultiMovies' ? { ...meta, providerGroup: meta.serverLabel } : meta;
        assert.deepEqual(identity.metadata(id), want, id);
    }
    assert.deepEqual(identity.metadata('nosuch'), {});
    const ranking = require('../lib/mmhub/ranking');
    assert.deepEqual(sorted(ranking.MM_PROVIDERS), sorted(before.mmProviders));
    assert.deepEqual(sorted(ranking.SCORED), sorted(before.scored));
    const { labelOf } = require('../lib/mmhub/linkedResolver');
    for (const id of ['multimovies', 'vidrift', 'vidout']) assert.equal(labelOf(id), before.servers[id], id);
});

test('language lists are unchanged', () => {
    assert.deepEqual(sorted(require('../lib/media/guessDemotion').LISTING_PROVIDERS), before.listing);
    assert.deepEqual(sorted(require('../lib/mmhub/lastKnownGood').TAGS_ONLY), sorted(before.audioTagsOnly));
});

test('canary lists are unchanged; the VidBolt label gains one capital letter', () => {
    const c = require('../lib/selfheal/canary');
    assert.deepEqual(sorted(c.EXCLUDED), sorted(before.canary.excluded));
    assert.deepEqual(sorted(c.APK_ONLY_ON_VM), sorted(before.canary.apkOnlyOnVm));
    assert.deepEqual(sorted(c.TELUGU_EXTRA), sorted(before.canary.teluguExtra));
    assert.deepEqual(c.SECOND_TITLE, before.canary.secondTitle);
    // Accepted change, wave 1: the HubCloud record checks the runtime (checks.runtime true).
    // Accepted change, wave 2: the VidRock record checks the runtime (its own length rule, moves/wave2/keys.md).
    assert.deepEqual(sorted(c.RUNTIME_CHECK), sorted([...before.canary.runtimeCheck, 'hubcloud', 'vidrock']));
    const { displayName } = require('../lib/mmhub/canary');
    // Accepted change 2026-12-25: the record label 'VidBolt' replaces 'Vidbolt'.
    const want = { ...before.canary.mmLabels, multimovies: 'VidBolt' };
    for (const [id, label] of Object.entries(want)) assert.equal(displayName({ extractor: id }), label, id);
});

test('heal lists are unchanged', () => {
    const { capabilities } = require('../lib/selfheal/runtimeSnapshot');
    for (const id of Object.keys(before.functionMap)) {
        // Accepted change 2026-12-29 (review F3): VidBolt on the engine has no path heal (the record holds the paths).
        const want = ['host', 'key', 'path'].filter((k) => before.heal[k].includes(id) && !(id === 'multimovies' && k === 'path'));
        assert.deepEqual(capabilities(id), { autoHeal: want, catalogLinked: before.heal.catalogLinked.includes(id) }, id);
    }
    const cfg = require('../lib/selfheal/config');
    assert.deepEqual(cfg.BASE_FIELD, before.heal.baseField);
    assert.deepEqual(sorted(cfg.SERVED_HOST_HEALS), sorted(before.heal.servedHostHeals));
    assert.deepEqual(cfg.GROW_CAPPED, before.heal.growCapped);
    assert.deepEqual(require('../lib/selfheal/redirectMove').COVERAGE, before.heal.coverage);
});
