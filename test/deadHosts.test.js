'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const dh = require('../lib/media/deadHosts');
const { provenDead } = require('../lib/media/segmentVerify');

const vb = (id, extra = {}) => ({ provider: 'multimovies', url: `https://proxy.vidbolt.xyz/m/${id}/master.m3u8`, languages: ['Telugu'], ...extra });
const refused = { ok: false, reason: 'segment http 403' };

beforeEach(() => dh.reset());

test('deadHosts: two refused files on one host sink a fresh row on that host (VidBolt 1384528, 579974)', () => {
    const t = 1_000_000;
    dh.noteRows([vb('a', { byteCheck: refused }), vb('b', { byteCheck: refused })], { now: t });
    const fresh = vb('c');
    const other = { provider: 'castletv', url: 'https://hscow.com/hls/x/720/index.m3u8', languages: ['Telugu'] };
    const out = dh.annotate([fresh, other], { now: t + 1000 });
    assert.equal(out.length, 2, 'never drops a row');
    assert.deepEqual(out[0].languages, ['Telugu'], 'tags kept');
    assert.equal(out[0].byteCheck.ok, false);
    assert.match(out[0].byteCheck.reason, /^host http 403/);
    assert.equal(provenDead(out[0].byteCheck), true, 'the sort reads it as refused');
    assert.strictEqual(out[1], other, 'other hosts untouched');
});

test('deadHosts: one refused file is not a dead host', () => {
    dh.noteRows([vb('a', { byteCheck: refused })], { now: 1 });
    assert.equal(dh.isDead(vb('z').url, 2), false);
});

test('deadHosts: timeout, network error and 5xx never count', () => {
    dh.noteRows([
        vb('a', { byteCheck: { ok: false, reason: 'timeout' } }),
        vb('b', { byteCheck: { ok: false, reason: 'network ECONNRESET' } }),
        vb('c', { byteCheck: { ok: false, reason: 'segment http 503' } }),
        vb('d', { byteCheck: { ok: false, reason: 'http 429' } }),
    ], { now: 1 });
    assert.equal(dh.isDead(vb('z').url, 2), false);
});

test('deadHosts: one passing check clears the host', () => {
    dh.noteRows([vb('a', { byteCheck: refused }), vb('b', { byteCheck: refused })], { now: 1 });
    assert.equal(dh.isDead(vb('z').url, 2), true);
    dh.noteRows([vb('c', { byteCheck: { ok: true } })], { now: 3 });
    assert.equal(dh.isDead(vb('z').url, 4), false);
});

test('deadHosts: evidence expires after the window', () => {
    dh.noteRows([vb('a', { byteCheck: refused }), vb('b', { byteCheck: refused })], { now: 1 });
    assert.equal(dh.isDead(vb('z').url, 1 + dh.WINDOW_MS + 1), false);
});

test('deadHosts: a row with its own byte check keeps it; host annotations are not evidence', () => {
    dh.noteRows([vb('a', { byteCheck: refused }), vb('b', { byteCheck: refused })], { now: 1 });
    const own = vb('c', { byteCheck: { ok: true } });
    const [o] = dh.annotate([own], { now: 2 });
    assert.strictEqual(o, own);
    dh.reset();
    // Re-noting rows that only carry a host annotation must not revive a host.
    dh.noteRows([vb('d', { byteCheck: { ok: false, reason: 'host http 403 (2 files, recent)' } }),
        vb('e', { byteCheck: { ok: false, reason: 'host http 403 (2 files, recent)' } })], { now: 3 });
    assert.equal(dh.isDead(vb('z').url, 4), false);
});

test('deadHosts: client reports count only with an explicit 403/404/410', () => {
    dh.noteReport({ ok: false, mediaIdentity: 'proxy.vidbolt.xyz/m/a/master.m3u8', reason: 'multimovies: stalled' }, { now: 1 });
    dh.noteReport({ ok: false, mediaIdentity: 'proxy.vidbolt.xyz/m/b/master.m3u8', reason: 'startup timeout' }, { now: 1 });
    assert.equal(dh.isDead(vb('z').url, 2), false);
    dh.noteReport({ ok: false, mediaIdentity: 'proxy.vidbolt.xyz/m/a/master.m3u8', reason: 'multimovies: ERROR_CODE_IO_BAD_HTTP_STATUS http 403' }, { now: 3 });
    dh.noteReport({ ok: false, mediaIdentity: 'proxy.vidbolt.xyz/m/b/master.m3u8', reason: 'segment http 403' }, { now: 3 });
    assert.equal(dh.isDead(vb('z').url, 4), true);
    dh.noteReport({ ok: true, mediaIdentity: 'proxy.vidbolt.xyz/m/c/master.m3u8' }, { now: 5 });
    assert.equal(dh.isDead(vb('z').url, 6), false, 'a play that worked clears it');
});

test('deadHosts: proxy-wrapped urls resolve to the upstream host; our own routes are never marked', () => {
    const wrapped = `http://localhost:8790/m3u8-proxy?url=${encodeURIComponent('https://proxy.vidbolt.xyz/m/q/master.m3u8')}`;
    assert.equal(dh.hostOf(wrapped), 'proxy.vidbolt.xyz');
    const ownA = { url: 'http://localhost:8790/mm/hls/a.m3u8', byteCheck: refused };
    const ownB = { url: 'http://localhost:8790/mm/hls/b.m3u8', byteCheck: refused };
    dh.noteRows([ownA, ownB], { now: 1, skipPrefix: 'http://localhost:8790' });
    const castle = { url: 'http://localhost:8790/castle-demux/x/master.m3u8' };
    const [c] = dh.annotate([castle], { now: 2, skipPrefix: 'http://localhost:8790' });
    assert.strictEqual(c, castle);
    assert.equal(dh.isDead('http://localhost:8790/anything', 2), false);
});
