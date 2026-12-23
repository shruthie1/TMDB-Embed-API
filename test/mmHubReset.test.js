'use strict';
// m1.multimovies.bar resets some connections before it answers (9 of 24 from
// the VM, 2026-12-23, each in ~180 ms). One reset must not fail the title.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const page = require('../lib/mmhub/page');
const state = require('../lib/mmhub/state');

const FX = path.join(__dirname, 'fixtures', 'mmhub');
const TITLE = fs.readFileSync(path.join(FX, 'rrr-title.html'), 'utf8');
const SEARCH = fs.readFileSync(path.join(FX, 'search-rrr.html'), 'utf8');
const RRR = { tmdbId: '579974', type: 'movie' };
const fail = (code) => Object.assign(new Error(`read ${code}`), { code });

// plan: one entry per call; an Error is thrown, anything else is answered.
function run(plan, extra = {}) {
    const calls = [];
    const fetch = async (url) => {
        calls.push(url);
        const step = plan[Math.min(calls.length, plan.length) - 1];
        if (step instanceof Error) throw step;
        const body = /\/movie\//.test(url) ? TITLE : SEARCH;
        return { status: step, ok: step === 200, headers: new Map(), text: async () => body };
    };
    const logs = [];
    return page.read(RRR, { fetch, site: 'https://m1.multimovies.bar', cfg: { ...page.DEFAULTS, jsonSearchPath: '' },
        details: async () => ({ title: 'RRR', year: '2022' }), log: (l) => logs.push(l), observe: false,
        sampleDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mm-reset-')), ...extra }).then((result) => ({ result, calls, logs }));
}

beforeEach(() => { page._reset(); state._reset(); });

test('a reset connection is tried again and the title is found', async () => {
    const { result, calls, logs } = await run([fail('ECONNRESET'), fail('ECONNRESET'), 200, fail('ECONNRESET'), 200]);
    assert.strictEqual(result.servers.length, 6);
    assert.strictEqual(calls.length, 5);
    assert.deepStrictEqual(logs.filter((l) => /site down/.test(l)), []);
});

test('a site that resets every time stops after 4 tries and is reported down', async () => {
    const { result, calls, logs } = await run([fail('ECONNRESET')]);
    assert.strictEqual(result, null);
    assert.strictEqual(calls.filter((u) => u === calls[0]).length, 4);
    assert.ok(logs.some((l) => /site down/.test(l)));
});

test('other failures are not tried again', async () => {
    for (const step of [fail('ENOTFOUND'), 503, 429]) {
        page._reset();
        const { result, calls } = await run([step]);
        assert.strictEqual(result, null);
        assert.strictEqual(calls.filter((u) => u === calls[0]).length, 1);
    }
});

test('a cancelled request is not tried again', async () => {
    const ac = new AbortController();
    let calls = 0;
    const fetch = async () => { calls += 1; ac.abort(); throw fail('ECONNRESET'); };
    await assert.rejects(run([200], { fetch, signal: ac.signal }));
    assert.strictEqual(calls, 1);
});
