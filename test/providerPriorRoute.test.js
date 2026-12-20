'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// /api/streams with the provider prior (lib/runtime/providerPrior.js):
// a measured fast, reliable provider's Telugu row ranks first inside the
// Telugu group and answers without the 2500 ms floor. A provider below the
// minimum sample keeps the floor. Rows without Telugu are not touched.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const row = (provider, lang, quality, file) => ({ provider, name: provider, title: `${provider} ${lang || '-'}`,
    quality, url: `https://cdn.example/${file}.mp4?sig=${Math.random()}`, container: 'mp4', languages: lang ? [lang] : [] });
const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const NAMES = ['castletv', 'hubcloud', 'vidout', 'onetouchtv'];
// Per title: 101 ranking, 102 good prior (hubcloud), 103 no prior (vidout).
const plan = {
    castletv: (id) => (id === '101' ? later(20, [row('CastleTV', 'Telugu', '1080p', 'c-te')]) : later(3500, [row('CastleTV', 'Telugu', '720p', `c-${id}`)])),
    hubcloud: (id) => (id === '101' ? later(40, [row('HubCloud', 'Telugu', '1080p', 'h-te')])
        : id === '102' ? later(100, [row('HubCloud', 'Telugu', '1080p', 'h-102')]) : later(10, [])),
    vidout: (id) => (id === '101' ? later(30, [row('VIDOUT', null, '2160p', 'v-untagged')])
        : id === '103' ? later(100, [row('VIDOUT', 'Telugu', '1080p', 'v-103')]) : later(10, [])),
    onetouchtv: (id) => (id === '101' ? later(30, [row('OneTouchTV', 'Hindi', '2160p', 'o-hi')]) : later(10, [])),
};
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true, fetch: async (ctx) => plan[name](String(ctx.tmdbId)),
}]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', { verifyTopStreams: async (s) => s, provenDead: require('../lib/media/segmentVerify').provenDead });
process.env.PRIMARY_PROVIDERS = 'castletv,netmirror';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });
const app = require('../apiServer');
const { getStore } = require('../utils/store');

let base, server;
test.before(async () => {
    // Measured plays on OTHER titles: hubcloud 6 fast Telugu plays (good
    // prior); vidout 2 (below the 5-report minimum, no prior).
    const put = (provider, tmdbId) => getStore().recordPlayback({ tmdbId, type: 'movie', season: 0, episode: 0,
        provider, ok: true, startupMs: 1500, audioLang: 'Telugu' });
    for (let i = 0; i < 6; i++) put('hubcloud', 900 + i);
    for (let i = 0; i < 2; i++) put('vidout', 950 + i);
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const streams = async (id) => {
    const t0 = Date.now();
    const d = await (await fetch(`${base}/api/streams/movie/${id}`)).json();
    return { ms: Date.now() - t0, d };
};

test('ranking: the measured provider leads the Telugu group; Hindi and untagged rows keep their place', async () => {
    const { d } = await streams(101);
    const order = d.streams.map((s) => s.provider);
    assert.deepEqual(order.slice(0, 2), ['HubCloud', 'CastleTV']);
    assert.deepEqual(order.slice(2).sort(), ['OneTouchTV', 'VIDOUT']);
});

test('floor: Telugu from a good-prior provider answers at Telugu + grace, not at 2500 ms', async () => {
    const { ms, d } = await streams(102);
    assert.equal(d.streams[0].provider, 'HubCloud');
    assert.ok(ms < 1500, `answered at ${ms} ms`);
    assert.equal(d.partial, true, 'castle still running: partial, ?full=1 carries it');
});

test('floor: Telugu from a provider below the minimum sample still waits for the floor', async () => {
    const { ms, d } = await streams(103);
    assert.ok(ms >= 2400 && ms < 3400, `answered at ${ms} ms`);
    assert.equal(d.streams[0].provider, 'VIDOUT');
    assert.equal(d.partial, true, 'castle still running at the floor');
});
