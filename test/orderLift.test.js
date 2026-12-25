'use strict';
const test = require('node:test');
const assert = require('node:assert');
const lift = require('../lib/ordering/lift');
const { cases } = require('./fixtures/order-cases.json');

for (const c of cases) test(`order: ${c.name}`, () => assert.deepEqual(lift.order(c.rows).map((i) => c.rows[i].id), c.want));

test('all lifts together stay under one fresh known-bad mark', () => {
    const w = lift.DEFAULTS;
    assert.ok(w.favourite + w.direct + w.admin < lift.BAD_FULL * w.bad);
});
test('a failure halves every 24 h; a wrong file never fades', () => {
    const now = Date.parse('2026-12-25T00:00:00Z');
    const at = (h) => lift.badPoints({ failing: true, failedAt: now - h * 3600e3, now });
    assert.deepEqual([at(0), at(24), at(48)], [5, 2.5, 1.25]);
    assert.equal(lift.badPoints({ permanent: true, failedAt: 1, now }), 5);
    assert.equal(lift.badPoints({}), 0);
});
test('weights are held to 0..10 and a bad value is the default', () => {
    const w = lift.weightsOf({ favourite: 99, direct: -1, admin: 'x', quality: NaN });
    assert.deepEqual([w.favourite, w.direct, w.admin, w.quality], [10, 0, 1, 1]);
});
test('admin lift falls from first to last; no order gets none', () => {
    const m = lift.adminLifts([{ id: 'b', order: 2 }, { id: 'a', order: 1 }, { id: 'c', order: null }]);
    assert.deepEqual([...m], [['a', 1], ['b', 0.5]]);
});
test('quality steps', () => assert.deepEqual([0, 360, 480, 720, 1080, 1440, 2160].map(lift.qualityStep), [0, 0, 1, 2, 3, 4, 5]));
