'use strict';
// A json-source "not listed" from a page with no start key, or from a not-listed
// HTTP status, used to say only "not in its answer". The web test copy (US data
// centre, 2026-12-30) gave 0 rows for titles our server found, with that one
// line. The answer seen must be named: the status, the size and the missing key.
const test = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');
const jsonSource = require('../providers/types/json-source');

// Any shipped record whose request step reads a next-rsc page (found by its shape, not its name).
const rec = records.all().find((r) => r.type === 'json-source' && r.source && !r.source.requests
    && r.source.extract && r.source.extract.from === 'next-rsc');

function run(answer) {
    const p = jsonSource.create(rec, { deps: { read: async () => answer, runtimeMinutes: async () => null, imdbOf: async () => null } });
    return p.resolveTitle('579974', 'movie', null, null);
}
const page = (props) => `<html><body><script>self.__next_f.push([1,${JSON.stringify(`5:["$","$Ld",null,${JSON.stringify(props)}]\n`)}])</script></body></html>`;

test('a next-rsc record exists to test with', () => assert.ok(rec));

test('a 200 page without the start key names the status, the size and the key', async () => {
    const text = page({ type: 'movie', tmdbId: '579974', embed: '', meta: null });
    const rows = await run({ status: 200, text });
    assert.equal(rows.length, 0);
    assert.equal(rows.notListed, true);
    const key = rec.source.extract.startKey.movie || rec.source.extract.startKey;
    assert.equal(rows.seen, `request HTTP 200, ${text.length} bytes, no "${key}"`);
});

test('a not-listed status names the status', async () => {
    const code = rec.source.statuses.notListed[0];
    const rows = await run({ status: code, text: 'nope' });
    assert.equal(rows.notListed, true);
    assert.equal(rows.seen, `request HTTP ${code}`);
});
