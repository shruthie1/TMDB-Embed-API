'use strict';
// Review 2026-12-19 finding 4: the open /api/events endpoint must not grow
// the store without bound. Provider names come from an allow-list (the
// registry plus known device-only names), device_heal_hint and
// device_provider_stats are capped, and event_seen is pruned on a timer with
// a row cap.
const { test } = require('node:test');
const assert = require('node:assert');

const { openStore } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');

const NOW = 1766131200000;
const batch = (events) => ({ v: 1, app: '1.2.68', dev: 'tv', events });
const known = (name) => ['castletv', 'vidrift', 'mapple', 'multimovies', 'vidbolt'].includes(name);

test('finding 4: provider and heal events for unknown providers are rejected, not stored', () => {
    const s = openStore(':memory:');
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: () => {}, knownProvider: known, timer: false });
    const out = ingest(parseBatch(batch([
        { id: 'evt-00000001', at: NOW - 1000, kind: 'provider', provider: 'zz-junk-1', outcome: 'ok' },
        { id: 'evt-00000002', at: NOW - 1000, kind: 'provider', provider: 'castletv', outcome: 'ok' },
        { id: 'evt-00000003', at: NOW - 1000, kind: 'heal', provider: 'zz-junk-2', field: 'host', value: 'https://a.example' },
    ]), { now: NOW }), { ip: '1.1.1.1' });
    assert.strictEqual(out.accepted, 1);
    assert.deepStrictEqual(out.rejected.map((r) => r.error), ['unknown_provider', 'unknown_provider']);
    assert.deepStrictEqual(s.deviceProviderStats().map((r) => r.provider), ['castletv']);
    assert.strictEqual(s.deviceHealHints().length, 0);
});

test('finding 4: the default allow-list is the provider registry', () => {
    const s = openStore(':memory:');
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: () => {}, timer: false });
    const out = ingest(parseBatch(batch([
        { id: 'evt-00000004', at: NOW - 1000, kind: 'provider', provider: 'mapple', outcome: 'error' },
        { id: 'evt-00000005', at: NOW - 1000, kind: 'provider', provider: 'not-a-provider', outcome: 'ok' },
    ]), { now: NOW }), { ip: '1.1.1.1' });
    assert.strictEqual(out.accepted, 1);
    assert.deepStrictEqual(out.rejected.map((r) => r.error), ['unknown_provider']);
});

test('finding 4: device_heal_hint and device_provider_stats are capped', () => {
    const s = openStore(':memory:');
    for (let i = 0; i < s.HEAL_HINT_MAX + 25; i++) {
        s.recordDeviceHealHint({ provider: 'vidrift', field: 'host', value: `https://h${i}.example`, status: 'offered' });
    }
    assert.strictEqual(s.deviceHealHints().length, s.HEAL_HINT_MAX);
    for (let i = 0; i < s.DEVICE_PROVIDER_MAX + 5; i++) s.recordDeviceProviderOutcome({ provider: `p${i}`, outcome: 'ok' });
    assert.strictEqual(s.deviceProviderStats().length, s.DEVICE_PROVIDER_MAX);
});

test('finding 4: event_seen is pruned by age and capped; the ingest prunes on a timer', () => {
    const s = openStore(':memory:');
    for (let i = 0; i < 30; i++) s.markEventSeen(`seen-${String(i).padStart(6, '0')}`, NOW + i);
    const n = s.pruneEvents({ before: NOW + 5, maxSeen: 10 });
    assert.ok(n >= 20, `pruned ${n}`);
    // Oldest ids are gone (new again), the newest 10 are still duplicates.
    assert.strictEqual(s.markEventSeen('seen-000000', NOW), true);
    assert.strictEqual(s.markEventSeen('seen-000029', NOW), false);

    let tick = null;
    let interval = null;
    const s2 = openStore(':memory:');
    s2.markEventSeen('old-0000001', NOW - 30 * 86400000);
    createEventIngest({ store: () => s2, now: () => NOW, log: () => {},
        timer: (fn, ms) => { tick = fn; interval = ms; return { unref() {} }; } });
    assert.ok(typeof tick === 'function' && interval > 0, 'a prune timer is set');
    tick();
    assert.strictEqual(s2.markEventSeen('old-0000001', NOW), true, 'the timer pruned the stale id');
});
