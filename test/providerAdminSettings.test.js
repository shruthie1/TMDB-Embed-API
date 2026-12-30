'use strict';
// Settings of existing providers on the admin page (owner 2026-12-26): an
// address, path or time limit of a shipped provider can be edited, tested as a
// draft, saved, reset to shipped and undone. Real Express app, real silverline
// code, a fake upstream on 127.0.0.1 (as test/providerAdminReview.test.js).
// Every other shipped provider module is a stub. No request leaves this process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const tls = require('tls');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-settings-'));
process.env.TMDB_STORE_PATH = path.join(dir, 'store.db');
process.env.CHITRAM_SUPABASE_URL = '';
process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY = '';

const { setupAdminAuth } = require('./_adminAuth');
const auth = setupAdminAuth();
const stubs = require('./_providerStubs');

execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
require('../lib/net/addressGuard')._setAllowForTests((ip) => ip === '127.0.0.1');
// The same stubs, trust and loopback rule in each admin test's child process.
stubs.setup({ keep: ['silverline'], allowLoopback: true, ca: path.join(dir, 'cert.pem') });

const ts = Buffer.alloc(188 * 4);
for (let i = 0; i < 4; i++) ts[i * 188] = 0x47;
const hits = [];
let up;
const upstream = https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert }, (req, res) => {
    hits.push(req.url);
    if (req.url.startsWith('/?tmdb_id=')) {
        const rsc = JSON.stringify(`1:${JSON.stringify({ playback: { hls: `${up}/master.m3u8`, subtitles: [] }, meta: { title: 'Test film', runtimeMin: 100 } })}`);
        return res.end(`<script>self.__next_f.push([1,${rsc}])</script>`);
    }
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
const served = async () => (await fetch(`${base}/api/resolve-config`)).text();
const strip = (text) => { const { revision, ...rest } = JSON.parse(text); return JSON.stringify(rest); };

// ---- the field list and what installed apps parse ----------------------------------

test('every shipped value passes its own check, and the list names only fields the code reads', async () => {
    const cf = require('../lib/providers/configFields');
    const records = require('../lib/providers/records');
    for (const [id, fields] of Object.entries(cf.FIELDS)) {
        const r = records.shippedOf(id);
        assert.ok(r, `${id} is shipped`);
        for (const f of fields) {
            const v = cf.shippedValue(r, f);
            assert.notEqual(v, undefined, `${id}.${f.key} exists in ${f.in}`);
            const out = cf.check(f, v);
            assert.equal(out.error, undefined, `${id}.${f.key}: ${out.error}`);
        }
    }
    // Each field is read through cfg() in its provider's code, or through extractorConfig for data types.
    const src = (id) => fs.readFileSync(path.join(__dirname, '..', 'providers', `${id}.js`), 'utf8');
    for (const id of ['castletv', 'multimovies', 'vidrift', 'vidrock', 'onetouchtv', 'showsst', 'vaplayer']) {
        for (const f of cf.FIELDS[id]) {
            if (id === 'vidrift' && f.key !== 'bases') continue; // below: the heal and older installed apps read the paths
            assert.match(src(id), new RegExp(`cfg\\(\\s*'${id}'\\s*,\\s*'${f.key}'`), `${id}.${f.key} is read with cfg()`);
        }
    }
    // Vidrift's rows come from the engine (2026-12-30, no finder left): its heal reads moviePath through
    // its cfg (lib/selfheal/vidrift.js read). Apps 1.2.112 and older read both paths from the served
    // config, so it must keep them; newer apps run the engine record and do not.
    const heal = fs.readFileSync(path.join(__dirname, '..', 'lib', 'selfheal', 'vidrift.js'), 'utf8');
    const vidriftServed = JSON.parse(await served()).vidrift;
    assert.match(heal, /read\('moviePath'/);
    for (const f of cf.FIELDS.vidrift.filter((x) => x.key !== 'bases')) assert.equal(vidriftServed[f.key], cf.shippedValue(records.shippedOf('vidrift'), f), `vidrift.${f.key} stays served for older apps`);
    // A json-source record has no code file: its type's fields sit in the
    // record's source, which the engine reads on every call (records.get).
    for (const id of ['atlantic', 'silverline']) {
        const r = records.shippedOf(id);
        assert.equal(r.type, 'json-source');
        assert.deepEqual(cf.fieldsOf(id).map((f) => [f.key, f.in]), [['base', 'source']]);
        assert.equal(cf.check(cf.fieldsOf(id)[0], cf.shippedValue(r, cf.fieldsOf(id)[0])).error, undefined);
    }
    // HubCloud has no code file since it moved to the engine: its player site is the record's base field.
    assert.equal(records.shippedOf('hubcloud').type, 'json-source');
    assert.ok(!fs.existsSync(path.join(__dirname, '..', 'providers', 'hubcloud.js')));
    assert.match(JSON.stringify(records.shippedOf('hubcloud').source), /"base"/);
    assert.deepEqual(Object.keys(cf.LOCKED).sort(), ['mapple', 'netmirror']);
});

// Gap found 2026-12-29 (since HubCloud moved to the engine, 3d3058a): the engine takes record.limits.budgetMs,
// never config.budgetMs. C7 (2026-12-30): config.budgetMs left the admin page; it stays served for old apps
// (test/adminHiddenFields.test.js). The time limit an admin sets is the record's limits.
test('hubcloud: the time limit is the record limits, not an admin config field', () => {
    const records = require('../lib/providers/records');
    const cf = require('../lib/providers/configFields');
    assert.ok(!cf.fieldsOf('hubcloud').some((f) => f.key === 'budgetMs'));
    assert.equal(records.runLimits(records.shippedOf('hubcloud')).budgetMs, 12000);
});

// The parse rules of android ResolveConfig.kt, written out: every value the form can save must pass them.
const APK = {
    hosts: (list) => list.every((x) => x.startsWith('https://')),
    apiBases: (list) => list.length <= 2 && list.every((x) => { const u = new URL(x); return u.protocol === 'https:' && !u.username && !u.search && !u.hash && (u.pathname === '' || u.pathname === '/'); }),
    path: (v) => v.startsWith('/'),
    vidrift: (v, key) => v.startsWith('/') && !v.startsWith('//') && v.includes('{id}') && !v.includes('..')
        && !/[{}]/.test(v.replace(/\{id\}/g, '').replace(/\{s\}/g, '').replace(/\{e\}/g, '')) && /^[A-Za-z0-9/{}_.?=&-]+$/.test(v)
        && (key !== 'tvPath' || (v.includes('{s}') && v.includes('{e}'))),
    endpoint: (v) => { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.hash; },
};

test('values the form can save are values installed apps accept; others are refused', () => {
    const cf = require('../lib/providers/configFields');
    const f = (id, key) => cf.FIELDS[id].find((x) => x.key === key);
    const ok = (id, key, v) => { const r = cf.check(f(id, key), v); assert.equal(r.error, undefined, `${id}.${key} ${JSON.stringify(v)}: ${r.error}`); return r.value; };
    const bad = (id, key, v) => assert.ok(cf.check(f(id, key), v).error, `${id}.${key} ${JSON.stringify(v)} must be refused`);
    assert.ok(APK.apiBases(ok('vidrift', 'bases', ['https://a.example/', 'https://b.example'])));
    bad('vidrift', 'bases', ['https://a.example', 'https://b.example', 'https://c.example']);
    bad('vidrift', 'bases', ['https://a.example/embed']);
    bad('castletv', 'bases', ['http://a.example']);
    bad('castletv', 'bases', []);
    bad('castletv', 'bases', ['https://a.example', 'https://a.example/']);
    assert.ok(APK.hosts(ok('castletv', 'bases', ['https://api.new.example'])));
    assert.ok(APK.vidrift(ok('vidrift', 'moviePath', '/e/movie/{id}?x=1'), 'moviePath'));
    bad('vidrift', 'moviePath', '/e/{tmdb}');
    bad('vidrift', 'moviePath', '//evil.example/{id}');
    bad('vidrift', 'moviePath', '/a/../{id}');
    // Review F3 (2026-12-29): VidBolt paths are record edits, not admin fields; apps keep the served resolvePath.
    assert.ok(!cf.fieldsOf('multimovies').some((x) => x.key === 'resolvePath' || x.key === 'playerPath'));
    assert.ok(APK.endpoint(ok('hubcloud', 'base', 'https://hdplay4u.example')));
    bad('hubcloud', 'base', 'https://a.example/#x');
    const m = ok('showsst', 'mirrors', [{ api: 'https://q.example/', player: 'https://p.example' }]);
    assert.deepEqual(m, [{ api: 'https://q.example', player: 'https://p.example' }]);
    bad('showsst', 'mirrors', [{ api: 'https://q.example', player: 'https://p.example/x' }]);
    assert.ok(APK.apiBases([ok('onetouchtv', 'front', 'https://front.example/')]));
    // segmentTimeoutMs: the apps ignore less than 5000 ms (RouteTable SEGMENT_MIN_MS), so the clamp starts there.
    assert.equal(require('../lib/providers/schema').LIMITS.segmentTimeoutMs[0], 5000);
});

test('the private-address guard and the secret check apply to every address setting', async () => {
    const schema = require('../lib/providers/schema');
    const records = require('../lib/providers/records');
    const guard = require('../lib/net/addressGuard');
    guard._setAllowForTests(() => false);
    try {
        const v = await schema.validateChanges(records.get('castletv'), { config: { bases: ['https://10.1.2.3'] } }, { shipped: true });
        assert.equal(v.ok, false);
        assert.match(JSON.stringify(v.errors), /not a public address/);
        const s = await schema.validateChanges(records.get('vidout'), { config: { base: 'https://cat.example/list?token=' + 'a1B2c3D4'.repeat(5) } }, { shipped: true });
        assert.equal(s.ok, false);
        assert.match(JSON.stringify(s.errors), /secret/);
        const k = await schema.validateChanges(records.get('vidrock'), { config: { key: 'abc' } }, { shipped: true });
        assert.equal(k.ok, false, 'a key is not an editable setting');
        const n = await schema.validateChanges(records.get('netmirror'), { config: { domains: ['https://x.example'] } }, { shipped: true });
        assert.equal(n.ok, false, 'netmirror addresses are locked');
    } finally { guard._setAllowForTests((ip) => ip === '127.0.0.1'); }
});

// ---- self-heal and an admin setting ------------------------------------------------

test('an admin setting wins over an older heal; a heal proven after it wins and says so', () => {
    const { createConfig } = require('../lib/selfheal/config');
    const dropped = [];
    let adminDoc = { all: {}, served: {} };
    const c = createConfig({ builtin: { version: 9, vidrift: { bases: ['https://ship.example'], moviePath: '/m/{id}' } }, admin: () => adminDoc,
        onDropHeal: (p, f) => dropped.push(`${p}.${f}`) });
    c.setHeals({ vidrift: { fields: { moviePath: { value: '/healed/{id}', over: null, verifiedAt: Date.now() } } } });
    assert.equal(c.cfg('vidrift', 'moviePath', '/x/{id}'), '/healed/{id}', 'no admin setting: the heal is used');
    adminDoc = { all: { vidrift: { moviePath: '/owner/{id}' } }, served: { vidrift: { moviePath: '/owner/{id}' } } };
    assert.equal(c.cfg('vidrift', 'moviePath', '/x/{id}'), '/owner/{id}', 'the owner value wins over the older heal');
    assert.deepEqual(dropped, ['vidrift.moviePath']);
    assert.equal(c.snapshot().vidrift.moviePath, '/owner/{id}');
    // A heal proven after the save records the owner value it replaced.
    c.setHeals({ vidrift: { fields: { moviePath: { value: '/newer/{id}', over: '/owner/{id}', verifiedAt: Date.now() } } } });
    assert.equal(c.cfg('vidrift', 'moviePath', '/x/{id}'), '/newer/{id}');
    // A draft test runs in a child process (lib/providers/testChild.js): no draft layer here.
    assert.equal(require('../lib/selfheal/config').withDraft, undefined);
});

test('a host heal made over another first address is not served over the admin addresses', () => {
    const { createConfig } = require('../lib/selfheal/config');
    let adminDoc = null;
    const c = createConfig({ builtin: { version: 9, castletv: { bases: ['https://ship.example'] } }, admin: () => adminDoc });
    c.setHeals({ castletv: { base: { base: 'https://healed.example', seed: 'https://ship.example', checkedAt: Date.now(), updatedAt: Date.now() } } });
    assert.deepEqual(c.snapshot().castletv.bases, ['https://healed.example', 'https://ship.example'], 'today: the heal goes first');
    adminDoc = { all: { castletv: { bases: ['https://owner.example'] } }, served: { castletv: { bases: ['https://owner.example'] } } };
    assert.deepEqual(c.snapshot().castletv.bases, ['https://owner.example']);
});

// ---- the whole flow on the real route ------------------------------------------------

test('silverline: edit its address, test the draft, save, see it served and used, reset, undo', async () => {
    const before = await served();
    const records = require('../lib/providers/records');
    const shippedBase = records.shippedOf('silverline').source.base;
    // Its address is server-only (source): never in the served document.
    const liveBase = () => records.get('silverline').source.base;
    assert.equal(JSON.parse(before).silverline.base, undefined);
    let p = await one('silverline');
    const field = p.settings.find((s) => s.key === 'base');
    assert.equal(field.value, shippedBase);
    assert.equal(field.edited, false);
    assert.equal(field.shipped, shippedBase);

    // Save without a test while on: refused.
    let r = await admin('PATCH', '/providers/silverline', { revision: p.revision, reason: 'site moved', changes: { source: { base: up } } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'TEST_REQUIRED');

    // Draft test: passes on the new address; the live provider is unchanged.
    hits.length = 0;
    r = await admin('POST', '/providers/test', { id: 'silverline', changes: { source: { base: up } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.test.passed, true, JSON.stringify(r.body.test.steps));
    assert.ok(hits.some((u) => u.startsWith('/?tmdb_id=')), 'the draft test read the new address');
    assert.equal(strip(await served()), strip(before), 'a draft test changes nothing served');
    assert.equal(liveBase(), shippedBase, 'nor what the live provider reads');

    // Save: served to apps and used by a stream request.
    r = await admin('PATCH', '/providers/silverline', { revision: p.revision, reason: 'site moved', changes: { source: { base: `${up}/` } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    p = r.body.provider;
    assert.deepEqual(p.changes, { source: { base: up } }, 'stored partial, trailing / removed');
    assert.equal(p.settings.find((s) => s.key === 'base').edited, true);
    assert.equal(liveBase(), up);
    assert.equal(JSON.parse(await served()).silverline.base, undefined, 'still not served');
    hits.length = 0;
    const streams = await (await fetch(`${base}/api/streams/silverline/movie/579974`)).json();
    assert.ok(hits.some((u) => u.startsWith('/?tmdb_id=')), `the stream request used the new address: ${JSON.stringify(streams).slice(0, 300)}`);

    // Reset to shipped while on: the shipped content needs its own test.
    r = await admin('PATCH', '/providers/silverline', { revision: p.revision, reason: 'back to shipped', changes: { source: { base: null } } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'TEST_REQUIRED');
    r = await admin('PATCH', '/providers/silverline', { revision: p.revision, reason: 'off first', changes: { state: 'off' } });
    assert.equal(r.status, 200);
    r = await admin('PATCH', '/providers/silverline', { revision: r.body.provider.revision, reason: 'back to shipped', changes: { source: { base: null } } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.provider.changes, { state: 'off' });
    assert.equal(liveBase(), shippedBase);

    // Undo the reset: the edited address comes back (off, as it was).
    r = await admin('POST', '/providers/silverline/undo', { revision: r.body.provider.revision, reason: 'undo reset' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(liveBase(), up);
    // Undo is one step (the undo of an undo flips back): reset again, then clear the row as a fresh install has none.
    r = await admin('POST', '/providers/silverline/undo', { revision: r.body.provider.revision, reason: 'undo the undo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.provider.changes, { state: 'off' });
    require('../lib/providers/records').setOverlay([]);
    assert.equal(await served(), before, 'no edits: resolve-config byte-equal');
});

test('host routes: add a host route; shipped pattern routes stay as shipped', async () => {
    let p = await one('vidout');
    const routes = p.record.hostRoutes;
    let r = await admin('PATCH', '/providers/vidout', { revision: p.revision, reason: 'new cdn', changes: { hostRoutes: [...routes, { host: 'cdn.new-example.com', needsProxy: { web: true, apk: false }, why: 'web 403 without Referer' }] } });
    // vidout is on: a route change needs a test like an address change.
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'TEST_REQUIRED');
    r = await admin('PATCH', '/providers/vidout', { revision: p.revision, reason: 'off', changes: { state: 'off' } });
    p = r.body.provider;
    r = await admin('PATCH', '/providers/vidout', { revision: p.revision, reason: 'new cdn', changes: { hostRoutes: [...routes, { host: 'cdn.new-example.com', needsProxy: { web: true, apk: false } }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const doc = JSON.parse(await served());
    assert.deepEqual(doc.routes.vidout.hosts['cdn.new-example.com'], { web: 'proxy', apk: 'direct' });
    const changed = routes.map((e) => (e.pathPattern ? { ...e, pathPattern: '.*' } : e));
    r = await admin('PATCH', '/providers/vidout', { revision: r.body.provider.revision, reason: 'bad', changes: { hostRoutes: changed } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'INVALID');
});

test('health in words comes from what the server keeps', async () => {
    const m = require('../lib/runtime/metrics');
    m.recordProviderOutcome('castletv', 'hit', 900, 3, true, 'movie:1');
    const h = (await one('castletv')).health;
    assert.ok(h.lastOkAt > 0);
    assert.equal(h.lastMs, 900);
    assert.ok('lastError' in h);
});
