'use strict';
// Review 2026-12-26 round 4, through the real admin routes and the real test
// child (lib/providers/testChild.js):
//   A  live rate limits go into the child; a held-off provider is not tested;
//      a limit met in a test reaches the live guard
//   B  a child writes files only in its own throwaway folder (all 15 providers,
//      real code, no network)
//   C  undo of "turn off" turns on only what served live right before it
//   G  at most 3 tests wait; a client that hangs up cancels its test
//   H  folders left by a killed server are removed at the next start
//   I  the child gets only the environment names provider code reads
// Shipped modules are stubs (test/_providerStubs.js) except in B. No request
// leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-limits-'));
process.env.TMDB_STORE_PATH = path.join(dir, 'store.db');
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'heals.json');
process.env.CHITRAM_SUPABASE_URL = '';
process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY = '';
// Values the child must never see (item I).
process.env.SESSION_SECRET = 'test-session-secret';
process.env.ADMIN_PASSWORD_HASH = 'test-admin-hash';
process.env.CHITRAM_SUPABASE_SERVICE_ROLE_KEY_X = 'test-supabase';

const { setupAdminAuth } = require('./_adminAuth');
const auth = setupAdminAuth();
const stubs = require('./_providerStubs');
const LOG = path.join(dir, 'runs.log');
const SLOW_MS = 1500;
stubs.setup({ mischievous: true, env: { PROVIDER_STUBS_LOG: LOG, PROVIDER_STUBS_SLOW_MS: String(SLOW_MS) } });
const runs = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const testChild = require('../lib/providers/testChild');
const app = require('../apiServer');
let server; let base;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); require('../lib/providers/patternSandbox')._stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const admin = async (method, p, body, signal) => {
    const res = await fetch(`${base}/api/admin${p}`, { method, signal, headers: { ...auth.headers(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
};
const one = async (id) => (await admin('GET', '/providers')).body.providers.find((p) => p.id === id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('A: the live NetMirror limits reach the child, a limit met in a test reaches the live guard, a held-off provider is not tested', async () => {
    const guard = require('../utils/netmirrorGuard').guard;
    guard.reset();
    guard.newtvBlock('live 403');
    const before = runs().length;
    let r = await admin('POST', '/providers/netmirror/test', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(JSON.stringify(r.body.test.steps), /newtv-blocked=true/, 'the child saw the live newtv block');
    assert.equal(runs().length, before + 1);
    assert.ok(guard.coolingMs() > 0, 'the 429 the test met reached the live guard');
    r = await admin('POST', '/providers/netmirror/test', {});
    assert.equal(r.status, 429, JSON.stringify(r.body));
    assert.equal(r.body.error, 'PROVIDER_HELD_OFF');
    assert.match(r.body.message, /until \d{4}-\d\d-\d\dT/, 'says until when');
    assert.equal(runs().length, before + 1, 'no child ran, no request was made');
    guard.reset();
});

test('G: one test runs, at most 3 wait, the rest are told the line is full; a client that hangs up cancels its test', async () => {
    const before = runs().length;
    const clients = Array.from({ length: 4 }, () => new AbortController());
    const pending = clients.map((c) => admin('POST', '/providers/vidrock/test', {}, c.signal).catch((e) => e));
    for (let i = 0; i < 100 && runs().length === before; i++) await wait(50); // the first test is running
    const full = await admin('POST', '/providers/vidrock/test', {});
    assert.equal(full.status, 503, JSON.stringify(full.body));
    assert.equal(full.body.error, 'TEST_QUEUE_FULL');
    assert.match(full.body.message, /3 tests are already waiting/);
    const t0 = Date.now();
    for (const c of clients.slice(0, 3)) c.abort(); // the running one and two waiting
    const last = await pending[3];
    assert.equal(last.status, 200, JSON.stringify(last.body));
    assert.ok(Date.now() - t0 < 2 * SLOW_MS, `the cancelled tests did not hold the line (${Date.now() - t0} ms)`);
    await Promise.all(pending);
    assert.equal(runs().length - before, 2, 'only the first (cancelled while running) and the last test ran');
});

test('I: the test child gets only the environment names provider code reads', async () => {
    const r = await admin('POST', '/providers/vidrock/test', {});
    assert.equal(r.status, 200);
    const env = runs().at(-1).env;
    for (const k of ['SESSION_SECRET', 'ADMIN_PASSWORD_HASH', 'CHITRAM_SUPABASE_SERVICE_ROLE_KEY_X', 'CHITRAM_SUPABASE_URL', 'AUTH_USERS_FILE', 'NODE_TEST_CONTEXT']) {
        assert.ok(!env.includes(k), `${k} must not reach the child`);
    }
    for (const k of env) assert.ok(testChild.KEEP_ENV.test(k) || /^PROVIDER_STUBS_|^(TMDB_STORE_PATH|UPSTREAM_BASES_FILE|RESOLVE_CONFIG_FILE|PROXY_HEADER_TOKENS_FILE|NETMIRROR_STATE_FILE|CAST_STORE_PATH)$/.test(k), `unexpected ${k}`);
});

test('I: every environment name server code reads is either passed to the child or held back on purpose', () => {
    const HELD_BACK = new Set(['CHITRAM_SUPABASE_URL', 'CHITRAM_SUPABASE_SERVICE_ROLE_KEY', 'SESSION_SECRET', 'SESSION_SECRET_FILE', 'ADMIN_USERNAME',
        'ADMIN_PASSWORD_HASH', 'AUTH_USERS_FILE', 'RESOLVE_CONFIG_URL', 'NODE_TEST_CONTEXT', 'PROXY_HEADER_TOKENS_MAX', 'METRICS_RETENTION_DAYS',
        'PLAY_DAY_MAX_ROWS', 'SHUTDOWN_GRACE_MS', 'CAST_PLAYLIST_HOSTS', 'CAST_MAX_JOBS', 'CAST_FETCH_TIMEOUT_MS',
        // app path repairs only change what apps are served; a provider test never serves apps
        'DEVICE_REPAIRS',
        // the web host's own streams backend (lib/web/ownStreams.js): its VM address and own-run limit
        'API_ORIGIN', 'WEB_OWN_STREAMS_TIMEOUT_MS', 'WEB_OWN_HEAD_START_MS',
        // signs the per-row segment wait (lib/routing/segmentWait.js), shared by web host and VM only
        'SEGMENT_WAIT_KEY',
        // aggregate-route settings, moved from apiServer.js into lib/pipeline/engineCore.js;
        // a provider test runs one provider, never the aggregate
        'PRIMARY_PROVIDERS', 'SECONDARY_GRACE_MS', 'TELUGU_WAIT', 'FIRST_ANSWER_GRACE_MS', 'EARLY_ANSWER_FLOOR_MS',
        'REQUEST_BUDGET_MS', 'CASTLE_GATE_MAX_MS', 'PROVIDER_HIT_TTL_MS', 'PROVIDER_EMPTY_TTL_MS', 'STREAMS_CACHE_SECONDS',
        'STREAMS_MEMO_MS', 'STREAMS_MEMO_MAX', 'SAME_NAME_MEMO_WAIT_MS',
        // set by the child itself
        'TMDB_STORE_PATH', 'UPSTREAM_BASES_FILE', 'RESOLVE_CONFIG_FILE', 'PROXY_HEADER_TOKENS_FILE', 'NETMIRROR_STATE_FILE', 'CAST_STORE_PATH']);
    const names = new Set();
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name.endsWith('.js')) for (const m of fs.readFileSync(p, 'utf8').matchAll(/process\.env\.([A-Z0-9_]+)|process\.env\[['"]([A-Z0-9_]+)['"]\]/g)) names.add(m[1] || m[2]);
        }
    };
    for (const d of ['providers', 'lib', 'utils']) walk(path.join(__dirname, '..', d));
    const unknown = [...names].filter((n) => !testChild.KEEP_ENV.test(n) && !HELD_BACK.has(n));
    assert.deepEqual(unknown, [], 'add each to KEEP_ENV in lib/providers/testChild.js or to HELD_BACK here');
});

test('C: undo of "turn off" turns on only what served live right before it, less than 24 h ago, with no failed test since', async () => {
    const metrics = require('../lib/runtime/metrics').metrics;
    const turnOffAndUndo = async (id) => {
        const p = await one(id);
        const off = await admin('PATCH', `/providers/${id}`, { revision: p.revision, reason: 'plays fail', changes: { state: 'off' } });
        assert.equal(off.status, 200, JSON.stringify(off.body));
        return admin('POST', `/providers/${id}/undo`, { revision: off.body.provider.revision, reason: 'undo off' });
    };
    // Never served live: comes back off, as PATCH on would refuse it.
    metrics.providerHealth.vaplayer = { ...(metrics.providerHealth.vaplayer || {}), lastOkAt: null };
    let r = await turnOffAndUndo('vaplayer');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.provider.state, 'off');
    assert.equal(r.body.notice.code, 'RESTORED_OFF');
    // Served live a moment before the off: back on.
    metrics.providerHealth.mapple = { ...(metrics.providerHealth.mapple || {}), lastOkAt: Date.now() - 60e3 };
    r = await turnOffAndUndo('mapple');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.provider.state, 'on');
    assert.equal(r.body.notice, undefined);
    // Served, but its test failed since: off.
    metrics.providerHealth.showsst = { ...(metrics.providerHealth.showsst || {}), lastOkAt: Date.now() - 60e3 };
    const p = await one('showsst');
    const off = await admin('PATCH', '/providers/showsst', { revision: p.revision, reason: 'plays fail', changes: { state: 'off' } });
    const records = require('../lib/providers/records');
    const tests = require('../lib/providers/adminTest');
    const hash = tests.contentHash(records.shippedOf('showsst'));
    require('../utils/store').getStore().providerAdminTestPut(hash, 'showsst', { provider: 'showsst', contentHash: hash, passed: false, at: Date.now(), steps: [] });
    r = await admin('POST', '/providers/showsst/undo', { revision: off.body.provider.revision, reason: 'undo off' });
    assert.equal(r.body.provider.state, 'off');
    assert.equal(r.body.notice.code, 'RESTORED_OFF');
});

test('C: a provider that keeps answering after an edit comes back on when that edit is undone', async () => {
    const h = require('../lib/runtime/metrics').metrics.providerHealth;
    h.vidrift = { ...(h.vidrift || {}), lastOkAt: Date.now() - 60e3 };
    const p = await one('vidrift');
    const changes = { config: { moviePath: '/embed/film/{id}' } };
    const records = require('../lib/providers/records');
    const tests = require('../lib/providers/adminTest');
    const hash = tests.contentHash(records.draftRecord({ id: 'vidrift', changes, isCustom: false }));
    require('../utils/store').getStore().providerAdminTestPut(hash, 'vidrift', { provider: 'vidrift', contentHash: hash, passed: true, videoBytes: true, at: Date.now(), steps: [] });
    const edit = await admin('PATCH', '/providers/vidrift', { revision: p.revision, reason: 'new path', changes });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal(edit.body.provider.state, 'on');
    await wait(5);
    h.vidrift.lastOkAt = Date.now(); // the new path answers a viewer
    const r = await admin('POST', '/providers/vidrift/undo', { revision: edit.body.provider.revision, reason: 'back to the old path' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.notice, undefined);
    assert.equal(r.body.provider.state, 'on');
});

test('H: a folder left by a killed server is removed at the next start; nothing else is', () => {
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']).stdout.toString();
    const mk = (owner) => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-test-'));
        if (owner !== null) fs.writeFileSync(path.join(d, '.owner'), owner);
        fs.writeFileSync(path.join(d, 'heals.json'), '{}');
        return d;
    };
    const orphan = mk(dead);
    const live = mk(String(process.pid));
    const foreign = mk(null);
    testChild._sweep();
    assert.equal(fs.existsSync(orphan), false, 'the dead server\'s folder is gone');
    assert.equal(fs.existsSync(live), true, 'a running server\'s folder stays');
    assert.equal(fs.existsSync(foreign), true, 'a folder this code did not mark stays');
    fs.rmSync(live, { recursive: true, force: true });
    fs.rmSync(foreign, { recursive: true, force: true });
});

test('B: a test child writes only in its own folder: all 15 shipped providers, real code, a local page server for every address', { timeout: 600000 }, async () => {
    const records = require('../lib/providers/records');
    const shipped = require('../lib/providers/records.json').providers.map((p) => p.id);
    assert.equal(shipped.length, 15);
    const writes = path.join(dir, 'writes.log');
    fs.writeFileSync(writes, '');
    const repo = path.join(__dirname, '..');
    const tree = () => {
        const out = new Map();
        const walk = (d) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                if (['node_modules', '.git', 'web', 'android'].includes(e.name)) continue;
                const p = path.join(d, e.name);
                if (e.isDirectory()) walk(p);
                else { const s = fs.statSync(p); out.set(p, `${s.size}:${s.mtimeMs}`); }
            }
        };
        walk(repo);
        return out;
    };
    const before = tree();
    const { execFileSync } = require('child_process');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
        '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
    const pages = await stubs.pageServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) });
    testChild._setForTests({ preload: require.resolve('./_providerStubs'), env: { ...stubs.childEnv({ keep: shipped, allowLoopback: true }),
        PROVIDER_STUBS_OFFLINE: pages.ports, PROVIDER_STUBS_WRITES: writes, NODE_TLS_REJECT_UNAUTHORIZED: '0' } });
    try {
        for (const id of shipped) {
            const r = await testChild.runInChild(records.get(id), {}, null);
            assert.equal(typeof r.passed, 'boolean', id);
            assert.equal(testChild.lastRun().error, null, `${id}: the child ran to the end`);
        }
    } finally {
        pages.close();
        stubs.setup({ mischievous: true, env: { PROVIDER_STUBS_LOG: LOG, PROVIDER_STUBS_SLOW_MS: String(SLOW_MS) } });
    }
    assert.equal(fs.readFileSync(writes, 'utf8'), '', 'no write outside the child folder');
    const after = tree();
    const changed = [...after].filter(([p, v]) => before.get(p) !== v).map(([p]) => p).concat([...before.keys()].filter((p) => !after.has(p)));
    assert.deepEqual(changed, [], 'no file in the repo changed');
    assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('provider-test-') && fs.existsSync(path.join(os.tmpdir(), n, '.owner'))
        && fs.readFileSync(path.join(os.tmpdir(), n, '.owner'), 'utf8') === String(process.pid)), [], 'every child folder was removed');
});
