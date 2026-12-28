'use strict';
// The Supabase copy of these settings wins until the shipped file has a higher
// version (lib/selfheal/cloudConfig.js). On 2026-12-26 new Mapple paths shipped
// under the old version 8 and the live server kept serving the old paths.
// Changed the file? Raise "version" (all copies), then update both values here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// Wave 3 (onetouchtv, gdmirror, cineverse records): version 13, file otherwise unchanged.
const SHIPPED = { version: 13, digest: '6aaf103a03624293' };
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;

test('a change to resolve-config.json raises its version', () => {
    const doc = require('../routes/resolve-config.json');
    const digest = crypto.createHash('sha256').update(JSON.stringify(sorted(doc))).digest('hex').slice(0, 16);
    assert.deepEqual({ version: doc.version, digest }, SHIPPED);
});
