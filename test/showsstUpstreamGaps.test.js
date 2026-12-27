'use strict';
// Gaps between what the ShowsSt API offers and what the provider used.
// Measured 2026-12-23 from the laptop against https://q.vidgold.vip with the
// player's headers (fixtures: test/fixtures/showsst/, real answers, trimmed):
//   - RRR 579974 sources=s1 (Bloodstone) answers with subtitles: [] while the
//     player's own subtitle service /subtitles/movie/579974 lists 215 tracks,
//     Telugu among them (file served with CORS *). The player asks that
//     service on its own ("MissouriMonster"); the provider never did, so an
//     s1 answer reached viewers with no subtitles at all.
//   - sources=s4 (Obsidian) carries `h: 1012` and quality "Auto"; its first
//     segment probes 1920x1012. The player reads `h`; the row said "Auto".
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const FIX = path.join(__dirname, 'fixtures', 'showsst');
const fixture = (name) => JSON.parse(require('node:fs').readFileSync(path.join(FIX, name), 'utf8'));
const S1 = fixture('rrr-579974-s1.json');
const S4 = fixture('rrr-579974-s4.json');
const SUBS = fixture('rrr-579974-subtitles.json');

const realFetch = global.fetch;
const ENV = ['SHOWSST_BUDGET_MS', 'SHOWSST_HEDGE_MS', 'SHOWSST_API_BASE', 'SHOWSST_ORIGIN', 'SHOWSST_SUBS_WAIT_MS'];
let saved;

function load() {
    delete require.cache[require.resolve('../providers/showsst')];
    return require('../providers/showsst');
}
function book(order) {
    return { order: () => order.map((x) => (x === 'default' ? null : x)), ok() {}, fail() {} };
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const wait = (ms, signal) => new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason || new Error('aborted')); }, { once: true });
});
const PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10.0,\nhttps://seg.example/0.ts\n#EXT-X-ENDLIST\n';

// plan: { sources: { s1: body, ... }, subs: { ms, status, body } }
function stub(plan) {
    const asked = [];
    global.fetch = async (url, opts = {}) => {
        const u = new URL(url);
        if (u.hostname === 'q.vidgold.vip') {
            asked.push(u.pathname + (u.searchParams.get('sources') ? `?${u.searchParams.get('sources')}` : ''));
            if (u.pathname.startsWith('/subtitles/')) {
                const p = plan.subs || { status: 404, body: { error: 'no subtitles found' } };
                await wait(p.ms || 0, opts.signal);
                return json(p.body, p.status || 200);
            }
            const src = u.searchParams.get('sources') || 'default';
            return json(plan.sources[src] || { subtitles: [], source: null });
        }
        if (u.hostname === 'seg.example') throw new Error('getaddrinfo ENOTFOUND seg.example');
        // Stream hosts: the source url is an HLS playlist.
        return new Response(PLAYLIST, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    };
    return asked;
}

beforeEach(() => { saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]])); for (const k of ENV) delete process.env[k]; });
afterEach(() => { global.fetch = realFetch; for (const k of ENV) { if (saved[k] == null) delete process.env[k]; else process.env[k] = saved[k]; } });

test('an answer without subtitles takes the upstream subtitle service list, Telugu kept', async () => {
    const s = load(); s._setVariants(book(['s1', 's4', 's3', 's2', 'default']));
    const asked = stub({ sources: { s1: S1 }, subs: { body: SUBS } });
    const rows = await s.getShowsstStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].variant, 's1');
    assert.ok(asked.includes('/subtitles/movie/579974'), asked.join(', '));
    const langs = rows[0].subtitles.map((x) => x.lang);
    assert.deepEqual(langs, SUBS.map((x) => x.label));
    const te = rows[0].subtitles.find((x) => x.lang === 'Telugu');
    assert.equal(te.url, SUBS.find((x) => x.label === 'Telugu').file);
    assert.equal(new Set(rows[0].subtitles.map((x) => x.id)).size, rows[0].subtitles.length, 'ids unique');
});

test('a TV answer without subtitles asks the TV subtitle route', async () => {
    const s = load(); s._setVariants(book(['s1', 's4', 's3', 's2', 'default']));
    const asked = stub({ sources: { s1: S1 }, subs: { body: SUBS } });
    const rows = await s.getShowsstStreams('1396', 'tv', 1, 2);
    assert.ok(asked.includes('/subtitles/tv/1396/1/2'), asked.join(', '));
    assert.equal(rows[0].subtitles.length, SUBS.length);
});

test('an answer that carries its own subtitles keeps exactly those', async () => {
    const s = load(); s._setVariants(book(['s4', 's1', 's3', 's2', 'default']));
    stub({ sources: { s4: S4 }, subs: { body: SUBS } });
    const rows = await s.getShowsstStreams('579974', 'movie');
    assert.deepEqual(rows[0].subtitles.map((x) => x.url), S4.subtitles.map((x) => x.file));
});

test('a slow or missing subtitle service never holds the answer past the wait cap', async () => {
    process.env.SHOWSST_SUBS_WAIT_MS = '150';
    const s = load(); s._setVariants(book(['s1', 's4', 's3', 's2', 'default']));
    // Srimathi 1737773 measured: 404 {"error":"no subtitles found"} after 5776 ms.
    stub({ sources: { s1: S1 }, subs: { ms: 3000, status: 404, body: { error: 'no subtitles found' } } });
    const t0 = Date.now();
    const rows = await s.getShowsstStreams('1737773', 'movie');
    const took = Date.now() - t0;
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].subtitles, []);
    assert.ok(took < 1500, `took ${took} ms`);
});

test('a subtitle answer after the wait is not cut off: it joins the cached rows and the next run', async () => {
    process.env.SHOWSST_SUBS_WAIT_MS = '50';
    const later = require('../lib/media/languagesLater');
    later._lateSubs.clear();
    const { normaliseStream } = require('../utils/streamSchema');
    const s = load(); s._setVariants(book(['s1', 's4', 's3', 's2', 'default']));
    stub({ sources: { s1: S1 }, subs: { ms: 300, body: SUBS } });
    const t0 = Date.now();
    const rows = await s.getShowsstStreams('579974', 'movie');
    assert.ok(Date.now() - t0 < 1500);
    assert.deepEqual(rows[0].subtitles, []);
    assert.equal(rows.upstreamError, undefined);
    await new Promise((r) => setTimeout(r, 450));
    const cached = rows.map((r) => normaliseStream(r));
    assert.equal(later.apply(cached, { type: 'movie', tmdbId: '579974' })[0].subtitles.length, SUBS.length, 'late answer joined the cached row');
    assert.equal((later.apply(cached, { type: 'movie', tmdbId: '1' })[0].subtitles || []).length, 0, 'not another title');
    stub({ sources: { s1: S1 }, subs: { ms: 5000, body: [] } });
    const again = await s.getShowsstStreams('579974', 'movie');
    assert.equal(again[0].subtitles.length, SUBS.length, 'next run has it at once');
    later._lateSubs.clear();
});

test('a subtitle service error does not turn a miss into an outage or a listing', async () => {
    const s = load(); s._setVariants(book(['s4', 's1', 's3', 's2', 'default']));
    stub({ sources: {}, subs: { status: 500, body: { error: 'x' } } });
    const rows = await s.getShowsstStreams('1619638', 'movie');
    assert.equal(rows.length, 0);
    assert.equal(rows.notListed, true);
});

test('the stated source height labels the row quality (s4 h=1012 -> 1080p)', async () => {
    const s = load(); s._setVariants(book(['s4', 's1', 's3', 's2', 'default']));
    stub({ sources: { s4: S4 } });
    const rows = await s.getShowsstStreams('579974', 'movie');
    assert.equal(rows[0].quality, '1080p');
});

test('no height stated: quality stays as listed', async () => {
    const s = load(); s._setVariants(book(['s1', 's4', 's3', 's2', 'default']));
    stub({ sources: { s1: S1 }, subs: { body: SUBS } });
    const rows = await s.getShowsstStreams('579974', 'movie');
    assert.equal(rows[0].quality, 'Auto');
});
