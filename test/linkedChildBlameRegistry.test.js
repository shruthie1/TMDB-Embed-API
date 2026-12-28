'use strict';
// Review 2026-12-26 F2, the real runner: providers/registry.js must keep the
// failing child a linked provider names, on its rows and on the error it
// throws for an empty partial, so apiServer and the canary can charge the
// child and not the parent.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const contract = require('../lib/providers/contract');
const linked = require('../providers/types/linked');

let answer = null;
const getGdMirrorStreams = async () => answer();
const bridge = contract.fromLegacy((...a) => getGdMirrorStreams(...a));
const file = require.resolve(path.join(__dirname, '..', 'providers', 'gdmirror.js'));
require.cache[file] = { id: file, filename: file, loaded: true, exports: {
    getGdMirrorStreams, resolve: async (ctx) => linked.withFailedProvider(await bridge(ctx), 'gdmirror'),
} };
const registry = require('../providers/registry');
// Wave 3: gdmirror runs on the json-source engine; the stubbed file above runs under
// the legacy switch. The engine path keeps failedProvider in test/engine3Wave3Delegate.test.js.
const { after } = require('node:test');
const envBefore = process.env.PROVIDER_ENGINE_LEGACY;
process.env.PROVIDER_ENGINE_LEGACY = 'gdmirror';
after(() => { if (envBefore === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = envBefore; });
const ctx = { tmdbId: '9600', type: 'movie' };

test('a partial with rows keeps failedProvider through the runner', async () => {
    answer = async () => Object.assign([{ url: 'https://cdn.example/a.m3u8', title: 'a' }], { upstreamError: 'Some linked services failed: vidrift: HTTP 502' });
    const out = await registry.getProvider('gdmirror').fetch(ctx);
    assert.equal(out.length, 1);
    assert.equal(out.failedProvider, 'vidrift');
});

test('an empty partial throws with failedProvider', async () => {
    answer = async () => Object.assign([], { upstreamError: 'Some linked services failed: vidrift: HTTP 502' });
    await assert.rejects(registry.getProvider('gdmirror').fetch(ctx), (e) => e.failedProvider === 'vidrift');
});

test('a thrown child failure keeps failedProvider; a page fault has none', async () => {
    answer = async () => { throw new Error('GD mirror: no supported playable sources in published embed (vidrift: HTTP 502)'); };
    await assert.rejects(registry.getProvider('gdmirror').fetch(ctx), (e) => e.failedProvider === 'vidrift');
    answer = async () => { throw new Error('GD mirror: catalog lookup unavailable: HTTP 403'); };
    await assert.rejects(registry.getProvider('gdmirror').fetch(ctx), (e) => !e.failedProvider);
});
