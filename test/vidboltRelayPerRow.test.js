'use strict';
// VidBolt relay verdicts are per row, not per host (2026-12-24).
// Measured from the VM on RRR 579974, one master per row, first and middle
// segment, all on proxy.vidbolt.xyz:
//  - the 6-audio master (te/hi/en/ta/kn/ml): every segment 403
//    {"ok":false,"error":"upstream refused","upstream":403}, VM and laptop,
//    any Referer/Origin/UA;
//  - the Tamil and the Hindi masters: 200, MPEG-TS at byte 0 (sync 0x47),
//    labelled image/jpeg;
//  - an untagged master: first segment a PNG with the TS after it (sync at 64).
// The relay fronts many origins, so one source's answer says nothing about the
// next. Yet the Tamil and Hindi rows were served with byteCheck
// "host http 403 (2 files, recent)" (lib/media/deadHosts.js), because a passing
// first-segment check left no byteCheck, and the 6 h per-host disguise guess
// sinks every row on the host after one image-prefixed segment.
const { test } = require('node:test');
const assert = require('node:assert');

const HOST = 'https://proxy.vidbolt.test';
const TS = Buffer.from([0x47, 0x40, 0x11, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const REFUSED = '{"ok":false,"error":"upstream refused","upstream":403}';
const body = (stream) => JSON.stringify({ stream });

const master = (id) => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\n${HOST}/m/${id}-v720\n`;
const variant = (id) => `#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\n${HOST}/s/${id}-seg0\n#EXTINF:6.0,\n${HOST}/s/${id}-seg1\n#EXT-X-ENDLIST\n`;
const src = (id, language) => ({ url: `${HOST}/m/${id}?f=.m3u8`, kind: 'hls', quality: '720p', language });

function stubFetch(t, segments, sources) {
    const real = global.fetch;
    global.fetch = (url) => {
        const u = String(url);
        let r = null;
        if (/\/api\/resolve/.test(u)) r = new Response(body({ server: 'dracula', sources }), { status: 200 });
        else if (/vidbolt\.xyz\/movie\//.test(u)) r = '<html></html>';
        else {
            const m = /\/m\/([a-z0-9]+)(-v720)?/.exec(u);
            const s = /\/s\/([a-z0-9]+)-seg/.exec(u);
            if (s) r = segments[s[1]] ? segments[s[1]]() : null;
            else if (m) r = m[2] ? variant(m[1]) : master(m[1]);
        }
        return Promise.resolve(r).then((b) => (b instanceof Response ? b : new Response(b == null ? '' : b, { status: b == null ? 404 : 200 })));
    };
    t.after(() => { global.fetch = real; });
}

function setup(t) {
    const mm = require('../providers/multimovies');
    const saved = { ...mm._config };
    Object.assign(mm._config, { audioTimeoutMs: 300, segmentCheckMs: 2000 });
    mm._clearServerList();
    mm._setServerList(['dracula']);
    t.after(async () => { Object.assign(mm._config, saved); mm._clearServerList(); await mm._disguiseSettled(); });
    return mm;
}

const byUrl = (rows, id) => rows.find((r) => r.url === `${HOST}/m/${id}?f=.m3u8`);

test('relay rows: a refused source sinks, a passing one on the same host is proven ok', async (t) => {
    const mm = setup(t);
    stubFetch(t, {
        multi: () => new Response(REFUSED, { status: 403 }),
        hindi: () => new Response(TS, { status: 206 }),
    }, [src('multi', 'Telugu'), src('hindi', 'Hindi')]);
    const rows = await mm.getMultimoviesStreams('579901', 'movie');
    assert.deepEqual(byUrl(rows, 'multi').byteCheck, { ok: false, reason: 'segment http 403' });
    assert.deepEqual(byUrl(rows, 'hindi').byteCheck, { ok: true }, JSON.stringify(rows.map((r) => [r.url, r.byteCheck])));

    // The dead-host rule must not sink the row whose own bytes passed.
    const dh = require('../lib/media/deadHosts');
    dh.reset();
    t.after(() => dh.reset());
    const later = Date.now();
    dh.noteRows([{ url: `${HOST}/m/x1`, byteCheck: { ok: false, reason: 'segment http 403' } }, { url: `${HOST}/m/x2`, byteCheck: { ok: false, reason: 'segment http 403' } }], { now: later });
    const served = dh.annotate(rows, { now: later });
    assert.deepEqual(byUrl(served, 'hindi').byteCheck, { ok: true });
});

test('relay rows: the disguise verdict is the row\'s own bytes, not the host\'s last guess', async (t) => {
    const mm = setup(t);
    const segments = {
        png: () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
        tamil: () => new Response(TS, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    };
    stubFetch(t, segments, [src('png', null), src('tamil', 'Tamil')]);
    const first = await mm.getMultimoviesStreams('579902', 'movie');
    assert.deepEqual(byUrl(first, 'png').byteCheck, { ok: false, reason: 'disguised' });
    assert.deepEqual(byUrl(first, 'tamil').byteCheck, { ok: true });
    // The per-host background check has now run on this host and said
    // "disguised". A later title on the same host whose segments are real TS
    // must still be judged by its own bytes.
    await mm._disguiseSettled();
    const second = await mm.getMultimoviesStreams('579903', 'movie');
    assert.deepEqual(byUrl(second, 'tamil').byteCheck, { ok: true }, JSON.stringify(second.map((r) => [r.url, r.byteCheck])));
    assert.deepEqual(byUrl(second, 'png').byteCheck, { ok: false, reason: 'disguised' });
});

test('relay rows: a 200 that is not media (HTML) proves nothing and leaves the row unmarked', async (t) => {
    const mm = setup(t);
    stubFetch(t, {
        html: () => new Response('<!DOCTYPE html><html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    }, [src('html', 'Telugu')]);
    const rows = await mm.getMultimoviesStreams('579904', 'movie');
    assert.equal(byUrl(rows, 'html').byteCheck, undefined);
});

// Review 2026-12-24: one "G" at byte 0 is not an MPEG-TS sync on its own.
test('a direct file that answers with a GIF or text is not proven ok', async () => {
    const mm = require('../providers/multimovies');
    for (const b of [Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00', 'latin1'), Buffer.from('Gone away, sorry'), Buffer.from('<html><body>no</b')]) {
        assert.equal(mm._internal.looksLikeMedia(b), false, b.toString('latin1'));
    }
    assert.equal(mm._internal.looksLikeMedia(TS), true);
    assert.equal(mm._internal.looksLikeMedia(Buffer.from('\0\0\0\x20ftypisom\0\0\0\0', 'latin1')), true);
});
