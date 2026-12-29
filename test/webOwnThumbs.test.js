'use strict';
// Recheck N7: seek previews for rows the web's own host found. The VM's
// /api/thumbs serves only urls its own answers named (403 THUMBS_NOT_ALLOWED
// otherwise), so with the switch on the web host serves /api/thumbs for the
// rows it answered with, through the same private-address guard as the proxy
// routes (lib/net/addressGuard). A url this host never named goes to the VM.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { createOwnThumbs } = require('../lib/web/ownHost');
const addressGuard = require('../lib/net/addressGuard');

const VTT = 'https://thumbs.example/t.vtt';
const row = (vtt = VTT) => ({ provider: 'hubcloud', url: 'https://cdn.example/a.m3u8',
    thumbnails: { vtt, headers: { Referer: 'https://player.example/', Cookie: 'dropped' } } });
const VTT_BODY = 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nhttps://thumbs.example/s.jpg#xywh=0,0,160,90\n';

afterEach(() => addressGuard._setLookupForTests(null));

test('a row this host answered with: its VTT is served with the row\'s Referer, sprites point back here', async () => {
    const asked = [];
    const thumbs = createOwnThumbs({ fetchImpl: async (url, opts) => { asked.push({ url, headers: opts.headers }); return { status: 200, body: Buffer.from(VTT_BODY) }; } });
    thumbs.remember({ body: { streams: [row()] } });
    const r = await thumbs.serve('vtt', VTT);
    assert.equal(r.status, 200);
    assert.match(r.headers['Content-Type'], /^text\/vtt/);
    assert.match(r.body.toString(), /\/api\/thumbs\/sprite\?u=https%3A%2F%2Fthumbs\.example%2Fs\.jpg#xywh=0,0,160,90/);
    assert.deepEqual(asked, [{ url: VTT, headers: { Referer: 'https://player.example/' } }]);
});

test('a url this host never named: null (the route asks the VM), and no upstream request', async () => {
    let n = 0;
    const thumbs = createOwnThumbs({ fetchImpl: async () => { n += 1; return { status: 200, body: Buffer.from(VTT_BODY) }; } });
    assert.equal(await thumbs.serve('vtt', VTT), null);
    assert.equal(await thumbs.serve('sprite', VTT), null);
    assert.equal(await thumbs.serve('nope', VTT), null);
    assert.equal(n, 0);
});

test('rows of a text answer are remembered too', async () => {
    const thumbs = createOwnThumbs({ fetchImpl: async () => ({ status: 200, body: Buffer.from(VTT_BODY) }) });
    thumbs.remember({ text: JSON.stringify({ streams: [row()] }) });
    thumbs.remember({ text: 'not json' });
    assert.equal((await thumbs.serve('vtt', VTT)).status, 200);
});

test('a named host that resolves to a private address is refused before any connection (real guarded fetch)', async () => {
    const looked = [];
    addressGuard._setLookupForTests((host, opts, cb) => {
        looked.push(host);
        const all = [{ address: '10.0.0.5', family: 4 }];
        return opts && opts.all ? cb(null, all) : cb(null, all[0].address, 4);
    });
    const thumbs = createOwnThumbs();
    thumbs.remember({ body: { streams: [row('https://inside.example/t.vtt')] } });
    const r = await thumbs.serve('vtt', 'https://inside.example/t.vtt');
    assert.equal(r.status, 502);
    assert.equal(JSON.parse(r.body.toString()).error, 'THUMBS_HOST');
    assert.deepEqual(looked, ['inside.example']);
});

// Lead follow-up to N7: on Vercel the thumbs request often lands on another
// instance than the streams answer. With SEGMENT_WAIT_KEY set, the own host
// signs each thumbnail url it names (a key derived one-way, label thumbs/v1),
// and any instance serves a signed url. Unsigned or badly signed: the VM.
const KEY_A = 'k'.repeat(40);
const SPRITE_VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nhttps://thumbs.example/s.jpg#xywh=0,0,160,90\n';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
function instance(asked) {
    return createOwnThumbs({ fetchImpl: async (url, opts) => {
        asked.push({ url, headers: opts.headers });
        return { status: 200, body: url.endsWith('.jpg') ? JPEG : Buffer.from(SPRITE_VTT) };
    } });
}
function withKey(key, fn) {
    const prev = process.env.SEGMENT_WAIT_KEY;
    if (key) process.env.SEGMENT_WAIT_KEY = key; else delete process.env.SEGMENT_WAIT_KEY;
    try { return fn(); } finally { if (prev === undefined) delete process.env.SEGMENT_WAIT_KEY; else process.env.SEGMENT_WAIT_KEY = prev; }
}

test('one instance names the url, another serves it and its sprites (signed, stateless)', async () => {
    const asked = [];
    const [a, b, c] = withKey(KEY_A, () => [instance([]), instance(asked), instance(asked)]);
    const out = a.remember({ body: { streams: [row()] } });
    const vtt = out.body.streams[0].thumbnails.vtt;
    assert.ok(vtt.startsWith(`${VTT}#`), vtt);
    assert.equal('Cookie' in out.body.streams[0].thumbnails.headers, false);
    const r = await b.serve('vtt', vtt);
    assert.equal(r && r.status, 200);
    assert.deepEqual(asked, [{ url: VTT, headers: { Referer: 'https://player.example/' } }]);
    const spriteU = decodeURIComponent(r.body.toString().match(/\/api\/thumbs\/sprite\?u=([^#\s]+)/)[1]);
    const s = await c.serve('sprite', spriteU);
    assert.equal(s && s.status, 200);
    assert.equal(asked[1].url, 'https://thumbs.example/s.jpg');
    assert.deepEqual(asked[1].headers, { Referer: 'https://player.example/' });
});

test('a sprite on another host the row named is served by a third instance', async () => {
    const asked = [];
    const OTHER_VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nhttps://img.example/s.jpg#xywh=0,0,160,90\n';
    const mk = () => createOwnThumbs({ fetchImpl: async (url, opts) => { asked.push(url); return { status: 200, body: url.endsWith('.jpg') ? JPEG : Buffer.from(OTHER_VTT) }; } });
    const [a, b, c] = withKey(KEY_A, () => [mk(), mk(), mk()]);
    const vtt = a.remember({ body: { streams: [{ ...row(), thumbnails: { ...row().thumbnails, sprite: 'https://img.example/s.jpg' } }] } }).body.streams[0].thumbnails.vtt;
    const r = await b.serve('vtt', vtt);
    const m = r.body.toString().match(/\/api\/thumbs\/sprite\?u=([^#\s]+)/);
    assert.ok(m, r.body.toString());
    assert.equal((await c.serve('sprite', decodeURIComponent(m[1]))).status, 200);
    assert.deepEqual(asked, [VTT, 'https://img.example/s.jpg']);
});

test('an unsigned, tampered or other-key url goes to the VM; a signed private address is still refused', async () => {
    const [a, b] = withKey(KEY_A, () => [instance([]), instance([])]);
    const vtt = a.remember({ body: { streams: [row()] } }).body.streams[0].thumbnails.vtt;
    assert.equal(await b.serve('vtt', VTT), null);
    assert.equal(await b.serve('vtt', vtt.replace('t.vtt', 'u.vtt')), null);
    assert.equal(await b.serve('sprite', vtt), null, 'a vtt signature opened the sprite route');
    const other = withKey('z'.repeat(40), () => instance([]));
    assert.equal(await other.serve('vtt', vtt), null);

    addressGuard._setLookupForTests((host, opts, cb) => (opts && opts.all ? cb(null, [{ address: '10.0.0.5', family: 4 }]) : cb(null, '10.0.0.5', 4)));
    const [p, q] = withKey(KEY_A, () => [createOwnThumbs(), createOwnThumbs()]);
    const inside = p.remember({ body: { streams: [row('https://inside.example/t.vtt')] } }).body.streams[0].thumbnails.vtt;
    const r = await q.serve('vtt', inside);
    assert.equal(r.status, 502);
    assert.equal(JSON.parse(r.body.toString()).error, 'THUMBS_HOST');
});

test('without SEGMENT_WAIT_KEY rows are left as they are and only the naming instance serves', async () => {
    const [a, b] = withKey(null, () => [instance([]), instance([])]);
    const out = a.remember({ body: { streams: [row()] } });
    assert.equal(out.body.streams[0].thumbnails.vtt, VTT);
    assert.equal(await b.serve('vtt', VTT), null);
    assert.equal((await a.serve('vtt', VTT)).status, 200);
});
