'use strict';
// Wave 4: showsst runs on the shared engine from its record (parts asks, proof, rows). The old code stays in
// providers/showsst.js; providers/legacy/showsst.js is that file, run by env PROVIDER_ENGINE_LEGACY or record
// engine 'legacy'. The record runs against a real local server here; the full comparison is the safety net
// (scratchpad moves/w4-showsst, net.sh), not this file.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const registry = require('../providers/registry');
const records = require('../lib/providers/records');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const Books = require('../providers/types/jsonSourceBooks');
const Plan = require('../providers/types/steps/asksPlan');
const Hosts = require('../providers/types/steps/asksHosts');

const ID = 'showsst';
const FN = 'getShowsstStreams';
const TITLE = { type: 'movie', tmdbId: '579974', season: null, episode: null };

function withEnv(value, fn) {
    const before = process.env.PROVIDER_ENGINE_LEGACY;
    if (value === null) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = value;
    const restore = () => { if (before === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = before; };
    return Promise.resolve().then(fn).finally(restore);
}
async function withRecordLegacy(fn) {
    const realGet = records.get;
    records.get = (name) => { const r = realGet.call(records, name); return r && r.id === ID ? { ...r, engine: 'legacy' } : r; };
    try { return await fn(); } finally { records.get = realGet; }
}
function watch() {
    const info = registry.providerInfo(ID);
    const built = registry.loadProvider(info.file);
    const calls = [];
    const module = { ...built, resolve: async (ctx) => { calls.push(['engine', ctx.record.id]); return { status: 'ok', streams: [], notListed: false }; } };
    const kept = require('../providers/legacy/showsst.js');
    const real = kept[FN];
    const oldRows = [{ url: 'https://media.example/old.mp4' }];
    kept[FN] = async (...a) => { calls.push(['old', ...a]); return oldRows; };
    return { info, module, calls, oldRows, restore: () => { kept[FN] = real; } };
}

test('showsst: the record is json-source on engine 3, built from part keys only, and the kept file is the old code', () => {
    const r = records.get(ID);
    assert.equal(r.type, 'json-source');
    assert.equal(r.entry, FN);
    assert.equal(r.engine, undefined);
    assert.equal(r.source.engine, 3);
    assert.doesNotThrow(() => jsonSource.assertRunnable(r));
    const parts = Object.keys(STEPS.settingsOf(r.source) || {}).sort();
    assert.deepEqual(parts, ['asks', 'proof', 'rows']);
    assert.equal(require('../providers/legacy/showsst.js'), require('../providers/showsst.js'));
    assert.equal(registry.providerInfo(ID).custom, true);
    // The heal facts come from the kept file.
    assert.equal(registry.loadProvider(registry.providerInfo(ID).file).UPSTREAM, require('../providers/showsst.js').UPSTREAM);
});

test('showsst: no switch runs the engine; env and record legacy run the old code with the title arguments', async () => {
    const w = watch();
    try {
        await withEnv(null, async () => {
            assert.equal(registry.engineOf(ID), 'contract');
            await registry.runEngine(w.info, w.module, TITLE);
        });
        await withEnv(`nexus, ${ID}`, async () => {
            assert.equal(registry.engineOf(ID), 'legacy');
            assert.equal(await registry.runEngine(w.info, w.module, TITLE), w.oldRows);
        });
        await withEnv(null, () => withRecordLegacy(async () => {
            assert.equal(registry.engineOf(ID), 'legacy');
            assert.equal(await registry.runEngine(w.info, w.module, TITLE), w.oldRows);
        }));
    } finally { w.restore(); }
    assert.deepEqual(w.calls, [['engine', ID], ['old', '579974', 'movie', null, null], ['old', '579974', 'movie', null, null]]);
});

/** A real local server: routes(host, url) gives { status, body } . Hosts ride in x-host. */
async function localSource(routes) {
    const open = new Set();
    const got = [];
    const srv = http.createServer((req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        got.push({ host: req.headers['x-host'], url: req.url, headers: req.headers });
        const r = routes(req.headers['x-host'], req.url);
        res.writeHead(r.status || 200);
        res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const read = async (url, o = {}) => {
        const u = new URL(url);
        const signals = [AbortSignal.timeout(o.timeoutMs || 3000), ...(o.signal ? [o.signal] : [])];
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.any(signals) });
        if (o.bytes) return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), url };
        return { status: r.status, text: await r.text(), retryAfter: r.headers.get('retry-after'), url };
    };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, got, close };
}
const srcOf = (url) => (/sources=([a-z0-9]+)/.exec(url) || [])[1] || 'default';
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

test('showsst record, real local server: the first host fails, the second answers s4 with its own front; mp4 files, hevc dropped', async () => {
    Books._reset(); Hosts.setHealedFront(() => null);
    Plan.setVariants({ order: (id, list) => list, ok: () => {}, fail: () => {} });
    const files = { source: { label: 'MovieBox', url: 'https://files.example/a', qualities: [
        { url: 'https://files.example/1080.mp4', quality: '1080p', codec: 'h264' },
        { url: 'https://files.example/2160.mp4', quality: '2160p', codec: 'hevc' }] }, subtitles: [{ file: 'https://subs.example/te.vtt', label: 'Telugu' }] };
    const src = await localSource((h, url) => {
        if (h === 'q.vidgold.vip') return { status: 503, body: '' };
        if (h === 'm.vidgold.vip' && url.startsWith('/movie')) return srcOf(url) === 's4' ? { body: files } : { body: { source: null } };
        return { status: 404, body: '' };
    });
    try {
        const rec = records.get(ID);
        const deps = { read: src.read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => null, probeLater: () => {}, baseOf: (id, b) => b, later: () => {} };
        const rows = await quiet(() => jsonSource.create(rec, { deps }).resolveTitle('579974', 'movie'));
        assert.deepEqual(rows.map((r) => [r.url, r.quality, r.container]), [['https://files.example/1080.mp4#.mp4', '1080p', 'mp4']]);
        assert.deepEqual(rows[0].subtitles.map((s) => [s.url, s.lang, s.id]), [['https://subs.example/te.vtt', 'Telugu', 'sst-0']]);
        const asks = src.got.filter((g) => g.url.startsWith('/movie'));
        assert.deepEqual(asks.slice(0, 2).map((g) => [g.host, srcOf(g.url), g.headers.origin, g.headers.referer]),
            [['q.vidgold.vip', 's4', 'https://vidqueen.st', 'https://vidqueen.st/'], ['m.vidgold.vip', 's4', 'https://player.vidmario.net', 'https://player.vidmario.net/']]);
        for (const name of ['accept-language', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-ch-ua', 'sec-ch-ua-platform', 'priority']) assert.ok(asks[0].headers[name], name);
    } finally { await src.close(); Plan.setVariants(null); Hosts.setHealedFront(null); }
});
