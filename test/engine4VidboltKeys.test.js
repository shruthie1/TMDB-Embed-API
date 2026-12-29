'use strict';
// Wave 4 VidBolt move: the engine keys it added (all opt-in). A record without them is checked and run as before.
const test = require('node:test');
const assert = require('node:assert/strict');

const js = require('../providers/types/json-source');
const records = require('../lib/providers/records');
const asksPlan = require('../providers/types/steps/asksPlan');

const base = () => JSON.parse(JSON.stringify(records.get('multimovies')));
const errorOf = (rec) => { try { js.assertRunnable(rec); return null; } catch (e) { return String(e.message); } };

test('vidbolt keys: the record as written is runnable', () => {
    assert.equal(errorOf(base()), null);
});

test('vidbolt keys: a header filled only from a value read in this call is no stored secret; a literal or unknown value is refused', () => {
    for (const [v, ok] of [['{v.token}', true], ['abc123literal', false], ['{v.nope}', false], ['{v.token}x', false]]) {
        const r = base(); r.source.requests[0].headers['X-VB-Token'] = v;
        const e = errorOf(r);
        if (ok) assert.equal(e, null, v); else assert.match(String(e), /X-VB-Token/, v);
    }
});

test('vidbolt keys: exactHeaders is true or absent, and only with GET requests', () => {
    const r = base(); r.source.exactHeaders = 1;
    assert.match(String(errorOf(r)), /exactHeaders: true or absent/);
    const p = base(); p.source.requests[0].method = 'POST';
    assert.match(String(errorOf(p)), /exactHeaders/);
    const off = base(); delete off.source.exactHeaders;
    assert.equal(errorOf(off), null);
});

test('vidbolt keys: plainNamed variant and withKept list are checked', () => {
    const v = base(); v.source.fields.variant = { plainNamed: 'bad path!' };
    assert.match(String(errorOf(v)), /fields\.variant/);
    const w = base(); w.source.sources.askEach.listPath.withKept = 'yes';
    assert.match(String(errorOf(w)), /withKept/);
});

test('vidbolt keys: withKept asks the kept list (else the fallback) first, then the read ids it does not hold', () => {
    const store = new Map();
    const ctx = { trial: false, books: { book: () => ({ get: (k) => store.get(k) || null, set: (k, x) => store.set(k, x) }) } };
    const l = { from: 'session', pattern: '"servers"\\s*:\\s*(\\[[^\\]]*\\])', idPattern: '^[a-z]{1,8}$', fallback: ['aa', 'bb'], cacheMs: 60000, withKept: true };
    const page = '"servers":[{"id":"bb"},{"id":"cc"}]';
    assert.deepEqual(asksPlan.listOf(ctx, l, page, null).ids, ['aa', 'bb', 'cc']);
    assert.deepEqual(asksPlan.listOf(ctx, l, '"servers":[{"id":"dd"}]', null).ids, ['bb', 'cc', 'dd']);
    const plain = { ...l }; delete plain.withKept; store.clear();
    assert.deepEqual(asksPlan.listOf(ctx, plain, page, null).ids, ['bb', 'cc']);
});

test('vidbolt keys: mastersMax runs 1 to 32, so an answer of 18 masters keeps every one', () => {
    assert.equal(base().source.fields.mastersMax, 32);
    for (const [n, ok] of [[1, true], [32, true], [33, false], [0, false]]) {
        const r = base(); r.source.fields.mastersMax = n;
        const e = errorOf(r);
        if (ok) assert.equal(e, null, String(n)); else assert.match(String(e), /mastersMax: 1 to 32/, String(n));
    }
});
