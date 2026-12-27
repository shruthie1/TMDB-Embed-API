'use strict';
// Prod 2026-12-27: GD Mirror gave 0 rows for Leo 949229 and Dhootha S1E1
// while its child MultiMovies served 31 and 18 rows. The child's answer was
// partial (fresh, or a cached partial), and the request's resolveService threw
// for any child with an error mark, rows or not. A child's partial with rows
// gives the linked server those rows, and the linked answer is partial. A
// child with no rows still fails as before.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

const contract = require('../lib/providers/contract');
const linked = require('../providers/types/linked');

const row = (file) => ({ provider: 'vidrift', name: 'vidrift', title: 'vidrift', quality: '1080p',
    url: `https://cdn-child.example/${file}/master.m3u8`, container: 'hls', languages: ['Telugu'] });

// What the child answers, per title.
const childPlan = {};
const childArrays = [];
// The parent asks its child the way lib/mmhub/linkedResolver.js does.
async function parentLegacy(ctx) {
    const errors = [];
    const out = [];
    let rows;
    try { rows = await ctx.resolveService('vidrift'); } catch (e) { errors.push(`vidrift: ${String(e.message).slice(0, 80)}`); }
    if (rows && (rows.upstreamError || rows.timedOut)) errors.push('vidrift-partial');
    for (const r of rows || []) out.push({ ...r, provider: 'gdmirror' });
    if (!out.length) throw new Error(`GD mirror: no supported playable sources in published embed (${errors.join(', ')})`);
    if (errors.length) out.upstreamError = `Some linked services failed: ${errors.join(', ')}`;
    return out;
}
const fake = {
    gdmirror: { name: 'gdmirror', enabled: true, fetch: (ctx) => contract.fromLegacy(() => parentLegacy(ctx))({ title: { type: 'movie', tmdbId: ctx.tmdbId } })
        .then((r) => contract.toLegacy(linked.withFailedProvider(r, 'gdmirror'))) },
    vidrift: { name: 'vidrift', enabled: true, fetch: async (ctx) => {
        const r = childPlan[ctx.tmdbId]();
        childArrays.push(r);
        return r;
    } },
};
let fanOut = ['gdmirror', 'vidrift'];
stub('providers/registry.js', {
    listProviders: () => fanOut.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    PROVIDER_DEADLINE_MS: 20000,
});
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

const { metrics } = require('../lib/runtime/metrics');
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
const get = async (id, refresh, extra = '') => {
    const q = [refresh ? 'refresh=1' : '', extra].filter(Boolean).join('&');
    return (await fetch(`${base}/api/streams/movie/${id}${q ? `?${q}` : ''}`)).json();
};
const parentRows = (body) => (body.streams || []).filter((s) => s.provider === 'gdmirror');
const partialChild = (n, tag) => () => Object.assign(Array.from({ length: n }, (_, i) => row(`${tag}${i}`)),
    { upstreamError: 'Some VidBolt servers failed: vb2: HTTP 403' });

test('a fresh child partial with rows: the linked server keeps them and is partial', async () => {
    fanOut = ['gdmirror', 'vidrift'];
    childPlan['9601'] = partialChild(3, 'fresh');
    const hitsBefore = metrics.providerHealth.gdmirror?.hit || 0;
    const body = await get('9601', true);
    assert.equal(parentRows(body).length, 3, 'linked server serves the child rows');
    assert.ok((body.providerErrors || []).includes('gdmirror'), 'linked answer is marked partial');
    assert.equal(metrics.providerHealth.gdmirror.hit, hitsBefore + 1, 'counted as a hit, not a miss');
    for (const a of childArrays) assert.equal(a.upstreamError, 'Some VidBolt servers failed: vb2: HTTP 403', 'child array unchanged');
});

test('a cached child partial with rows: the linked server keeps them and is partial', async () => {
    childPlan['9602'] = partialChild(2, 'cached');
    // First request caches the child's partial (5 min); the parent is not asked.
    fanOut = ['vidrift'];
    const first = await get('9602', false);
    assert.equal(first.streams.filter((s) => s.provider === 'vidrift').length, 2);
    const runs = childArrays.length;
    fanOut = ['gdmirror', 'vidrift'];
    // capabilities=1 is another memo key: the answer is rebuilt from the
    // provider caches, not served from the first request's memo.
    const body = await get('9602', false, 'capabilities=1');
    assert.equal(childArrays.length, runs, 'child served from its cache, not run again');
    assert.equal(parentRows(body).length, 2, 'linked server serves the cached child rows');
    assert.ok((body.providerErrors || []).includes('gdmirror'), 'linked answer is marked partial');
    // The linked answer is cached as a partial; the child's entry keeps its own reason.
    const parent = await (await fetch(`${base}/api/streams/gdmirror/movie/9602`)).json();
    assert.equal(parent.streams.length, 2);
    assert.match(String(parent.providerError), /^cached partial: .*vidrift-partial/, 'cached linked answer still partial');
    const child = await (await fetch(`${base}/api/streams/vidrift/movie/9602`)).json();
    assert.equal(child.providerError, 'cached partial: Some VidBolt servers failed: vb2: HTTP 403', 'child cache entry unchanged');
});

test('a child partial with no rows still fails the linked server', async () => {
    fanOut = ['gdmirror', 'vidrift'];
    childPlan['9603'] = () => Object.assign([], { upstreamError: 'Some VidBolt servers failed: vb1: HTTP 502' });
    const body = await get('9603', true);
    assert.equal(parentRows(body).length, 0);
    assert.ok((body.providerErrors || []).includes('gdmirror'));
});
