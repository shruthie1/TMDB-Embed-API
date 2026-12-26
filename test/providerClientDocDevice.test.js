'use strict';
// A json-source record the app runs itself carries type and source in the
// served providers list (docs/provider-engine-spec.md, Kotlin question 1). Server records and
// records with secrets never do. Made-up record.
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicRecord } = require('../lib/providers/clientDoc');

const base = (extra = {}) => ({ id: 'devx', label: 'Dev X', group: 'Dev', order: 5, state: 'on', type: 'json-source',
    surfaces: { server: true, web: true, apk: true }, needsProxy: false, client: undefined,
    source: { engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://dev.example' }, ...extra });

test('device and both json-source records carry type and a copy of source', () => {
    for (const resolveOn of ['device', 'both']) {
        const r = base({ resolveOn });
        const p = publicRecord(r);
        assert.equal(p.type, 'json-source');
        assert.deepEqual(p.source, r.source);
        assert.notEqual(p.source, r.source, 'a copy, not the live object');
    }
});

test('server records, other types and records with secrets carry neither', () => {
    for (const r of [base({ resolveOn: 'server' }), base({ resolveOn: 'device', type: 'embed-hls' }),
        base({ resolveOn: 'device', source: { engine: 2, secrets: { k: 'DEV_KEY' } } })]) {
        const p = publicRecord(r);
        assert.equal('type' in p, false);
        assert.equal('source' in p, false);
    }
});
