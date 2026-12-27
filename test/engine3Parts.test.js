'use strict';
// Engine 3 step 2 parts (engine3 SPEC 2.4, 2.5, 2.6, 2.7): relay host order,
// page script values, catalogue title rule, the sealedPage decode hook and
// safeFetch one-hop reads. No network: safeFetch runs against a fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const rh = require('../lib/media/relayHosts');
const ps = require('../lib/media/pageScript');
const tm = require('../utils/titleMatch');
const hc2 = require('../lib/mmhub/hubcloudV2');
const hooks = require('../providers/types/jsonSourceHooks');
const doc = require('./fixtures/engine-shared/records3.json');

const R1 = 'https://r1.example', R2 = 'https://r2.example', R3 = 'https://r3.example', R4 = 'https://r4.example';
const SECRET = 'b'.repeat(64);

test('relayOrigins: public https origins only, no repeats, at most max', () => {
    assert.deepEqual(rh.relayOrigins([R1, `${R2}/`, R1, 'http://r9.example', `${R3}/x`, R3, R4]), [R1, R2, R3]);
    assert.deepEqual(rh.relayOrigins(['https://127.0.0.1', 'https://localhost', 'https://10.0.0.1']), []);
    assert.deepEqual(rh.relayOrigins('nope'), []);
});

test('hostOrder: bad hosts skipped until their time, all when none left, last good first', () => {
    const s = rh.newState();
    const url = 'https://m.example/a/master.m3u8?x=1';
    assert.deepEqual(rh.hostOrder(s, url, [R1, R2], 0), ['https://m.example', R1, R2]);
    rh.markBad(s, 'https://m.example', 1000, 0);
    assert.deepEqual(rh.hostOrder(s, url, [R1, R2], 10), [R1, R2]);
    assert.deepEqual(rh.hostOrder(s, url, [R1, R2], 1000), ['https://m.example', R1, R2]);
    rh.markGood(s, R2, `${R2}/a/master.m3u8`);
    assert.deepEqual(rh.hostOrder(s, url, [R1, R2], 1000), [R2, 'https://m.example', R1]);
    rh.markBad(s, 'https://m.example', 50, 2000); rh.markBad(s, R1, 50, 2000); rh.markBad(s, R2, 50, 2000);
    assert.deepEqual(rh.hostOrder(s, url, [R1, R2], 2001), ['https://m.example', R1, R2]);
    assert.equal(rh.onHost(R1, url), `${R1}/a/master.m3u8?x=1`);
    for (let i = 0; i < 70; i++) rh.markBad(s, `https://h${i}.example`, 1e9, 0);
    assert.equal(s.bad.size, rh.BAD_HOST_MAX);
});

test('pageScript: strings, objects with brackets in strings, depth cap, missing names', () => {
    const page = '<script>window.__PA_KEY__ = "k\\"1";window.__PA_PLAY__ = {"note":"a } b [","n":[1,{"x":2}]};</script>';
    assert.deepEqual(ps.scriptValues(page, { key: '__PA_KEY__', play: '__PA_PLAY__' }), { key: 'k"1', play: { note: 'a } b [', n: [1, { x: 2 }] } });
    assert.deepEqual(ps.scriptValues(page, { other: '__NOPE__' }), {});
    const deep = `<script>window.__P__ = ${'{"a":['.repeat(33)}1${']}'.repeat(33)};</script>`;
    assert.throws(() => ps.scriptValue(deep, '__P__'), (e) => e.code === 'SCRIPT_DEPTH');
    const ok = `<script>window.__P__ = ${'{"a":['.repeat(32)}1${']}'.repeat(32)};</script>`;
    assert.equal(typeof ps.scriptValue(ok, '__P__'), 'object');
});

test('matchCatalogueRows: every shared title vector', () => {
    assert.equal(doc.titleVectors.length, 18);
    for (const v of doc.titleVectors) {
        const hits = tm.matchCatalogueRows(v.rows, v.title, { year: v.year, yearSlack: v.yearSlack,
            getTitle: (r) => r.title, getYear: (r) => tm.catalogueYear(r.year, v.now) });
        assert.deepEqual(hits.map((h) => v.rows.indexOf(h)), v.expected, v.name);
    }
});

test('catalogueYear: text, numbers, epoch seconds and ms, range', () => {
    const now = Date.UTC(2026, 11, 26);
    assert.equal(tm.catalogueYear('2023', now), 2023);
    assert.equal(tm.catalogueYear(2023, now), 2023);
    assert.equal(tm.catalogueYear('2023-10-19', now), 2023);
    assert.equal(tm.catalogueYear(1697673600, now), 2023);
    assert.equal(tm.catalogueYear(1697673600000, now), 2023);
    assert.equal(tm.catalogueYear('1899', now), null);
    assert.equal(tm.catalogueYear('2029', now), null);
    assert.equal(tm.catalogueYear('Oct 2023', now), null);
});

const play = (streams, k, item = {}) => ({ ok: true, item: { tmdb_id: '1', runtime_minutes: 120, ...item }, streams, ...(k ? { k } : {}) });

test('sealedPage: registered as a decode block hook, outside the hook points', () => {
    assert.equal(typeof hooks.getBlock('decode', 'sealedPage'), 'function');
    assert.equal(hooks.get, undefined, 'point hooks are gone (wave 0 fault 7)');
    assert.equal(hooks.getBlock('pick', 'sealedPage'), null);
});

test('sealedPage: plain streams need no secret and read none', async () => {
    const fn = hooks.getBlock('decode', 'sealedPage');
    const asked = [];
    const out = await fn({ play: play([{ m3u8_url: 'https://cdn.example/a/master.m3u8', label: 'Main' }], { v: 2 }) },
        { secretNames: ['SEAL'], secret: (n) => { asked.push(n); return SECRET; } });
    assert.deepEqual(asked, []);
    assert.deepEqual(out, { value: { sources: [{ url: 'https://cdn.example/a/master.m3u8', label: 'Main', thumbs: null }], relays: [], runtimeMinutes: 120 }, partial: false });
});

test('sealedPage: sealed stream reads only listed secrets, gives relays', async () => {
    hc2._resetMemo();
    const fn = hooks.getBlock('decode', 'sealedPage');
    const k = hc2._encrypt([[['p', 'streams', 0, 'm3u8_url'], 'https://cdn.example/s/master.m3u8'], [['p', 'rv'], [R1]]], SECRET, { s: 'e3partsrows01', n: 21, m: 100 });
    const asked = [];
    const out = await fn({ play: play([{ m3u8_url: '' }], k) }, { secretNames: ['OLD', 'SEAL'],
        secret: (n) => { asked.push(n); if (n === 'OLD') throw new Error('not set'); return SECRET; } });
    assert.deepEqual(asked, ['OLD', 'SEAL']);
    assert.equal(out.value.sources[0].url, 'https://cdn.example/s/master.m3u8');
    assert.deepEqual(out.value.relays, [R1]);
});

test('sealedPage: maxIterations caps the proof of work; wrong secret is rejected', async () => {
    hc2._resetMemo();
    const fn = hooks.getBlock('decode', 'sealedPage');
    const k = hc2._encrypt([[['p', 'streams', 0, 'm3u8_url'], 'https://cdn.example/c/master.m3u8']], SECRET, { s: 'e3partscap01', n: 500, m: 1000 });
    await assert.rejects(fn({ play: play([{ m3u8_url: '' }], k) }, { secretNames: ['SEAL'], secret: () => SECRET, maxIterations: 100 }), /proof of work not found/);
    const k2 = hc2._encrypt([[['p', 'streams', 0, 'm3u8_url'], 'https://cdn.example/w/master.m3u8']], SECRET, { s: 'e3partswrong01', n: 7, m: 100 });
    await assert.rejects(fn({ play: play([{ m3u8_url: '' }], k2) }, { secretNames: ['SEAL'], secret: () => 'c'.repeat(64) }), /seal secret rejected/);
});

test('safeFetch request: followRedirects false returns one hop; default follows; guard still refuses', async () => {
    const http = require('http');
    const guard = require('../lib/net/addressGuard');
    const sf = require('../lib/providers/safeFetch');
    const undo = guard._setAllowForTests(guard.isLoopback);
    const srv = http.createServer((req, res) => {
        if (req.url === '/a') { res.writeHead(302, { Location: '/b' }); res.end('moved'); return; }
        res.writeHead(200); res.end('B');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
        const one = await sf.request(`${base}/a`, { httpsOnly: false, followRedirects: false });
        assert.equal(one.res.status, 302);
        assert.equal(new URL(one.location, one.url).href, `${base}/b`);
        assert.equal(one.url, `${base}/a`);
        one.res.body.resume();
        const all = await sf.request(`${base}/a`, { httpsOnly: false });
        assert.equal(all.res.status, 200);
        assert.equal(all.url, `${base}/b`);
        assert.equal(all.location, undefined);
        all.res.body.resume();
    } finally {
        if (typeof undo === 'function') undo(); else guard._setAllowForTests(null);
        srv.close();
    }
    const refused = await sf.request(`${base}/a`, { httpsOnly: false, followRedirects: false }).then(() => null, (e) => e);
    assert.ok(refused instanceof Error, 'loopback is refused once the test seam is off');
});
