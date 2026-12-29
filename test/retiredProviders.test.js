'use strict';
// Nexus and InsertUnit were deleted on owner approval (2026-12-26): Nexus's
// site failed daily and Atlantic serves the same file CDN; InsertUnit answered
// 410/422 from datacenters and never had Telugu. Installed APKs run InsertUnit
// on the device and turn on a section that is missing, so the served document
// keeps `{ enabled: false }` for each deleted id.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const records = require('../lib/providers/records');
const { configDoc, providerList, withProviders } = require('../lib/providers/clientDoc');

const GONE = ['insertunit', 'nexus'];

test('the deleted providers have no record, module or legacy copy', () => {
    for (const id of GONE) {
        assert.equal(records.get(id), null, id);
        assert.equal(fs.existsSync(path.join(__dirname, '..', 'providers', `${id}.js`)), false, id);
        assert.equal(fs.existsSync(path.join(__dirname, '..', 'providers', 'legacy', `${id}.js`)), false, id);
    }
});

test('Atlantic and Silverline are on, found on the server and the app, and played direct', () => {
    for (const id of ['atlantic', 'silverline']) {
        const r = records.get(id);
        assert.ok(r, id);
        assert.equal(r.state, 'on');
        // both: the server runs it, and the app runs the same record itself (engine 3; app 1.2.112 has engine 2 and skips it).
        assert.equal(r.resolveOn, 'both');
        assert.deepEqual(r.needsProxy, { web: false, apk: false });
        // A json-source record: no code file, the engine runs it from the record.
        assert.equal(r.type, 'json-source');
        assert.equal(r.entry, null);
        assert.equal(fs.existsSync(path.join(__dirname, '..', 'providers', `${id}.js`)), false, id);
        assert.equal(typeof require('../providers/registry').loadProvider(`custom:${id}`).resolveTitle, 'function');
    }
});

test('old APKs get each deleted id as a turned-off section, and no providers entry', () => {
    const doc = configDoc();
    for (const id of GONE) assert.deepEqual(doc[id], { enabled: false }, id);
    const served = withProviders(doc);
    for (const id of GONE) {
        assert.deepEqual(served[id], { enabled: false }, id);
        assert.equal(served.providers.some((p) => p.id === id), false, id);
        assert.equal(providerList().some((p) => p.id === id), false, id);
    }
});

test('the shipped settings carry version 19 everywhere', () => {
    const root = path.join(__dirname, '..');
    assert.equal(require('../routes/resolve-config.json').version, 19);
    assert.equal(require('../web/public/resolve-config.json').version, 19);
    assert.equal(require('../lib/providers/records.json').configVersion, 19);
    const kt = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/chitram/app/resolve/ResolveConfig.kt'), 'utf8');
    assert.match(kt, /val version: Int = 19\b/);
});

test('the MultiMovies page no longer names a Nexus extractor', () => {
    const servers = records.linkFinder.config.servers;
    assert.equal(servers.some((s) => s.extractor === 'nexus'), false);
    assert.equal(require('../lib/mmhub/page').DEFAULTS.servers.some((s) => s.extractor === 'nexus'), false);
});
