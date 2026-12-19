'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// Prod VM1 2026-12-12..19: Nexus answered "upstream rate limited" 115 times.
// The fan-out counted each 429 as a breaker miss and tripped for the fixed
// 10 min, while Nexus itself backs off for Retry-After (default 900s throttle,
// 3600s quota). The breaker reopened first, its probe hit Nexus's own cooldown
// ("Nexus quota cooldown active"), and that counted as a miss and re-tripped:
// 32 trips in 7 days, trips=114 in total. A rate limit is not a health
// failure: it wants back-off for the time the upstream asked for, no more.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const calls = { nexus: 0 };
const plan = {};
const fake = {
    nexus: { name: 'nexus', enabled: true, fetch: async (ctx) => { calls.nexus++; return plan[ctx.tmdbId](); } },
};
stub('providers/registry.js', {
    listProviders: () => [{ name: 'nexus', enabled: true }],
    getProvider: (n) => fake[String(n).toLowerCase()] || null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

const m = require('../lib/runtime/metrics');
const { quotaError, throttleSeconds } = require('../lib/mmhub/upstreamFailure');
// Operator detail lives behind admin auth (routes/admin.js).
const adminAuth = require('./_adminAuth').setupAdminAuth();
const app = require('../apiServer');

let base, server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
const get = async (id) => (await fetch(`${base}/api/streams/movie/${id}?refresh=1`)).json();

function withClock(start, fn) {
    const real = Date.now;
    let now = start;
    Date.now = () => now;
    try { return fn((ms) => { now += ms; }); } finally { Date.now = real; }
}

const providerWide = (e) => Object.assign(e, { throttleScope: 'provider' });

test('throttleSeconds reads a provider-wide 429 and ignores other errors', () => {
    const e = providerWide(quotaError({ status: 429, text: 'Too Many Requests', retryAfter: '120' }, 'Nexus'));
    assert.equal(throttleSeconds(e), 120);
    assert.equal(throttleSeconds(providerWide(Object.assign(new Error('Nexus quota cooldown active'), { status: 429, retryAfter: 42 }))), 42);
    // A linked page's 429 (gdmirror/cineverse via linkedResolver) may be one
    // third-party host for one title: it must not park the whole provider.
    assert.equal(throttleSeconds(quotaError({ status: 429, text: 'Too Many Requests', retryAfter: '120' })), null);
    assert.equal(throttleSeconds(new Error('Nexus returned no supported media manifests')), null);
    assert.equal(throttleSeconds(providerWide(Object.assign(new Error('HTTP 502'), { status: 502, retryAfter: 30 }))), null);
    assert.equal(throttleSeconds(providerWide(Object.assign(new Error('x'), { status: 429 }))), null, 'no window, no throttle');
});

test('Nexus marks its rate limit and its own cooldown as provider-wide', async () => {
    const nexus = require('../providers/nexus');
    const saved = { ...nexus._deps };
    try {
        let reads = 0;
        nexus._deps.catalog = async () => ({ servers: [{ name: 'Nexus', url: 'https://nexus.example/movie/579974' }] });
        nexus._deps.read = async () => { reads++; return { status: 429, text: 'Too Many Requests', retryAfter: '600' }; };
        await assert.rejects(() => nexus.getNexusStreams('579974'), (e) => throttleSeconds(e) === 600);
        await assert.rejects(() => nexus.getNexusStreams('27205'), (e) => /cooldown/.test(e.message) && throttleSeconds(e) > 0);
        assert.equal(reads, 1, 'the cooldown asks nobody upstream');
    } finally { Object.assign(nexus._deps, saved); nexus._reset(); }
});

test('a throttle skips the provider for Retry-After, not the 10 min cooldown, and is not a miss', () => {
    withClock(1_000_000, (advance) => {
        m.recordProviderThrottle('thr1', 3600, 'Nexus upstream rate limited');
        const h = m.metrics.providerHealth.thr1;
        assert.equal(h.consecutiveMisses, 0, 'a rate limit is not a health miss');
        assert.equal(h.trips, 0, 'a rate limit is not a trip');
        assert.equal(h.lastErr, 'Nexus upstream rate limited');
        assert.equal(m.breakerOpen('thr1'), true);
        advance(m.BREAKER_COOLDOWN_MS + 60_000);
        assert.equal(m.breakerOpen('thr1'), true, 'still inside the upstream Retry-After window');
        advance(3600 * 1000);
        assert.equal(m.breakerOpen('thr1'), false, 'window over: the next request may ask again');
        assert.equal(h.consecutiveMisses, 0, 'expiry does not leave the provider one miss from tripping');
        assert.equal(m.budgetFor('thr1', 20000), 20000, 'throttles are not probation evidence');
    });
});

test('a throttle never shortens a real trip or an earlier, longer throttle', () => {
    withClock(2_000_000, (advance) => {
        for (let i = 0; i < m.BREAKER_THRESHOLD; i++) m.recordProviderOutcome('thr2', 'error', 1, 0, true, `movie:${i}::`);
        assert.equal(m.breakerOpen('thr2'), true);
        m.recordProviderThrottle('thr2', 60, 'rate limited');
        advance(120_000);
        assert.equal(m.breakerOpen('thr2'), true, 'the 10 min trip still holds');
        m.recordProviderThrottle('thr3', 3600, 'rate limited');
        m.recordProviderThrottle('thr3', 60, 'cooldown active');
        advance(120_000);
        assert.equal(m.breakerOpen('thr3'), true, 'the longer window still holds');
    });
});

test('fan-out: a 429 keeps the provider out for Retry-After, even on the empty-answer retry', async () => {
    plan[9301] = () => { throw providerWide(quotaError({ status: 429, text: 'Too Many Requests', retryAfter: '900' }, 'Nexus')); };
    plan[9302] = () => { throw new Error('should not be asked inside the Retry-After window'); };
    await get(9301);
    assert.equal(calls.nexus, 1);
    const h = m.metrics.providerHealth.nexus;
    assert.equal(h.consecutiveMisses || 0, 0, 'not counted toward the breaker');
    assert.equal(h.error, 1, 'still recorded as an error');
    await get(9302);
    assert.equal(calls.nexus, 1, 'a distinct title inside the window does not reach the provider');
    const health = await (await fetch(`${base}/api/admin/health`, { headers: adminAuth.headers() })).json();
    assert.equal(health.breakers.nexus.open, true);
    assert.equal(health.breakers.nexus.reason, 'throttle');
    assert.ok(health.breakers.nexus.reopensInS > 850 && health.breakers.nexus.reopensInS <= 900);
    assert.ok(health.openBreakers.includes('nexus'));
});
