'use strict';
// HTTP surface of device events v1 (docs/api/events.md): POST /api/events,
// the rate limit on it and on /api/playback-report, and the resolve-config
// revision + ETag.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const express = require('express');

process.env.EVENTS_RATE_LIMIT_PER_MIN = '8';

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('providers/registry.js', {
    listProviders: () => [], getProvider: () => null, getCookieStats: () => ({}), PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', { verifyTopStreams: async (s) => s });
const app = require('../apiServer');
const { getStore } = require('../utils/store');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const post = (p, body, ip) => fetch(`${base}${p}`, { method: 'POST',
    headers: { 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
const ev = (id, over = {}) => ({ id, at: Date.now(), kind: 'play', t: 'movie', tmdb: 424242, provider: 'castletv',
    identity: 'cdn.events.test/a/index.m3u8', ok: true, wantLang: 'Telugu', heardLangs: ['Telugu'], langOk: true, ...over });

test('POST /api/events: accepted, duplicate and rejected counts, cfgRev returned', async () => {
    const r = await post('/api/events', { v: 1, app: 't', dev: 'mobile', events: [ev('route-0001'), ev('route-0002', { tmdb: 0 })] }, '10.0.0.1');
    assert.strictEqual(r.status, 200);
    const j = await r.json();
    assert.strictEqual(j.ok, true);
    assert.strictEqual(j.accepted, 1);
    assert.deepStrictEqual(j.rejected, [{ i: 1, id: 'route-0002', error: 'bad_tmdb' }]);
    assert.match(j.cfgRev, /^[0-9a-f]{16}$/);
    const again = await (await post('/api/events', { v: 1, events: [ev('route-0001')] }, '10.0.0.1')).json();
    assert.strictEqual(again.duplicates, 1);
    // Review 2026-12-19 finding 1: tag-derived langOk is manifest-grade.
    const tagged = getStore().audioEvidenceFor('cdn.events.test/a/index.m3u8').find((x) => x.source === 'manifest' && x.lang === 'Telugu');
    assert.strictEqual(tagged && tagged.refuted, 0);
});

test('POST /api/events: bad envelope 400, body over 32 KB 413', async () => {
    const bad = await post('/api/events', { v: 9, events: [ev('route-0003')] }, '10.0.0.2');
    assert.strictEqual(bad.status, 400);
    assert.strictEqual((await bad.json()).error, 'unsupported_version');
    const big = { v: 1, events: [ev('route-0004', { reason: 'x'.repeat(40000) })] };
    const r = await post('/api/events', big, '10.0.0.2');
    assert.strictEqual(r.status, 413);
    assert.strictEqual((await r.json()).error, 'too_large');
});

test('rate limit: /api/events and /api/playback-report answer 429 past the per-IP limit', async () => {
    const statuses = [];
    for (let i = 0; i < 9; i++) statuses.push((await post('/api/events', { v: 1, events: [ev(`route-rl-${i}x`)] }, '10.0.0.3')).status);
    assert.deepStrictEqual(statuses.slice(0, 8), Array(8).fill(200));
    assert.strictEqual(statuses[8], 429);
    const rep = [];
    for (let i = 0; i < 9; i++) {
        rep.push((await post('/api/playback-report', { tmdbId: 424243, type: 'movie', provider: 'castletv', ok: true }, '10.0.0.4')).status);
    }
    assert.deepStrictEqual(rep.slice(0, 8), Array(8).fill(200));
    assert.strictEqual(rep[8], 429);
});

test('old APK: /api/playback-report still stores a report', async () => {
    const r = await post('/api/playback-report', { tmdbId: 424244, type: 'movie', provider: 'CastleTV', playedOk: true, startupMs: 900 }, '10.0.0.5');
    assert.strictEqual(r.status, 200);
    const rows = getStore().sourceStatsFor({ tmdbId: 424244, type: 'movie' });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].provider, 'castletv');
});

async function serveConfig(source) {
    const a = express();
    require('../routes/resolveConfig').registerResolveConfigRoute(a, source);
    const s = await new Promise((r) => { const x = a.listen(0, '127.0.0.1', () => r(x)); });
    const url = `http://127.0.0.1:${s.address().port}/api/resolve-config`;
    return { url, close: () => new Promise((r) => s.close(r)) };
}

test('resolve-config: revision in body, ETag header, 304 on If-None-Match', async () => {
    let doc = { version: 7, ttlSec: 300, vidrift: { bases: ['https://a.example'] } };
    const srv = await serveConfig({ snapshot: () => JSON.parse(JSON.stringify(doc)) });
    try {
        const r = await fetch(srv.url);
        assert.strictEqual(r.status, 200);
        const body = await r.json();
        assert.match(body.revision, /^[0-9a-f]{16}$/);
        assert.strictEqual(r.headers.get('etag'), `"${body.revision}"`);
        const same = await fetch(srv.url, { headers: { 'if-none-match': `"${body.revision}"` } });
        assert.strictEqual(same.status, 304);
        assert.strictEqual(same.headers.get('etag'), `"${body.revision}"`);
        const weak = await fetch(srv.url, { headers: { 'if-none-match': `"zzz", W/"${body.revision}"` } });
        assert.strictEqual(weak.status, 304);
        doc = { ...doc, vidrift: { bases: ['https://b.example'] } };
        const changed = await fetch(srv.url, { headers: { 'if-none-match': `"${body.revision}"` } });
        assert.strictEqual(changed.status, 200);
        const b2 = await changed.json();
        assert.notStrictEqual(b2.revision, body.revision);
        assert.deepStrictEqual(b2.vidrift.bases, ['https://b.example']);
    } finally { await srv.close(); }
});
