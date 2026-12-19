'use strict';
// Review 2026-12-19 finding 6: MultiMovies lateRows is pruned by TTL and
// capped on every write, not only when the same title is asked again.
const { test } = require('node:test');
const assert = require('node:assert');

const mm = require('../providers/multimovies');

test('finding 6: expired late rows of other titles are pruned on write; the map is capped', () => {
    mm._clearServerList();
    const ttl = mm._config.lateRowsTtlMs;
    const old = Date.now() - ttl - 1000;
    for (let i = 0; i < 20; i++) mm._rememberLate(`movie:${i}:0:0`, [{ k: `m${i}`, row: { url: `https://x/${i}` }, server: 'vega' }], old);
    mm._rememberLate('movie:999:0:0', [{ k: 'fresh', row: { url: 'https://x/fresh' }, server: 'vega' }]);
    assert.deepStrictEqual([...mm._lateRows.keys()], ['movie:999:0:0']);
    for (let i = 0; i < mm.LATE_TITLES_MAX + 10; i++) {
        mm._rememberLate(`tv:${i}:1:1`, [{ k: `t${i}`, row: { url: `https://y/${i}` }, server: 'vega' }]);
    }
    assert.strictEqual(mm._lateRows.size, mm.LATE_TITLES_MAX);
    assert.ok(mm._lateRows.has(`tv:${mm.LATE_TITLES_MAX + 9}:1:1`), 'the newest title is kept');
    mm._clearServerList();
});
