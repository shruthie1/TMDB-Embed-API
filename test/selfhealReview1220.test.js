'use strict';
// Self-heal false-dead findings from the 2026-12-20 prod reviews
// (docs/diagnostics/2026-12-20-review-*.md). No network.
const { test } = require('node:test');
const assert = require('node:assert');

const { createCanary, EXCLUDED, serveSkip } = require('../lib/selfheal/canary');
const { openStore } = require('../utils/store');
const { classify } = require('../lib/selfheal/classify');

const TE = [{ url: 'https://x/te.m3u8', languages: ['Telugu'] }];
const EN = [{ url: 'https://x/en.m3u8', languages: ['English'] }];

function canaryWith(p) {
    const t = Date.UTC(2026, 11, 20, 8, 0, 0);
    const store = openStore(':memory:');
    const lines = [];
    const canary = createCanary({ providers: () => [p], store, classify: (i) => classify(i),
        heal: async () => ({ applied: false }), recordOutcome: () => {}, now: () => t, log: (l) => lines.push(l) });
    return { canary, store, lines };
}
const provider = (name, answer, verifyTitle) => ({ name, enabled: true, verifyTitle,
    resolve: async () => (typeof answer === 'function' ? answer() : answer) });

// 1. The HubCloud canary title 1709391 lists Telugu: telugu_ok must be read.
test('1 hubcloud canary title 1709391 records telugu_ok', async () => {
    const s = canaryWith(provider('hubcloud', TE, { tmdbId: '1709391' }));
    await s.canary.tick();
    assert.equal(s.store.canaryGet('hubcloud').telugu_ok, 1);
    s.store.close();
});

// 2. A 404 on the HubCloud player page of a listed title is a title miss.
test('2 hubcloud: player page 404 on a listed title is titleEmpty; other errors are not', async () => {
    const hub = require('../providers/hubcloud');
    const saved = { ...hub._deps };
    hub._reset();
    const config = () => ({ ...hub.CONFIG_DEFAULTS });
    try {
        Object.assign(hub._deps, { config, runtimeMinutes: async () => null,
            catalog: async () => ({ servers: [{ name: 'HubCloud', url: 'https://hdplay4u.tv/play/abc' }] }),
            read: async () => ({ status: 404, text: 'not found' }) });
        await assert.rejects(hub.getHubcloudStreams('734253', 'movie'),
            (e) => /HubCloud upstream HTTP 404/.test(e.message) && e.titleEmpty === true);
        hub._deps.read = async () => ({ status: 500, text: '' });
        await assert.rejects(hub.getHubcloudStreams('734253', 'movie'), (e) => e.status === 500 && e.titleEmpty !== true);
    } finally { Object.assign(hub._deps, saved); hub._reset(); }
});

// 3. A partial answer (rows came back) is state 'partial', not 'down', and is not a fail.
test('3 canary: a partial answer writes state partial and does not grow fails', async () => {
    const s = canaryWith(provider('gdmirror', () => Object.assign([...EN], { upstreamError: 'child failed' })));
    await s.canary.tick();
    const row = s.store.canaryGet('gdmirror');
    assert.equal(row.state, 'partial');
    assert.equal(row.fails, 0);
    assert.equal(row.runs, 1);
    s.store.close();
});

// 4a. linkedResolver: every child said not-listed and none errored -> notListed, not a throw.
test('4a linked: only child not-listed and no errors -> [] notListed; a child error still throws', async () => {
    const { resolveLinked } = require('../lib/mmhub/linkedResolver');
    const seed = '<iframe id="playerFrame" src="https://embed.vidrift.net/embed/tv/200946/1/1" data-platform="vidrift"></iframe>';
    const opts = (resolveService) => ({ provider: 'cineverse', display: 'Cineverse', seedText: seed,
        read: async () => ({ status: 404, text: '' }), resolveService, runtimeMinutes: async () => 0 });
    const ctx = { tmdbId: '200946', type: 'tv', season: 1, episode: 1 };
    const rows = await resolveLinked('https://rozgarlelo.modiplay.xyz/embed/tmdb/tv?id=200946', ctx,
        opts(async () => Object.assign([], { notListed: true })));
    assert.deepEqual([...rows], []);
    assert.equal(rows.notListed, true);
    const none = await resolveLinked('https://rozgarlelo.modiplay.xyz/embed/tmdb/tv?id=200946', ctx, opts(async () => []));
    assert.deepEqual([...none], []);
    await assert.rejects(resolveLinked('https://rozgarlelo.modiplay.xyz/embed/tmdb/tv?id=200946', ctx,
        opts(async () => { throw new Error('Vidrift: boom'); })), /no supported playable sources.*vidrift: Vidrift: boom/);
});

// 4b + 6. mm-canary: a not-listed answer on a Telugu-baseline title and a
// segment timeout are not failures; a degraded server resets on the next run.
function mmHarness({ resolve, verify }) {
    const { createMmCanary } = require('../lib/mmhub/canary');
    const store = openStore(':memory:');
    const lines = [];
    const c = createMmCanary({ store, servers: () => [{ name: 'Cineverse', extractor: 'cineverse' }],
        titles: () => [{ tmdbId: '579974', type: 'movie', label: 'RRR' },
            { tmdbId: '200946', type: 'series', season: 1, episode: 1, label: 'Dhootha S1E1' }],
        resolve, verify, isTelugu: (r) => (r.languages || []).includes('Telugu'), log: (l) => lines.push(l) });
    return { c, store, lines };
}

test('4b mm-canary: Dhootha not-listed with a Telugu baseline does not keep cineverse degraded', async () => {
    const h = mmHarness({
        resolve: async (_x, t) => (t.tmdbId === '579974' ? TE : Object.assign([], { notListed: true })),
        verify: async () => ({ ok: true }) });
    h.store.canaryPut('mm:cineverse', { state: 'degraded', fails: 3, last_error: 'error Dhootha S1E1: ...' });
    h.store.canaryPut('mm:cineverse:tv:200946:1:1', { telugu_ok: 1 });
    await h.c.runOne({ name: 'Cineverse', extractor: 'cineverse' });
    assert.equal(h.store.canaryGet('mm:cineverse').state, 'ok', h.lines.join('\n'));
    h.store.close();
});

test('6 mm-canary: a segment timeout is slow, not a failure; a 403 still fails', async () => {
    let reason = 'timeout';
    const h = mmHarness({ resolve: async (_x, t) => (t.tmdbId === '579974' ? TE : []),
        verify: async () => ({ ok: false, reason }) });
    await h.c.runOne({ name: 'Cineverse', extractor: 'cineverse' });
    assert.equal(h.store.canaryGet('mm:cineverse').state, 'ok', h.lines.join('\n'));
    reason = 'http 403';
    await h.c.runOne({ name: 'Cineverse', extractor: 'cineverse' });
    assert.equal(h.store.canaryGet('mm:cineverse').state, 'degraded');
    assert.match(h.store.canaryGet('mm:cineverse').last_error, /segment RRR/);
    h.store.close();
});

// 5. The proof fetch resolves *.interkh.com through the DNS fallback.
test('5 proofFetch defaults to fetchWithFallback', () => {
    const proof = require('../lib/selfheal/proof');
    proof._setDeps({});
    assert.equal(proof.proofFetch(), require('../utils/dnsFallback').fetchWithFallback);
});

// 7. While the VM newtv block holds, APK callers skip netmirror (the device resolves it).
test('7 serve-skip netmirror for APK callers while the newtv block holds; web keeps it', () => {
    const store = openStore(':memory:');
    const w = console.warn; const lines = [];
    console.warn = (...a) => lines.push(a.join(' '));
    try {
        const blocked = { newtvBlockedMs: () => 3600000 };
        const open = { newtvBlockedMs: () => 0 };
        assert.equal(serveSkip('netmirror', null, store, () => false, blocked), true);
        assert.equal(serveSkip('netmirror', null, store, () => false, blocked), true);
        assert.equal(serveSkip('netmirror', 'web', store, () => false, blocked), false);
        assert.equal(serveSkip('netmirror', null, store, () => false, open), false);
        assert.equal(serveSkip('castletv', null, store, () => false, blocked), false);
        assert.equal(lines.filter((l) => l.startsWith('[canary] serve-skip netmirror')).length, 1);
    } finally { console.warn = w; store.close(); }
});

// 8. vaplayer canary stopped; device-only verdicts come from device stats.
test('8a the VM canary never runs vaplayer', () => {
    assert.ok(EXCLUDED.has('vaplayer'));
});

test('8b admin verdict for device-only providers comes from device stats, not stale VM counts', () => {
    const { createAdmin } = require('../routes/admin');
    const { metrics } = require('../lib/runtime/metrics');
    const savedHealth = metrics.providerHealth.vaplayer;
    metrics.providerHealth.vaplayer = { trippedUntil: Date.now() + 3600000, hit: 0, empty: 0, error: 84, timeout: 0, consecutiveMisses: 5, lastErr: 'no apiToken' };
    let plays = [];
    const store = { canaryGet: () => null, healLedgerGet: () => null,
        deviceProviderAll: () => [{ provider: 'vaplayer', ok: 6, empty: 0, error: 2, timeout: 0 }, { provider: 'mapple', ok: 5, empty: 0, error: 3, timeout: 0 }],
        playStatsByProvider: () => plays };
    const registry = { listProviders: () => [{ name: 'vaplayer', enabled: true }, { name: 'mapple', enabled: true }] };
    try {
        const admin = createAdmin({ store, registry, history: { status: () => ({}) } });
        let byName = Object.fromEntries(admin.statusDetail().providers.map((p) => [p.name, p]));
        assert.equal(byName.vaplayer.verdict, 'healthy');
        assert.equal(byName.vaplayer.verdictSource, 'device');
        assert.deepEqual(byName.vaplayer.device.resolve, { ok: 6, empty: 0, error: 2, timeout: 0 });
        assert.equal(byName.mapple.verdict, 'healthy');
        plays = [{ provider: 'vaplayer', ok: 0, fail: 4 }];
        byName = Object.fromEntries(admin.statusDetail().providers.map((p) => [p.name, p]));
        assert.equal(byName.vaplayer.verdict, 'failing', 'every device play failed');
    } finally { metrics.providerHealth.vaplayer = savedHealth; if (savedHealth === undefined) delete metrics.providerHealth.vaplayer; }
});

// 9. APK builds before 1.2.78 send mediaUrl with an okhttp User-Agent.
test('9 clientOfReport: okhttp UA or a mediaUrl body without client is apk; client web is web', () => {
    const { clientOfReport } = require('../lib/plays/counter');
    assert.equal(clientOfReport({ tmdbId: 1, mediaUrl: 'https://x/a.m3u8' }, { 'user-agent': 'okhttp/4.12.0' }), 'apk');
    assert.equal(clientOfReport({ client: 'web', mediaUrl: 'x' }, { 'user-agent': 'okhttp/4.12.0' }), 'apk');
    assert.equal(clientOfReport({ tmdbId: 1, mediaUrl: 'x' }), 'apk');
    assert.equal(clientOfReport({ tmdbId: 1, mediaUrl: 'x' }, { 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/131' }), 'web');
    assert.equal(clientOfReport({ client: 'web' }), 'web');
    assert.equal(clientOfReport({ client: 'web' }, { 'user-agent': 'Mozilla/5.0' }), 'web');
});

// 11. Nexus: try each server's fallbackUrl when url gives no playlist; the
// thrown error carries the manifest reason.
function nexusWith(readManifest) {
    const nexus = require('../providers/nexus');
    const hex = (s) => Buffer.from([...Buffer.from(s, 'utf8')].map((b, i) => b ^ 'nexus-super-secret-key-999'.charCodeAt(i % 26))).toString('hex');
    const saved = { ...nexus._deps };
    nexus._reset();
    Object.assign(nexus._deps, {
        catalog: async () => ({ servers: [{ name: 'Nexus', url: 'https://www.moviesnexus.fun/movie/579974' }] }),
        read: async (url) => {
            if (/\/movie\/579974$/.test(url)) return { status: 200, text: '1:{"token":"t","nonce":"n","timestamp":1}' };
            if (/\/api\/extract/.test(url)) return { status: 200, text: JSON.stringify({ servers: [
                { name: '4K', url: hex('https://a.workers.dev/master.m3u8'), fallbackUrl: hex('https://b.workers.dev/?url=v.m3u8'), headers: {} }] }) };
            return readManifest(url);
        },
    });
    return { nexus, restore: () => { Object.assign(nexus._deps, saved); nexus._reset(); } };
}
const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg0.ts\n#EXT-X-ENDLIST\n';

test('11a nexus: url answers "OK", fallbackUrl answers a playlist -> a row', async () => {
    const seen = [];
    const { nexus, restore } = nexusWith(async (url) => { seen.push(url); return /a\.workers/.test(url) ? { status: 200, text: 'OK' } : { status: 200, text: MEDIA }; });
    try {
        const rows = await nexus.getNexusStreams('579974', 'movie');
        assert.equal(rows.length, 1);
        assert.match(rows[0].url, /b\.workers\.dev/);
        assert.deepEqual(seen.map((u) => new URL(u).hostname), ['a.workers.dev', 'b.workers.dev']);
    } finally { restore(); }
});

test('11b nexus: no playlist anywhere -> the error names the manifest reason', async () => {
    const { nexus, restore } = nexusWith(async (url) => (/a\.workers/.test(url) ? { status: 200, text: 'OK' } : { status: 500, text: '{}' }));
    try {
        await assert.rejects(nexus.getNexusStreams('579974', 'movie'),
            /^Error: Nexus returned no supported media manifests \(.*format unavailable.*HTTP 500.*\)$/);
    } finally { restore(); }
});

// 13. A byteCheck timeout is not proof of a dead row.
test('13a dropAccount: a timeout byteCheck row stays usable; a 403 row does not', () => {
    const { createDropAccount } = require('../lib/selfheal/dropAccount');
    const a = createDropAccount('vidout', { tmdbId: '1' });
    a.found(2);
    const rows = [{ url: 'https://x/a', byteCheck: { ok: false, reason: 'timeout' } }, { url: 'https://x/b', byteCheck: { ok: false, reason: 'http 403' } }];
    for (const r of rows) a.keep(r);
    const s = a.summary(rows);
    assert.equal(s.usable, 1);
    assert.equal(s.state, 'ok');
});

test('13b lastKnownGood: a Telugu row whose byteCheck timed out is remembered; a refused one is not', () => {
    const lkg = require('../lib/mmhub/lastKnownGood');
    const put = [];
    const store = { lkgPut: (r) => put.push(r) };
    const te = (url, byteCheck) => ({ url, provider: 'castletv', languages: ['Telugu'], byteCheck });
    const n = lkg.remember({ tmdbId: 1, type: 'movie', season: 0, episode: 0 },
        [te('https://h1.example/a/master.m3u8', { ok: false, reason: 'timeout' }), te('https://h2.example/b/master.m3u8', { ok: false, reason: 'http 404' })], { store, now: 1 });
    assert.equal(n, 1);
    assert.match(put[0].mediaIdentity, /h1\.example/);
});
