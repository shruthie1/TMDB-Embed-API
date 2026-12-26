'use strict';
// One /api/health record per MultiMovies server. Prod 2026-12-19 held
// "gd mirror" (canary, degraded) next to "GD mirror" (requests, ok), and the
// same for cineverse/Cineverse and nexus/Nexus: the canary keyed by the
// config pattern with anchors stripped, the request path by MultiMovies'
// own spelling, so the canary verdict never reached the request record.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

const state = require('../lib/mmhub/state');
const hub = require('../lib/mmhub/hub');
const canary = require('../lib/mmhub/canary');
const page = require('../lib/mmhub/page');

beforeEach(() => { state._reset(); });

test('canary names for the shipped server config match the MultiMovies page spelling', () => {
    const got = Object.fromEntries(page.DEFAULTS.servers.filter((e) => e.extractor).map((e) => [e.extractor, canary.displayName(e)]));
    // multimovies: the record label 'VidBolt' (accepted 2026-12-25; state.js folds case).
    assert.deepStrictEqual(got, { multimovies: 'VidBolt', vidrift: 'Vidrift', vidout: 'VIDOUT', hubcloud: 'HubCloud',
        gdmirror: 'GD mirror', cineverse: 'Cineverse' });
});

test('canary then request under different case: one record, page spelling, canary verdict kept', async () => {
    state.setCanary('gd mirror', { state: 'degraded', reason: 'rows=0', extractor: 'gdmirror' });
    const servers = [{ name: 'GD mirror', host: 'streams.iqsmartgames.com', known: true, extractor: 'gdmirror' }];
    await hub.observe({ tmdbId: 1376856, type: 'movie' }, new Map([['gdmirror', { rows: [{ url: 'u' }] }]]),
        { read: async () => ({ servers }) });
    const snap = state.snapshot().servers;
    assert.deepStrictEqual(Object.keys(snap), ['GD mirror']);
    assert.strictEqual(snap['GD mirror'].state, 'degraded');
    assert.strictEqual(snap['GD mirror'].canary.state, 'degraded');
    assert.ok(snap['GD mirror'].lastOk);
    assert.ok(snap['GD mirror'].lastObservedAt);
});

test('request then canary under different case: one record, canary verdict applies', () => {
    state.serverResult('Cineverse', { rows: 1, extractor: 'cineverse' });
    state.setCanary('cineverse', { state: 'degraded', reason: 'rows=0', extractor: 'cineverse' });
    state.serverResult('Nexus', { err: 'rate limited', extractor: 'nexus' });
    state.setCanary(' nexus ', { state: 'degraded', reason: 'rows=0', extractor: 'nexus' });
    const snap = state.snapshot().servers;
    assert.deepStrictEqual(Object.keys(snap).sort(), ['Cineverse', 'Nexus']);
    assert.strictEqual(snap.Cineverse.state, 'degraded');
    assert.strictEqual(snap.Nexus.state, 'degraded');
    assert.strictEqual(snap.Nexus.errStreak, 1);
});
