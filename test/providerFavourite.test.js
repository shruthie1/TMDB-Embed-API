'use strict';
require('./helpers/netmirrorOnServer'); // NetMirror as a server fan-out member (app only since 2026-12-26)
// Admin favourite (owner decision 2026-12-26) on the real all-providers route:
// the server adds the favourite weight (lib/ordering/lift.js) to a favourite
// record's rows, so installed apps get it too. Set through the live records,
// as an admin PATCH does.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const stream = (provider, lang, quality, file) => ({ provider, name: provider, title: `${provider} ${lang}`,
    quality, url: `https://cdn.example/${file}.mp4?sig=${Math.random()}`, container: 'mp4', languages: [lang] });
const NAMES = ['castletv', 'netmirror', 'onetouchtv'];
// Title 9204: CastleTV one quality step better than NetMirror.
const rows = {
    castletv: (id) => [stream('CastleTV', 'Telugu', id === '9204' ? '1440p' : '1080p', `castle-te-${id}`)],
    netmirror: (id) => [stream('NetMirror', 'Telugu', '1080p', `nm-te-${id}`)],
    onetouchtv: (id) => [stream('OneTouchTV', 'Hindi', '2160p', `ott-hi-${id}`)],
};
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true, fetch: async (ctx) => rows[name](String(ctx.tmdbId)),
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
const records = require('../lib/providers/records');
const { publicRecord } = require('../lib/providers/clientDoc');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.afterEach(() => records.setOverlay([]));

const favourite = (id) => records.applyRow({ id, changes: { favourite: true }, revision: 1 });
const order = async (id) => (await (await fetch(`${base}/api/streams/movie/${id}`)).json()).streams.map((s) => s.provider);

test('no favourite: today\'s order', async () => {
    assert.deepEqual(await order(9201), ['CastleTV', 'NetMirror', 'OneTouchTV']);
    assert.equal('favourite' in publicRecord(records.get('netmirror')), false, 'no field until an admin sets one');
});
test('a favourite passes an equal copy', async () => {
    favourite('netmirror');
    assert.deepEqual(await order(9202), ['NetMirror', 'CastleTV', 'OneTouchTV']);
    assert.equal(publicRecord(records.get('netmirror')).favourite, true);
});
test('a favourite passes a copy one quality step better', async () => {
    favourite('netmirror');
    assert.deepEqual(await order(9204), ['NetMirror', 'CastleTV', 'OneTouchTV']);
});
test('a favourite stays below a copy after a fresh failure', async () => {
    favourite('netmirror');
    await fetch(`${base}/api/playback-report`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tmdbId: 9203, type: 'movie', provider: 'netmirror', playedOk: false, failReason: 'dead video' }) });
    assert.deepEqual(await order(9203), ['CastleTV', 'NetMirror', 'OneTouchTV']);
});
test('a favourite never crosses the language group', async () => {
    favourite('onetouchtv');
    assert.deepEqual(await order(9205), ['CastleTV', 'NetMirror', 'OneTouchTV']);
});
