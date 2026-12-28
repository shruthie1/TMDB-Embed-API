'use strict';
// Engine 3, step 1: a record with source.engine 3 and no capability block runs
// exactly as engine 2. Every engine 2 shared case (records2.json), every shape
// and every parity scenario is run twice, with engine 2 and with engine 3, and
// both runs must give the same outcome, rows and requests. A capability block
// inside an engine 3 source is refused as "not built yet" until it is built.
// Kotlin twin: android/app/src/test/java/com/chitram/app/Engine3Step1Test.kt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jsonSource = require('../providers/types/json-source');
const { CAPABILITY_BLOCKS } = require('../providers/types/jsonSource2');
const hooks = require('../providers/types/jsonSourceHooks');
const records = require('../lib/providers/records');
const schema = require('../lib/providers/schema');
const guard = require('../lib/net/addressGuard');
const { nextHop } = require('../lib/providers/safeFetch');
const STEPS = require('../providers/types/jsonSourceSteps');

const DIR = path.join(__dirname, 'fixtures/engine-shared');
const records2 = JSON.parse(fs.readFileSync(path.join(DIR, 'records2.json'), 'utf8'));
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const clone = (o) => JSON.parse(JSON.stringify(o));
const withEngine = (record, n) => ({ ...clone(record), source: { ...clone(record.source), engine: n } });
// Only the engine number in a message may differ ("not with engine 2: set limits...").
const sameText = (o) => JSON.parse(JSON.stringify(o).replace(/engine [23]\b/g, 'engine N'));

// The records2 answer mock (test/engineShared.test.js mockDeps2): 3xx follows safeFetch's nextHop rule.
function mockDeps2(c) {
    const requests = [];
    const used = new Map();
    function answer(url) {
        const all = c.answers.filter((a) => a.url === url);
        if (!all.length) throw new Error(`unexpected request ${url}`);
        const n = used.get(url) || 0; used.set(url, n + 1);
        return all[Math.min(n, all.length - 1)];
    }
    async function read(url, opts = {}) {
        let at = url;
        let method = opts.method || 'GET';
        let body = opts.body == null ? undefined : (typeof opts.body === 'string' ? opts.body : Buffer.isBuffer(opts.body) ? opts.body.toString('utf8') : JSON.stringify(opts.body));
        let headers = { ...(opts.headers || {}) };
        for (let hop = 0; hop <= 5; hop++) {
            requests.push({ url: at, headers: { ...headers }, ...(method !== 'GET' ? { method } : {}), ...(body !== undefined ? { body } : {}) });
            const a = answer(at);
            const h = Object.fromEntries(Object.entries(a.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
            if (a.status >= 300 && a.status < 400 && h.location) {
                const next = new URL(h.location, at).href;
                ({ method, body, headers } = nextHop({ status: a.status, method, body, headers, from: at, to: next, secretValues: opts.secretValues || [] }));
                at = next;
                continue;
            }
            const buf = a.bytesBase64 != null ? Buffer.from(a.bytesBase64, 'base64') : Buffer.from(a.text || '', 'utf8');
            const out = { status: a.status, retryAfter: h['retry-after'] || null, url: a.finalUrl || at };
            return opts.bytes ? { ...out, bytes: buf } : { ...out, text: buf.toString('utf8') };
        }
        throw new Error(`too many redirects from ${url}`);
    }
    read.acceptsBody = true;
    return { requests, deps: {
        read, imdbOf: async () => c.imdb, runtimeMinutes: async () => c.runtimeMinutes,
        titleInfo: async () => ({ title: c.title.titleText == null ? null : c.title.titleText, year: c.title.year == null ? null : c.title.year }),
        secret: () => 'fixture-secret', cachedTags: () => undefined, probeLater: () => {}, now: () => c.now,
    } };
}

const rowOf = (r) => ({ ...r });
async function runCase(c, record) {
    const { requests, deps } = mockDeps2(c);
    let engine;
    try { engine = jsonSource.create(record, { deps }); } catch (e) {
        if (e.code !== 'RECORD_INVALID') throw e;
        return { outcome: 'invalid', message: e.message, requests };
    }
    const t = c.title;
    try {
        const rows = await quiet(() => engine.resolveTitle(t.tmdbId, t.type, t.season, t.episode));
        if (rows.titleMiss) return { outcome: 'wrongFilm', requests };
        if (rows.notListed) return { outcome: 'notListed', requests };
        return { outcome: 'rows', proof: rows.proof, rows: rows.map(rowOf), requests };
    } catch (e) {
        // A case saved with no answer (it expected no request) asks the same first URL in both engines.
        if (/^unexpected request /.test(e.message)) return { outcome: 'unanswered', message: e.message, requests };
        return { outcome: 'error', message: e.message, status: e.status, throttleScope: e.throttleScope, retryAfter: e.retryAfter, requests };
    }
}

test('this server runs engine 3; engine 4 is "needs engine 4"', () => {
    assert.equal(jsonSource.ENGINE_VERSION, 3);
    const c = records2.cases.find((x) => x.name === 'engine-3-skipped');
    assert.equal(c.record.source.engine, 4);
    assert.doesNotThrow(() => jsonSource.assertRunnable(withEngine(c.record, 3)));
    assert.throws(() => jsonSource.assertRunnable(c.record), /source\.engine: needs engine 4; this server has engine 3/);
    // An engine 2 client still skips an engine 3 record.
    assert.throws(() => jsonSource.assertRunnable(withEngine(c.record, 3), { maxEngine: 2 }), /source\.engine: needs engine 3; this server has engine 2/);
});

{
    let rowsCases = 0;
    for (const c of records2.cases) {
        test(`records2 as engine 3: ${c.name}`, async () => {
            const two = await runCase(c, withEngine(c.record, 2));
            const three = await runCase(c, withEngine(c.record, 3));
            // Wave 1 K9: engine 3 refuses secrets only on resolveOn device; engine 2 keeps its rule.
            if (c.name === 'secrets-on-device' && c.record.resolveOn === 'both') {
                assert.equal(two.outcome, 'invalid');
                assert.doesNotMatch(String((three.invalid && three.invalid.message) || three.message || ''), /server only/);
                return;
            }
            assert.deepEqual(sameText(clone(three)), sameText(clone(two)));
            if (two.outcome === 'rows') rowsCases++;
        });
    }
    test('records2 as engine 3: the cases with rows are compared, not only refusals', () => {
        assert.equal(records2.cases.length, 44);
        assert.ok(rowsCases >= 24, `rows cases ${rowsCases}`);
    });
}

{
    const { SHAPES, shapeDeps, recordOf } = require('./fixtures/json-source/shapes');
    // Shapes 7 and 9 need a point hook; point hooks are gone (wave 0 fault 7).
    for (const shape of SHAPES.filter((s) => s.record && !s.hooks)) {
        test(`shape ${shape.n} as engine 3: same rows and requests as engine 2`, async () => {
            const undo = (shape.hooks || []).map(([p, n, f]) => hooks._registerForTests(p, n, f, 'test only'));
            try {
                const run = async (n) => {
                    const deps = shapeDeps(shape);
                    const rows = await quiet(() => jsonSource.create(recordOf(shape, { ...shape.record, engine: n }), { deps, trial: true }).resolveTitle(...shape.title));
                    return clone({ proof: rows.proof, rows: rows.map(rowOf), calls: deps.calls });
                };
                const two = await run(2);
                assert.ok(two.rows.length > 0);
                assert.deepEqual(await run(3), two);
            } finally { undo.forEach((u) => u()); }
        });
    }
}

{
    const { SCENARIOS, mockDeps, outcome } = require('./fixtures/json-source/scenarios');
    for (const sc of SCENARIOS) {
        test(`parity as engine 3: ${sc.name}`, async () => {
            const run = async (n) => {
                // Wave 1: the live record is engine 3; the engine 1 source it had is kept for the switch back.
                const record = withEngine({ ...records.get(sc.provider), source: require(`../providers/legacy/${sc.provider}.source.json`) }, n);
                const deps = mockDeps(sc);
                try {
                    const engine = jsonSource.create(record, { deps });
                    return sameText(clone(await quiet(() => outcome(() => engine.resolveTitle(...sc.args), deps))));
                } catch (e) { return { invalid: sameText(e.message.replace(`${record.id}: `, '')) }; }
            };
            assert.deepEqual(await run(3), await run(2));
        });
    }
}

// ---- capability blocks inside source -------------------------------------------------------
const base3 = (extra = {}) => ({ id: 'fx3', label: 'Fx3', type: 'json-source', state: 'testing', checks: { runtime: true }, hostRoutes: [],
    source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.t.example',
        requestUrls: { movie: '{base}/f/{tmdb}' }, pick: { item: '', titleId: 'id' }, output: 'files', fields: { list: 'files', url: 'url' }, ...extra } });
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };

// Blocks not built in round 1 (N/SPEC.md section 4; media built by lead decision L7); the others are built and empty = off.
// Wave 0 fault 8: an unbuilt block is an unknown field (no hand-kept list in the engine).
// Wave 2 built languages, verify and finish (vidrock, vidrift: moves/wave2/keys.md). Wave 3 built delegate and late.
// Wave 4: a block a step part owns (providers/types/steps) is built by that part.
const NOT_BUILT = ['session', 'throttle', 'playback'].filter((k) => require('../providers/types/jsonSourceSteps').ownerOf(k) === null);
test('engine 3: an unbuilt capability block inside source is an unknown field; an empty built block is off; pick keeps its engine 2 meaning', () => {
    assert.equal(errorOf(base3()), null);
    const blocks = CAPABILITY_BLOCKS.filter((k) => k !== 'pick');
    assert.equal(blocks.length, 18);
    for (const k of blocks) {
        if (NOT_BUILT.includes(k)) assert.equal(errorOf(base3({ [k]: {} })), `fx3: source.${k}: unknown field`, k);
        else assert.ok(!String(errorOf(base3({ [k]: {} }))).includes(`source.${k}: unknown field`), k);
        // Engine 2 is unchanged: the same key is unknown there.
        assert.equal(errorOf(withEngine(base3({ [k]: {} }), 2)), `fx3: source.${k}: unknown field`, k);
    }
});

test('engine 3: a block at record top level is refused as in engine 2', () => {
    const rec = { ...base3(), gate: {} };
    assert.equal(errorOf(rec), 'fx3: gate: a capability block lives inside source and needs source.engine 3');
});

test('engine 3: budgetMs in source says the record engine, like the Kotlin engine', () => {
    assert.equal(errorOf(base3({ budgetMs: 1000 })), 'fx3: source.budgetMs: not with engine 3: set limits.budgetMs (clamped)');
    assert.equal(errorOf(withEngine(base3({ budgetMs: 1000 }), 2)), 'fx3: source.budgetMs: not with engine 2: set limits.budgetMs (clamped)');
});

test.describe('admin validation', () => {
    test.before(() => guard._setLookupForTests((host, opts, cb) => (/\.example$/.test(host)
        ? cb(null, opts && opts.all ? [{ address: '93.184.215.14', family: 4 }] : '93.184.215.14', 4)
        : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })))));
    test.after(() => guard._setLookupForTests(null));
    test('admin create takes an engine 3 record and refuses an unbuilt block as an unknown field', async () => {
        // Without a step part, as today (a loaded part may own some of these keys).
        const undo = STEPS._use([]);
        try {
            const { id, label, type, source } = base3();
            const ok = await schema.validateCreate({ id, label, type, source });
            assert.equal(ok.ok, true, JSON.stringify(ok.errors));
            const bad = await schema.validateCreate({ id, label, type, source: { ...source, session: {} } });
            assert.equal(bad.ok, false);
            assert.deepEqual(bad.errors, [{ field: 'source.session', error: 'unknown field' }]);
            assert.doesNotThrow(() => schema.checkStoredRecord(base3()));
        } finally { undo(); }
    });
});

test('clientDoc sends an engine 3 device record with its source, unchanged', () => {
    const { publicRecord } = require('../lib/providers/clientDoc');
    const rec = { ...base3(), group: 'g', order: 1, state: 'on', surfaces: { server: true, web: true, apk: true }, resolveOn: 'both' };
    const out = publicRecord(rec);
    assert.equal(out.type, 'json-source');
    assert.deepEqual(out.source, rec.source);
});

// Lead decision L1: pick keeps its engine 2 meaning; pick.on is refused (Kotlin twin: EngineShared3Test.pickOnIsUnknownLikeNode).
test('engine 3: pick.on is an unknown field', () => {
    const c = JSON.parse(fs.readFileSync(path.join(DIR, 'records3.json'), 'utf8')).cases.find((x) => x.name === 'e3-none-equals-e2');
    const rec = clone(c.record);
    rec.source.pick = { ...(rec.source.pick || {}), on: 'server' };
    assert.throws(() => jsonSource.create(rec, { deps: {} }), { message: `${rec.id}: source.pick.on: unknown field` });
});

// Lead decision L4: an engine 3 record with no built setting on runs the engine 2 path (no
// serverLabel or providerGroup; rows checked by the records3 *-off-* cases). anyBuilt decides.
test('engine 3: anyBuilt counts settings, not `on`, per side', () => {
    const { anyBuilt } = require('../providers/types/jsonSource3Check');
    const c = JSON.parse(fs.readFileSync(path.join(DIR, 'records3.json'), 'utf8')).cases.find((x) => x.name === 'e3-none-equals-e2');
    assert.equal(anyBuilt(c.record.source), false);
    assert.equal(anyBuilt({ ...c.record.source, gate: { on: 'both' } }), false, '`on` alone does not count');
    assert.equal(anyBuilt({ ...c.record.source, gate: { coolDown: {} } }), true);
    assert.equal(anyBuilt({ ...c.record.source, gate: { coolDown: {}, on: 'device' } }, { side: 'server' }), false, 'device-only is off on the server');
});
