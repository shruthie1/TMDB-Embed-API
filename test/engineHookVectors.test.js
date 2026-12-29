'use strict';
// Decode hook vectors (test/fixtures/engine-shared/hooks.json): each case's input and the Node
// hook's answer. The app runs the same cases on its own hooks (DecodeHookVectorsTest), so this
// test keeps the file equal to Node: a changed Node hook changes the expected answers here first.
const test = require('node:test');
const assert = require('node:assert/strict');
const hooks = require('../providers/types/jsonSourceHooks');
const cipher = require('../lib/media/sealCipher');
const doc = require('./fixtures/engine-shared/hooks.json');

for (const c of doc.cases) {
    test(`hook vector ${c.name}: Node ${c.hook} gives the saved answer`, async () => {
        cipher._resetMemo();
        const fn = hooks.getBlock('decode', c.hook);
        assert.equal(typeof fn, 'function');
        const ctx = { label: doc.label, secretNames: c.secretNames, maxIterations: c.maxIterations,
            secret: (n) => { if (!(n in c.secrets)) throw new Error('not set'); return c.secrets[n]; } };
        let got;
        try {
            const out = await fn(c.hook === 'sealedPage' ? c.root : c.body, ctx);
            got = c.hook === 'sealedPage' ? out : { value: out };
        } catch (e) { got = { error: e.message, ...(e.notCiphertext ? { notCiphertext: true } : {}), ...(e.keyError ? { keyError: true } : {}) }; }
        assert.deepEqual(JSON.parse(JSON.stringify(got)), c.expect);
    });
}

test('hook vectors cover every engine decode hook the app registers', () => {
    const covered = new Set(doc.cases.map((c) => c.hook));
    for (const name of ['sealedPage', 'decrypt.aesCbc']) assert.ok(covered.has(name), name);
});
