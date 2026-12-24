'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// Prod VM1 2026-12-24 03:17:57 [80ec579d] 1417487: Nexus (171 attempts, 0
// successes, so on 8 s probation) was cut at 8000 ms, counted a timeout and
// tripped its breaker; it finished at 10331 ms with 7 usable rows, 1 Telugu,
// and they were thrown away. The late end is the real outcome: it is counted
// once, and its rows are cached for the next open.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plan = {};
const calls = {};
const stream = (provider, lang) => ({ provider, name: provider, title: `${provider} ${lang}`, quality: '1080p',
    url: `https://cdn.example/${provider}/${lang}.mp4`, container: 'mp4', languages: [lang] });
const NAMES = ['castletv', 'nexus', 'vidrift'];
const fake = Object.fromEntries(NAMES.map((name) => [name, {
    name, enabled: true,
    fetch: async (ctx) => {
        const k = `${name}:${ctx.tmdbId}`;
        calls[k] = (calls[k] || 0) + 1;
        const f = plan[ctx.tmdbId] && plan[ctx.tmdbId][name];
        return f ? f() : [];
    },
}]));
stub('providers/registry.js', {
    listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
process.env.PRIMARY_PROVIDERS = 'castletv';
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
process.env.REQUEST_BUDGET_MS = '6000';
process.env.PROVIDER_PROBATION_MS = '100';
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
    return Promise.reject(new Error(`outbound fetch blocked in test: ${u}`));
};
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
stub('utils/tmdb.js', { ...require('../utils/tmdb'), resolveImdbId: async () => 'tt0000001' });

const { getStore } = require('../utils/store');
const { metrics, budgetFor } = require('../lib/runtime/metrics');
const app = require('../apiServer');
const onProbation = () => {
    getStore().saveProviderHealth('nexus', { attempts: 171, successes: 0, consecutive_misses: 0, tripped_until: null });
    delete metrics.providerHealth.nexus;
    assert.equal(budgetFor('nexus', 20000), 100, 'precondition: nexus on probation');
};

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
const get = async (id, qs = '') => (await fetch(`${base}/api/streams/movie/${id}${qs}`)).json();

test('rows that land after the probation cut count as one success and serve the next open', async () => {
    onProbation();
    plan[7001] = {
        castletv: async () => [stream('CastleTV', 'Hindi')],
        nexus: async () => { await sleep(250); return [stream('Nexus', 'Telugu'), stream('Nexus', 'Hindi')]; },
    };
    const first = await get(7001, '?full=1');
    assert.deepEqual(first.providerErrors, ['nexus'], 'cut: unknown in the first answer');
    await sleep(300);
    const row = getStore().providerHealth('nexus');
    assert.equal(row.successes, 1, 'the late rows are a success');
    assert.equal(row.attempts, 172, 'one attempt, not a timeout plus a hit');
    assert.equal(budgetFor('nexus', 20000), 20000, 'off probation');
    const second = await get(7001, '?full=1');
    assert.equal(calls['nexus:7001'], 1, 'the next open is served from the provider cache');
    assert.ok(second.streams.some((s) => s.provider === 'Nexus' && s.languages.includes('Telugu')), 'with the Telugu row');
    assert.equal(second.providerErrors, undefined);
});

test('a late failure after the cut is still one counted miss', async () => {
    onProbation();
    plan[7002] = {
        castletv: async () => [stream('CastleTV', 'Hindi')],
        nexus: async () => { await sleep(250); throw new Error('Nexus returned no supported media manifests'); },
    };
    await get(7002, '?full=1');
    await sleep(300);
    const row = getStore().providerHealth('nexus');
    assert.equal(row.successes, 0);
    assert.equal(row.attempts, 172);
    await get(7002, '?full=1');
    assert.equal(calls['nexus:7002'], 2, 'not cached: asked again');
});

// VM copy 2026-12-24 05:26 UTC: Nexus cut at 2000 ms, its 7 rows (1 Telugu)
// landed at 4499 ms, the answer went out at 9289 ms without them, and that
// answer was memoised because the provider cache now held Nexus rows marked
// partial. The next open got the memo: no Nexus rows. A provider whose rows
// are not in the answer never makes it a short memo.
test('rows that land after the cut but before the answer: the answer is not memoised without them', async () => {
    onProbation();
    plan[7003] = {
        castletv: async () => [stream('CastleTV', 'Hindi')],
        nexus: async () => { await sleep(150); return Object.assign([stream('Nexus', 'Telugu')], { upstreamError: 'Nexus manifest format unavailable' }); },
        vidrift: async () => { await sleep(400); return [stream('vidrift', 'Hindi')]; },
    };
    const first = await get(7003, '?full=1');
    assert.ok(!first.streams.some((s) => s.provider === 'Nexus'), 'precondition: cut, its rows not in the first answer');
    const second = await get(7003, '?full=1');
    assert.notEqual(second.cached, true, 'not the memo of an answer without Nexus');
    assert.ok(second.streams.some((s) => s.provider === 'Nexus' && s.languages.includes('Telugu')), 'the Telugu row is served');
    assert.equal(calls['nexus:7003'], 1, 'from the provider cache, not a second resolve');
});

// Review 2026-12-24: the cut frees the in-flight slot, so a second run can
// cache a full answer before the first one's late end lands.
test('a late partial or empty end does not replace a newer full cache entry', async () => {
    for (const [id, lateEnd] of [[7004, () => Object.assign([stream('Nexus', 'Hindi')], { upstreamError: 'one server not heard' })], [7005, () => []]]) {
        onProbation();
        let run = 0;
        plan[id] = {
            castletv: async () => [stream('CastleTV', 'Hindi')],
            nexus: async () => {
                run += 1;
                if (run === 1) { await sleep(500); return lateEnd(); }
                return [stream('Nexus', 'Telugu')];
            },
        };
        await get(id, '?full=1');
        await get(id, '?full=1');
        assert.equal(run, 2, 'precondition: a second run after the cut');
        await sleep(500);
        const c = await get(id, '?full=1&refresh=0');
        assert.ok(c.streams.some((s) => s.provider === 'Nexus' && s.languages.includes('Telugu')), `${id}: the full Telugu entry stays`);
        const one = await (await fetch(`${base}/api/streams/nexus/movie/${id}`)).json();
        assert.ok((one.streams || []).some((s) => (s.languages || []).includes('Telugu')), `${id}: the provider cache still holds it`);
        assert.equal(run, 2, 'no third resolve');
    }
});
