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

// Recheck R1 (2026-12-29): with the paths out of the admin fields, a record edit is how a moved path is fixed.
// An edit that changes what the requests read clears the books, as a path heal did before.
test('configCheck: a record edit that changes the requests clears the books', () => {
    const rec = records.get('multimovies');
    const edited = JSON.parse(JSON.stringify(rec).split('/api/resolve').join('/api/v2/resolve'));
    assert.notDeepEqual(edited.source, rec.source);
    const d = { healValue: (rid, k, own) => own };
    STEPS.configCheck({ rec, d });
    const g0 = Books.generation('multimovies');
    STEPS.configCheck({ rec: JSON.parse(JSON.stringify(rec)), d }); // a fresh copy, same content: keeps
    assert.equal(Books.generation('multimovies') - g0, 0);
    STEPS.configCheck({ rec: edited, d });
    assert.equal(Books.generation('multimovies') - g0, 1);
});

// Recheck R2: a host heal that expires sends titles back to the listed address without onHostApplied.
// The start host is part of the identity, so that return clears the books.
test('configCheck: an expired host heal (back to the listed address) clears the books', (t) => {
    const os = require('os'); const fs = require('fs'); const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfgbooks-'));
    const was = process.env.UPSTREAM_BASES_FILE;
    process.env.UPSTREAM_BASES_FILE = path.join(dir, 'heals.json');
    const up = require('../utils/upstreamBase');
    const B = require('../providers/types/jsonSourceBlocks');
    const rec = records.get('multimovies');
    const d = { healValue: (rid, k, own) => own };
    const run = () => ({ rec, d, run: B.runState(rec, B.blocksOf(rec.source), d) });
    const seed = rec.config.bases[0];
    const before = up.document();
    up.replaceFromCloud({ multimovies: { base: { base: 'https://healed.example', seed, how: 'test', updatedAt: Date.now(), checkedAt: Date.now() } } });
    const realNow = Date.now;
    t.after(() => {
        Date.now = realNow;
        up.replaceFromCloud(before);
        if (was === undefined) delete process.env.UPSTREAM_BASES_FILE; else process.env.UPSTREAM_BASES_FILE = was;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const healed = run();
    assert.equal(healed.run.startBase, 'https://healed.example');
    STEPS.configCheck(healed);
    const g0 = Books.generation('multimovies');
    STEPS.configCheck(run());
    assert.equal(Books.generation('multimovies') - g0, 0);
    Date.now = () => realNow() + 8 * 24 * 60 * 60 * 1000; // past the 7-day heal life
    const back = run();
    assert.equal(back.run.startBase, seed);
    STEPS.configCheck(back);
    assert.equal(Books.generation('multimovies') - g0, 1);
});
