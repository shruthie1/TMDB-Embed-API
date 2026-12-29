'use strict';
// A new stamp format (a deploy) keeps saved rows; an off or on still moves the change time.
const test = require('node:test');
const assert = require('node:assert/strict');

const seen = new Map();
const store = {
    providerSeenGet: (id) => seen.get(id) || null,
    providerSeenPut: (id, stamp, on, at) => { seen.set(id, { stamp, on, at }); },
};
require.cache[require.resolve('../utils/store')] = {
    id: 'store', filename: 'store', loaded: true, exports: { getStore: () => store },
};
const records = require('../lib/providers/records');
const listeners = [];
const onChange = records.onChange;
records.onChange = (fn) => { listeners.push(fn); return onChange(fn); };
const cv = require('../lib/providers/contentVersion');
const fire = () => listeners.forEach((fn) => fn());

test('a stamp of an older format is not a content change', () => {
    const [a, b, c] = records.all().filter((r) => r.state === 'on').map((r) => r.id);
    seen.set(a, { stamp: 'v2:from-the-last-release', on: true, at: 5 });
    seen.set(b, { stamp: 'v2:from-the-last-release', on: false, at: 5 });
    seen.set(c, { stamp: cv.stampOf(c).slice(0, 3) + 'other-content', on: true, at: 5 });
    fire();
    assert.equal(cv.changedAt(a), 5, 'only the format moved: rows stay');
    assert.equal(seen.get(a).stamp, cv.stampOf(a), 'the new stamp is kept');
    assert.ok(cv.changedAt(b) > 5, 'turned on again: older rows are refused');
    assert.ok(cv.changedAt(c) > 5, 'content moved in the same format: older rows are refused');
    assert.equal(cv.isCurrentStamp('v2:from-the-last-release'), false, 'a saved row of the last release is never dropped for its stamp');
});
