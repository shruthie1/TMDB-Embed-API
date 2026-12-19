'use strict';
// Review 2026-12-19 finding 7: a provider whose config changed mid-request
// loses only its own rows, matched by exact id (provider, providerGroup, or a
// hybrid's parts). Hybrid on never blanks the answer.
const { test } = require('node:test');
const assert = require('node:assert');

const { dropChangedProviderRows } = require('../lib/runtime/changedProviderRows');

const rows = [
    { provider: 'castletv', url: 'a' },
    { provider: 'CastleTV', url: 'a2' },
    { provider: 'castletvx', url: 'b' },
    { provider: 'hubcloud', providerGroup: 'MultiMovies', url: 'c' },
    { provider: 'multimovies', url: 'd' },
    { provider: 'showsst+CastleTV', url: 'e' },
    { provider: 'showsst', url: 'f' },
];

test('finding 7: exact provider ids only; group children and hybrids that use it are dropped', () => {
    assert.deepStrictEqual(dropChangedProviderRows(rows, ['castletv']).map((r) => r.url), ['b', 'c', 'd', 'f']);
    assert.deepStrictEqual(dropChangedProviderRows(rows, ['multimovies']).map((r) => r.url), ['a', 'a2', 'b', 'e', 'f']);
});

test('finding 7: hybrid on never blanks rows of providers that did not change', () => {
    const out = dropChangedProviderRows(rows, ['multimovies'], { hybrid: true });
    assert.ok(out.length > 0);
    assert.ok(out.some((r) => r.provider === 'showsst'));
});
