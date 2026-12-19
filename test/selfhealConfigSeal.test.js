'use strict';
// A rotated hubcloud seal secret saved as a field heal
// (scripts/hubcloud-secret-discover.js setField('hubcloud','sealSecrets'))
// is served on /api/resolve-config (snapshot), so the APK on-device decode
// keeps working after a rotation. Only that field; no other heal opens up.
const assert = require('node:assert');
const { test } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createConfig } = require('../lib/selfheal/config');

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const BUILTIN = { version: 1, ttlSec: 21600, hubcloud: { sealSecrets: [B] }, vidrock: { key: 'c'.repeat(64) } };

function make() {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shseal-')), 'resolve-config.remote.json');
    return createConfig({ builtin: BUILTIN, url: null, fetch: async () => { throw new Error('no fetch'); }, file });
}

test('a healed hubcloud.sealSecrets is served first, the base secret kept', () => {
    const c = make();
    c.setHeals({ hubcloud: { fields: { sealSecrets: { value: [A], how: 'discover', over: null } } } });
    const s = c.snapshot();
    assert.equal(s.hubcloud.sealSecrets[0], A);
    assert.ok(s.hubcloud.sealSecrets.includes(B));
    assert.equal(s.hubcloud.sealSecrets.length, 2);
});

test('invalid entries are dropped, duplicates removed, at most 8 served', () => {
    const c = make();
    const many = Array.from({ length: 10 }, (_, i) => i.toString(16).repeat(64));
    c.setHeals({ hubcloud: { fields: { sealSecrets: { value: ['nothex', 42, A.toUpperCase(), A, 'a'.repeat(63), ...many], over: null } } } });
    const list = c.snapshot().hubcloud.sealSecrets;
    assert.equal(list[0], A);
    assert.equal(list.length, 8);
    assert.equal(new Set(list).size, 8);
    assert.ok(list.every((x) => /^[a-f0-9]{64}$/.test(x)), list.join(','));
    assert.ok(!list.includes('nothex'));
});

test('a heal with no valid entry leaves the served list alone; other hubcloud fields are not served', () => {
    const c = make();
    c.setHeals({ hubcloud: { fields: { sealSecrets: { value: ['bad'], over: null }, bases: { value: ['https://evil.test'], over: null } } } });
    const s = c.snapshot();
    assert.deepStrictEqual(s.hubcloud.sealSecrets, [B]);
    assert.equal(s.hubcloud.bases, undefined);
});
