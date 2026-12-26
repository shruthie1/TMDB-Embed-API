'use strict';
require('./helpers/netmirrorOnServer'); // NetMirror as a server fan-out member (app only since 2026-12-26)
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// Device provider outcomes (device_provider_stats) reorder rows WITHIN a
// language group, like the playback serverScore. Telugu stays the primary key.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const stream = (provider, lang, quality, file) => ({ provider, name: provider, title: `${provider} ${lang}`,
    quality, url: `https://cdn.example/${file}.mp4?sig=${Math.random()}`, container: 'mp4', languages: [lang] });
const NAMES = ['castletv', 'netmirror', 'onetouchtv'];
const rows = {
    castletv: () => [stream('CastleTV', 'Telugu', '1080p', 'castle-te')],
    netmirror: () => [stream('NetMirror', 'Telugu', '1080p', 'nm-te')],
    onetouchtv: () => [stream('OneTouchTV', 'Hindi', '1080p', 'ott-hi')],
};
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true, fetch: async () => rows[name](),
}]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', { verifyTopStreams: async (s) => s, provenDead: require('../lib/media/segmentVerify').provenDead });
process.env.PRIMARY_PROVIDERS = 'castletv,netmirror';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });
const app = require('../apiServer');
const store = require('../utils/store');
const ranking = require('../lib/mmhub/ranking');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const order = async (id) => {
    const d = await (await fetch(`${base}/api/streams/movie/${id}`)).json();
    return d.streams.map((s) => s.provider);
};
const outcomes = (s, provider, outcome, n) => {
    for (let i = 0; i < n; i++) s.recordDeviceProviderOutcome({ provider, outcome });
};
// A fresh process store per test, so each test's device rows stand alone.
const fresh = () => { const s = store.openStore(':memory:'); store._setStore(s); ranking._reset(); return s; };

test('baseline: equal Telugu rows keep arrival order, Hindi last', async () => {
    fresh();
    assert.deepStrictEqual(await order(9101), ['CastleTV', 'NetMirror', 'OneTouchTV']);
});

test('poor device stats rank below an equal row with good stats, inside the Telugu group', async () => {
    const s = fresh();
    outcomes(s, 'castletv', 'error', 8);
    outcomes(s, 'castletv', 'timeout', 4);
    outcomes(s, 'netmirror', 'ok', 12);
    assert.deepStrictEqual(await order(9102), ['NetMirror', 'CastleTV', 'OneTouchTV']);
});

test('good device stats never lift a Hindi row above a Telugu row', async () => {
    const s = fresh();
    outcomes(s, 'onetouchtv', 'ok', 50);
    outcomes(s, 'castletv', 'error', 50);
    outcomes(s, 'netmirror', 'error', 50);
    const got = await order(9103);
    assert.strictEqual(got[2], 'OneTouchTV');
    assert.deepStrictEqual(got.slice(0, 2).sort(), ['CastleTV', 'NetMirror']);
});

test('a sample below DEVICE_MIN_SAMPLES has no effect', async () => {
    const s = fresh();
    outcomes(s, 'castletv', 'error', ranking.DEVICE_MIN_SAMPLES - 1);
    assert.strictEqual(ranking.deviceScore('castletv', { store: s }), 0);
    assert.deepStrictEqual(await order(9104), ['CastleTV', 'NetMirror', 'OneTouchTV']);
});

test('deviceScore: bounded, empty/skipped are neutral, stale rows expire', () => {
    const now = 1_800_000_000_000;
    const row = (provider, c, ageMs = 0) => ({ provider, ok: 0, empty: 0, error: 0, skipped: 0, timeout: 0, ...c, last_at: now - ageMs });
    const s = { deviceProviderStats: () => [
        row('good', { ok: 1000 }),
        row('bad', { error: 500, timeout: 500 }),
        row('misses', { ok: 2, empty: 400, skipped: 400 }),
        row('stale', { error: 100 }, ranking.DEVICE_MAX_AGE_MS + 1),
    ] };
    const g = ranking.deviceScore('good', { store: s, now });
    const b = ranking.deviceScore('bad', { store: s, now });
    assert.ok(g > 0 && g <= 0.5, String(g));
    assert.ok(b < 0 && b >= -0.5, String(b));
    assert.strictEqual(ranking.deviceScore('misses', { store: s, now }), 0, 'empty and skipped are not samples');
    assert.strictEqual(ranking.deviceScore('stale', { store: s, now }), 0);
    assert.strictEqual(ranking.deviceScore('unknown', { store: s, now }), 0);
});
