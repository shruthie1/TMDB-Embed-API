'use strict';
// The switch between the new contract and the old path (providers/registry.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const registry = require('../providers/registry');
const contract = require('../lib/providers/contract');
const records = require('../lib/providers/records');

const TITLE = { type: 'tv', tmdbId: '7', season: 1, episode: 2 };
// A code server with no kept file in providers/legacy/ (vidrift moved to a record in wave 2 and has one).
const info = { name: 'mapple', file: 'mapple.js', functionName: 'old' };
function withEnv(value, fn) {
    const before = process.env.PROVIDER_ENGINE_LEGACY;
    process.env.PROVIDER_ENGINE_LEGACY = value;
    const restore = () => { if (before === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = before; };
    return Promise.resolve().then(fn).finally(restore);
}

test('the default is the contract; one id or `all` goes back', () => withEnv('', async () => {
    assert.equal(registry.engineOf('vidrift'), 'contract');
    await withEnv('nexus, vidrift', () => { assert.equal(registry.engineOf('vidrift'), 'legacy'); assert.equal(registry.engineOf('hubcloud'), 'contract'); });
    await withEnv('ALL', () => assert.equal(registry.engineOf('hubcloud'), 'legacy'));
}));

test('a module with resolve() answers through it, and through its old function when switched back', async () => {
    const calls = [];
    const mod = {
        resolve: async (ctx) => { calls.push(['new', ctx.title, ctx.record.id]); return contract.ok([{ url: 'https://a/n.m3u8' }]); },
        old: async (...a) => { calls.push(['old', ...a]); return [{ url: 'https://a/o.m3u8' }]; },
    };
    await withEnv('', async () => assert.equal((await registry.runEngine(info, mod, TITLE))[0].url, 'https://a/n.m3u8'));
    await withEnv('mapple', async () => assert.equal((await registry.runEngine(info, mod, TITLE))[0].url, 'https://a/o.m3u8'));
    assert.deepEqual(calls, [['new', TITLE, 'mapple'], ['old', '7', 'tv', 1, 2]]);
});

test('an older module gives the very same array and the very same error on both paths', async () => {
    const rows = Object.assign([{ url: 'https://a/x.m3u8' }], { upstreamError: 'page 503', drops: { state: 'some' } });
    const err = Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: 9 });
    for (const env of ['', 'mapple']) {
        await withEnv(env, async () => {
            assert.strictEqual(await registry.runEngine(info, { old: async () => rows }, TITLE), rows);
            await assert.rejects(registry.runEngine(info, { old: async () => { throw err; } }, TITLE), (e) => e === err);
        });
    }
});

test('each kept old file loads and exports the entry its record names', () => {
    const dir = path.join(__dirname, '..', 'providers', 'legacy');
    // Wave 1: frozen sources (*.json) sit beside the kept files; a fileless record's function is entry or resolveTitle.
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
    assert.ok(files.length > 0);
    for (const f of files) {
        const id = f.replace(/\.js$/, '');
        assert.equal(typeof require(path.join(dir, f))[records.get(id).entry || 'resolveTitle'], 'function', id);
    }
});
