'use strict';
// Wave 2 switch back (moves/wave2/keys.md "Switch back"): vidrock and vidrift run on the engine
// from their record; env PROVIDER_ENGINE_LEGACY or record `engine: 'legacy'` runs the kept old
// code in providers/legacy/<id>.js (= providers/<id>.js, unchanged) with record.entry.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const registry = require('../providers/registry');
const records = require('../lib/providers/records');
const { providerList } = require('../lib/providers/clientDoc');

const MOVED = [['vidrock', 'getVidrockStreams'], ['vidrift', 'getVidriftStreams']];
const TITLE = { type: 'tv', tmdbId: '1396', season: 1, episode: 1 };

function withEnv(value, fn) {
    const before = process.env.PROVIDER_ENGINE_LEGACY;
    if (value === null) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = value;
    const restore = () => { if (before === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = before; };
    return Promise.resolve().then(fn).finally(restore);
}
// Records are frozen: in process, the record switch is records.get and records.all answering a copy
// with engine 'legacy' (the registry reads get, clientDoc reads all). The last test edits records.json itself.
async function withRecordLegacy(id, fn) {
    const realGet = records.get; const realAll = records.all;
    const swap = (r) => (r && r.id === id ? { ...r, engine: 'legacy' } : r);
    records.get = (name) => swap(realGet.call(records, name));
    records.all = () => realAll.call(records).map(swap);
    try { return await fn(); } finally { records.get = realGet; records.all = realAll; }
}
// The real built engine module for the record, with its resolve watched; the kept old function watched.
function watch(id, fn) {
    const info = registry.providerInfo(id);
    const built = registry.loadProvider(info.file);
    const calls = [];
    const module = { ...built,
        resolve: async (ctx) => { calls.push(['engine', ctx.record.id]); return { status: 'ok', streams: [], notListed: false }; },
        resolveTitle: async () => { calls.push(['engineTitle']); return []; } };
    const kept = require(`../providers/legacy/${id}.js`);
    const real = kept[fn];
    const oldRows = Object.assign([{ url: `https://media.example/${id}.m3u8` }], { from: 'old code' });
    kept[fn] = async (...a) => { calls.push(['old', ...a]); return oldRows; };
    return { info, module, calls, oldRows, restore: () => { kept[fn] = real; } };
}

test('wave 2: both records are json-source on the engine, keep their entry and config block, and the kept file is the old code itself', () => {
    for (const [id, fn] of MOVED) {
        const r = records.get(id);
        assert.equal(r.type, 'json-source', id);
        assert.equal(r.entry, fn, id);
        assert.ok(r.config && typeof r.config === 'object', `${id} keeps its config block`);
        assert.equal(r.engine, undefined, `${id} ships on the engine`);
        assert.equal(require(`../providers/legacy/${id}.js`), require(`../providers/${id}.js`), `${id}: legacy file is providers/${id}.js`);
        assert.equal(typeof require(`../providers/${id}.js`)[fn], 'function', id);
        assert.equal(registry.providerInfo(id).custom, true, id);
    }
});

test('wave 2: no switch: the engine answers, the old code is not called', async () => {
    for (const [id, fn] of MOVED) {
        const w = watch(id, fn);
        try {
            await withEnv(null, async () => {
                assert.equal(registry.engineOf(id), 'contract', id);
                await registry.runEngine(w.info, w.module, TITLE);
            });
        } finally { w.restore(); }
        assert.deepEqual(w.calls, [['engine', id]], id);
    }
});

test('wave 2: env PROVIDER_ENGINE_LEGACY runs the old code with the title arguments, not the engine', async () => {
    for (const [id, fn] of MOVED) {
        const w = watch(id, fn);
        try {
            await withEnv(`nexus, ${id}`, async () => {
                assert.equal(registry.engineOf(id), 'legacy', id);
                assert.equal(await registry.runEngine(w.info, w.module, TITLE), w.oldRows, id);
            });
        } finally { w.restore(); }
        assert.deepEqual(w.calls, [['old', '1396', 'tv', 1, 1]], id);
    }
});

test('wave 2: record engine legacy runs the old code with the title arguments, not the engine; off again runs the engine', async () => {
    for (const [id, fn] of MOVED) {
        const w = watch(id, fn);
        try {
            await withEnv(null, () => withRecordLegacy(id, async () => {
                assert.equal(registry.engineOf(id), 'legacy', id);
                assert.equal(await registry.runEngine(w.info, w.module, TITLE), w.oldRows, id);
            }));
            await withEnv(null, async () => {
                assert.equal(registry.engineOf(id), 'contract', id);
                await registry.runEngine(w.info, w.module, TITLE);
            });
        } finally { w.restore(); }
        assert.deepEqual(w.calls, [['old', '1396', 'tv', 1, 1], ['engine', id]], id);
    }
});

test('wave 2: an old-code error reaches the caller unchanged on the switch back', async () => {
    const [id, fn] = MOVED[0];
    const w = watch(id, fn);
    const err = Object.assign(new Error('vidrock: api HTTP 503 for 579974'), { status: 503 });
    require(`../providers/legacy/${id}.js`)[fn] = async () => { throw err; };
    try {
        await withEnv(null, () => withRecordLegacy(id, () => assert.rejects(registry.runEngine(w.info, w.module, TITLE), (e) => e === err)));
    } finally { w.restore(); }
});

// Switch back on the app follows wave 1 (S/moves/wave1/switch-back.md, review 2): the env and record switches move
// the server only and leave the served record as it is. The device switch back is a deployed vidrift record with
// no json-source source: clientDoc then sends no source and the app runs its compiled VidriftResolver.
test('wave 2: the app back path: env and record legacy leave the served vidrift record as it is; a record without a json-source source is sent with none', async () => {
    const pub = () => JSON.stringify(providerList().find((p) => p.id === 'vidrift'));
    let before;
    await withEnv(null, async () => {
        before = pub();
        assert.equal(JSON.parse(before).type, 'json-source');
        assert.equal(JSON.parse(before).source.engine, 3);
        await withRecordLegacy('vidrift', () => assert.equal(pub(), before));
    });
    await withEnv('vidrift', () => assert.equal(pub(), before));
    const realAll = records.all;
    records.all = () => realAll.call(records).map((r) => {
        if (r.id !== 'vidrift') return r;
        const { type, source, ...rest } = r;   // eslint-disable-line no-unused-vars
        return rest;
    });
    try {
        const p = providerList().find((x) => x.id === 'vidrift');
        assert.equal(p.source, undefined); assert.equal(p.type, undefined);
    } finally { records.all = realAll; }
    // vidrock (resolveOn both, its key read from the served config field): sent, and the env switch leaves it as it is.
    const rock = () => JSON.stringify(providerList().find((p) => p.id === 'vidrock'));
    let rockBefore;
    await withEnv(null, () => {
        rockBefore = rock();
        const src = JSON.parse(rockBefore).source;
        assert.equal(src.decode.hook, 'decrypt.aesGcm');
        assert.equal((src.heal || {}).startHost, undefined);
    });
    await withEnv('vidrock', () => assert.equal(rock(), rockBefore));
});

test('wave 2: the moved vidrock record keeps its key heal and upstream facts from the kept file', () => {
    const m = registry.loadProvider('custom:vidrock');
    assert.equal(m.keyHeal, require('../providers/vidrock').keyHeal);
    assert.equal(m.UPSTREAM, require('../providers/vidrock').UPSTREAM);
    assert.equal(registry.loadProvider('custom:vidrift').UPSTREAM, require('../providers/vidrift').UPSTREAM);
});

// End to end, no stub of records: records.json itself says engine 'legacy' for both (loaded in a child
// through the require cache). The registry runs the kept old function; the served vidrift record is unchanged.
test('wave 2: records.json with engine legacy: the registry runs the old code and the served record keeps its source', () => {
    const root = path.join(__dirname, '..');
    const script = `
        const f = require.resolve('./lib/providers/records.json');
        const j = JSON.parse(require('fs').readFileSync(f, 'utf8'));
        for (const p of j.providers) if (p.id === 'vidrock' || p.id === 'vidrift') p.engine = 'legacy';
        require.cache[f] = { id: f, filename: f, loaded: true, exports: j };
        const registry = require('./providers/registry');
        const { providerList } = require('./lib/providers/clientDoc');
        const out = { pub: providerList().find((p) => p.id === 'vidrift').source === undefined };
        (async () => {
            delete process.env.PROVIDER_ENGINE_LEGACY;
            for (const [id, fn] of [['vidrock', 'getVidrockStreams'], ['vidrift', 'getVidriftStreams']]) {
                const kept = require('./providers/legacy/' + id + '.js');
                kept[fn] = async (...a) => { out[id + 'Old'] = a; return [{ url: 'https://media.example/' + id + '.m3u8' }]; };
                const info = registry.providerInfo(id);
                const m = registry.loadProvider(info.file);
                const mod = { ...m, resolve: async () => { out[id + 'Engine'] = true; return { status: 'ok', streams: [], notListed: false }; } };
                out[id] = { engine: registry.engineOf(id), rows: (await registry.runEngine(info, mod, { type: 'movie', tmdbId: '579974', season: null, episode: null })).map((r) => r.url) };
            }
            process.stdout.write('OUT' + JSON.stringify(out));
            process.exit(0);
        })().catch((e) => { console.error(e); process.exit(1); });`;
    const env = { ...process.env }; delete env.PROVIDER_ENGINE_LEGACY; delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['-e', script], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('OUT') + 3));
    assert.deepEqual(out, {
        pub: false,
        vidrockOld: ['579974', 'movie', null, null], vidrock: { engine: 'legacy', rows: ['https://media.example/vidrock.m3u8'] },
        vidriftOld: ['579974', 'movie', null, null], vidrift: { engine: 'legacy', rows: ['https://media.example/vidrift.m3u8'] },
    });
});
