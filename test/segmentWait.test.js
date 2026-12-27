'use strict';
// A server's record sets segmentTimeoutMs (OneTouchTV 35 s: an uncached first
// segment byte comes at about 30 s). The proxy cut such a segment first: 500
// at 30.02 s when headers came at 33 s (PROXY_BODY_TIMEOUT_MS), 502 at 25.05 s
// when the body paused 28 s (PROXY_BODY_STALL_MS), measured 2026-12-27.
// Now the row's proxied url carries the limit as a signed value (bound to the
// upstream host), every playlist line the proxy writes carries it on, and
// ts-proxy waits max(base, limit + 5 s), capped at 60 s. A free or forged
// value, or a value signed for another host, changes nothing.
process.env.PROXY_BODY_TIMEOUT_MS = '300';
process.env.PROXY_BODY_STALL_MS = '250';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const wait = require('../lib/routing/segmentWait');
const R = require('../lib/routing/providerRoutes');
const proxy = require('../proxy/proxyServer');
const addressGuard = require('../lib/net/addressGuard');
addressGuard._setAllowForTests(addressGuard.isLoopback);

const quiet = () => { const o = { log: console.log, warn: console.warn }; console.log = () => {}; console.warn = () => {}; return () => Object.assign(console, o); };

test('signed value: verified only for the host it was signed for; capped; forged or free values refused', () => {
    const tok = wait.signWait(35000, 'https://seg-cdn.example/a/b.ts');
    assert.equal(wait.verifyWait(tok, 'https://seg-cdn.example/other/seg9.jpg'), 35000);
    assert.equal(wait.verifyWait(tok, 'https://cdn.other.example/a/b.ts'), null, 'another host');
    assert.equal(wait.verifyWait(tok.replace(/^35000/, '60000'), 'https://seg-cdn.example/a/b.ts'), null, 'forged number');
    for (const free of ['35000', '60000', '', null, undefined, 'abc.def', '35000.']) {
        assert.equal(wait.verifyWait(free, 'https://seg-cdn.example/a/b.ts'), null, String(free));
    }
    const big = wait.signWait(10 ** 9, 'https://h.example/x');
    assert.equal(wait.verifyWait(big, 'https://h.example/x'), wait.SEGMENT_WAIT_CAP_MS);
    assert.deepEqual(wait.proxyDeadlines(null, 'https://h.example/x', { headerMs: 30000, stallMs: 25000 }), { headerMs: 30000, stallMs: 25000, segmentMs: null });
    const d = wait.proxyDeadlines(wait.signWait(35000, 'https://h.example/x'), 'https://h.example/x', { headerMs: 30000, stallMs: 25000 });
    assert.deepEqual(d, { headerMs: 40000, stallMs: 40000, segmentMs: 35000 });
    const capped = wait.proxyDeadlines(big, 'https://h.example/x', { headerMs: 30000, stallMs: 25000 });
    assert.equal(capped.headerMs, wait.SEGMENT_WAIT_CAP_MS);
    assert.equal(capped.stallMs, wait.SEGMENT_WAIT_CAP_MS);
});

test('routeStreams: a row of a server with segmentTimeoutMs carries it on its route and a signed value on its proxied url', () => {
    const rows = R.routeStreams([
        { url: 'https://seg-cdn.example/v/master.m3u8', provider: 'OneTouchTV', headers: { Referer: 'https://x/' } },
        { url: 'https://cdn.example/v/master.m3u8', provider: 'vidrock', headers: { Referer: 'https://y/' } },
    ], 'https://vm.example', { enableProxy: true, processStreamsForProxy: proxy.processStreamsForProxy, rememberStreams() {} });
    assert.equal(rows[0].route.segmentTimeoutMs, 35000);
    const u = new URL(rows[0].url);
    assert.equal(u.pathname, '/m3u8-proxy');
    assert.equal(wait.verifyWait(u.searchParams.get('wait'), u.searchParams.get('url')), 35000);
    assert.equal(rows[1].route.segmentTimeoutMs, undefined);
    assert.equal(new URL(rows[1].url).searchParams.get('wait'), null);
});

test('rewriteM3u8: segment, key, init and child playlist lines carry the value on, each signed for its own host', () => {
    const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="https://aud.example/a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://pl.example/v.m3u8\n';
    const media = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://key.example/k"\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6,\nseg0.jpg\n#EXT-X-ENDLIST\n';
    const restore = quiet();
    try {
        const outM = proxy.rewriteM3u8(master, 'https://pl.example/master.m3u8', 'https://vm', {}, 0, { segmentWaitMs: 35000 });
        const outS = proxy.rewriteM3u8(media, 'https://seg.example/p/v.m3u8', 'https://vm', {}, 0, { segmentWaitMs: 35000 });
        const urls = [...outM.split('\n'), ...outS.split('\n')].flatMap((l) => l.match(/https:\/\/vm\/[^"\s]+/g) || []);
        assert.equal(urls.length, 5);
        for (const x of urls) {
            const q = new URL(x).searchParams;
            assert.equal(wait.verifyWait(q.get('wait'), q.get('url')), 35000, x);
        }
        const plain = proxy.rewriteM3u8(media, 'https://seg.example/p/v.m3u8', 'https://vm', {}, 0, {});
        assert.ok(!plain.includes('wait='), 'no value, no change');
    } finally { restore(); }
});

// ---- ts-proxy and m3u8-proxy on loopback (bases scaled: header 300 ms, stall 250 ms) ----
const body = Buffer.alloc(188 * 50, 0x47);
const origin = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const ms = Number(u.searchParams.get('ms'));
    if (u.pathname.endsWith('.m3u8')) {
        res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
        return res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg0.ts\n#EXT-X-ENDLIST\n');
    }
    if (u.searchParams.get('mode') === 'hdr') {
        setTimeout(() => { res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': body.length }); res.end(body); }, ms);
    } else {
        res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': body.length });
        res.flushHeaders();
        setTimeout(() => res.end(body), ms);
    }
});
let op; let pp; let srv;
const ready = new Promise((resolve) => origin.listen(0, '127.0.0.1', () => {
    op = origin.address().port;
    const app = express(); proxy.createProxyRoutes(app);
    srv = app.listen(0, '127.0.0.1', () => { pp = srv.address().port; resolve(); });
}));
after(() => { origin.close(); srv && srv.close(); });

async function viaTs(target, token) {
    const q = `url=${encodeURIComponent(target)}${token != null ? `&wait=${encodeURIComponent(token)}` : ''}&seg=1`;
    const r = await fetch(`http://127.0.0.1:${pp}/ts-proxy?${q}`);
    const b = Buffer.from(await r.arrayBuffer());
    return { status: r.status, complete: b.length === body.length };
}

test('ts-proxy: a slow first byte within the signed limit plays; without it, or with a free or foreign value, the base cut stays', async () => {
    await ready;
    const restore = quiet();
    try {
        const t = (n, mode) => `http://127.0.0.1:${op}/p/s${n}.ts?mode=${mode}&ms=800`;
        const good = (u) => wait.signWait(5000, u);
        const r = await Promise.all([
            viaTs(t(1, 'hdr'), good(t(1, 'hdr'))),
            viaTs(t(2, 'body'), good(t(2, 'body'))),
            viaTs(t(3, 'hdr'), null),
            viaTs(t(4, 'body'), null),
            viaTs(t(5, 'hdr'), '60000'),
            viaTs(t(6, 'hdr'), wait.signWait(5000, 'https://other.example/x')),
        ]);
        assert.deepEqual(r[0], { status: 200, complete: true }, 'slow headers, signed');
        assert.deepEqual(r[1], { status: 200, complete: true }, 'slow body, signed');
        assert.notEqual(r[2].status, 200, 'slow headers, no value: cut as before');
        assert.equal(r[3].complete, false, 'slow body, no value: cut as before');
        assert.notEqual(r[4].status, 200, 'free value refused');
        assert.notEqual(r[5].status, 200, 'value of another host refused');
    } finally { restore(); }
});

test('m3u8-proxy: a signed value is carried onto the segment lines; a free one is not', async () => {
    await ready;
    const restore = quiet();
    try {
        const pl = `http://127.0.0.1:${op}/p/v.m3u8`;
        const get = async (tok) => (await (await fetch(`http://127.0.0.1:${pp}/m3u8-proxy?url=${encodeURIComponent(pl)}&wait=${encodeURIComponent(tok)}`)).text());
        const seg = (await get(wait.signWait(35000, pl))).split('\n').find((l) => l.includes('/ts-proxy?'));
        const q = new URL(seg).searchParams;
        assert.equal(wait.verifyWait(q.get('wait'), q.get('url')), 35000);
        assert.ok(!(await get('35000')).includes('wait='));
    } finally { restore(); }
});
