'use strict';
// Events v1 optional fields (docs/api/events.md): `appVersion` on every event
// and `resolvePath` on play. Old APKs omit both; a bad value becomes null and
// never rejects the event. Neither is stored: both go to the batch log line.
const { test } = require('node:test');
const assert = require('node:assert');

const { openStore } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');

const NOW = 1766131200000;
const play = (id, extra = {}) => ({ id, at: NOW - 1000, kind: 'play', t: 'movie', tmdb: 579974, provider: 'multimovies', ok: true, ...extra });
const parse = (events) => parseBatch({ v: 1, app: '1.2.79', dev: 'tv', events }, { now: NOW });

test('old APK: no appVersion, no resolvePath -> accepted, both null', () => {
    const { items } = parse([play('evt-old00001')]);
    assert.strictEqual(items[0].error, undefined);
    assert.strictEqual(items[0].event.appVersion, null);
    assert.strictEqual(items[0].event.resolvePath, null);
});

test('valid appVersion and resolvePath are kept', () => {
    const { items } = parse([
        play('evt-new00001', { appVersion: '1.2.79', resolvePath: 'device' }),
        play('evt-new00002', { appVersion: ' 1.2.79-debug+3 ', resolvePath: 'server' }),
        { id: 'evt-new00003', at: NOW - 1000, kind: 'provider', provider: 'castletv', outcome: 'ok', appVersion: '1.2.79' },
    ]);
    assert.deepStrictEqual(items.map((x) => [x.event.appVersion, x.event.resolvePath]),
        [['1.2.79', 'device'], ['1.2.79-debug+3', 'server'], ['1.2.79', undefined]]);
});

test('bad appVersion or resolvePath become null, the event still lands', () => {
    const { items } = parse([
        play('evt-bad00001', { appVersion: 'x'.repeat(25), resolvePath: 'DEVICE' }),
        play('evt-bad00002', { appVersion: '1.2 <script>', resolvePath: 'cloud' }),
        play('evt-bad00003', { appVersion: 1.2, resolvePath: true }),
        play('evt-bad00004', { appVersion: '', resolvePath: '' }),
    ]);
    for (const it of items) {
        assert.strictEqual(it.error, undefined);
        assert.strictEqual(it.event.appVersion, null);
        assert.strictEqual(it.event.resolvePath, null);
    }
});

test('ingest logs resolvePath and appVersion counts, stores nothing new', () => {
    const s = openStore(':memory:');
    const lines = [];
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: (l) => lines.push(l), timer: false, knownProvider: () => true });
    const out = ingest(parse([
        play('evt-log00001', { appVersion: '1.2.79', resolvePath: 'device' }),
        play('evt-log00002', { appVersion: '1.2.79', resolvePath: 'server', tmdb: 2 }),
        play('evt-log00003', { tmdb: 3 }),
    ]), { ip: '1.1.1.1' });
    assert.strictEqual(out.accepted, 3);
    const line = lines.find((l) => l.includes('batch app='));
    assert.match(line, / path=device:1,server:1,-:1/);
    assert.match(line, / appv=1\.2\.79:2,-:1/);
});
