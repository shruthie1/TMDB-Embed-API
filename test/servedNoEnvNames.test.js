'use strict';
// rev-app recheck item 1: the public settings name no server env value. A served record's
// source.secrets keeps only the public config field it reads (from, field, index, bytes);
// the server's own records keep their env names.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const clientDoc = require('../lib/providers/clientDoc');
const records = require('../lib/providers/records');

const ROOT = path.join(__dirname, '..');
const ENV_NAME = /"env"\s*:|HUBCLOUD_SEAL|VIDROCK_KEY/;
const envRefs = () => records.all().flatMap((r) => Object.values((r.source && r.source.secrets) || {})
    .map((e) => (e && typeof e === 'object' ? e.env : e)).filter((n) => typeof n === 'string'));

test('served records and resolve-config carry no env name', () => {
    const names = envRefs();
    assert.ok(names.length >= 3, `the server records keep their env names (${names.length})`);
    const served = [
        ['providerList', JSON.stringify(clientDoc.providerList())],
        ['withProviders', JSON.stringify(clientDoc.withProviders(clientDoc.configDoc()))],
        ['recordChanges', JSON.stringify(clientDoc.recordChanges())],
    ];
    for (const f of ['web/public/resolve-config.json', 'web/lib/providerRecords.json', 'routes/resolve-config.json',
        'android/app/src/main/java/com/chitram/app/data/ShippedEngineRecords.kt']) {
        served.push([f, fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\\"/g, '"')]);
    }
    for (const [where, text] of served) {
        assert.ok(!ENV_NAME.test(text), `${where} names an env value`);
        for (const n of names) assert.ok(!text.includes(n), `${where} names an env value`);
    }
});

test('a served secret keeps its public config field', () => {
    const hc = clientDoc.providerList().find((p) => p.id === 'hubcloud');
    assert.ok(hc && hc.source && hc.source.secrets, 'hubcloud source is served');
    assert.deepEqual(hc.source.secrets.seal0, { from: 'healField', field: 'sealSecrets', index: 0 });
    assert.equal(records.get('hubcloud').source.secrets.seal0.env, 'HUBCLOUD_SEAL', 'the server record keeps its env name');
});
