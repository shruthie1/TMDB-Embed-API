'use strict';
// Admin server side for engine 2 (docs/provider-engine-spec.md sections 6 and 7, review
// schema.md F2, F6, F9): host routes on custom records, header names a record
// may not set, the film plus series test, proof per title, turning on only
// after both read real video, and the list's jsonSource block.
// SQLite in memory; DNS answers come from a stub; no request leaves.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openStore } = require('../utils/store');
const records = require('../lib/providers/records');
const schema = require('../lib/providers/schema');
const tests = require('../lib/providers/adminTest');
const { createProviderStore } = require('../lib/providers/store');
const { createProviderAdmin } = require('../lib/providers/admin');


const guard = require('../lib/net/addressGuard');
test.before(() => guard._setLookupForTests((host, opts, cb) => (/\.example$/.test(host)
    ? cb(null, opts && opts.all ? [{ address: '93.184.215.14', family: 4 }] : '93.184.215.14', 4)
    : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })))));
test.after(() => guard._setLookupForTests(null));
test.afterEach(() => records.setOverlay([]));

const source = (accepts = { movie: true, tv: true, id: 'tmdb' }) => ({
    engine: 1, accepts, base: 'https://orbit.example',
    requestUrls: { ...(accepts.movie ? { movie: '{base}/m/{tmdb}' } : {}), ...(accepts.tv ? { tv: '{base}/t/{tmdb}/{season}/{episode}' } : {}) },
    pick: { item: 'film', titleId: 'id' }, output: 'master', fields: { url: 'stream' },
});
const draft = (id, extra = {}) => ({ id, label: id, type: 'json-source', source: source(), ...extra });

// A tester stub: one result per title, as adminTest.runTest shapes it.
function stubTester({ fail = [] } = {}) {
    const calls = [];
    const tester = async (record, title) => {
        calls.push(title);
        const t = { ...tests.DEFAULT_TITLE, ...title };
        const ok = !fail.includes(t.type);
        return { provider: record.id, contentHash: tests.contentHash(record), title: t, at: Date.now(), passed: ok, videoBytes: ok,
            languages: t.type === 'tv' ? ['Telugu'] : ['Telugu', 'Hindi'], qualities: ['1080p'], advice: null,
            steps: [{ step: 'segment', ok, video: ok }] };
    };
    return { tester, calls };
}
function setup(opts) {
    const st = stubTester(opts);
    const store = createProviderStore({ store: openStore(':memory:'), credentials: () => ({}), log: () => {} });
    return { ...st, store, admin: createProviderAdmin({ store, tester: st.tester }) };
}

test('F2: a custom record takes host entries in hostRoutes; pattern entries and bad hosts are refused', async () => {
    const ok = await schema.validateCreate(draft('hostok', { hostRoutes: [{ host: 'cdn.orbit.example', needsProxy: { web: true, apk: false }, why: 'Referer' }] }));
    assert.equal(ok.ok, true, JSON.stringify(ok.errors));
    assert.deepEqual(ok.value.hostRoutes, [{ host: 'cdn.orbit.example', needsProxy: { web: true, apk: false }, why: 'Referer' }]);
    const bad = await schema.validateCreate(draft('hostbad', { hostRoutes: [{ hostPattern: '.*', needsProxy: { web: true, apk: true } }, { host: 'Not A Host', needsProxy: { web: false, apk: false } }] }));
    assert.equal(bad.ok, false);
    const fields = bad.errors.map((e) => e.field);
    assert.ok(fields.includes('hostRoutes.0.hostPattern') && fields.includes('hostRoutes.1.host'), JSON.stringify(fields));

    const { admin } = setup();
    await admin.create({ ...draft('hostrt'), revision: 0, reason: 'new' }, 'me');
    const p = await admin.patch('hostrt', { revision: 1, reason: 'cdn', changes: { hostRoutes: [{ host: 'cdn.orbit.example', needsProxy: { web: true, apk: false } }] } }, 'me');
    assert.deepEqual(p.record.hostRoutes, [{ host: 'cdn.orbit.example', needsProxy: { web: true, apk: false } }]);
    assert.deepEqual(records.routeTable().hostrt.hosts, { 'cdn.orbit.example': { web: 'proxy', apk: 'direct' } });
});

test('F9: header names the server owns are refused in every record header', async () => {
    for (const name of ['Host', 'Content-Length', 'Transfer-Encoding', 'Connection', 'Range', 'Content-Type', 'content-type']) {
        const v = await schema.validateCreate(draft('hdr', { source: { ...source(), playbackHeaders: { [name]: 'x' } } }));
        assert.equal(v.ok, false, name);
        assert.ok(v.errors.some((e) => e.field === `source.playbackHeaders.${name}`), `${name}: ${JSON.stringify(v.errors)}`);
    }
    const ok = await schema.validateCreate(draft('hdr', { source: { ...source(), playbackHeaders: { Referer: 'https://orbit.example/' } } }));
    assert.equal(ok.ok, true, JSON.stringify(ok.errors));
});

test('F6: a test with no title runs the film and the series test, each with languages, qualities, proof and videoBytes', async () => {
    const { admin, calls } = setup();
    await admin.create({ ...draft('both'), revision: 0, reason: 'new' }, 'me');
    const t = await admin.testSaved('both', {});
    assert.deepEqual(calls, [{}, { tmdbId: '200946', type: 'tv', season: 1, episode: 1 }]);
    assert.equal(t.passed, true);
    for (const [k, langs] of [['film', ['Telugu', 'Hindi']], ['series', ['Telugu']]]) {
        assert.equal(t[k].passed, true, k);
        assert.equal(t[k].videoBytes, true, k);
        assert.deepEqual(t[k].languages, langs, k);
        assert.deepEqual(t[k].qualities, ['1080p'], k);
        assert.equal(t[k].proof, 'id', k);
    }
    assert.equal(t.series.title.tmdbId, '200946');
});

test('F6: turning on needs a fresh film pass and, when accepts.tv, a fresh series pass; 409 names the missing part', async () => {
    const { admin, calls } = setup({ fail: ['tv'] });
    await admin.create({ ...draft('gate'), revision: 0, reason: 'new' }, 'me');
    await admin.testSaved('gate', {});
    assert.equal(calls.length, 2);
    await assert.rejects(admin.patch('gate', { revision: 1, reason: 'on', changes: { state: 'on' } }, 'me'),
        (e) => e.status === 409 && e.error === 'TEST_REQUIRED' && JSON.stringify(e.missing) === '["series"]' && /series test/.test(e.message) && !/film test/.test(e.message));
    const desc = admin.describe('gate');
    assert.deepEqual(desc.lastTest.missing, ['series']);
    assert.equal(desc.lastTest.film.passed, true);
    assert.equal(desc.lastTest.series.passed, false);
});

test('F6: a series pass alone is not enough; adding the film pass later turns it on', async () => {
    const { admin } = setup();
    await admin.create({ ...draft('later'), revision: 0, reason: 'new' }, 'me');
    await admin.testSaved('later', { title: { tmdbId: '1399', type: 'tv', season: 1, episode: 1 } });
    await assert.rejects(admin.patch('later', { revision: 1, reason: 'on', changes: { state: 'on' } }, 'me'),
        (e) => e.error === 'TEST_REQUIRED' && JSON.stringify(e.missing) === '["film"]');
    const t = await admin.testSaved('later', { title: { tmdbId: '579974', type: 'movie' } });
    assert.equal(t.series.title.tmdbId, '1399', 'the series part is kept');
    const on = await admin.patch('later', { revision: 1, reason: 'on', changes: { state: 'on' } }, 'me');
    assert.equal(on.state, 'on');
});

test('F6: a film-only json-source record needs only the film test', async () => {
    const { admin, calls } = setup();
    await admin.create({ ...draft('filmonly', { source: source({ movie: true, tv: false, id: 'tmdb' }) }), revision: 0, reason: 'new' }, 'me');
    const t = await admin.testSaved('filmonly', {});
    assert.deepEqual(calls, [{}]);
    assert.equal(t.series, null);
    const on = await admin.patch('filmonly', { revision: 1, reason: 'on', changes: { state: 'on' } }, 'me');
    assert.equal(on.state, 'on');
});

test('proof per title comes from the record (spec section 6)', () => {
    const rec = (src, checks) => ({ id: 'p', type: 'json-source', source: src, ...(checks ? { checks } : {}) });
    assert.equal(tests.proofOf(rec({ pick: { titleId: 'id' } }), 'movie'), 'id');
    assert.equal(tests.proofOf(rec({ pick: { titleId: { movie: 'id' } } }), 'tv'), 'none');
    assert.equal(tests.proofOf(rec({ requests: [{ name: 's', choose: { list: 'r', where: [{ path: 'tmdb_id', equals: '{tmdb}' }] } }] }), 'tv'), 'id');
    assert.equal(tests.proofOf(rec({ requests: [{ name: 's', choose: { list: 'r', where: [{ path: 'name', equals: '{title}' }] } }] }), 'tv'), 'none', '{title} is not proof');
    assert.equal(tests.proofOf(rec({}), 'movie'), 'runtime');
    assert.equal(tests.proofOf(rec({}, { runtime: false }), 'movie'), 'none');
    assert.equal(tests.proofOf(rec({}), 'tv'), 'none', 'runtime is never checked for a series');
});

test('a non-json-source record keeps the one-pass rule', () => {
    const hash = 'h';
    const pass = { contentHash: hash, passed: true, videoBytes: true, at: Date.now(), title: { type: 'tv' } };
    assert.equal(tests.freshPass(pass, hash, Date.now(), tests.needFor({ type: 'embed-hls' })), true);
    assert.equal(tests.freshPass(pass, hash), true);
    assert.equal(tests.freshPass(pass, hash, Date.now(), tests.needFor({ type: 'json-source', source: source() })), false);
});

test('list() carries jsonSource (engine, hooks, placeholders) and broken', () => {
    const { admin } = setup();
    const l = admin.list();
    const engine = require('../providers/types/json-source');
    assert.equal(l.jsonSource.engine, engine.FORM_ENGINE);
    assert.equal(l.jsonSource.maxEngine, engine.ENGINE_VERSION);
    assert.equal(typeof l.jsonSource.hooks, 'object');
    assert.ok(l.jsonSource.placeholders.includes('tmdb') && l.jsonSource.placeholders.includes('imdb'), JSON.stringify(l.jsonSource.placeholders));
    assert.deepEqual(l.broken, []);
    assert.ok(l.types.includes('json-source'), 'json-source create stays open');
});

test('E4: admin create takes v2 placeholders in an engine-2 record ({title} {year} {v.*} {secret.*}); a literal address is still checked', async () => {
    const v2 = (extra = {}) => ({
        engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://orbit.example',
        secrets: { apiKey: 'ORBIT_KEY' },
        requests: [
            { name: 'search', url: { movie: '{base}/search?q={title}&y={year}' }, headers: { 'X-Key': '{secret.apiKey}' },
                choose: { list: 'results', where: [{ path: 'id', equals: '{tmdb}' }] }, take: { key: 'key' } },
            { name: 'sources', method: 'POST', url: '{base}/sources', headers: { 'X-Item': '{v.key}' }, body: { type: 'json', fields: { key: '{v.key}' } } },
        ],
        pick: { item: 'data' }, output: 'files', fields: { list: 'files', url: 'url' }, ...extra,
    });
    const ok = await schema.validateCreate({ id: 'vtwo', label: 'V2', type: 'json-source', source: v2() });
    assert.equal(ok.ok, true, JSON.stringify(ok.errors));
    const priv = await schema.validateCreate({ id: 'vtwo', label: 'V2', type: 'json-source', source: v2({ base: 'https://10.0.0.1' }) });
    assert.equal(priv.ok, false);
    assert.ok(priv.errors.some((e) => e.field === 'source.base'), JSON.stringify(priv.errors));
});

test('E7: the test reports the proof the engine marked on its rows, else the record rule', async () => {
    const record = { id: 'pf', type: 'json-source', source: source() };
    const deps = (proof) => ({
        run: async () => Object.assign([{ url: 'https://cdn.orbit.example/a.mp4' }], proof ? { proof } : {}),
        fetchText: async (url) => ({ status: 200, text: 'not a playlist', url }),
        fetchBytes: async (url) => ({ status: 206, bytes: require('./fixtures/json-source/scenarios').mp4Head(6000), url }),
        runtimeMinutes: async () => 100, runtimeCheck: async () => ({ verdict: 'ok' }),
    });
    assert.equal((await tests.runTest(record, {}, deps('runtime'))).proof, 'runtime');
    assert.equal((await tests.runTest(record, {}, deps(null))).proof, 'id');
    assert.equal((await tests.runTest(record, {}, deps('bogus'))).proof, 'id');
});
