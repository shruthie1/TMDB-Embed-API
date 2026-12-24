'use strict';
// Route level: the real sortStreamsCanonically over /api/streams, fed by
// /api/playback-report. Srimathi (TMDB 1737773, 2026-12-23) shape: a
// MultiMovies row labelled Telugu by its page only, an untagged VIDOUT row
// that plays, a Castle Telugu row (listed per file) and a Hindi row.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const file = (name) => `https://cdn.example/${name}.mp4?sig=${Math.random()}`;
const NAMES = ['castletv', 'multimovies', 'vidout', 'onetouchtv'];
const rows = {
    castletv: () => [{ provider: 'CastleTV', name: 'CastleTV', title: 'CastleTV file', quality: '720p',
        url: file('castle-te'), container: 'mp4', languages: ['Telugu'] }],
    // Page listing only: multimovies listedAudio puts the page's word in audio[].
    multimovies: () => [{ provider: 'multimovies', name: 'MultiMovies | 1080p | Telugu', title: 'MultiMovies file',
        quality: '1080p', url: file('mm-te'), container: 'mp4', languages: ['Telugu'],
        audio: [{ language: 'Telugu', name: null }] }],
    vidout: () => [{ provider: 'vidout', name: 'VIDOUT', title: 'VIDOUT file', quality: '1080p',
        url: file('vidout'), container: 'mp4', languages: [] }],
    onetouchtv: () => [{ provider: 'OneTouchTV', name: 'OneTouchTV', title: 'OneTouchTV Hindi', quality: '2160p',
        url: file('ott-hi'), container: 'mp4', languages: ['Hindi'] }],
};
const fake = Object.fromEntries(NAMES.map((name) => [name, { name, enabled: true, fetch: async () => rows[name]() }]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
// Byte checks are another layer; keep their network out of this test.
stub('lib/media/segmentVerify.js', { verifyTopStreams: async (s) => s, provenDead: require('../lib/media/segmentVerify').provenDead });
process.env.PRIMARY_PROVIDERS = 'castletv';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000003' });
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const report = (body) => fetch(`${base}/api/playback-report`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const answer = async (id) => {
    const d = await (await fetch(`${base}/api/streams/movie/${id}`)).json();
    return { providers: d.streams.map((s) => s.provider), ranks: d.streams.map((s) => s.langRank || null),
        cached: Boolean(d.cached), count: d.count };
};

test('a guessed Telugu row with 2 failures goes below a played untagged row, above Hindi; a success restores it', async () => {
    const id = 1737773;
    const before = await answer(id);
    assert.deepStrictEqual(before.providers.slice(0, 2).sort(), ['CastleTV', 'multimovies']);
    assert.deepStrictEqual(before.ranks, [null, null, null, null]);

    await report({ tmdbId: id, type: 'movie', provider: 'vidout', playedOk: true, startupMs: 1500 });
    await report({ tmdbId: id, type: 'movie', provider: 'multimovies', playedOk: false, reason: 'stall' });
    let after = await answer(id);
    assert.strictEqual(after.providers.indexOf('multimovies') < after.providers.indexOf('vidout'), true,
        'one failure is a blip: the guess keeps its group');

    await report({ tmdbId: id, type: 'movie', provider: 'multimovies', playedOk: false, reason: 'stall' });
    after = await answer(id);
    assert.deepStrictEqual(after.providers, ['CastleTV', 'vidout', 'multimovies', 'OneTouchTV']);
    assert.deepStrictEqual(after.ranks, [null, 'untagged-ok', 'guess-failed', null]);
    assert.strictEqual(after.count, 4, 'nothing dropped');

    // A success ends it, and the memo hit re-ranks without the old label.
    await report({ tmdbId: id, type: 'movie', provider: 'multimovies', playedOk: true, startupMs: 900 });
    after = await answer(id);
    assert.strictEqual(after.cached, true);
    assert.deepStrictEqual(after.providers.slice(2), ['vidout', 'OneTouchTV']);
    assert.deepStrictEqual(after.ranks, [null, null, null, null]);
});

test('a proven Telugu row (Castle listing) with 2 failures never leaves the Telugu group', async () => {
    const id = 1737774;
    await report({ tmdbId: id, type: 'movie', provider: 'vidout', playedOk: true, startupMs: 1500 });
    await report({ tmdbId: id, type: 'movie', provider: 'CastleTV', playedOk: false });
    await report({ tmdbId: id, type: 'movie', provider: 'CastleTV', playedOk: false });
    const after = await answer(id);
    assert.deepStrictEqual(after.providers, ['multimovies', 'CastleTV', 'vidout', 'OneTouchTV']);
    assert.deepStrictEqual(after.ranks, [null, null, null, null]);
});

test('a played Hindi row never rises above the failed guess', async () => {
    const id = 1737775;
    await report({ tmdbId: id, type: 'movie', provider: 'OneTouchTV', playedOk: true, startupMs: 100 });
    await report({ tmdbId: id, type: 'movie', provider: 'multimovies', playedOk: false });
    await report({ tmdbId: id, type: 'movie', provider: 'multimovies', playedOk: false });
    const after = await answer(id);
    assert.strictEqual(after.providers.indexOf('multimovies') < after.providers.indexOf('OneTouchTV'), true);
    assert.deepStrictEqual(after.ranks, [null, null, null, null], 'no working untagged row: nothing to rank below');
});

test('a failed guess returns to the Telugu group after 7 days; a wrong length does not', async (t) => {
    const real = Date.now;
    t.after(() => { Date.now = real; });
    const setup = async (id, reason) => {
        await report({ tmdbId: id, type: 'movie', provider: 'vidout', playedOk: true, startupMs: 1500 });
        for (let i = 0; i < 2; i++) await report({ tmdbId: id, type: 'movie', provider: 'multimovies', playedOk: false, reason });
    };
    await setup(1737776, 'stall');
    await setup(1737777, 'runtime mismatch: 102.5m vs 154m');
    const demoted = ['CastleTV', 'vidout', 'multimovies', 'OneTouchTV'];
    assert.deepStrictEqual((await answer(1737776)).providers, demoted);
    assert.deepStrictEqual((await answer(1737777)).providers, demoted);
    Date.now = () => real() + 7 * 86400000 + 1000;
    const back = await answer(1737776);
    assert.deepStrictEqual(back.providers, ['CastleTV', 'multimovies', 'vidout', 'OneTouchTV']);
    assert.deepStrictEqual(back.ranks, [null, null, null, null]);
    assert.deepStrictEqual((await answer(1737777)).providers, demoted);
    // One more failure is enough to demote it again.
    await report({ tmdbId: 1737776, type: 'movie', provider: 'multimovies', playedOk: false, reason: 'stall' });
    assert.deepStrictEqual((await answer(1737776)).providers, demoted);
});
