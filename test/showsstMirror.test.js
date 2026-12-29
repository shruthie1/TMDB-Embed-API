'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');

// Measured 2026-11-16. vidlove.cc lost its DNS (NS reset to the registrar's
// default on 2026-11-05; both name servers answer REFUSED). Cloudflare blocked
// shows.st and the HLS CDN phantomflix.net for ToS. The same backend now runs
// as api.vidqueen.st and api.vidmario.net. It answers {"source":null} unless
// the request carries Chrome's fetch headers, and it now serves MovieBox MP4
// files with a `qualities` list and `file`-keyed subtitles.

const realFetch = global.fetch;
let calls;


function json(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}


function load() {
    delete require.cache[require.resolve('../providers/showsst')];
    return require('../providers/showsst');
}

beforeEach(() => {
    calls = [];
    delete process.env.SHOWSST_API_BASE;
    delete process.env.SHOWSST_ORIGIN;
});
afterEach(() => { global.fetch = realFetch; });

// Measured 2026-12-19 16:40Z from the laptop: the default answer (no
// `sources=`) was {"source":null} for 27205 and 579974, while the player's own
// `sources=s4` ("Obsidian", HLS on cdn2.ngcloud.app, first segment 200 with
// 5.6 MB of MPEG-TS) and `sources=s1` ("Bloodstone") answered for both.
// 2026-12-19: only an explicit {"source":null} is a catalogue miss. Any other
// shape without a source url is a changed answer and must classify as drift,
// or a format change would hide as "upstream empty" in the canary and ledger.
for (const [name, body] of [['an empty object', {}], ['a source without url', { source: { label: 'x' } }], ['a non-object', 'ok']]) {
    test(`showsst throws drift on ${name} instead of reporting not listed`, async () => {
        global.fetch = async (url) => { calls.push({ url: String(url) }); return json(body); };
        const { getShowsstStreams } = load();
        const { explain } = require('../lib/selfheal/classify');
        let err;
        try { await getShowsstStreams('1', 'movie'); } catch (e) { err = e; }
        assert.ok(err, 'a changed answer shape must throw');
        assert.deepEqual(explain({ message: err.message, status: err.status }), { kind: 'drift', rule: 'unexpected' });
    });
}
