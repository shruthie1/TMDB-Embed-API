'use strict';
require('./helpers/netmirrorOnServer'); // NetMirror as a server fan-out member (app only since 2026-12-26)
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// Admin order as a weight on the all-providers route (lib/ordering/lift.js).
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
    // Higher quality, wrong language: must never jump the Telugu group.
    onetouchtv: () => [stream('OneTouchTV', 'Hindi', '2160p', 'ott-hi')],
};
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true, fetch: async () => rows[name](),
}]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    PROVIDER_DEADLINE_MS: 20000,
});
// Byte verification is another layer (lib/media/segmentVerify.js); keep it
// out of this test so the order seen is the learning layer's alone.
stub('lib/media/segmentVerify.js', { verifyTopStreams: async (s) => s, provenDead: require('../lib/media/segmentVerify').provenDead });
process.env.PRIMARY_PROVIDERS = 'castletv,netmirror';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });
const app = require('../apiServer');
const { getStore } = require('../utils/store');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const report = (body) => fetch(`${base}/api/playback-report`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const order = async (id) => {
    const d = await (await fetch(`${base}/api/streams/movie/${id}`)).json();
    return { providers: d.streams.map((s) => s.provider), cached: Boolean(d.cached), count: d.count };
};

const records = require('../lib/providers/records');
const realAll = records.all;
const withOrder = (map) => { records.all = () => realAll().map((r) => ({ ...r, order: map[r.id] ?? null })); };
test.afterEach(() => { records.all = realAll; });

test('no admin order: today\'s order, and each row carries its rank facts', async () => {
    const d = await (await fetch(`${base}/api/streams/movie/9101`)).json();
    assert.deepEqual(d.streams.map((s) => s.provider), ['CastleTV', 'NetMirror', 'OneTouchTV']);
    for (const s of d.streams) assert.deepEqual(Object.keys(s.rankFacts), ['bad', 'learned', 'step']);
    assert.deepEqual(d.streams.map((s) => s.rankFacts.step), [3, 3, 5]);
});
test('admin order lifts an equal copy, never another language', async () => {
    withOrder({ onetouchtv: 1, netmirror: 2 });
    assert.deepEqual((await order(9102)).providers, ['NetMirror', 'CastleTV', 'OneTouchTV']);
});
test('a copy that just failed stays below, whatever its admin order', async () => {
    withOrder({ netmirror: 1 });
    await report({ tmdbId: 9103, type: 'movie', provider: 'netmirror', playedOk: false, failReason: 'dead video' });
    const d = await (await fetch(`${base}/api/streams/movie/9103`)).json();
    assert.deepEqual(d.streams.map((s) => s.provider), ['CastleTV', 'NetMirror', 'OneTouchTV']);
    assert.ok(d.streams[1].rankFacts.bad > 4.9);
});
