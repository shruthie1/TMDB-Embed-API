'use strict';
const assert = require('node:assert');
const { test } = require('node:test');

const { candidateRun, MAX_CANDIDATES, BYTE_GETS } = require('../lib/selfheal/candidates');
const proof = require('../lib/selfheal/proof');

// Item 2: a short remote candidate list per provider. The registry offers the
// candidates only inside a rediscover (real failure evidence), and a candidate
// is adopted only when titleProven says true: title proof AND a media byte check.

const ROW = { url: 'https://cdn.example/master.m3u8', headers: { Referer: 'https://a.example/' } };
const quiet = () => { const o = console.warn; console.warn = () => {}; return () => { console.warn = o; }; };

function deps(over = {}) {
    const calls = { title: 0, bytes: 0 };
    return {
        calls,
        cfg: over.cfg || ((p, f, d) => d),
        titleProof: async () => { calls.title++; return over.title !== undefined ? over.title : true; },
        verifyOne: async (row, opts) => {
            calls.bytes++;
            if (over.spend) await opts.fetchImpl('https://cdn.example/seg.ts');
            return over.bytes || { ok: true };
        },
    };
}

test('extra: remote list, https only, seed and duplicates dropped, capped', () => {
    const list = ['https://a.example', 'http://plain.example', 'https://seed.example', 'https://a.example/',
        'https://b.example', 'https://c.example', 'https://d.example', 'https://e.example', 'https://f.example'];
    const d = deps({ cfg: (p, f) => (p === 'nexus' && f === 'candidates' ? list : []) });
    const run = candidateRun('nexus', { seed: 'https://seed.example' }, d)();
    assert.deepStrictEqual(run.extra, ['https://a.example', 'https://b.example', 'https://c.example',
        'https://d.example', 'https://e.example'].slice(0, MAX_CANDIDATES));
    assert.strictEqual(run.extra.length, MAX_CANDIDATES);
});

test('extra: empty or wrong-type config gives no candidates', () => {
    assert.deepStrictEqual(candidateRun('vidout', { seed: 'https://s.example' }, deps())().extra, []);
    const bad = deps({ cfg: () => 'https://x.example' });
    assert.deepStrictEqual(candidateRun('vidout', { seed: 'https://s.example' }, bad)().extra, []);
});

test('titleProven: true only when title proof and byte check both pass', async () => {
    const restore = quiet();
    try {
        const d = deps();
        const run = candidateRun('nexus', { seed: 'https://s.example', tmdbId: '579974' }, d)();
        assert.strictEqual(await run.titleProven('https://a.example', {}, [ROW]), true);
        assert.deepStrictEqual(d.calls, { title: 1, bytes: 1 });

        const noTitle = deps({ title: false });
        const r2 = candidateRun('nexus', { seed: 'https://s.example' }, noTitle)();
        assert.strictEqual(await r2.titleProven('https://a.example', {}, [ROW]), false);
        assert.strictEqual(noTitle.calls.bytes, 0, 'no byte check after a failed title proof');

        const noBytes = deps({ bytes: { ok: false, reason: 'http 403' } });
        const r3 = candidateRun('nexus', { seed: 'https://s.example' }, noBytes)();
        assert.strictEqual(await r3.titleProven('https://a.example', {}, [ROW]), false);
    } finally { restore(); }
});

test('titleProven: no playable row is a reject, never a pass', async () => {
    const restore = quiet();
    try {
        const run = candidateRun('nexus', { seed: 'https://s.example' }, deps())();
        assert.strictEqual(await run.titleProven('https://a.example', {}, [{ title: 'x' }]), false);
    } finally { restore(); }
});

test('byte check spends the run budget; an empty budget rejects', async () => {
    const restore = quiet();
    proof._setDeps({ fetch: async () => ({ ok: true, status: 200 }) });
    try {
        const d = deps({ spend: true });
        const run = candidateRun('nexus', { seed: 'https://s.example' }, d)();
        assert.ok(run.budget && typeof run.budget.charge === 'function');
        run.budget.gets = run.budget.max - BYTE_GETS + 1;
        assert.strictEqual(await run.titleProven('https://a.example', {}, [ROW]), false);
        assert.strictEqual(d.calls.bytes, 0, 'no byte GET without budget');
        const fresh = candidateRun('nexus', { seed: 'https://s.example' }, d)();
        const before = fresh.budget.gets;
        assert.strictEqual(await fresh.titleProven('https://a.example', {}, [ROW]), true);
        assert.ok(fresh.budget.gets > before, 'byte GET charged');
        assert.ok(fresh.budget.max === proof.MAX_GETS);
    } finally { proof._setDeps({}); restore(); }
});

test('built-in config: nexus lists its apex host; vidout and insertunit have none (default [])', () => {
    const cfg = require('../routes/resolve-config.json');
    assert.deepStrictEqual(cfg.nexus.candidates, ['https://moviesnexus.fun']);
    assert.strictEqual(cfg.vidout.candidates, undefined);
    assert.strictEqual(cfg.insertunit.candidates, undefined);
});
