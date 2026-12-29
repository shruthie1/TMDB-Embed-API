'use strict';
// One engine (providers/registry.js): every provider answers through its resolve(ctx), or its older
// function through the bridge. There is no switch back.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const registry = require('../providers/registry');
const contract = require('../lib/providers/contract');
const { providerList } = require('../lib/providers/clientDoc');

const TITLE = { type: 'tv', tmdbId: '7', season: 1, episode: 2 };
const info = { name: 'mapple', file: 'mapple.js', functionName: 'old' };

test('a module with resolve() answers through it; there is no switch back', async () => {
    const calls = [];
    const mod = {
        resolve: async (ctx) => { calls.push(['new', ctx.title, ctx.record.id]); return contract.ok([{ url: 'https://a/n.m3u8' }]); },
        old: async (...a) => { calls.push(['old', ...a]); return [{ url: 'https://a/o.m3u8' }]; },
    };
    assert.equal((await registry.runEngine(info, mod, TITLE))[0].url, 'https://a/n.m3u8');
    assert.deepEqual(calls, [['new', TITLE, 'mapple']]);
    assert.equal(registry.engineOf, undefined);
});

test('an older module gives the very same array and the very same error through the bridge', async () => {
    const rows = Object.assign([{ url: 'https://a/x.m3u8' }], { upstreamError: 'page 503', drops: { state: 'some' } });
    const err = Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: 9 });
    assert.strictEqual(await registry.runEngine(info, { old: async () => rows }, TITLE), rows);
    await assert.rejects(registry.runEngine(info, { old: async () => { throw err; } }, TITLE), (e) => e === err);
});

test('a heal verify runs the function that serves: the module\'s own', () => {
    const module = { resolveTitle: async () => [] };
    assert.equal(registry._servingFunction({ name: 'vidrift', functionName: 'resolveTitle' }, module), module.resolveTitle);
});

test('the old-code folder is gone', () => {
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'providers', 'legacy')), false);
});

// The heal facts of a moved record come from providers/<id>.js (wave 2: key heal and upstream).
test('the moved records keep their key heal and upstream facts from their code file', () => {
    const m = registry.loadProvider('custom:vidrock');
    assert.equal(m.keyHeal, require('../providers/vidrock').keyHeal);
    assert.equal(m.UPSTREAM, require('../providers/vidrock').UPSTREAM);
    assert.equal(registry.loadProvider('custom:vidrift').UPSTREAM, require('../providers/vidrift').UPSTREAM);
    assert.equal(registry.loadProvider('custom:onetouchtv').keyHeal, require('../providers/onetouchtv').keyHeal);
    assert.equal(registry.loadProvider('custom:showsst').exploreVariants, require('../providers/showsst').exploreVariants);
    assert.equal(registry.loadProvider('custom:multimovies').UPSTREAM, require('../providers/multimovies').UPSTREAM);
    assert.equal(registry.loadProvider('custom:castletv').UPSTREAM, require('../providers/castletv').UPSTREAM);
    for (const id of ['atlantic', 'silverline']) assert.equal(registry.loadProvider(`custom:${id}`).UPSTREAM, undefined, id);
});

// The app's own back path (wave 1, review 2): a deployed vidrift record with no json-source source is sent with none.
test('the served vidrift record is json-source engine 3; a record without a source is sent with none', () => {
    const records = require('../lib/providers/records');
    const p = providerList().find((x) => x.id === 'vidrift');
    assert.equal(p.type, 'json-source');
    assert.equal(p.source.engine, 3);
    const realAll = records.all;
    records.all = () => realAll.call(records).map((r) => {
        if (r.id !== 'vidrift') return r;
        const { type, source, ...rest } = r;   // eslint-disable-line no-unused-vars
        return rest;
    });
    try {
        const q = providerList().find((x) => x.id === 'vidrift');
        assert.equal(q.source, undefined); assert.equal(q.type, undefined);
    } finally { records.all = realAll; }
    const rock = providerList().find((x) => x.id === 'vidrock').source;
    assert.equal(rock.decode.hook, 'decrypt.aesGcm');
    assert.equal((rock.heal || {}).startHost, undefined);
});
