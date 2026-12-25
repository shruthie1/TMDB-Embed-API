'use strict';
// Review 2026-12-26 round 3 (findings 1, 2, 4, 5, 6, 8): a draft test must not
// change the live provider, an undo gives back what was serving, and a heal an
// admin setting replaced comes back on undo and on reset.
//
// Real Express app and admin routes, real insertunit code against a fake
// upstream on 127.0.0.1, every other shipped module a stub. The castletv,
// hubcloud, multimovies and nexus stubs do to process and heal state what the
// real providers do while they run (test/_providerStubs.js mischief), so a
// test run in this process would change the live server. No request leaves
// the machine: names under .example resolve to a documentation-free public
// address through addressGuard._setLookupForTests, and nothing connects there.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-isolation-'));
process.env.TMDB_STORE_PATH = path.join(dir, 'store.db');
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'heals.json');
process.env.CHITRAM_SUPABASE_URL = '';
process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY = '';

const shipped = require('../lib/providers/records.json');
const castleSeed = shipped.providers.find((p) => p.id === 'castletv').config.bases[0].replace(/\/+$/, '');
const now = Date.now();
// A live castletv host heal made over today's first address (as on the VM).
fs.writeFileSync(process.env.UPSTREAM_BASES_FILE, JSON.stringify({ castletv: { base: { base: 'https://healed-castle.example', seed: castleSeed, how: 'probe', checkedAt: now, updatedAt: now } } }));

const { setupAdminAuth } = require('./_adminAuth');
const auth = setupAdminAuth();
const stubs = require('./_providerStubs');

execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
const guard = require('../lib/net/addressGuard');
guard._setAllowForTests((ip) => ip === '127.0.0.1');
guard._setLookupForTests((host, opts, cb) => (/\.example$/.test(host)
    ? cb(null, opts && opts.all ? [{ address: '93.184.215.14', family: 4 }] : '93.184.215.14', 4)
    : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }))));
stubs.setup({ keep: ['insertunit'], mischievous: true, allowLoopback: true, ca: path.join(dir, 'cert.pem') });

const ts = Buffer.alloc(188 * 4);
for (let i = 0; i < 4; i++) ts[i * 188] = 0x47;
let up;
const upstream = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
    if (req.url === '/embed/imdb/tt0000001') return res.end(`<script>player({ hls: "${up}/master.m3u8" })</script>`);
    if (req.url.startsWith('/master.m3u8')) {
        res.setHeader('content-type', 'application/vnd.apple.mpegurl');
        return res.end(['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",DEFAULT=YES,URI="audio.m3u8"',
            '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="a"', 'v720.m3u8', ''].join('\n'));
    }
    if (req.url.startsWith('/v720.m3u8') || req.url.startsWith('/audio.m3u8')) {
        const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:600'];
        for (let i = 0; i < 10; i++) lines.push('#EXTINF:600.0,', `seg${i}.ts`);
        lines.push('#EXT-X-ENDLIST', '');
        return res.end(lines.join('\n'));
    }
    if (/^\/seg\d+\.ts$/.test(req.url)) { res.setHeader('content-type', 'video/mp2t'); return res.end(ts); }
    res.statusCode = 404; res.end('no');
});

const app = require('../apiServer');
let server; let base;
test.before(async () => {
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    up = `https://127.0.0.1:${upstream.address().port}`;
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); upstream.close(); require('../lib/providers/patternSandbox')._stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const admin = async (method, p, body) => {
    const res = await fetch(`${base}/api/admin${p}`, { method, headers: { ...auth.headers(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
};
const one = async (id) => (await admin('GET', '/providers')).body.providers.find((p) => p.id === id);
const served = async () => JSON.parse(await (await fetch(`${base}/api/resolve-config`)).text());
const cfg = (p, f, d) => require('../lib/selfheal/config').cfg(p, f, d);
const upb = () => require('../utils/upstreamBase');
const draftTest = (id, changes) => admin('POST', '/providers/test', { id, changes });
// The provider answered live a moment ago (health lastOkAt): undo may count it as serving.
const servedLive = async (id) => {
    const h = require('../lib/runtime/metrics').metrics.providerHealth;
    await new Promise((r) => setTimeout(r, 5));
    h[id] = { ...(h[id] || {}), lastOkAt: Date.now() };
    await new Promise((r) => setTimeout(r, 5));
};
const plantPass = (id, changes) => {
    const records = require('../lib/providers/records');
    const tests = require('../lib/providers/adminTest');
    const rec = records.draftRecord({ id, changes, isCustom: false });
    const hash = tests.contentHash(rec);
    require('../utils/store').getStore().providerAdminTestPut(hash, id, { provider: id, contentHash: hash, passed: true, videoBytes: true, at: Date.now(), steps: [] });
};

// ---- findings 1, 2, 4, 8: a draft test cannot reach live state ---------------------

test('finding 1: a hubcloud draft test that stores a heal leaves the live hubcloud base alone', async () => {
    const before = cfg('hubcloud', 'base', null);
    const r = await draftTest('hubcloud', { config: { base: 'https://draft-hubcloud.example' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(upb().getField('hubcloud', 'base'), null, 'no live heal was stored');
    assert.equal(cfg('hubcloud', 'base', null), before);
    assert.equal((await served()).hubcloud.base, before);
});

test('finding 2: a castletv draft test keeps the live host heal in resolve-config', async () => {
    const live = () => (served()).then((d) => d.castletv.bases[0]);
    assert.equal(await live(), 'https://healed-castle.example', 'control: the heal is served');
    const r = await draftTest('castletv', { config: { bases: ['https://draft-castle.example'] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    upb().setField('zzunrelated', 'f', 'v', 'probe'); // any later heal save publishes the heal state again
    assert.equal(await live(), 'https://healed-castle.example');
    assert.equal(upb().getBase('castletv', castleSeed), 'https://healed-castle.example');
});

test('finding 4: a multimovies draft test does not clear live provider state', async () => {
    const metrics = require('../lib/runtime/metrics').metrics;
    metrics.providerHealth.multimovies = { ...(metrics.providerHealth.multimovies || {}), consecutiveMisses: 3 };
    const r = await draftTest('multimovies', { config: { resolvePath: '/api/resolve2' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(metrics.providerHealth.multimovies.consecutiveMisses, 3);
    assert.equal(globalThis.__stubMultimoviesCleared, undefined, 'the provider module of this process never ran');
});

test('finding 8: a nexus draft root does not become the root other requests use', async () => {
    const r = await draftTest('nexus', { source: { root: 'https://draft-nexus.example' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(globalThis.__stubNexusLearnedRoot, undefined);
    assert.notEqual(cfg('nexus', 'root', null), 'https://draft-nexus.example');
});

// ---- finding 5: undo keeps a running provider on ------------------------------------

test('finding 5: undo of a tested address edit on a running provider keeps it on, for web and app', async () => {
    let p = await one('insertunit');
    assert.equal(p.state, 'on');
    const changes = { config: { base: up } };
    const t = await draftTest('insertunit', changes);
    assert.equal(t.body.test.passed, true, JSON.stringify(t.body.test.steps));
    await servedLive('insertunit');
    let r = await admin('PATCH', '/providers/insertunit', { revision: p.revision, reason: 'moved', changes });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await admin('POST', '/providers/insertunit/undo', { revision: r.body.provider.revision, reason: 'wrong edit' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.provider.state, 'on');
    assert.equal(r.body.notice, undefined);
    const doc = await served();
    assert.equal(doc.providers.find((x) => x.id === 'insertunit').state, 'on');
    // Still refused: undo back to a content that was off before the edit.
    p = await one('insertunit');
    r = await admin('PATCH', '/providers/insertunit', { revision: p.revision, reason: 'off', changes: { state: 'off' } });
    assert.equal(r.status, 200);
    r = await admin('PATCH', '/providers/insertunit', { revision: r.body.provider.revision, reason: 'on again', changes: { state: 'on' } });
    assert.equal(r.status, 409, 'turning on still needs a test');
});

// ---- finding 6: a replaced heal comes back -------------------------------------------

test('finding 6: an edit replaces a live heal; undo and reset bring it back; a newer heal is kept', async () => {
    const id = 'hubcloud';
    const shippedBase = cfg(id, 'base', null);
    upb().setField(id, 'base', 'https://hdplay4u-healed.example', 'redirect', undefined);
    assert.equal(cfg(id, 'base', null), 'https://hdplay4u-healed.example', 'control: the heal is live');
    const edit = { config: { base: 'https://admin-typo.example' } };
    plantPass(id, edit);
    const p = await one(id);
    await servedLive(id);
    let r = await admin('PATCH', `/providers/${id}`, { revision: p.revision, reason: 'edit', changes: edit });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(cfg(id, 'base', null), 'https://admin-typo.example', 'the saved value wins over the older heal');
    assert.equal(upb().getField(id, 'base'), null, 'the heal was replaced');
    r = await admin('POST', `/providers/${id}/undo`, { revision: r.body.provider.revision, reason: 'typo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.provider.state, 'on');
    assert.equal(cfg(id, 'base', null), 'https://hdplay4u-healed.example', 'undo: the heal is back');
    assert.equal((await served()).hubcloud.base, 'https://hdplay4u-healed.example');

    // Reset to shipped brings it back too.
    r = await admin('PATCH', `/providers/${id}`, { revision: r.body.provider.revision, reason: 'edit', changes: edit });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(cfg(id, 'base', null), 'https://admin-typo.example');
    plantPass(id, {});
    r = await admin('PATCH', `/providers/${id}`, { revision: r.body.provider.revision, reason: 'reset', changes: { config: { base: null } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(cfg(id, 'base', null), 'https://hdplay4u-healed.example', 'reset: the heal is back');

    // A newer heal made over today's value stays; the old one is not put over it.
    await servedLive(id);
    r = await admin('PATCH', `/providers/${id}`, { revision: r.body.provider.revision, reason: 'edit', changes: edit });
    assert.equal(cfg(id, 'base', null), 'https://admin-typo.example');
    upb().setField(id, 'base', 'https://newer-heal.example', 'redirect', null);
    r = await admin('POST', `/providers/${id}/undo`, { revision: r.body.provider.revision, reason: 'typo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(cfg(id, 'base', null), 'https://newer-heal.example');
    assert.notEqual(shippedBase, null);
});
