'use strict';
// 2026-12-25: HubCloud is asked directly on HDPlay4u. It is its own provider:
// own group, own canary, no MultiMovies step, and a current record in Supabase.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const identity = require('../lib/mmhub/identity');
const ranking = require('../lib/mmhub/ranking');
const { capabilities } = require('../lib/selfheal/runtimeSnapshot');
const { createCloud } = require('../lib/selfheal/cloudConfig');
const { openStore } = require('../utils/store');
const shipped = require('../routes/resolve-config.json');

test('HubCloud rows are their own group; MultiMovies servers keep theirs', () => {
    assert.deepEqual(identity.metadata('hubcloud'), { providerGroup: 'HubCloud', serverLabel: 'HubCloud' });
    assert.equal(identity.metadata('vidrift').providerGroup, 'Vidrift');
    const { normaliseStreams } = require('../utils/streamSchema');
    const [row] = normaliseStreams([{ url: 'https://cdn.example/m.m3u8', provider: 'hubcloud', quality: '1080p' }]);
    assert.equal(row.provider, 'hubcloud', 'the provider key keeps play history, health and routes');
    assert.equal(row.providerGroup, 'HubCloud');
});

test('HubCloud is not observed as a MultiMovies server but keeps its play-outcome score', () => {
    assert.equal(ranking.MM_PROVIDERS.has('hubcloud'), false);
    assert.equal(capabilities('hubcloud').catalogLinked, false);
    assert.equal(capabilities('gdmirror').catalogLinked, true);
    const store = { playStatsByProvider: () => [{ provider: 'hubcloud', ok: 64, fail: 1 }] };
    assert.ok(ranking.serverScore('hubcloud', { store }) > 0.4);
});

test('the HubCloud record does not read the MultiMovies catalogue', () => {
    // HubCloud runs on the engine from its record alone (no providers/hubcloud.js).
    const rec = require('../lib/providers/records').get('hubcloud');
    assert.equal(rec.type, 'json-source');
    assert.equal(require('node:fs').existsSync(require('node:path').join(__dirname, '..', 'providers', 'hubcloud.js')), false);
    assert.doesNotMatch(JSON.stringify(rec.source), /multimovies|mmhub|cataloguePage|linkFinder/i);
});

test('the older Supabase record is replaced by the shipped one, with the HubCloud entry complete', async () => {
    const store = openStore(':memory:');
    const old = { ...shipped, version: 7, hubcloud: { base: 'https://hdplay4u.tv', enabled: true, prewarm: false, budgetMs: 12000 } };
    let row = { revision: 249, config: old, verified_heals: {} };
    const cloud = createCloud({ store, credentials: () => ({ url: 'https://project.supabase.co', key: 'k' }),
        builtin: () => shipped, local: () => ({}), apply() {},
        fetch: async (url, options) => {
            if (!String(url).includes('/rpc/')) return Response.json([row]);
            const body = JSON.parse(options.body);
            assert.equal(body.p_expected_revision, 249);
            row = { revision: 250, config: body.p_config, verified_heals: body.p_heals };
            return Response.json(250);
        } });
    try {
        assert.equal((await cloud.sync()).ok, true);
        assert.equal(row.config.hubcloud.base, 'https://hdplay4u.net');
        assert.equal(row.config.hubcloud.enabled, true);
        assert.equal(row.config.hubcloud.sealSecrets.length, shipped.hubcloud.sealSecrets.length);
        for (const name of Object.keys(old)) assert.ok(name in row.config, `${name} kept`);
    } finally { cloud.stop(); store.close(); }
});
