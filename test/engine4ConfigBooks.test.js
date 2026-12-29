'use strict';
// Review F4 (2026-12-29): a step-part record's books (learnt pauses, held lists, host order) clear only when a
// config field its requests read changes. An admin toggle no request reads (castletv prewarm) keeps them.
const test = require('node:test');
const assert = require('node:assert/strict');
const STEPS = require('../providers/types/jsonSourceSteps');
const Books = require('../providers/types/jsonSourceBooks');
const records = require('../lib/providers/records');

function probe(id, field, before, after) {
    let v = before;
    const s = { rec: records.get(id), d: { healValue: (rid, k, own) => (k === field ? v : own) } };
    STEPS.configCheck(s);
    const g0 = Books.generation(id);
    STEPS.configCheck(s);
    v = after;
    STEPS.configCheck(s);
    return Books.generation(id) - g0;
}

test('configCheck: a field no request reads keeps the books', () => {
    assert.equal(probe('castletv', 'prewarm', true, false), 0);
    assert.equal(probe('showsst', 'prewarm', true, false), 0);
    assert.equal(probe('multimovies', 'sites', ['https://a.example'], ['https://b.example']), 0);
});

test('configCheck: the address field the requests start from clears the books', () => {
    assert.equal(probe('castletv', 'bases', ['https://a.example'], ['https://b.example']), 1);
    assert.equal(probe('multimovies', 'bases', ['https://a.example'], ['https://b.example']), 1);
});
