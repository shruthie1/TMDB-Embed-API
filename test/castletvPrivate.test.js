'use strict';
// CastleTV on the shared engine: its sign value is a private config field. The kept server code supplies it
// (providers/legacy/castletv.js -> providers/castletv.js PRIVATE_CONFIG), env may override it, and it is never
// in the record, the served config or the public record. No value is printed here.

const test = require('node:test');
const assert = require('node:assert/strict');

const records = require('../lib/providers/records');
const PC = require('../lib/providers/privateConfig');
const clientDoc = require('../lib/providers/clientDoc');

const ENV = PC.envName('castletv', 'apkSignKey');

test('castletv: the record names the private field and never holds its value', () => {
    const rec = records.get('castletv');
    assert.equal(rec.type, 'json-source');
    assert.deepEqual(PC.namesOf(rec), ['apkSignKey']);
    const v = PC.valueOf('castletv', 'apkSignKey');
    assert.ok(v, 'the kept server code supplies the value with no setting');
    assert.equal(v, require('../providers/castletv').PRIVATE_CONFIG.apkSignKey);
    assert.ok(!JSON.stringify(rec).includes(v), 'the record holds the value');
    assert.ok(!JSON.stringify(clientDoc.configDoc()).includes(v), 'the served config holds the value');
    // GAPS step 11: the source is sent for the app engine; the field stays a {private.apkSignKey} placeholder.
    const pub = clientDoc.publicRecord(rec);
    assert.ok(pub.source, 'the public record sends the source');
    assert.ok(!JSON.stringify(pub).includes(v), 'the public record holds the value');
    assert.deepEqual(pub.source.privateFields, ['apkSignKey']);
});

test('castletv: env overrides the server code value; the test stand-in leaves no value', () => {
    const was = process.env[ENV];
    try {
        process.env[ENV] = 'stand-in-value-for-test-only';
        assert.equal(PC.valueOf('castletv', 'apkSignKey'), 'stand-in-value-for-test-only');
    } finally { if (was === undefined) delete process.env[ENV]; else process.env[ENV] = was; }
    PC._use({});
    try { assert.equal(PC.valueOf('castletv', 'apkSignKey'), null); } finally { PC._use(null); }
});
