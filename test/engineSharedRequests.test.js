'use strict';
// Requests the engine shares across the sources of one title (providers/types).
//  1. The shared subtitle request (finish.subtitles onAnsweringHost) lives as long as the title, not as long as
//     the source that started it: the first source dies (dead segment), a later one wins, the hedge cancels the
//     first, and the winner still gets the subtitles (now, or late through keepLate).
//  2. The mp4 tag probe runs once per file: the early probe and the answer's cold-file pass use one key.
// Local HTTP server, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const records = require('../lib/providers/records');
const jsonSource = require('../providers/types/json-source');
const Books = require('../providers/types/jsonSourceBooks');
const Plan = require('../providers/types/steps/asksPlan');
const Hosts = require('../providers/types/steps/asksHosts');

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const srcOf = (url) => (/sources=([a-z0-9]+)/.exec(url) || [])[1] || 'default';

async function localSource(routes) {
    const open = new Set(); const got = [];
    const srv = http.createServer(async (req, res) => {
        open.add(res);
        const g = { host: req.headers['x-host'], url: req.url, aborted: false, answered: false };
        got.push(g);
        res.on('close', () => { open.delete(res); if (!g.answered) g.aborted = true; });
        const r = await routes(req.headers['x-host'], req.url);
        if (res.destroyed) return;
        g.answered = true;
        res.writeHead(r.status || 200); res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const read = async (url, o = {}) => {
        const u = new URL(url);
        const signals = [AbortSignal.timeout(o.timeoutMs || 5000), ...(o.signal ? [o.signal] : [])];
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.any(signals) });
        if (o.bytes) return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), url };
        return { status: r.status, text: await r.text(), retryAfter: null, url };
    };
    return { read, got, close: () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); }) };
}

function quiet() { const log = console.log; console.log = () => {}; return () => { console.log = log; }; }
function fresh() { Books._reset(); Hosts.setHealedFront(() => null); Plan.setVariants({ order: (id, list) => list, ok: () => {}, fail: () => {} }); }
function done() { Plan.setVariants(null); Hosts.setHealedFront(null); }

const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://cdn.example/s4/seg0.ts\n#EXT-X-ENDLIST\n';

// s4 answers a master whose first segment is dead; s1 answers a file 300 ms later and wins; subtitles take subsMs.
async function firstSourceDies(subsMs) {
    fresh();
    const files = { source: { label: 'MovieBox', url: 'https://files.example/a', qualities: [{ url: 'https://files.example/1080.mp4', quality: '1080p', codec: 'h264' }] } };
    const src = await localSource(async (h, url) => {
        if (h === 'q.vidgold.vip' && url.startsWith('/movie')) {
            if (srcOf(url) === 's4') return { body: { source: { label: 'X', url: 'https://cdn.example/s4/master.m3u8' } } };
            if (srcOf(url) === 's1') { await sleep(300); return { body: files }; }
            return { body: { source: null } };
        }
        if (h === 'q.vidgold.vip' && url.startsWith('/subtitles')) { await sleep(subsMs); return { body: [{ file: 'https://subs.example/te.vtt', label: 'Telugu' }] }; }
        if (h === 'cdn.example') return { body: MEDIA };
        return { status: 404, body: '' };
    });
    const kept = [];
    const restore = quiet();
    try {
        const deps = { read: src.read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => null, probeLater: () => {}, baseOf: (id, b) => b, later: () => {},
            probeTags: async () => null,
            verifyBytes: async (row) => (row.url.includes('/s4/') ? { ok: false, reason: 'segment short (12 bytes)' } : { ok: true }),
            // keepLate: the caller keeps the answer promise; a late answer joins the rows on the next read.
            subtitlesWithin: async ({ answer, waitMs }) => { kept.push(answer); return Promise.race([answer, sleep(waitMs).then(() => null)]); } };
        const rows = await jsonSource.create(records.get('showsst'), { deps }).resolveTitle('579974', 'movie');
        const late = kept.length ? await kept[0] : null;
        await sleep(100);
        return { rows, late, subs: src.got.filter((g) => g.url.startsWith('/subtitles')), asks: src.got.filter((g) => g.url.startsWith('/movie')).map((g) => srcOf(g.url)) };
    } finally { restore(); await src.close(); done(); }
}

test('shared subtitle request: the first source dies, the winner gets the subtitles at once', async () => {
    const r = await firstSourceDies(0);
    assert.deepEqual(r.asks.slice(0, 2), ['s4', 's1']);
    assert.deepEqual(r.rows.map((x) => x.url), ['https://files.example/1080.mp4#.mp4']);
    assert.equal(r.rows[0].subtitles.length, 1);
    assert.equal(r.subs.length, 1);
});

test('shared subtitle request: slow subtitles outlive the first source and reach keepLate', async () => {
    const r = await firstSourceDies(2500);
    assert.deepEqual(r.rows.map((x) => x.url), ['https://files.example/1080.mp4#.mp4']);
    assert.equal(r.subs.length, 1, 'one subtitle request for the title');
    assert.equal(r.subs[0].aborted, false, 'the cancel of the first source does not abort the shared request');
    assert.equal(r.subs[0].answered, true);
    assert.deepEqual((r.late || []).map((x) => x.url), ['https://subs.example/te.vtt'], 'keepLate gets the late answer');
});

test('mp4 tag probe: one probe per file, and the probe labels the row', async () => {
    fresh();
    const files = { source: { label: 'MovieBox', url: 'https://files.example/a', qualities: [{ url: 'https://files.example/1080.mp4', quality: '1080p', codec: 'h264' }, { url: 'https://files.example/720.mp4', quality: '720p', codec: 'h264' }] }, subtitles: [{ file: 'https://subs.example/x.vtt', label: 'English' }] };
    const src = await localSource(async (h, url) => ({ body: h === 'q.vidgold.vip' && url.startsWith('/movie') && srcOf(url) === 's4' ? files : { source: null } }));
    const probes = []; const laters = [];
    const tags = { 'https://files.example/1080.mp4': [{ language: 'tel' }] };
    const deps = { read: src.read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, baseOf: (id, b) => b,
        probeTags: async (u) => { probes.push(u); await sleep(50); return tags[u.replace(/#.*$/, '')] || []; },
        later: (id, t, work) => { laters.push(Promise.resolve().then(work)); } };
    const restore = quiet();
    let rows;
    try { rows = await jsonSource.create(records.get('showsst'), { deps }).resolveTitle('579974', 'movie'); await Promise.all(laters); await sleep(100); } finally { restore(); await src.close(); done(); }
    assert.equal(probes.length, 2, `one probe per file, got ${JSON.stringify(probes)}`);
    assert.deepEqual(new Set(probes.map((u) => u.replace(/#.*$/, ''))), new Set(['https://files.example/1080.mp4', 'https://files.example/720.mp4']));
    const tel = rows.find((x) => x.url.startsWith('https://files.example/1080.mp4'));
    assert.deepEqual(tel.languages, ['Telugu']);
    assert.equal(tel.languageSource, 'mp4-tag');
});
