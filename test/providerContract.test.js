'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../lib/providers/contract');

const title = { type: 'movie', tmdbId: '579974', season: null, episode: null };
const run = (fn) => c.fromLegacy(fn)({ title });

test('an older function gives back the very same array and marks', async () => {
    const cases = [
        [Object.assign([{ url: 'https://a.example/1' }], {}), 'ok'],
        [Object.assign([{ url: 'https://a.example/1' }], { upstreamError: 'one track failed' }), 'partial'],
        [Object.assign([], { notListed: true }), 'not_listed'],
        [Object.assign([], { drops: { state: 'dropped-all', found: 4 } }), 'not_listed'],
        [Object.assign([], { obsolete: true }), 'not_listed'],
        [Object.assign([], { upstreamError: 'Nexus upstream quota reached' }), 'throttled'],
        [[], 'not_listed'],
    ];
    for (const [arr, status] of cases) {
        const r = await run(async () => arr);
        assert.equal(r.status, status, JSON.stringify([arr, r]));
        assert.equal(c.toLegacy(r), arr);
    }
    assert.equal((await run(async () => [])).reason, 'empty, cause unknown');
});

test('an older function that throws throws the very same error', async () => {
    const cases = [
        [Object.assign(new Error('HTTP 403 from x'), { status: 403 }), 'blocked'],
        [Object.assign(new Error('limited'), { status: 429, retryAfter: 60, throttleScope: 'provider' }), 'throttled'],
        [Object.assign(new Error('gone'), { status: 404, titleEmpty: true }), 'not_listed'],
        [Object.assign(new Error('orionStreams null'), { titleEmpty: true }), 'broken'],
        [new Error('getaddrinfo ENOTFOUND x'), 'broken'],
    ];
    for (const [err, status] of cases) {
        const r = await run(async () => { throw err; });
        assert.equal(r.status, status, err.message);
        assert.throws(() => c.toLegacy(r), (e) => e === err);
    }
    assert.equal((await run(async () => { throw cases[1][0]; })).retryAfterSec, 60);
});

test('a new resolver reads the same downstream', () => {
    const row = { url: 'https://a.example/1' };
    assert.deepEqual([...c.toLegacy(c.ok([row]))], [row]);
    assert.equal(c.toLegacy(c.notListed()).notListed, true);
    assert.equal(c.toLegacy(c.ok([])).notListed, undefined, 'a plain empty stays "cause unknown"');
    const p = c.toLegacy(c.partial([row], 'vidrift: HTTP 500', { failedProvider: 'vidrift' }));
    assert.equal(p.upstreamError, 'vidrift: HTTP 500');
    assert.equal(p.failedProvider, 'vidrift');
    const e = Object.assign(new Error('slow'), { status: 503 });
    assert.throws(() => c.toLegacy(c.failure(e)), (x) => x === e);
    assert.throws(() => c.toLegacy({ status: 'fine' }), /no valid result/);
});

test('imdbId and about are asked once, and only when used', async () => {
    let n = 0;
    const ctx = c.createContext({ title, record: {}, lookups: { imdbId: async () => { n++; return 'tt1'; }, about: async () => { throw new Error('not asked'); } } });
    assert.equal(n, 0);
    assert.deepEqual([await ctx.imdbId(), await ctx.imdbId()], ['tt1', 'tt1']);
    assert.equal(n, 1);
});
