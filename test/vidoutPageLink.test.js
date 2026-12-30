'use strict';
// VIDOUT's hls catalogue sometimes lists a film page on another site in place of a master
// (movie/1322273, 2026-12-30: "https://hdplay4u.net/tt33044571 ", a 200 HTML embed page).
// That is no VIDOUT stream: the title is not listed here (not an error that counts toward the
// breaker), and the page is never read as a master. The film itself is served by the server whose page it is.
const test = require('node:test');
const assert = require('node:assert/strict');
const jsonSource = require('../providers/types/json-source');
const records = require('../lib/providers/records');

const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const CAT = 'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main';

async function run(answers) {
    const seen = [];
    const deps = { read: async (url) => { seen.push(url); const a = answers[url] || { status: 404, text: '404: Not Found' }; return { url, retryAfter: null, ...a }; },
        imdbOf: async () => null, runtimeMinutes: async () => null, now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
    require('../providers/types/jsonSourceBlocks')._reset();
    const out = await quiet(() => jsonSource.create(records.get('vidout'), { deps, trial: true }).resolveTitle('1322273', 'movie').then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, seen };
}

for (const link of ['https://hdplay4u.net/tt33044571 ', 'https://hdplay4u.net/tt33044571\n', 'https://other.example/tt33044571/']) {
    test(`a film page in place of a master (${JSON.stringify(link)}) is not listed, not "master has no variants"`, async () => {
        const r = await run({
            [`${CAT}/hls/movie/1322273`]: { status: 200, text: link },
            [link.trim()]: { status: 200, text: '<!doctype html><html><title>Film page</title></html>' },
        });
        assert.equal(r.e, undefined, r.e && r.e.message);
        assert.equal(r.rows.length, 0);
        assert.equal(r.rows.notListed, true);
        assert.ok(!r.seen.includes(link.trim()), 'the page is not read as a master');
        assert.ok(r.seen.includes(`${CAT}/orion/movie/1322273`), 'the other folders are still asked');
    });
}

test('a real master link is still read and gives its row', async () => {
    const r = await run({
        [`${CAT}/hls/movie/1322273`]: { status: 200, text: 'https://cdn.example.com/x/hls3/01/1/a_h/master.txt\n' },
        'https://cdn.example.com/x/hls3/01/1/a_h/master.txt': { status: 200, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv.m3u8\n' },
    });
    assert.equal(r.e, undefined, r.e && r.e.message);
    assert.equal(r.rows.length, 1);
});
