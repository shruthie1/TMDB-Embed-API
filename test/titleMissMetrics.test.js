'use strict';
// A 404 for one title is a miss, not a provider error (prod VM1 2026-12-22:
// all OneTouchTV errors and all HubCloud errors were title 404s).
const test = require('node:test');
const assert = require('node:assert');
const { isTitleMiss } = require('../lib/mmhub/upstreamFailure');
const { wrapProviderFetch, history } = require('../lib/metrics/history');

const err = (over) => Object.assign(new Error('HTTP 404'), over);

test('isTitleMiss: only a 404 the provider marked titleEmpty', () => {
    assert.strictEqual(isTitleMiss(err({ status: 404, titleEmpty: true })), true);
    assert.strictEqual(isTitleMiss(err({ status: 404 })), false, 'a host or master 404');
    assert.strictEqual(isTitleMiss(err({ status: 429, titleEmpty: true })), false, 'a rate limit');
    assert.strictEqual(isTitleMiss(err({ titleEmpty: true })), false, 'an incomplete answer');
    assert.strictEqual(isTitleMiss(null), false);
});

test('wrapProviderFetch: a title miss counts as empty and still throws the same error', async () => {
    const seen = [];
    const off = history().onCall((c) => seen.push([c.provider, c.outcome]));
    try {
        const miss = err({ status: 404, titleEmpty: true });
        const down = err({ status: 404 });
        await assert.rejects(wrapProviderFetch('hubcloud', async () => { throw miss; })({ filters: {} }), (e) => e === miss);
        await assert.rejects(wrapProviderFetch('hubcloud', async () => { throw down; })({ filters: {} }), (e) => e === down);
    } finally { off(); }
    assert.deepStrictEqual(seen, [['hubcloud', 'empty'], ['hubcloud', 'error']]);
});
