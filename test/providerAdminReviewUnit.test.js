'use strict';
// Review of the provider admin backend, 2026-12-26: findings 2, 4, 7, 8 and 9
// at unit level. Findings 1, 3, 5 and 6 run on the real route in
// test/providerAdminReview.test.js. No request leaves this process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStore } = require('../utils/store');
const records = require('../lib/providers/records');

test.afterEach(() => records.setOverlay([]));

// ---- finding 2 -----------------------------------------------------------------
test('2: a test resolver of a linked provider never changes what the live one fetches', async () => {
    const lf = require('../lib/linkfinder/multimovies');
    const saved = lf.server;
    const servers = [{ name: 'GoodServer', url: 'https://good.example/e/1?k=goodkey' }, { name: 'OtherServer', url: 'https://other.example/e/1?k=otherkey' }];
    lf.server = async (title, pattern) => {
        const re = new RegExp(pattern, 'i');
        const hit = servers.find((s) => re.test(s.name));
        return hit ? { status: 'listed', server: hit, path: '/x' } : { status: 'no_server' };
    };
    try {
        const linked = require('../providers/types/linked');
        const starts = [];
        const deps = (who) => ({ resolveLinked: async (url) => { starts.push(`${who} ${url}`); return [{ url: 'https://cdn.example/m.m3u8', provider: 'lnkp' }]; },
            imdbOf: async () => 'tt1', read: async () => ({}), fetchPage: async () => ({ status: 200, text: '' }) });
        const rec = (pattern) => ({ id: 'lnkp', label: 'L', type: 'linked', state: 'on', config: {},
            source: { base: 'https://good.example', directUrls: { movie: '{base}/e/{tmdb}?k={key}' }, keyParam: 'k', linkFinderServer: pattern } });
        const live = linked.create(rec('GoodServer'), { deps: deps('live') });
        await live.legacy('1', 'movie');
        await linked.create(rec('OtherServer'), { deps: deps('test') }).legacy('1', 'movie');
        await live.legacy('1', 'movie');
        assert.deepEqual(starts, ['live https://good.example/e/1?k=goodkey', 'test https://other.example/e/1?k=otherkey', 'live https://good.example/e/1?k=goodkey']);
    } finally { lf.server = saved; }
});

test('2: an admin test of a catalogue provider stores no drop account for the live id', async () => {
    const cat = require('../providers/types/catalogue-hls');
    const st = require('../utils/store').getStore();
    const puts = [];
    const savedPut = st.selfhealDropsPut;
    st.selfhealDropsPut = (r) => puts.push(r);
    try {
        const record = { id: 'catp', label: 'C', type: 'catalogue-hls', state: 'on', checks: { runtime: false },
            source: { catalogue: 'https://cat.example/hls', base: 'https://site.example', userAgent: 'UA', entryUrls: { movie: '{base}/{tmdb}.json' },
                primaryFolder: 'hls', extraFolders: ['other'], rejectLinkPatterns: ['\\.mp4$'] } };
        const deps = { fetchText: async (url) => (url.includes('/hls/') ? { status: 404, text: '' } : { status: 200, text: JSON.stringify('https://x.example/a.mp4') }),
            runtimeMinutes: async () => null };
        for (const trial of [true, false]) await cat.create(record, { deps, trial }).legacy('1', 'movie');
        assert.equal(puts.length, 1, 'only the live run stores its drop account');
    } finally { st.selfhealDropsPut = savedPut; }
});

// ---- finding 4 -----------------------------------------------------------------
test('4: nested repeats are refused at save, plain patterns pass', async () => {
    const { nestedRepeat } = require('../lib/providers/patternCheck');
    for (const p of ['(a+)+$', 'hls:\\s*"(\\w+\\s?)+"', '((ab)*c){2,}', '(?:a|b+)*', '([a-z]+)*']) assert.equal(nestedRepeat(p), true, p);
    for (const p of ['\\bhls:\\s*"(https?:\\/\\/[^"]+)"', '(ab)+', '(a|b)+', '[(+]+', '\\(a+\\)+', '(a+)?', 'x{2,5}', 'sources:\\s*(\\[.*?\\])']) assert.equal(nestedRepeat(p), false, p);
    const schema = require('../lib/providers/schema');
    const v = await schema.validateChanges({ id: 'x', type: 'embed-hls', source: { base: 'https://a.example', pageUrls: { movie: '{base}/x' } }, needsProxy: {} },
        { source: { hlsPatterns: ['hls:\\s*"(\\w+\\s?)+"'] } }, { shipped: false });
    assert.equal(v.ok, false);
    assert.match(JSON.stringify(v.errors), /repeated group/);
});

test('4: a pattern that hangs is stopped in the worker; the main thread stays free', async () => {
    const sandbox = require('../lib/providers/patternSandbox');
    let lag = 0; let last = Date.now();
    const tick = setInterval(() => { const n = Date.now(); lag = Math.max(lag, n - last - 10); last = n; }, 10);
    try {
        // (a|aa)+ passes the save checks (no nested repeat, fast on the samples) but backtracks on this text.
        const t0 = Date.now();
        await assert.rejects(sandbox.call('fns', 'test', ['hls:\\s*"(a|aa)+"', '', `hls: "${'a'.repeat(60)}!`]), (e) => e.code === 'PATTERN_TIMEOUT');
        assert.ok(Date.now() - t0 < 6000, `stopped after ${Date.now() - t0} ms`);
        assert.ok(lag < 200, `main thread lag ${lag} ms`);
        assert.equal(await sandbox.call('fns', 'test', ['b', '', 'abc']), true, 'the next call runs in a fresh worker');
    } finally { clearInterval(tick); sandbox._stop(); }
});

test('4: a custom provider runs its patterns in the worker, on a page cut to the fixed size', async () => {
    const embed = require('../providers/types/embed-hls');
    const sandbox = require('../lib/providers/patternSandbox');
    const record = { id: 'slowp', label: 'S', type: 'embed-hls', state: 'on', checks: { runtime: false },
        source: { base: 'https://a.example', pageUrls: { movie: '{base}/p/{tmdb}' }, hlsPatterns: ['hls:\\s*"((a|aa)+)"'] } };
    const deps = { fetchText: async () => ({ status: 200, text: `player({ hls: "${'a'.repeat(60)}!` }), imdbOf: async () => 'tt1', runtimeMinutes: async () => null };
    try {
        await assert.rejects(embed.create(record, { deps, sandbox: true }).legacy('1', 'movie'), /ran over 250 ms/);
        assert.equal(sandbox.cut('x'.repeat(sandbox.TEXT_MAX + 5)).length, sandbox.TEXT_MAX);
    } finally { sandbox._stop(); }
});

// ---- finding 7 -----------------------------------------------------------------
const { createProviderStore } = require('../lib/providers/store');
const creds = () => ({ url: 'https://sb.example', key: 'k' });
const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) });
function slowRpc({ commit, readBack = true }) {
    const remote = { rows: new Map(), audit: [] };
    const fetch = async (url, init = {}) => {
        const u = new URL(url);
        if (u.pathname.endsWith('/rpc/chitram_provider_write')) {
            const b = JSON.parse(init.body);
            if (commit) { remote.rows.set(b.p_provider.id, b.p_provider); remote.audit.push(b.p_audit); }
            return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'TimeoutError' }))));
        }
        if (!readBack) throw new Error('network down');
        if (u.pathname.endsWith('/chitram_provider_audit')) return reply(200, remote.audit.filter((a) => !u.search.includes('id=eq.') || u.search.includes(a.id)));
        if (u.pathname.endsWith('/chitram_provider')) return reply(200, [...remote.rows.values()]);
        return reply(201, null);
    };
    return { remote, fetch };
}
test('7: an RPC that commits but answers late is read back and counts as saved', async () => {
    const { createProviderAdmin } = require('../lib/providers/admin');
    const fake = slowRpc({ commit: true });
    const store = createProviderStore({ store: openStore(':memory:'), fetch: fake.fetch, credentials: creds, log: () => {}, timeoutMs: 100 });
    store._setRemote('on');
    const admin = createProviderAdmin({ store, tester: async () => ({}) });
    const p = await admin.patch('vidrock', { revision: 0, reason: 'rename', changes: { label: 'Renamed' } }, 'admin');
    assert.equal(p.revision, 1);
    assert.equal(records.get('vidrock').label, 'Renamed');
    assert.equal(store.history('vidrock')[0].pushed, true, 'the audit row is not left for a push that would clash');
});

test('7: no answer and no read back: SAVE_UNKNOWN, never "nothing saved"', async () => {
    const { createProviderAdmin } = require('../lib/providers/admin');
    for (const readBack of [false, true]) {
        const fake = slowRpc({ commit: false, readBack });
        const store = createProviderStore({ store: openStore(':memory:'), fetch: fake.fetch, credentials: creds, log: () => {}, timeoutMs: 100 });
        store._setRemote('on');
        const admin = createProviderAdmin({ store, tester: async () => ({}) });
        await assert.rejects(admin.patch('vidrock', { revision: 0, reason: 'rename', changes: { label: 'Renamed' } }, 'admin'),
            (e) => e.status === 503 && e.error === 'SAVE_UNKNOWN' && /reload/.test(e.message));
        assert.equal(records.get('vidrock').label, records.shippedOf('vidrock').label, 'nothing applied here');
        assert.equal(store.history('vidrock').length, 0);
    }
});

test('7: one audit row that clashes in Supabase does not hold back the others', async () => {
    const local = openStore(':memory:');
    const posted = [];
    const fetch = async (url, init = {}) => {
        const u = new URL(url);
        if (u.pathname.endsWith('/chitram_provider_audit') && init.method === 'POST') {
            const list = JSON.parse(init.body);
            if (list.some((a) => a.id === 'clash')) return reply(409, { code: '23505' });
            posted.push(...list.map((a) => a.id)); return reply(201, null);
        }
        if (u.pathname.endsWith('/chitram_provider_audit')) return reply(200, []);
        if (u.pathname.endsWith('/chitram_provider')) return reply(200, []);
        return reply(201, null);
    };
    const store = createProviderStore({ store: local, fetch, credentials: creds, log: () => {} });
    for (const id of ['clash', 'good1', 'good2']) local.providerAdminAuditAdd({ id, providerId: 'vidrock', revision: id === 'clash' ? 1 : 2, action: 'update', actor: 'a', reason: 'r', at: 1, pushed: false });
    await store.sync();
    assert.deepEqual(posted.sort(), ['good1', 'good2']);
    assert.equal(local.providerAdminUnpushed(10).length, 0, 'nothing stuck');
});

// ---- finding 8 -----------------------------------------------------------------
test('8: a label edit reaches the rows of the shipped data-type providers', async () => {
    const master = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720', 'v.m3u8', ''].join('\n');
    const iu = require('../providers/insertunit');
    const vo = require('../providers/vidout');
    records.applyRow({ id: 'insertunit', changes: { label: 'IURenamed' }, isCustom: false, revision: 1 });
    records.applyRow({ id: 'vidout', changes: { label: 'VORenamed' }, isCustom: false, revision: 1 });
    assert.match(iu.rowFromMaster(master, 'https://cdn.example/m.m3u8').title, /^IURenamed/);
    assert.match(vo.rowFromMaster(master, 'https://cdn.example/m.m3u8').title, /^VORenamed/);
    // The page lookup (gdmirror's key) answers with a listed server.
    const lf = require('../lib/linkfinder/multimovies');
    const savedServer = lf.server;
    lf.server = async () => ({ status: 'listed', server: { name: 'S', url: 'https://gd.example/e/1?key=k1' }, path: '/x' });
    for (const id of ['cineverse', 'gdmirror']) {
        records.applyRow({ id, changes: { label: `${id}Renamed` }, isCustom: false, revision: 1 });
        const mod = require(`../providers/${id}`);
        let display = null;
        const saved = { ...mod._deps };
        Object.assign(mod._deps, { resolveLinked: async (url, ctx, o) => { display = o.display; return [{ url: 'https://cdn.example/m.m3u8', provider: id }]; },
            imdbOf: async () => 'tt1', fetchPage: async () => ({ status: 200, text: '' }),
            read: async () => { throw new Error('no page reads here'); } });
        try { await mod[id === 'cineverse' ? 'getCineverseStreams' : 'getGdMirrorStreams']('579974', 'movie').catch(() => {}); } finally { Object.assign(mod._deps, saved); }
        assert.equal(display, `${id}Renamed`);
    }
    lf.server = savedServer;
});

// ---- finding 9 -----------------------------------------------------------------
test('9: only limits something reads are accepted', async () => {
    const schema = require('../lib/providers/schema');
    const code = await schema.validateChanges(records.get('netmirror'), { limits: { budgetMs: 5000 } }, { shipped: true });
    assert.equal(code.ok, false, 'a code provider reads no budgetMs');
    const seg = await schema.validateChanges(records.get('netmirror'), { limits: { segmentTimeoutMs: 30000 } }, { shipped: true });
    assert.equal(seg.ok, true);
    const cool = await schema.validateChanges(records.get('insertunit'), { limits: { cooldownMs: 1000 } }, { shipped: true });
    assert.equal(cool.ok, false, 'nothing reads cooldownMs');
    const data = await schema.validateChanges(records.get('insertunit'), { limits: { budgetMs: 5000, stepTimeoutMs: 700 } }, { shipped: true });
    assert.equal(data.ok, true);
});

test('9: a data type runs with the record limits', async () => {
    const embed = require('../providers/types/embed-hls');
    const seen = [];
    const record = { id: 'limp', label: 'L', type: 'embed-hls', state: 'on', checks: { runtime: false }, limits: { budgetMs: 1000, stepTimeoutMs: 700 },
        source: { base: 'https://a.example', pageUrls: { movie: '{base}/p/{tmdb}' }, hlsPatterns: ['hls:"([^"]+)"'] } };
    const deps = { fetchText: async (url, h, ms) => { seen.push(ms); return { status: 200, text: '' }; }, imdbOf: async () => 'tt1', runtimeMinutes: async () => null };
    await embed.create(record, { deps }).legacy('1', 'movie');
    assert.ok(seen.length && seen.every((ms) => ms <= 700), `step timeouts ${seen.join(',')}`);
});
