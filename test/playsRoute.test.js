'use strict';
// GET /api/admin/plays (docs/api/admin.md "Plays") end to end through
// apiServer.js: the web /api/playback-report route and APK /api/events both
// count sessions; the APK legacy copy of an event is not counted twice; the
// route is behind requireAuth and resolves titles lazily.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('providers/registry.js', {
    listProviders: () => [{ name: 'castletv', enabled: true }],
    getProvider: () => null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
    return Promise.reject(new Error(`outbound fetch blocked in test: ${u}`));
};
const tmdbAsked = [];
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001',
    getDetails: async (type, id) => { tmdbAsked.push(`${type}:${id}`); return { title: `Film ${id}`, poster_path: '/p.jpg', release_date: '2020-01-01' }; } });
process.env.EVENTS_RATE_LIMIT_PER_MIN = '0';

const adminAuth = require('./_adminAuth').setupAdminAuth();
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections?.(); server.close(); });

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('plays route: 401 without a session, 400 for a bad range', async () => {
    const r = await fetch(`${base}/api/admin/plays?range=24h`);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const bad = await fetch(`${base}/api/admin/plays?range=1h`, { headers: adminAuth.headers() });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'BAD_RANGE');
    // Review 2026-12-19 L8: only the range table's own keys.
    for (const range of ['constructor', 'toString', '__proto__']) {
        const r2 = await fetch(`${base}/api/admin/plays?range=${range}`, { headers: adminAuth.headers() });
        assert.equal(r2.status, 400, range);
    }
});

test('plays route: web sessions, an APK event and its legacy copy, Telugu share and titles', async () => {
    const web = (over) => ({ tmdbId: 579974, type: 'movie', provider: 'castletv', mediaUrl: null, client: 'web',
        playedOk: true, ok: true, audioLang: 'Telugu', startupMs: 900, ...over });
    // Viewer A: one source fails, the next plays -> one ok play.
    await post('/api/playback-report', web({ playId: 'webA00001', playedOk: false, ok: false, reason: 'boom', provider: 'netmirror' }));
    await post('/api/playback-report', web({ playId: 'webA00001' }));
    // Viewer B, same title and egress IP, Hindi.
    await post('/api/playback-report', web({ playId: 'webB00001', audioLang: 'Hindi' }));
    // APK play event, then the same play on the legacy route (fallback after a 404).
    const ev = { id: 'evt-plays-0001', at: Date.now() - 1000, kind: 'play', t: 'movie', tmdb: 111, provider: 'castletv',
        ok: true, startupMs: 2100, waitMs: 4000, stallMs: 0, wantLang: 'te', heardLangs: ['te'], langOk: true,
        appVersion: '1.2.79', resolvePath: 'device' };
    assert.equal((await post('/api/events', { v: 1, app: '1.2.79', dev: 'tv', events: [ev] })).status, 200);
    await post('/api/playback-report', { tmdbId: 111, type: 'movie', season: 0, episode: 0, provider: 'castletv',
        mediaIdentity: null, playedOk: true, ok: true, startupMs: 2100, waitMs: 4000, stallCount: 0, stallMs: 0,
        recoveryCount: 0, audioLang: 'te', langOk: true, device: 'tv' });

    const r = await fetch(`${base}/api/admin/plays?range=24h`, { headers: adminAuth.headers() });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.totals, { plays: 3, ok: 3, fails: 0, failRate: 0, teluguPlays: 2, knownLangPlays: 3, teluguShare: 2 / 3 });
    assert.deepEqual(j.byClient.map((x) => [x.key, x.plays]), [['web', 2], ['apk', 1]]);
    assert.deepEqual(j.byAppVersion.map((x) => x.key).sort(), ['-', '1.2.79']);
    assert.deepEqual(j.byResolvePath.map((x) => x.key).sort(), ['-', 'device']);
    const top = j.top.find((t) => t.tmdbId === 579974);
    assert.deepEqual([top.plays, top.title, top.posterPath, top.year], [2, 'Film 579974', '/p.jpg', 2020]);
    assert.deepEqual([...top.languages].sort(), ['Hindi', 'Telugu']);
    assert.equal(j.persistent, true);
    assert.equal(j.retentionDays, 30);
    assert.equal(tmdbAsked.length, 2);
    await fetch(`${base}/api/admin/plays?range=7d`, { headers: adminAuth.headers() });
    assert.equal(tmdbAsked.length, 2, 'titles come from the SQLite cache on the next read');
});

test('plays route: review 2026-12-19 H1/H2: web prefOk false records no Telugu; an APK session and its legacy copy with a playId count once', async () => {
    // Web: the row played without Telugu tags, though Telugu was asked for.
    await post('/api/playback-report', { tmdbId: 656908, type: 'movie', provider: 'castletv', mediaUrl: null, client: 'web',
        playedOk: true, ok: true, audioLang: 'Telugu', prefOk: false, playId: 'webC0000123' });
    // APK: two viewers on one IP and title, each with a session id; viewer 1 also on the legacy route.
    const ev = (id, playId) => ({ id, at: Date.now() - 1000, kind: 'play', t: 'movie', tmdb: 222, provider: 'castletv',
        ok: true, startupMs: 2100, waitMs: 4000, wantLang: 'Telugu', heardLangs: ['Telugu'], langOk: true, playId });
    await post('/api/events', { v: 1, app: '1.2.80', events: [ev('evt-plays-0101', 'apkSession000001')] });
    await post('/api/events', { v: 1, app: '1.2.80', events: [ev('evt-plays-0102', 'apkSession000002')] });
    await post('/api/playback-report', { tmdbId: 222, type: 'movie', season: 0, episode: 0, provider: 'castletv',
        playedOk: true, ok: true, startupMs: 2100, waitMs: 4000, audioLang: 'Telugu', langOk: true, playId: 'apkSession000001' });
    const j = await (await fetch(`${base}/api/admin/plays?range=24h`, { headers: adminAuth.headers() })).json();
    const t656908 = j.top.find((t) => t.tmdbId === 656908);
    assert.deepEqual([t656908.plays, t656908.languages], [1, []], 'counted, with no language claimed');
    assert.equal(j.top.find((t) => t.tmdbId === 222).plays, 2);
    assert.equal(typeof j.capped, 'number');
});
