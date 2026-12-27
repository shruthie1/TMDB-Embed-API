'use strict';
// Engine 2 fix brief (server items I3, M1,
// M2, M3, G1, N1, N2, N3). Stub reads, SQLite in memory, a DNS stub for
// *.example. No request leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const records = require('../lib/providers/records');
const { openStore } = require('../utils/store');
const { createProviderStore } = require('../lib/providers/store'); // registers the stored-row check
const { createProviderAdmin } = require('../lib/providers/admin');
const tests = require('../lib/providers/adminTest');
const schema = require('../lib/providers/schema');
const J = require('../providers/types/json-source');
const guard = require('../lib/net/addressGuard');
const { mp4Head } = require('./fixtures/json-source/scenarios');

test.before(() => guard._setLookupForTests((host, opts, cb) => (/\.example$/.test(host)
    ? cb(null, opts && opts.all ? [{ address: '93.184.215.14', family: 4 }] : '93.184.215.14', 4)
    : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })))));
test.after(() => guard._setLookupForTests(null));
test.afterEach(() => records.setOverlay([]));

const BASE = 'https://api.t.example';
const v2 = (o = {}) => ({ engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: BASE,
    requests: [{ name: 'get', url: '{base}/f/{tmdb}' }], pick: { item: '', titleId: 'id' }, output: 'files', fields: { list: 'files', url: 'url' }, ...o });
const rec = (source, extra = {}) => ({ id: 'fx', label: 'Fx', type: 'json-source', state: 'on', source, checks: { runtime: false }, hostRoutes: [], ...extra });
const deps = (read) => ({ read, runtimeMinutes: async () => null, cachedTags: () => null, probeLater: () => {}, now: () => Date.now(), imdbOf: async () => null });
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
const refusal = (source, extra) => { try { J.assertRunnable(rec(source, extra)); return null; } catch (e) { return e.message; } };

// ---- I3 -------------------------------------------------------------------------

test('I3: a master with two untagged audio tracks keeps the language its list item states, on no track', async () => {
    const master = ['#EXTM3U', '#EXT-X-VERSION:6',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="track 1",DEFAULT=YES,URI="a1/index.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="track 2",DEFAULT=NO,URI="a2/index.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=1243000,RESOLUTION=1280x720,CODECS="avc1.640028,mp4a.40.2",AUDIO="a"', '720/index.m3u8', ''].join('\n');
    const src = v2({ output: 'master', fields: { list: 'masters', url: 'url', language: 'lang' } });
    const read = async (url) => (url.startsWith(`${BASE}/f/`)
        ? { status: 200, url, text: JSON.stringify({ id: '579974', masters: [{ url: 'https://cdn.example/m.m3u8', lang: 'Telugu' }] }) }
        : { status: 200, url, text: master });
    const rows = await quiet(() => J.create(rec(src), { deps: deps(read) }).resolveTitle('579974', 'movie'));
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].languages, ['Telugu'], 'Telugu stays visible to the ranking');
    assert.equal(rows[0].languageSource, 'record');
    assert.equal(rows[0].audio.length, 2, 'nothing removed');
    assert.deepEqual(rows[0].audio.map((a) => a.language), [null, null], 'no track is guessed to be the Telugu one');
});

// ---- M1 -------------------------------------------------------------------------

test('M1: a stored row with Range, Content-Type or Connection headers (allowed on 86b1840) keeps loading; a new save still refuses them', async () => {
    const src = { catalogue: 'https://c.example', base: 'https://c.example', entryUrls: { movie: '{base}/m/{tmdb}' },
        masterHeaders: { Range: 'bytes=0-', 'Content-Type': 'text/plain', Connection: 'keep-alive', Referer: 'https://c.example/' } };
    records.setOverlay([{ id: 'oldcat', isCustom: true, revision: 1, changes: { id: 'oldcat', label: 'Old', type: 'catalogue-hls', state: 'on', source: src } }]);
    assert.deepEqual(records.brokenRows(), []);
    assert.ok(records.get('oldcat'), 'served');
    const v = await schema.validateCreate({ id: 'newcat', label: 'New', type: 'catalogue-hls', source: src });
    assert.equal(v.ok, false);
    assert.deepEqual(v.errors.map((e) => e.field).sort(), ['source.masterHeaders.Connection', 'source.masterHeaders.Content-Type', 'source.masterHeaders.Range']);
});

// ---- M2 -------------------------------------------------------------------------

test('M2: the film and series tests of one admin call share one time limit, the one 86b1840 gave a call', async () => {
    const seen = [];
    const tester = async (record, title, row, opts) => {
        seen.push(opts.deadline);
        return { provider: record.id, contentHash: tests.contentHash(record), title: { ...tests.DEFAULT_TITLE, ...title }, at: Date.now(), passed: false, videoBytes: false,
            languages: [], qualities: [], advice: null, steps: [] };
    };
    const store = createProviderStore({ store: openStore(':memory:'), credentials: () => ({}), log: () => {} });
    const admin = createProviderAdmin({ store, tester });
    const t0 = Date.now();
    const draft = { id: 'both', label: 'Both', type: 'json-source', source: v2({ accepts: { movie: true, tv: true, id: 'tmdb' }, requests: [{ name: 'get', url: { movie: '{base}/m/{tmdb}', tv: '{base}/t/{tmdb}/{season}/{episode}' } }] }) };
    await admin.testDraft({ draft });
    assert.equal(seen.length, 2, 'film and series');
    const limit = require('../lib/providers/testChild').TIME_LIMIT_MS;
    assert.equal(limit, 150000);
    for (const d of seen) assert.ok(Number.isFinite(d) && d >= t0 + limit && d <= Date.now() + limit, `one deadline for the call: ${d}`);
    assert.equal(seen[0], seen[1]);
});

test('M2: the test child stops at the call deadline, not a fresh 150 s', async () => {
    const testChild = require('../lib/providers/testChild');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine2-m2-'));
    const preload = path.join(dir, 'hang.js');
    fs.writeFileSync(preload, 'process.send = () => true; setInterval(() => {}, 1000);\n');
    testChild._setForTests({ preload });
    try {
        const t0 = Date.now();
        const r = await testChild.runInChild(rec(v2(), { state: 'off' }), {}, null, { deadline: Date.now() + 1500 });
        assert.ok(Date.now() - t0 < 10000, `stopped at the deadline (${Date.now() - t0} ms)`);
        assert.equal(r.passed, false);
        assert.match(testChild.lastRun().error, /limit/);
    } finally {
        testChild._setForTests(null);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ---- C1 (replaces M3, D1) ---------------------------------------------------------

test('C1: an address that starts with {v.<name>} saves (request url, subtitles.request url, fields.urlBase, subtitles.urlBase)', () => {
    const take = { name: 's', url: '{base}/s/{tmdb}', take: { u: 'next', dir: 'dir', h: 'host' } };
    const cases = {
        'source.requests.1.url': v2({ requests: [take, { name: 'g', url: '{v.u}' }] }),
        'source.fields.urlBase': v2({ requests: [take, { name: 'g', url: '{base}/g' }], fields: { list: 'files', url: 'url', urlBase: '{v.dir}/' } }),
        'source.subtitles.urlBase': v2({ requests: [take, { name: 'g', url: '{base}/g' }], subtitles: { list: 'subs', urlBase: '{v.dir}/' } }),
        'source.subtitles.request.url': v2({ requests: [take, { name: 'g', url: '{base}/g' }], subtitles: { list: 'subs', request: { url: '{v.u}/subs' } } }),
    };
    for (const [field, src] of Object.entries(cases)) assert.equal(refusal(src), null, field);
    assert.equal(refusal(v2({ requests: [take, { name: 'g', url: 'https://{v.h}/g' }], fields: { list: 'files', url: 'url', urlBase: '{base}/files/' } })), null);
    // Anything else still has to start with {base}, {v.<name>} or https://.
    assert.match(refusal(v2({ requests: [take, { name: 'g', url: 'x{v.u}' }] })) || '', /source\.requests\.1\.url: must start with \{base\}, \{v\.<name>\} or https:\/\//);
    assert.match(refusal(v2({ requests: [take, { name: 'g', url: '{base}/g' }], fields: { list: 'files', url: 'url', urlBase: 'http://{v.h}/' } })) || '', /source\.fields\.urlBase: must start with/);
});

// ---- G1 -------------------------------------------------------------------------

test('G1: a provider the registry cannot build is listed in the admin list, not only logged', async () => {
    const registry = require('../providers/registry');
    const shipped = records.shippedOf('atlantic');
    records.setOverlay([{ id: 'atlantic', isCustom: false, revision: 1, changes: { source: { ...shipped.source, output: 'nonsense' } } }]);
    const info = registry.providerInfo('atlantic');
    const err = console.error; const lines = []; console.error = (...a) => lines.push(a.join(' '));
    let module;
    try { module = registry.loadProvider(info.file); } finally { console.error = err; }
    assert.equal(module, null, 'not built');
    assert.ok(lines.some((l) => /Failed to build custom provider atlantic/.test(l)));
    const store = createProviderStore({ store: openStore(':memory:'), credentials: () => ({}), log: () => {} });
    const admin = createProviderAdmin({ store, tester: async () => { throw new Error('no test'); } });
    const list = admin.list();
    const b = list.broken.find((x) => x.id === 'atlantic');
    assert.ok(b, `listed: ${JSON.stringify(list.broken)}`);
    assert.match(b.error, /output/);
    assert.match(admin.describe('atlantic').buildError, /output/);
    // Repaired: the entry goes away.
    records.setOverlay([]);
    assert.ok(registry.loadProvider(info.file), 'built again');
    assert.equal(admin.list().broken.find((x) => x.id === 'atlantic'), undefined);
});

// ---- N1 -------------------------------------------------------------------------

test('N1: {season} and {episode} are filled in pick.episodes paths', async () => {
    const src = v2({ accepts: { movie: false, tv: true, id: 'tmdb' }, requests: [{ name: 'get', url: { tv: '{base}/t/{tmdb}' } }],
        pick: { item: 'show', titleId: 'id', episodes: { seasons: 'seasons', seasonNumber: 'n', list: 'eps{season}', episodeNumber: 'e{episode}.n' } } });
    assert.equal(refusal(src), null);
    const answer = { show: { id: '200946', seasons: [
        { n: 1, eps1: [{ e2: { n: 2 }, files: [{ url: 'https://cdn.example/s1e2.mp4' }] }] },
        { n: 2, eps2: [{ e2: { n: 2 }, files: [{ url: 'https://cdn.example/s2e2.mp4' }] }] }] } };
    const read = async (url, o) => (o && o.bytes ? { status: 206, url, bytes: mp4Head(2400) } : { status: 200, url, text: JSON.stringify(answer) });
    const rows = await quiet(() => J.create(rec(src), { deps: deps(read) }).resolveTitle('200946', 'tv', 2, 2));
    assert.equal(rows.length, 1, `rows: ${JSON.stringify(rows.why || rows)}`);
    assert.equal(rows[0].url, 'https://cdn.example/s2e2.mp4');
});

// ---- N2 (decision D2: JavaScript object key order, no Node change) ---------------

test('N2: a JSON body goes out in the record key order', async () => {
    const seen = [];
    const read = async (url, o) => { seen.push(o.body); return { status: 404, url, text: '' }; };
    const src = v2({ requests: [{ name: 'get', method: 'POST', url: '{base}/f', body: { type: 'json', fields: { zeta: '{tmdb}', alpha: 1, mid: true } } }] });
    await quiet(() => J.create(rec(src), { deps: deps(read) }).resolveTitle('579974', 'movie'));
    assert.deepEqual(seen, ['{"zeta":"579974","alpha":1,"mid":true}']);
});

// ---- N3 -------------------------------------------------------------------------

test('N3: fields.languageValue must be a known language, refused at save (files and master)', async () => {
    for (const lv of ['Klingon', 'xx', 'Unknown', 'und', 'original', 'Tamil Dub']) {
        for (const src of [v2({ fields: { list: 'files', url: 'url', languageValue: lv } }), v2({ output: 'master', fields: { url: 'url', languageValue: lv } })]) {
            const v = await schema.validateCreate({ id: 'lang', label: 'L', type: 'json-source', source: src });
            assert.equal(v.ok, false, lv);
            assert.ok(v.errors.some((e) => e.field === 'source.fields.languageValue'), `${lv}: ${JSON.stringify(v.errors)}`);
        }
    }
    for (const lv of ['Telugu', 'te', 'tel', 'Hindi']) {
        const v = await schema.validateCreate({ id: 'lang', label: 'L', type: 'json-source', source: v2({ fields: { list: 'files', url: 'url', languageValue: lv } }) });
        assert.equal(v.ok, true, `${lv}: ${JSON.stringify(v.errors)}`);
    }
});
