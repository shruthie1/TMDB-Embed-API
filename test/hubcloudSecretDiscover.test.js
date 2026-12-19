'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const d = require('../scripts/hubcloud-secret-discover');

const X = 'f7329be5140bfa12d1865b74cb5b39a310bf83344e86a977dce89065d549f926';
const OLD = 'a'.repeat(64);
const sha = (b) => crypto.createHash('sha256').update(b).digest();

// Build a k blob the way the page does: PoW target, then keystream XOR.
function makeK(plaintext, secret, n = 1234, s = 'ef5dbd6ce73118a7') {
    const pt = Buffer.from(plaintext, 'utf8');
    const key = sha(`${s}:${n}:${secret}`);
    const ct = Buffer.alloc(pt.length);
    for (let blk = 0; blk * 32 < pt.length; blk++) {
        const ctr = Buffer.alloc(4); ctr.writeUInt32BE(blk);
        const ks = sha(Buffer.concat([key, ctr]));
        for (let j = 0; j < 32 && blk * 32 + j < pt.length; j++) ct[blk * 32 + j] = pt[blk * 32 + j] ^ ks[j];
    }
    return { v: 2, s, c: sha(s + n).toString('hex'), m: 5000, b: ct.toString('base64') };
}

const PLAIN = '[[["p","streams",0,"m3u8_url"],"https://example.test/range/abc.js"]]';

test('parseK and parseTitle read the page HTML', () => {
    const k = makeK(PLAIN, X);
    const html = `<script>window.__PA_PLAY__ = {"item":{"title":"Hanuman Ansh"},"k":${JSON.stringify(k)}};</script>`;
    assert.deepStrictEqual(d.parseK(html), k);
    assert.strictEqual(d.parseTitle(html), 'Hanuman Ansh');
    assert.strictEqual(d.parseK('<html></html>'), null);
});

test('verifyCandidate accepts only the secret that reproduces the plaintext', () => {
    const k = makeK(PLAIN, X);
    const n = d.solvePow(k);
    assert.strictEqual(n, 1234);
    assert.strictEqual(d.verifyCandidate(k, n, X, PLAIN), true);
    assert.strictEqual(d.verifyCandidate(k, n, OLD, PLAIN), false);
    assert.strictEqual(d.verifyCandidate(k, n, X, PLAIN + ' '), false);
    assert.strictEqual(d.verifyCandidate(k, -1, X, PLAIN), false);
});

function stubs(current) {
    const calls = [];
    return {
        calls,
        deps: {
            config: { cfg: (p, f, fb) => (p === 'hubcloud' && f === 'sealSecrets' ? current : fb) },
            upstream: { setField: (...a) => { calls.push(a); return true; } },
            cloud: null,
        },
    };
}

test('writeSecret puts a new secret first through upstreamBase.setField', async () => {
    const { calls, deps } = stubs([OLD]);
    const r = await d.writeSecret(X.toUpperCase(), deps, { title: 'Hanuman Ansh' });
    assert.strictEqual(r.changed, true);
    assert.deepStrictEqual(r.list, [X, OLD]);
    assert.strictEqual(calls.length, 1);
    const [name, field, value, how, over, options] = calls[0];
    assert.deepStrictEqual([name, field, value, how, over], ['hubcloud', 'sealSecrets', [X, OLD], 'discover', undefined]);
    assert.deepStrictEqual(options, { evidence: { title: 'Hanuman Ansh' } });
});

test('writeSecret is a no-op when the secret is already current', async () => {
    const { calls, deps } = stubs([X, OLD]);
    const r = await d.writeSecret(X, deps);
    assert.strictEqual(r.changed, false);
    assert.strictEqual(calls.length, 0);
});

test('writeSecret moves a known older secret to the front, drops junk, caps at 8', async () => {
    const many = Array.from({ length: 12 }, (_, i) => i.toString(16).repeat(64).slice(0, 64));
    const { calls, deps } = stubs([...many, 'not-hex', X]);
    const r = await d.writeSecret(X, deps);
    assert.strictEqual(r.list[0], X);
    assert.strictEqual(r.list.length, 8);
    assert.ok(!r.list.includes('not-hex'));
    assert.strictEqual(calls.length, 1);
});

test('writeSecret rejects a value that is not 64 hex', async () => {
    const { calls, deps } = stubs([]);
    await assert.rejects(d.writeSecret('xyz', deps), /64 hex/);
    assert.strictEqual(calls.length, 0);
});

test('writeSecret flushes the cloud outbox only when it is enabled', async () => {
    const { deps } = stubs([]);
    let synced = 0;
    deps.cloud = { status: () => ({ enabled: false }), sync: async () => { synced++; return { ok: true }; } };
    await d.writeSecret(X, deps);
    assert.strictEqual(synced, 0);
    deps.cloud = { status: () => ({ enabled: true }), sync: async () => { synced++; return { ok: true }; } };
    const r = await d.writeSecret(X, deps);
    assert.strictEqual(synced, 1);
    assert.deepStrictEqual(r.cloud, { ok: true });
});
