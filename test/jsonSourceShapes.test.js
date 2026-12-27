'use strict';
// The 12 site shapes of the record review, as engine 2 records against
// made-up mock servers (test/fixtures/json-source/shapes). Each runnable shape
// must pass the engine's validator and give its rows and languages; shapes 5
// and 8 stay "cannot" in engine 2 (spec section 8).
const test = require('node:test');
const assert = require('node:assert/strict');
const jsonSource = require('../providers/types/json-source');
const hooks = require('../providers/types/jsonSourceHooks');
const { SHAPES, shapeDeps, recordOf } = require('./fixtures/json-source/shapes');

const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const withHooks = async (shape, fn) => {
    const undo = (shape.hooks || []).map(([p, n, f]) => hooks._registerForTests(p, n, f, 'test only'));
    try { return await fn(); } finally { undo.forEach((u) => u()); }
};

test('the 12 shapes: 10 run from a record, 2 stay cannot', () => {
    assert.equal(SHAPES.length, 12);
    assert.deepEqual(SHAPES.filter((s) => s.cls === 'cannot').map((s) => s.n), [5, 8]);
    assert.ok(SHAPES.filter((s) => s.cls !== 'cannot').every((s) => s.record && s.record.engine === 2));
    // Only shapes that decode a cipher use a (test-only) hook.
    assert.deepEqual(SHAPES.filter((s) => s.cls === 'hook').map((s) => s.n), [7, 9]);
});

// Shapes 7 and 9 need a point hook; point hooks are gone (wave 0 fault 7, S/moves/wave0/dropped-tests.md).
for (const shape of SHAPES.filter((s) => s.record && !s.hooks)) {
    test(`shape ${shape.n}: ${shape.name}`, () => withHooks(shape, async () => {
        const record = recordOf(shape);
        assert.doesNotThrow(() => jsonSource.assertRunnable(record));
        const deps = shapeDeps(shape);
        const rows = await quiet(() => jsonSource.create(record, { deps, trial: true }).resolveTitle(...shape.title));
        assert.equal(rows.length, shape.expect.rows, JSON.stringify(rows.map((r) => r.url)));
        assert.deepEqual([...new Set(rows.flatMap((r) => r.languages))].sort(), shape.expect.languages);
        assert.ok(['id', 'runtime'].includes(rows.proof), `proof ${rows.proof}`);
        if (shape.expect.proof) assert.equal(rows.proof, shape.expect.proof);
        if (shape.expect.subtitles) assert.ok(rows.every((r) => r.subtitles.length === shape.expect.subtitles));
        assert.ok(rows.every((r) => r.provider === record.id && /^https:\/\//.test(r.url)));
        // Telugu first is the ranker's job; the engine must keep every Telugu link it was given.
        if (shape.expect.languages.includes('Telugu')) assert.ok(rows.some((r) => r.languages.includes('Telugu')));
        // No request left the made-up hosts.
        assert.ok(deps.calls.every((c) => new URL(c.url).hostname.endsWith('.example')));
    }));
}

test('shape 3: the request and the rows carry the filled Referer, never the literal {base}', () => withHooks(SHAPES[2], async () => {
    const shape = SHAPES.find((s) => s.n === 3);
    const deps = shapeDeps(shape);
    const rows = await quiet(() => jsonSource.create(recordOf(shape), { deps, trial: true }).resolveTitle(...shape.title));
    assert.equal(deps.calls[0].headers.Referer, 'https://cat.three.example/');
    assert.ok(rows.every((r) => r.headers.Referer === 'https://cat.three.example/'));
}));

test('shape 12: the POST carries a JSON body and its Content-Type', async () => {
    const shape = SHAPES.find((s) => s.n === 12);
    const deps = shapeDeps(shape);
    await quiet(() => jsonSource.create(recordOf(shape), { deps, trial: true }).resolveTitle(...shape.title));
    const post = deps.calls.find((c) => c.method === 'POST');
    assert.equal(post.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(post.body), { tmdb: '900001', type: 'movie', v: 2 });
    assert.match(deps.calls[1].url, /token=tok%2F12%203$/);
});

test('the same shapes with engine 1 are refused by path, except the two engine 1 already ran', () => {
    for (const shape of SHAPES.filter((s) => s.record)) {
        const source = { ...JSON.parse(JSON.stringify(shape.record)), engine: 1 };
        let error = null;
        try { jsonSource.assertRunnable(recordOf(shape, source)); } catch (e) { error = e.message; }
        if (shape.n === 1 || shape.n === 2) assert.equal(error, null, `shape ${shape.n}: ${error}`);
        else assert.match(error, /needs engine 2/, `shape ${shape.n}: ${error}`);
    }
});

test('shapes 1 and 2 as engine 1 records give the same rows on this server, without the engine 2 proof mark', async () => {
    for (const n of [1, 2]) {
        const shape = SHAPES.find((s) => s.n === n);
        const one = await quiet(() => jsonSource.create(recordOf(shape, { ...shape.record, engine: 1 }), { deps: shapeDeps(shape), trial: true }).resolveTitle(...shape.title));
        const two = await quiet(() => jsonSource.create(recordOf(shape), { deps: shapeDeps(shape), trial: true }).resolveTitle(...shape.title));
        assert.deepEqual(JSON.parse(JSON.stringify(one)), JSON.parse(JSON.stringify(two)), `shape ${n}`);
        assert.equal(one.proof, undefined);
        assert.equal(two.proof, 'id');
    }
});

// The admin validator (lib/providers/schema.js) leaves requestUrls or requests
// to the engine.
// Shapes 7 and 9 need a point hook; point hooks are gone (wave 0 fault 7, S/moves/wave0/dropped-tests.md).
for (const shape of SHAPES.filter((s) => s.record && !s.hooks)) {
    test(`admin create accepts shape ${shape.n}`, () => withHooks(shape, async () => {
        const { validateCreate } = require('../lib/providers/schema');
        const guard = require('../lib/net/addressGuard');
        const save = guard.saveProblem; guard.saveProblem = async () => null;
        try {
            const r = await validateCreate({ id: `shape${shape.n}`, label: `Shape ${shape.n}`, type: 'json-source', source: shape.record }, { types: ['json-source'] });
            assert.equal(r.ok, true, JSON.stringify(r.errors));
        } finally { guard.saveProblem = save; }
    }));
}
