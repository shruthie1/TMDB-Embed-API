'use strict';
// Wave 4 switch back: multimovies (shown as VidBolt) runs on the engine from its record; env
// PROVIDER_ENGINE_LEGACY or record `engine: 'legacy'` runs the kept old code in providers/legacy/multimovies.js
// (= providers/multimovies.js, unchanged) with record.entry. Same checks as engine3Wave2SwitchBack.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

const registry = require('../providers/registry');
const records = require('../lib/providers/records');

const ID = 'multimovies';
const FN = 'getMultimoviesStreams';
const TITLE = { type: 'movie', tmdbId: '579974' };

function withEnv(value, fn) {
    const before = process.env.PROVIDER_ENGINE_LEGACY;
    if (value === null) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = value;
    const restore = () => { if (before === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = before; };
    return Promise.resolve().then(fn).finally(restore);
}
async function withRecordLegacy(fn) {
    const realGet = records.get; const realAll = records.all;
    const swap = (r) => (r && r.id === ID ? { ...r, engine: 'legacy' } : r);
    records.get = (name) => swap(realGet.call(records, name));
    records.all = () => realAll.call(records).map(swap);
    try { return await fn(); } finally { records.get = realGet; records.all = realAll; }
}
function watch() {
    const info = registry.providerInfo(ID);
    const built = registry.loadProvider(info.file);
    const calls = [];
    const module = { ...built, resolve: async (ctx) => { calls.push(['engine', ctx.record.id]); return { status: 'ok', streams: [], notListed: false }; } };
    const kept = require('../providers/legacy/multimovies.js');
    const real = kept[FN];
    const oldRows = Object.assign([{ url: 'https://media.example/multimovies.m3u8' }], { from: 'old code' });
    kept[FN] = async (...a) => { calls.push(['old', ...a]); return oldRows; };
    return { info, module, calls, oldRows, restore: () => { kept[FN] = real; } };
}

test('vidbolt move: the record is json-source on the engine, keeps id, entry and config, and the kept file is the old code', () => {
    const r = records.get(ID);
    assert.equal(r.type, 'json-source');
    assert.equal(r.entry, FN);
    assert.ok(r.config && typeof r.config === 'object');
    assert.equal(r.engine, undefined);
    assert.equal(require('../providers/legacy/multimovies.js'), require('../providers/multimovies.js'));
    assert.equal(typeof require('../providers/multimovies.js')[FN], 'function');
    assert.equal(registry.providerInfo(ID).custom, true);
});

test('vidbolt move: no switch runs the engine; env and record legacy run the old code with the title arguments', async () => {
    const w = watch();
    try {
        await withEnv(null, async () => {
            assert.equal(registry.engineOf(ID), 'contract');
            await registry.runEngine(w.info, w.module, TITLE);
        });
        await withEnv(`nexus, ${ID}`, async () => {
            assert.equal(registry.engineOf(ID), 'legacy');
            assert.equal(await registry.runEngine(w.info, w.module, TITLE), w.oldRows);
        });
        await withEnv(null, () => withRecordLegacy(async () => {
            assert.equal(registry.engineOf(ID), 'legacy');
            assert.equal(await registry.runEngine(w.info, w.module, TITLE), w.oldRows);
        }));
    } finally { w.restore(); }
    assert.deepEqual(w.calls, [['engine', ID], ['old', '579974', 'movie', undefined, undefined], ['old', '579974', 'movie', undefined, undefined]]);
});

test('vidbolt move: the kept file still gives the heal facts (UPSTREAM) the registry reads', () => {
    assert.ok(require('../providers/legacy/multimovies.js').UPSTREAM, 'old file exports UPSTREAM');
});
