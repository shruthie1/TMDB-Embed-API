'use strict';
// Parity: the json-source records for Atlantic and Silverline give what the
// deleted providers/atlantic.js and providers/silverline.js gave, field for
// field, on recorded and built answers (test/fixtures/json-source/expected.json:
// rows, languages, audio, subtitles, qualities, headers, marks, errors, and
// every request with its headers).
//
// Only error words changed, on purpose: "API" and "page" are now "request",
// "schema changed" and "page shape changed" are now "answer shape changed".
// Status, throttle scope and Retry-After are compared as they were.
const test = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');
const jsonSource = require('../providers/types/json-source');
const { SCENARIOS, mockDeps, outcome } = require('./fixtures/json-source/scenarios');
const expected = require('./fixtures/json-source/expected.json');

const words = (m) => String(m)
    .replace(/ API schema changed$| page shape changed$/, ' answer shape changed')
    .replace(/^(Atlantic|Silverline) (API|page) /, '$1 request ');

for (const sc of SCENARIOS) {
    test(`parity: ${sc.name}`, async () => {
        const deps = mockDeps(sc);
        const engine = jsonSource.create(records.get(sc.provider), { deps });
        const log = console.log; console.log = () => {};
        let got;
        try { got = await outcome(() => engine.resolveTitle(...sc.args), deps); } finally { console.log = log; }
        const want = JSON.parse(JSON.stringify(expected[sc.name]));
        if (want.error) want.error.message = words(want.error.message);
        // Wave 1: the live record runs engine 3 with blocks on, so rows gain serverLabel and
        // providerGroup (spec 2.14, additive). Everything else must equal the old answer.
        const added = (k, v) => (k === 'serverLabel' || k === 'providerGroup' ? undefined : v);
        assert.deepEqual(JSON.parse(JSON.stringify(got, added)), want);
    });
}

test('every scenario has a recorded old answer', () => {
    assert.deepEqual(SCENARIOS.map((s) => s.name).sort(), Object.keys(expected).sort());
});
