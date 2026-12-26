'use strict';
// Review 2026-12-26 F2: GD mirror and Cineverse run another server (a child).
// linked.withFailedProvider named the failing child, but toLegacy dropped the
// mark and nothing read it, so the child's failure tripped the parent. The
// child's failure counts once, against the child. The parent's own faults
// (its page, its link finder) still count against the parent.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

const contract = require('../lib/providers/contract');
const linked = require('../providers/types/linked');

// A parent built the way providers/gdmirror.js is: its older function through
// the bridge, then withFailedProvider, then toLegacy in the runner.
const plan = {};
const childFails = new Set();
let childRuns = 0;
let emptyAnswers = 0;
function parentFetch(ctx) {
    const legacy = async () => plan[ctx.tmdbId](ctx);
    return contract.fromLegacy(legacy)({ title: { type: 'movie', tmdbId: ctx.tmdbId } })
        .then((r) => contract.toLegacy(linked.withFailedProvider(r, 'gdmirror')));
}
const fake = {
    gdmirror: { name: 'gdmirror', enabled: true, fetch: parentFetch },
    vidrift: { name: 'vidrift', enabled: true, fetch: async (ctx) => {
        childRuns++;
        if (childFails.has(ctx.tmdbId)) throw new Error('HTTP 502');
        return [];
    } },
};
stub('providers/registry.js', {
    listProviders: () => [{ name: 'gdmirror', enabled: true }],
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    PROVIDER_DEADLINE_MS: 20000,
});
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

const { BREAKER_THRESHOLD, breakerOpen, metrics } = require('../lib/runtime/metrics');
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
const get = async (id) => (await fetch(`${base}/api/streams/movie/${id}?refresh=1`)).json();

// The child through the request's resolveService, as linkedResolver asks it.
async function askChild(ctx) {
    try { await ctx.resolveService('vidrift'); return null; } catch (e) { return `vidrift: ${String(e.message).slice(0, 80)}`; }
}

test('toLegacy keeps the failing child on the thrown error and on a partial array', async () => {
    const thrown = await contract.fromLegacy(async () => { throw new Error('GD mirror: no supported playable sources in published embed (vidrift: HTTP 502)'); })({ title: { type: 'movie', tmdbId: '1' } });
    assert.throws(() => contract.toLegacy(linked.withFailedProvider(thrown, 'gdmirror')), (e) => e.failedProvider === 'vidrift');
    const part = await contract.fromLegacy(async () => Object.assign([], { upstreamError: 'Some linked services failed: vidrift: HTTP 502' }))({ title: { type: 'movie', tmdbId: '1' } });
    assert.equal(contract.toLegacy(linked.withFailedProvider(part, 'gdmirror')).failedProvider, 'vidrift');
});

test('the parent page failing beside a child is still the parent\'s fault', async () => {
    for (const reason of [
        'GD mirror: no supported playable sources in published embed (vidrift: HTTP 502, linked-page)',
        'GD mirror: no supported playable sources in published embed (vidrift-partial, linked-http-403)',
        'Some linked services failed: vidrift-partial, directory-partial',
        'GD mirror: catalog lookup unavailable: multimovies: HTTP 403',
    ]) {
        const r = linked.withFailedProvider(contract.failure(new Error(reason)), 'gdmirror');
        assert.equal(r.failedProvider, null, reason);
    }
});

test('a failing child never trips the parent; it counts once against the child', async () => {
    const n = BREAKER_THRESHOLD + 2;
    for (let i = 0; i < n; i++) {
        const id = String(9300 + i);
        childFails.add(id);
        plan[id] = async (ctx) => {
            const why = await askChild(ctx);
            // The child's breaker is open: it is skipped, the parent answers empty.
            if (!why) { emptyAnswers++; return Object.assign([], { emptyReason: 'vidrift: no rows' }); }
            throw new Error(`GD mirror: no supported playable sources in published embed (${why})`);
        };
        await get(id);
    }
    assert.equal(breakerOpen('gdmirror'), false, 'parent not tripped');
    assert.equal(metrics.providerHealth.gdmirror.consecutiveMisses || 0, emptyAnswers, 'only plain empty answers count, no child failure');
    assert.equal(metrics.providerHealth.gdmirror.lastErr || null, null, 'no parent health error');
    assert.ok(childRuns >= BREAKER_THRESHOLD, `child ran ${childRuns} times`);
    assert.equal(metrics.providerHealth.vidrift.error, childRuns, 'child counted once per run, never twice');
    assert.equal(breakerOpen('vidrift'), true, 'the child trips');
});

test('a partial with no rows from a failing child does not count against the parent', async () => {
    const before = metrics.providerHealth.gdmirror.consecutiveMisses || 0;
    for (let i = 0; i < BREAKER_THRESHOLD + 1; i++) {
        const id = String(9400 + i);
        plan[id] = async () => Object.assign([], { upstreamError: 'Some linked services failed: vidrift: HTTP 502' });
        await get(id);
    }
    assert.equal(breakerOpen('gdmirror'), false);
    assert.equal(metrics.providerHealth.gdmirror.consecutiveMisses || 0, before);
});

test('the parent\'s own fault still trips the parent', async () => {
    for (let i = 0; i < BREAKER_THRESHOLD; i++) {
        const id = String(9500 + i);
        plan[id] = async () => { throw new Error('GD mirror: catalog lookup unavailable: HTTP 403'); };
        await get(id);
    }
    assert.equal(breakerOpen('gdmirror'), true);
});

test('canary: a failing child never quarantines the parent; the parent\'s own fault still does', async () => {
    const { createCanary } = require('../lib/selfheal/canary');
    const { createLedger, QUARANTINE_AFTER } = require('../lib/selfheal/ledger');
    const { openStore } = require('../utils/store');
    const { classify, explain } = require('../lib/selfheal/classify');
    const run = async (err) => {
        let t = Date.UTC(2026, 11, 26, 12);
        const store = openStore(':memory:');
        const ledger = createLedger({ store, now: () => t, log: () => {} });
        const heals = [];
        const p = { name: 'gdmirror', enabled: true, resolve: async () => { throw err(); } };
        const canary = createCanary({ providers: () => [p], store, classify, explain, ledger,
            heal: async (name, kind) => { heals.push([name, kind]); return { applied: false }; },
            recordOutcome: () => {}, now: () => t, log: () => {}, throttledUntil: () => null });
        for (let i = 0; i < QUARANTINE_AFTER + 2; i++) {
            const due = store.canaryGet('gdmirror')?.next_due_at;
            if (due) t = due;
            await canary.tick();
        }
        return { ledger, heals, store };
    };
    const child = await run(() => Object.assign(new Error('GD mirror: no supported playable sources in published embed (vidrift: timeout after 20000ms)'), { failedProvider: 'vidrift' }));
    assert.equal(child.ledger.isQuarantined('gdmirror'), false, 'child failure: parent not quarantined');
    assert.equal(child.ledger.get('gdmirror').failed, 0);
    assert.deepEqual(child.heals, [], 'no heal of the parent for a child failure');
    assert.match(child.store.canaryGet('gdmirror').last_error, /child vidrift failed/);
    const own = await run(() => new Error('gdmirror: timeout after 20000ms'));
    assert.equal(own.ledger.isQuarantined('gdmirror'), true, 'own failure still quarantines');
});
