'use strict';
// Memory audit (2026-12-19): three caches had no effective bound, and
// /api/health showed no off-heap memory. These tests insert past each cap and
// check the size stays bounded. They do not show what caused the 850 MB spikes.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('providers/registry.js', {
    listProviders: () => [],
    getProvider: () => null,
    getCookieStats: () => ({}),
    PROVIDER_DEADLINE_MS: 20000,
});

const { createByteLru, CASTLE_SEG_CACHE_MAX_BYTES } = require('../lib/media/republish');
const hybrid = require('../utils/hybridStream');
const castle = require('../providers/castletv');
// Operator detail lives behind admin auth (routes/admin.js).
const adminAuth = require('./_adminAuth').setupAdminAuth();
const app = require('../apiServer');

test('Castle segment cache default is 64 MiB', () => {
    assert.equal(CASTLE_SEG_CACHE_MAX_BYTES, 64 * 1024 * 1024);
});

test('byte LRU stays under its byte cap and evicts least recently used', () => {
    const lru = createByteLru({ maxBytes: 1000, maxEntries: 100 });
    for (let i = 0; i < 50; i++) {
        lru.set(`s${i}`, Buffer.alloc(300));
        if (i === 1) lru.get('s0'); // s0 becomes newer than s1
        assert.ok(lru.bytes <= 1000, `bytes ${lru.bytes} after insert ${i}`);
    }
    assert.equal(lru.size, 3);
    assert.equal(lru.bytes, 900);
    assert.ok(lru.get('s49'));
    assert.equal(lru.get('s0'), undefined);

    const lru2 = createByteLru({ maxBytes: 1000 });
    lru2.set('a', Buffer.alloc(300));
    lru2.set('b', Buffer.alloc(300));
    lru2.get('a');
    lru2.set('c', Buffer.alloc(500)); // 1100 > 1000: evicts b, not a
    assert.ok(lru2.get('a'));
    assert.equal(lru2.get('b'), undefined);
});

test('byte LRU also honours the entry cap, skips oversize buffers, and re-set keeps byte count exact', () => {
    const lru = createByteLru({ maxBytes: 1e9, maxEntries: 40 });
    for (let i = 0; i < 200; i++) lru.set(`s${i}`, Buffer.alloc(10));
    assert.equal(lru.size, 40);
    assert.equal(lru.bytes, 400);
    lru.set('s199', Buffer.alloc(20));
    assert.equal(lru.bytes, 410);
    const small = createByteLru({ maxBytes: 100 });
    small.set('big', Buffer.alloc(101));
    assert.equal(small.size, 0);
    assert.equal(small.bytes, 0);
});

test('hybrid describeCache stays at its cap past many distinct streams', () => {
    hybrid._describeCache.clear();
    const max = hybrid.DESCRIBE_CACHE_MAX;
    for (let i = 0; i < max * 3; i++) hybrid._rememberDescribe(`p|u${i}`, null);
    assert.equal(hybrid._describeCache.size, max);
    assert.ok(hybrid._describeCache.has(`p|u${max * 3 - 1}`));
    assert.ok(!hybrid._describeCache.has('p|u0'));
    hybrid._describeCache.clear();
});

test('hybrid describeCache sweeps expired entries before evicting live ones', () => {
    hybrid._describeCache.clear();
    const max = hybrid.DESCRIBE_CACHE_MAX;
    for (let i = 0; i < max; i++) hybrid._describeCache.set(`old${i}`, { at: 0, value: null });
    hybrid._rememberDescribe('fresh', null);
    assert.equal(hybrid._describeCache.size, 1);
    hybrid._describeCache.clear();
});

test('CastleTV file verdicts stay at their cap past many distinct files', () => {
    const { _fileVerdicts: m, _rememberVerdict: remember, FILE_VERDICTS_MAX: max } = castle._internal;
    m.clear();
    for (let i = 0; i < max * 3; i++) remember(`https://cdn.example/f${i}.m3u8?sig=x`, { languages: ['te'] });
    assert.equal(m.size, max);
    assert.ok(m.has(`cdn.example/f${max * 3 - 1}.m3u8`));
    m.clear();
    for (let i = 0; i < max; i++) m.set(`old${i}`, { value: { languages: [] }, expiresAt: 0 });
    remember('https://cdn.example/new.m3u8', { languages: [] });
    assert.equal(m.size, 1);
    m.clear();
});

test('/api/admin/health reports off-heap memory next to the existing fields', async () => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
        const h = await (await fetch(`http://127.0.0.1:${server.address().port}/api/admin/health`, { headers: adminAuth.headers() })).json();
        for (const k of ['rssMB', 'heapUsedMB', 'heapTotalMB', 'externalMB', 'arrayBuffersMB']) {
            assert.equal(typeof h.memory[k], 'number', k);
        }
    } finally { server.close(); }
});
