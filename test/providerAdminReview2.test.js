'use strict';
// Second review of the provider admin backend, 2026-12-26: four defects.
//   N3 a save with an unknown outcome is followed by an acknowledged save that sync then loses
//   N1 one hostile custom provider stalls every other one in the pattern worker
//   N2 a deploy that moves routeCheckedAt drops good last-known-good rows
//   N4 off, on, restart serves rows found before the turn off
// No request leaves this process. N2 and N4 run in child processes with
// their own SQLite file, so a restart is a real restart.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { openStore } = require('../utils/store');
const records = require('../lib/providers/records');
const { createProviderStore } = require('../lib/providers/store');
const { createProviderAdmin } = require('../lib/providers/admin');

test.afterEach(() => records.setOverlay([]));

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'admin-review2-'));
const creds = () => ({ url: 'https://sb.example', key: 'k' });
const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) });

// Supabase that commits the RPC but never answers it; reads fail while `state.readsFail`.
function lostAnswer() {
    const state = { readsFail: true, rows: new Map(), audit: [] };
    state.fetch = async (url, init = {}) => {
        const u = new URL(url); const m = init.method || 'GET';
        if (u.pathname.endsWith('/rpc/chitram_provider_write')) {
            const b = JSON.parse(init.body); state.rows.set(b.p_provider.id, b.p_provider); state.audit.push(b.p_audit);
            return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))));
        }
        if (m === 'GET' && state.readsFail) return reply(503, { message: 'upstream down' });
        if (u.pathname.endsWith('/chitram_provider') && m === 'GET') return reply(200, [...state.rows.values()]);
        if (u.pathname.endsWith('/chitram_provider_audit') && m === 'GET') {
            const one = /id=eq\.([0-9a-f]+)/.exec(u.search);
            return reply(200, one ? state.audit.filter((a) => a.id === one[1]) : state.audit);
        }
        if (u.pathname.endsWith('/chitram_provider_audit') && m === 'POST') {
            const list = JSON.parse(init.body);
            if (list.some((a) => state.audit.some((x) => x.provider_id === a.provider_id && x.revision === a.revision && x.id !== a.id))) return reply(409, { code: '23505' });
            state.audit.push(...list); return reply(201, null);
        }
        if (u.pathname.endsWith('/chitram_provider') && m === 'POST') { for (const r of JSON.parse(init.body)) state.rows.set(r.id, r); return reply(201, null); }
        return reply(404, null);
    };
    return state;
}
const patch = async (admin, label, revision) => {
    try { await admin.patch('vidrock', { revision, reason: label, changes: { label } }, 'admin'); return 200; } catch (e) { return `${e.status} ${e.error}`; }
};

// ---- N3 --------------------------------------------------------------------------
test('N3: after SAVE_UNKNOWN no later save of that id is acknowledged until Supabase says; the first save is not lost', async () => {
    const sb = lostAnswer();
    const store = createProviderStore({ store: openStore(':memory:'), fetch: sb.fetch, credentials: creds, log: () => {}, timeoutMs: 100 });
    store._setRemote('on');
    const admin = createProviderAdmin({ store, tester: async () => ({}) });
    assert.equal(await patch(admin, 'Ghost', 0), '503 SAVE_UNKNOWN');
    assert.equal(await patch(admin, 'Second', 0), '503 SAVE_UNKNOWN', 'the admin reloaded (revision 0) and saved again: refused, not 200');
    sb.readsFail = false;
    await store.sync();
    assert.equal(records.get('vidrock').label, 'Ghost', 'the save Supabase committed is in use');
    assert.equal(sb.rows.get('vidrock').changes.label, 'Ghost');
    assert.deepEqual(store.history('vidrock').map((a) => `r${a.revision}:${a.reason}`), ['r1:Ghost'], 'one audit row per revision, none dropped');
    assert.equal(await patch(admin, 'Third', 0), '409 REVISION_CONFLICT', 'a save from the old revision is a conflict');
    assert.equal(await patch(admin, 'Third', 1), 200);
});

test('N3: the unknown save still blocks after a restart, and is settled from Supabase then', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 's.db');
    try {
        const sb = lostAnswer();
        const first = createProviderStore({ store: openStore(file), fetch: sb.fetch, credentials: creds, log: () => {}, timeoutMs: 100 });
        first._setRemote('on');
        assert.equal(await patch(createProviderAdmin({ store: first, tester: async () => ({}) }), 'Ghost', 0), '503 SAVE_UNKNOWN');
        records.setOverlay([]); // the restart: nothing in memory

        const second = createProviderStore({ store: openStore(file), fetch: sb.fetch, credentials: creds, log: () => {}, timeoutMs: 100 });
        second.load();
        const admin = createProviderAdmin({ store: second, tester: async () => ({}) });
        assert.equal(await patch(admin, 'Second', 0), '503 SAVE_UNKNOWN', 'Supabase still cannot be read: refused');
        sb.readsFail = false;
        assert.equal(await patch(admin, 'Second', 0), '409 REVISION_CONFLICT', 'the unknown save was committed: revision 0 is stale');
        assert.equal(records.get('vidrock').label, 'Ghost');
        assert.equal(await patch(admin, 'Second', 1), 200);
        assert.equal(sb.rows.get('vidrock').changes.label, 'Second');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('N3: Supabase in use but not reachable: the save is refused, never kept here only', async () => {
    const local = openStore(':memory:');
    const fetch = async () => { throw new Error('network down'); };
    const store = createProviderStore({ store: local, fetch, credentials: creds, log: () => {}, timeoutMs: 100 });
    store._setRemote('down');
    const admin = createProviderAdmin({ store, tester: async () => ({}) });
    assert.equal(await patch(admin, 'Offline', 0), '503 STORE_UNAVAILABLE');
    assert.equal(local.providerAdminRows().length, 0);
    assert.equal(local.providerAdminUnpushed(10).length, 0);
    assert.equal(records.get('vidrock').label, records.shippedOf('vidrock').label);
});

// ---- N1 --------------------------------------------------------------------------
test('N1: 50 hostile calls of one provider do not stall another; they fail as errors, fast', async () => {
    const sandbox = require('../lib/providers/patternSandbox');
    const evil = ['hls:\\s*"(?:a|aa)+"', 'i', `player({ hls: "${'a'.repeat(60)}!`];
    try {
        await sandbox.call('fns', 'test', ['x', 'i', 'x'], { key: 'goodp' }); // warm worker
        const t0 = Date.now();
        const hostile = Array.from({ length: 50 }, () => sandbox.call('fns', 'test', evil, { key: 'evilp' }).then(() => 'ok', (e) => e.code));
        const other = await sandbox.call('fns', 'test', ['x', 'i', 'x'], { key: 'goodp' });
        const otherMs = Date.now() - t0;
        const codes = await Promise.all(hostile);
        assert.equal(other, true);
        assert.ok(otherMs < 1500, `the other provider answered after ${otherMs} ms`);
        assert.ok(codes.every((c) => c === 'PATTERN_TIMEOUT' || c === 'PATTERN_BUSY'), JSON.stringify(codes));
        assert.ok(codes.filter((c) => c === 'PATTERN_TIMEOUT').length <= sandbox.PER_KEY_MAX + 1, 'at most one running and one queue of hostile calls');
        assert.ok(Date.now() - t0 < 3000, `all settled after ${Date.now() - t0} ms`);
        const t1 = Date.now();
        await assert.rejects(sandbox.call('fns', 'test', ['x', 'i', 'x'], { key: 'evilp' }), (e) => e.code === 'PATTERN_TIMEOUT');
        assert.ok(Date.now() - t1 < 50, 'a provider that ran over the limit fails fast for a while');
    } finally { sandbox._stop(); sandbox._reset(); }
});

test('N1: a custom provider passes its id, so its hang does not stall another custom provider', async () => {
    const embed = require('../providers/types/embed-hls');
    const sandbox = require('../lib/providers/patternSandbox');
    const rec = (id, page) => ({ record: { id, label: id, type: 'embed-hls', state: 'on', checks: { runtime: false },
        source: { base: 'https://a.example', pageUrls: { movie: '{base}/p/{tmdb}' }, hlsPatterns: ['hls:\\s*"((a|aa)+)"'] } },
    deps: { fetchText: async () => ({ status: 200, text: page }), imdbOf: async () => 'tt1', runtimeMinutes: async () => null } });
    const bad = rec('hangp', `player({ hls: "${'a'.repeat(60)}!`);
    const good = rec('calmp', '<p>no player here</p>');
    try {
        const t0 = Date.now();
        const hangs = Array.from({ length: 12 }, () => embed.create(bad.record, { deps: bad.deps, sandbox: true }).resolveTitle('1', 'movie').then(() => 'answered', (e) => e.code || e.message));
        const calm = await embed.create(good.record, { deps: good.deps, sandbox: true }).resolveTitle('1', 'movie').then((v) => v, (e) => e);
        const calmMs = Date.now() - t0;
        assert.ok(calmMs < 1500, `the calm provider finished after ${calmMs} ms`);
        assert.ok(!(calm instanceof Error) || !/PATTERN/.test(calm.code || ''), 'the calm provider was not refused');
        const out = await Promise.all(hangs);
        assert.ok(out.every((o) => o !== 'answered'), 'the hanging provider fails; it never answers "no streams"');
    } finally { sandbox._stop(); sandbox._reset(); }
});

// ---- N2 and N4: real restarts ----------------------------------------------------
const STEP = `
const [mode] = process.argv.slice(1);
const lkg = require('./lib/mmhub/lastKnownGood');
const records = require('./lib/providers/records');
const title = { tmdbId: '579974', type: 'movie', season: null, episode: null };
const row = (url) => ({ provider: 'silverline', url, languages: ['Telugu'], audio: [{ language: 'Telugu', languageCode: 'te' }], quality: '720p' });
const say = (o) => process.stdout.write('@@' + JSON.stringify(o));
(async () => {
  if (mode === 'store') { lkg.remember(title, [row('https://cdn.example/hls/a/master.m3u8')]); return say({ ok: 1 }); }
  if (mode === 'store-unstamped') {
    const st = require('./utils/store').getStore();
    const now = Date.now();
    st.lkgPut({ ...title, provider: 'silverline', mediaIdentity: 'old-none', row: row('https://cdn.example/hls/none/master.m3u8'), expiresAt: now + 3600e3, storedAt: now });
    st.lkgPut({ ...title, provider: 'silverline', mediaIdentity: 'old-full', row: { ...row('https://cdn.example/hls/full/master.m3u8'), contentStamp: 'abcdef0123456789abcdef0123456789' }, expiresAt: now + 3600e3, storedAt: now });
    return say({ ok: 1 });
  }
  // a shipped change no viewer sees in the streams (as a deploy brings): routeCheckedAt, label, order, proxyReason
  if (mode === 'deploy-cosmetic') records.applyRow({ id: 'silverline', changes: { routeCheckedAt: '2026-12-27', label: 'SL', order: 99, proxyReason: 'x' }, isCustom: false, revision: 1 });
  if (mode === 'deploy-content') records.applyRow({ id: 'silverline', changes: { config: { ...(records.shippedOf('silverline').config || {}), stepTimeoutMs: 4321 } }, isCustom: false, revision: 1 });
  if (mode === 'offon') {
    records.applyRow({ id: 'silverline', changes: { state: 'off' }, isCustom: false, revision: 1 });
    records.applyRow({ id: 'silverline', changes: {}, isCustom: false, revision: 2 });
    return say({ ok: 1 });
  }
  const out = await lkg.serveIfMissing(title, [], { verify: async () => ({ ok: true }), runtimeMinutes: async () => null });
  say({ served: out.length });
})().catch((e) => { console.error(e); process.exit(1); });`;
function run(db, mode) {
    const out = execFileSync(process.execPath, ['-e', STEP, mode], { cwd: path.join(__dirname, '..'), env: { ...process.env, TMDB_STORE_PATH: db, NODE_TEST_CONTEXT: 'proof' }, stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(String(out).split('@@').pop());
}

test('N2: a deploy that moves only routeCheckedAt, a label, an order or a note keeps good last-known-good rows', () => {
    const dir = tmpDir();
    try {
        const db = path.join(dir, 's.db');
        run(db, 'store');
        assert.deepEqual(run(db, 'deploy-cosmetic'), { served: 1 });
        assert.deepEqual(run(db, 'deploy-cosmetic'), { served: 1 }, 'still there on the next start');
        assert.deepEqual(run(db, 'deploy-content'), { served: 0 }, 'a change to how streams are found drops the row');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('N2: rows already on the server with no stamp, or an older stamp, survive the first deploy', () => {
    const dir = tmpDir();
    try {
        const db = path.join(dir, 's.db');
        run(db, 'store-unstamped');
        assert.deepEqual(run(db, 'serve'), { served: 2 });
        assert.deepEqual(run(db, 'deploy-cosmetic'), { served: 2 });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('N4: off, on, restart: rows found before the turn off are not served', () => {
    const dir = tmpDir();
    try {
        const db = path.join(dir, 's.db');
        run(db, 'store');
        run(db, 'offon');
        assert.deepEqual(run(db, 'serve'), { served: 0 });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('N2: the stamp counts any field not on the excluded list', () => {
    const cv = require('../lib/providers/contentVersion');
    const base = { id: 'p', type: 'embed-hls', source: { a: 1 }, label: 'P', routeCheckedAt: '2026-01-01' };
    assert.equal(cv.streamStamp(base), cv.streamStamp({ ...base, label: 'Q', routeCheckedAt: '2026-12-27', order: 3, group: 'g', favourite: true, proxyReason: 'r', scored: true, heal: {} }));
    assert.notEqual(cv.streamStamp(base), cv.streamStamp({ ...base, someNewField: 1 }), 'an unknown field counts');
    assert.notEqual(cv.streamStamp(base), cv.streamStamp({ ...base, source: { a: 2 } }));
    assert.equal(cv.streamStamp({ ...base, limits: { cooldownMs: 1 } }), cv.streamStamp({ ...base, limits: { cooldownMs: 2 } }));
    assert.notEqual(cv.streamStamp({ ...base, limits: { segmentTimeoutMs: 1 } }), cv.streamStamp({ ...base, limits: { segmentTimeoutMs: 2 } }));
    assert.ok(cv.isCurrentStamp(cv.streamStamp(base)));
});
