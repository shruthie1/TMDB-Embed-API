'use strict';
// Wave 0 review fix 1: the one-side rule must name the same block whatever the record's key order
// (Kotlin Capabilities.check walks BUILT order: gate, ids, hosts, find, decode, pageProof, sources, lengthProof, heal, media).
const test = require('node:test');
const assert = require('node:assert/strict');
const J = require('../providers/types/json-source');
const f = require('../test/fixtures/engine-shared/records3.json');
const list = Array.isArray(f) ? f : (f.cases || Object.values(f));
const base = list.find((x) => x.name === 'on-blocks-differ-invalid').record.source;
function errors(source) { const errs = []; J.checkSource({ err: (p, m) => errs.push(`${p}: ${m}`) }, source); return errs.filter((e) => /one side per record/.test(e)); }
test('fault 12 error does not depend on record key order (Kotlin walks BUILT order)', () => {
    const inOrder = errors(base);
    const rev = {}; for (const k of Object.keys(base).filter((k) => k !== 'gate')) rev[k] = base[k]; rev.gate = base.gate;
    const reversed = errors(rev);
    assert.deepEqual(reversed, inOrder);
});
