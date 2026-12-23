'use strict';
// A device with a wrong clock keeps its events (prod VM1 2026-12-21..22: every
// batch from one TV, 52 events, was rejected `stale` and its plays were lost).
const test = require('node:test');
const assert = require('node:assert');
const { parseBatch, MAX_AGE_MS } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');
const { openStore } = require('../utils/store');
const { createPlayCounter, dayOf } = require('../lib/plays/counter');

const NOW = 1766131200000;
const H = 3600000;
const D = 24 * H;
const play = (over = {}) => ({ id: 'evt-00000001', at: NOW - 1000, kind: 'play', t: 'movie', tmdb: 579974,
    provider: 'castletv', ok: true, playId: 'play-0000001', appVersion: '1.2.93', wantLang: 'te', langOk: true, ...over });
const batch = (events, over = {}) => ({ v: 1, app: '1.2.93', dev: 'tv', events, ...over });
const first = (e, over) => parseBatch(batch([play(e)], over), { now: NOW });

test('no sentAt: a time out of the window becomes the arrival time, both directions', () => {
    for (const off of [10 * 60000, 3 * H, 400 * D, -8 * D, -3000 * D]) {
        const r = first({ at: NOW + off });
        assert.strictEqual(r.items[0].error, undefined, `offset ${off}`);
        assert.strictEqual(r.items[0].event.at, NOW, `offset ${off}`);
        assert.deepStrictEqual(r.clock, { fixed: 1, offMs: off });
    }
});

test('sentAt: a wrong clock is corrected by its own offset, the age of a queued event is kept', () => {
    for (const off of [3 * H, 40 * D, -2 * D, -90 * D]) {
        const r = first({ at: NOW + off - 2 * D }, { sentAt: NOW + off });
        assert.strictEqual(r.items[0].event.at, NOW - 2 * D, `offset ${off}`);
        assert.deepStrictEqual(r.clock, { fixed: 1, offMs: off });
    }
});

test('a good clock is left alone: small skew, queued events, no at, bad sentAt', () => {
    assert.strictEqual(first({ at: NOW - 3 * D }).items[0].event.at, NOW - 3 * D);
    assert.strictEqual(first({ at: NOW - 3 * D }, { sentAt: NOW + 60000 }).items[0].event.at, NOW - 3 * D);
    assert.strictEqual(first({ at: undefined }, { sentAt: NOW + 3 * H }).items[0].event.at, NOW);
    for (const sentAt of ['x', null, -1, Infinity, {}]) assert.strictEqual(first({}, { sentAt }).items[0].event.at, NOW - 1000);
    assert.strictEqual(first({}).clock, null);
});

test('an unreadable at is still rejected', () => {
    for (const at of ['x', {}, NaN]) assert.strictEqual(first({ at }).items[0].error, 'stale');
});

test('ingest: the TV play is counted once, on the arrival day, with its version; the log names the skew', () => {
    const s = openStore(':memory:');
    const lines = [];
    const log = (l) => lines.push(l);
    const plays = createPlayCounter({ store: s, now: () => NOW, log, isProvider: () => true });
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log, timer: false, knownProvider: () => true, plays });
    const send = () => ingest(first({ at: NOW + 30 * D }), { ip: '10.0.0.1' });
    assert.strictEqual(send().accepted, 1);
    assert.strictEqual(send().duplicates, 1, 'a resend is not a second play');
    const rows = s.playsRange(NOW - MAX_AGE_MS);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].day, dayOf(NOW));
    assert.strictEqual(rows[0].app_version, '1.2.93');
    assert.strictEqual(rows[0].play_ok, 1);
    assert.ok(lines.some((l) => /\[events\] batch .*accepted=1 .*rejected=0.* clock=\+43200m fixed=1/.test(l)), lines.join('\n'));
});

test('a known good clock with an event past the window is stale, not counted again as today', () => {
    assert.strictEqual(first({ at: NOW - 9 * D }, { sentAt: NOW }).items[0].error, 'stale');
    assert.strictEqual(first({ at: NOW - 9 * D }).items[0].error, undefined);
});
