'use strict';
// Metrics history (lib/metrics/history.js, migration v8): minute buckets,
// flush to SQLite, timeseries aggregation, bucket percentiles, retention prune,
// and the JSON-store fallback keeping no history and saying so.
const { test } = require('node:test');
const assert = require('node:assert');
const { openStore } = require('../utils/store');
const { createHistory, wrapProviderFetch } = require('../lib/metrics/history');
const B = require('../lib/metrics/buckets');

const T0 = Date.UTC(2026, 11, 19, 12, 0, 0); // a minute (and 5-min) boundary

test('bucket percentiles from known samples', () => {
    const h = B.emptyHist();
    for (let i = 0; i < 50; i++) B.addSample(h, 80);   // <= 100
    for (let i = 0; i < 45; i++) B.addSample(h, 400);  // <= 500
    for (let i = 0; i < 5; i++) B.addSample(h, 4000);  // <= 5000
    assert.equal(B.percentile(h, 0.5), 100);
    assert.equal(B.percentile(h, 0.95), 500);
    assert.equal(B.percentile(h, 0.99), 5000);
    assert.equal(B.percentile(B.emptyHist(), 0.5), null);
    B.addSample(h, 999999);
    assert.equal(B.bucketOf(999999), B.BOUNDS_MS.length);
    assert.equal(B.percentile(h, 1), B.OVERFLOW_MS);
    assert.equal(B.percentileOf([300, 100, 200, 400], 0.5), 200);
    assert.equal(B.percentileOf([], 0.5), null);
});

test('timeseries merges stored and unflushed minutes into steps with percentiles', () => {
    let now = T0;
    const store = openStore(':memory:');
    const h = createHistory({ store, now: () => now });
    // 12:00 - 12:04: castletv 50 x 80 ms ok, 45 x 400 ms ok, 5 x 4000 ms timeout.
    for (let i = 0; i < 100; i++) {
        const ms = i < 50 ? 80 : i < 95 ? 400 : 4000;
        h.recordCall({ provider: 'castletv', outcome: i < 95 ? 'ok' : 'timeout', ms, streams: i < 95 ? 2 : 0, telugu: i < 10 ? 1 : 0, ts: T0 + (i % 5) * 60000 });
    }
    assert.ok(h.flush() > 0);
    assert.deepEqual(h._pending(), { calls: 0, requests: 0, titles: 0 });
    // Unflushed: 12:05 netmirror one error, plus one more castletv call in 12:00 after the flush.
    h.recordCall({ provider: 'netmirror', outcome: 'error', ms: 9000, ts: T0 + 5 * 60000, error: 'boom' });
    h.recordCall({ provider: 'castletv', outcome: 'empty', ms: 80, ts: T0 + 30000 });
    // A canary probe is streamed but not counted.
    h.recordCall({ provider: 'castletv', outcome: 'ok', ms: 10, streams: 5, ts: T0, origin: 'canary' });
    now = T0 + 9 * 60000;

    const one = h.timeseries({ provider: 'castletv', range: '1h' });
    assert.equal(one.step, 60);
    assert.equal(one.points.length, 60);
    const at1200 = one.points.find((p) => p.ts === T0);
    assert.equal(at1200.calls, 21, '20 stored + 1 unflushed');
    assert.equal(at1200.empty, 1);

    const day = h.timeseries({ provider: 'castletv', range: '24h' });
    assert.equal(day.step, 300);
    assert.equal(day.points.length, 288);
    const slot = day.points.find((p) => p.ts === T0);
    assert.equal(slot.calls, 101);
    assert.equal(slot.ok, 95);
    assert.equal(slot.timeout, 5);
    assert.equal(slot.streams, 190);
    assert.equal(slot.teluguRows, 10);
    assert.equal(slot.p50Ms, 100);
    assert.equal(slot.p95Ms, 500);
    const empty = day.points.find((p) => p.ts === T0 - 300000);
    assert.equal(empty.calls, 0);
    assert.equal(empty.p50Ms, null);

    const all = h.timeseries({ provider: 'all', range: '24h' });
    assert.equal(all.points.find((p) => p.ts === T0 + 300000).error, 1);
    assert.equal(h.timeseries({ range: '7d' }).step, 3600);
    assert.equal(h.timeseries({ range: '30d' }).points.length, 120);
    assert.throws(() => h.timeseries({ range: '2y' }), /range must be one of/);

    const w = h.providerWindows(now - 86400000);
    assert.equal(w.castletv.calls, 101);
    assert.equal(w.netmirror.error, 1);
    assert.equal(h.recentErrors('netmirror')[0].message, 'boom');

    // A second flush adds to the stored minute, it does not overwrite it.
    h.flush();
    assert.equal(h.timeseries({ provider: 'castletv', range: '24h' }).points.find((p) => p.ts === T0).calls, 101);
    assert.equal(store.metricsMinuteRange(T0, T0 + 60000, 'castletv')[0].calls, 21);
});

test('request counters: Telugu hits, memo cache and distinct titles', () => {
    const store = openStore(':memory:');
    const h = createHistory({ store, now: () => T0 });
    h.recordRequest({});
    h.recordRequest({ stream: true, teluguHit: true, cacheLookup: true, cacheHit: false, title: 'movie:1::' });
    h.recordRequest({ stream: true, teluguHit: false, cacheLookup: true, cacheHit: true, title: 'movie:1::' });
    h.flush();
    h.recordRequest({ stream: true, teluguHit: true, cacheLookup: false, title: 'movie:2::' });
    const t = h.requestTotals(T0 - 3600000, T0);
    assert.deepEqual(t, { requests: 4, stream_requests: 3, telugu_hits: 2, cache_hits: 1, cache_lookups: 2 });
    assert.equal(h.titleCount(T0 - 3600000), 2);
});

test('retention prune drops rows older than 30 days and keeps the rest', () => {
    const now = T0;
    const store = openStore(':memory:');
    const h = createHistory({ store, now: () => now });
    const old = T0 - 31 * 86400000;
    const recent = T0 - 1 * 86400000;
    for (const ts of [old, recent]) {
        h.recordCall({ provider: 'castletv', outcome: 'ok', ms: 100, ts });
        h.recordRequest({ stream: true, title: `movie:${ts}::`, ts });
    }
    h.flush();
    assert.equal(store.metricsMinuteRange(0, T0 + 1).length, 2);
    const removed = h.prune(now);
    assert.equal(removed, 3, 'one minute row, one request row, one title row');
    assert.deepEqual(store.metricsMinuteRange(0, T0 + 1).map((r) => r.ts_min), [recent]);
    assert.deepEqual(store.requestsMinuteRange(0, T0 + 1).map((r) => r.ts_min), [recent]);
    assert.equal(store.requestTitlesCount(0), 1);
});

test('JSON store fallback: no history, a clear note, current minute only', () => {
    let now = T0;
    const store = openStore(':memory:', { backend: 'json' });
    const h = createHistory({ store, now: () => now });
    assert.equal(store.metricsHistory, false);
    assert.equal(h.status().persistent, false);
    assert.match(h.status().note, /no history is kept/);
    h.recordCall({ provider: 'castletv', outcome: 'ok', ms: 100, ts: T0 });
    assert.equal(h.providerWindows(T0 - 60000).castletv.calls, 1);
    now = T0 + 120000;
    assert.equal(h.flush(), 0);
    assert.equal(h.providerWindows(T0 - 60000).castletv, undefined, 'old minutes are dropped, not kept forever');
    assert.equal(h.prune(now), 0);
});

test('migration v8 applies on a v7 database', () => {
    const fs = require('fs'); const os = require('os'); const path = require('path');
    const { MIGRATIONS } = require('../utils/store');
    assert.ok(MIGRATIONS.length >= 9);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'metrics-mig-')), 'learning.sqlite');
    const db = new (require('better-sqlite3'))(file);
    for (let v = 0; v < 7; v++) db.exec(MIGRATIONS[v]);
    db.pragma('user_version = 7');
    db.prepare('insert into provider_health (provider, updated_at) values (?, ?)').run('castletv', 1);
    db.close();
    const s = openStore(file);
    assert.equal(s.userVersion(), MIGRATIONS.length);
    assert.equal(s.metricsHistory, true);
    assert.equal(s.providerHealth('castletv').provider, 'castletv', 'v7 data kept');
    s.metricsMinuteAdd([{ ts_min: T0, provider: 'castletv', calls: 1, ok: 1, hist: B.emptyHist() }]);
    assert.equal(s.metricsMinuteRange(T0, T0 + 1)[0].calls, 1);
    s.close();
});

test('migration v9 adds Telugu calls and their latency; a v8 row keeps telugu_hist null', () => {
    const fs = require('fs'); const os = require('os'); const path = require('path');
    const { MIGRATIONS } = require('../utils/store');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'metrics-mig9-')), 'learning.sqlite');
    const db = new (require('better-sqlite3'))(file);
    for (let v = 0; v < 8; v++) db.exec(MIGRATIONS[v]);
    db.pragma('user_version = 8');
    db.prepare('insert into metrics_minute (ts_min, provider, calls, telugu_rows, hist) values (?, ?, ?, ?, ?)')
        .run(T0 - 60000, 'multimovies', 2, 3, JSON.stringify(B.emptyHist()));
    db.close();
    const s = openStore(file);
    assert.equal(s.userVersion(), MIGRATIONS.length);
    const old = s.metricsMinuteRange(T0 - 60000, T0)[0];
    assert.equal(old.telugu_calls, 0);
    assert.equal(old.telugu_hist, null, 'a pre-v9 row is told apart by its null telugu_hist');
    const h = createHistory({ store: s, now: () => T0 });
    h.recordCall({ provider: 'multimovies', outcome: 'ok', ms: 3300, streams: 2, telugu: 1, ts: T0 });
    h.recordCall({ provider: 'multimovies', outcome: 'ok', ms: 900, streams: 1, telugu: 0, ts: T0 });
    h.flush();
    const r = s.metricsMinuteRange(T0, T0 + 1)[0];
    assert.equal(r.calls, 2);
    assert.equal(r.telugu_calls, 1);
    assert.equal(B.percentile(r.telugu_hist, 0.5), 5000, 'only the Telugu call is in telugu_hist');
    s.close();
});

test('wrapProviderFetch keeps the result and the rejection, and labels canary calls', async () => {
    const store = openStore(':memory:');
    const h = createHistory({ store, now: () => T0 });
    const seen = [];
    h.onCall((c) => seen.push(c));
    const { _setHistory, history } = require('../lib/metrics/history');
    const prev = history();
    _setHistory(h);
    try {
        const rows = [{ provider: 'x', url: 'https://a/1.m3u8', languages: ['Telugu'] }, { provider: 'x', url: 'https://a/2.m3u8', languages: ['Hindi'] }];
        const ok = wrapProviderFetch('x', async () => rows);
        assert.strictEqual(await ok({ tmdbId: '1', filters: {} }), rows);
        const to = wrapProviderFetch('x', async () => Object.assign([], { timedOut: true }));
        await to({ tmdbId: '1', filters: {} });
        const bad = wrapProviderFetch('x', async () => { throw new Error('nope'); });
        await assert.rejects(bad({ tmdbId: '1' }), /nope/);
        assert.deepEqual(seen.map((c) => [c.outcome, c.streams, c.telugu, c.origin]),
            [['ok', 2, 1, 'request'], ['timeout', 0, 0, 'request'], ['error', 0, 0, 'canary']]);
        const w = h.providerWindows(T0 - 60000).x;
        assert.equal(w.calls, 2, 'the canary error is not counted');
        assert.equal(h.recentErrors('x')[0].origin, 'canary');
    } finally { _setHistory(prev); }
});
