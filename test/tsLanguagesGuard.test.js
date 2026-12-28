'use strict';
// C4: the TS probe's own read (lib/media/tsLanguages.js fetchHead) goes through the address guard at connection
// level: a private or loopback address is refused, also when a redirect leads there. Same request otherwise
// (one GET with the Range head, redirects followed).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const guard = require('../lib/net/addressGuard');
const ts = require('../lib/media/tsLanguages');

const listen = (host, fn) => new Promise((ok) => { const srv = http.createServer(fn); srv.listen(0, host, () => ok(srv)); });
const playlist = (url) => `#EXTM3U\n#EXTINF:6,\n${url}\n#EXT-X-ENDLIST\n`;

test('C4: the TS probe refuses a loopback segment; an allowed host is read with its Range head; a redirect to a refused address is refused', async () => {
    const got = [];
    const seg = await listen('127.0.0.1', (req, res) => { got.push({ url: req.url, range: req.headers.range }); res.writeHead(206); res.end(Buffer.alloc(188 * 4, 0xff)); });
    const six = await listen('::1', (req, res) => { got.push({ url: req.url, six: true }); res.writeHead(206); res.end(Buffer.alloc(188 * 4, 0xff)); });
    const hop = await listen('127.0.0.1', (req, res) => { got.push({ url: req.url, hop: true }); res.writeHead(302, { Location: `http://[::1]:${six.address().port}/b.ts` }); res.end(); });
    const port = seg.address().port;
    const log = console.log; const warn = console.warn;
    try {
        console.log = () => {}; console.warn = () => {};
        ts._cache.clear();
        assert.equal(await ts.probeSegmentLanguages(playlist(`http://127.0.0.1:${port}/a.ts`), 'http://127.0.0.1/', {}, { timeoutMs: 1500 }), null);
        assert.equal(got.length, 0, 'a loopback address is refused before any byte is sent');
        // Allowed by the test rule: the same one request as before, with its Range head.
        guard._setAllowForTests((a) => a === '127.0.0.1');
        ts._cache.clear();
        await ts.probeSegmentLanguages(playlist(`http://127.0.0.1:${port}/a2.ts`), 'http://127.0.0.1/', {}, { timeoutMs: 1500 });
        assert.deepEqual(got, [{ url: '/a2.ts', range: `bytes=0-${ts.HEAD_BYTES - 1}` }]);
        // A redirect to ::1 (not allowed): the hop is judged on its own and refused.
        got.length = 0;
        ts._cache.clear();
        assert.equal(await ts.probeSegmentLanguages(playlist(`http://127.0.0.1:${hop.address().port}/r.ts`), 'http://127.0.0.1/', {}, { timeoutMs: 1500 }), null);
        assert.deepEqual(got, [{ url: '/r.ts', hop: true }], 'the redirect target (listening on ::1) is never reached');
        // Control: with ::1 allowed too, the same redirect reaches it.
        guard._setAllowForTests((a) => a === '127.0.0.1' || a === '::1');
        got.length = 0;
        ts._cache.clear();
        await ts.probeSegmentLanguages(playlist(`http://127.0.0.1:${hop.address().port}/r2.ts`), 'http://127.0.0.1/', {}, { timeoutMs: 1500 });
        assert.deepEqual(got, [{ url: '/r2.ts', hop: true }, { url: '/b.ts', six: true }]);
    } finally {
        console.log = log; console.warn = warn;
        guard._setAllowForTests(null);
        seg.close(); hop.close(); six.close();
    }
});
