'use strict';
// Compat 2026-12-19 item 4b: old APKs and the web post reports through Vercel,
// so at the VM many viewers share a few Vercel egress IPs (VM nginx log
// 2026-12-18..19: every POST /api/playback-report came from AWS ap-south-1
// addresses). The key stays req.ip (no forwarded header is trusted for the
// key); a Vercel-relayed request gets a larger bucket.
const { test } = require('node:test');
const assert = require('node:assert');

const { createRateLimit } = require('../lib/runtime/rateLimit');

function hit(limiter, req) {
    let status = 200;
    const res = { set() {}, status(s) { status = s; return { json() {} }; } };
    limiter(req, res, () => {});
    return status;
}

test('a relay hop gets its own larger bucket; the key is still req.ip', () => {
    const limiter = createRateLimit({ max: 2, maxFor: (req) => (req.headers['x-vercel-id'] ? 5 : null) });
    const direct = { ip: '1.1.1.1', headers: {} };
    assert.deepStrictEqual([1, 2, 3].map(() => hit(limiter, direct)), [200, 200, 429]);
    const relayed = { ip: '3.109.143.118', headers: { 'x-vercel-id': 'bom1::abc' } };
    assert.deepStrictEqual([1, 2, 3, 4, 5, 6].map(() => hit(limiter, relayed)), [200, 200, 200, 200, 200, 429]);
    // A spoofed forwarded-for never makes a new bucket.
    const spoof = { ip: '1.1.1.1', headers: { 'x-forwarded-for': '9.9.9.9' } };
    assert.strictEqual(hit(limiter, spoof), 429);
});
