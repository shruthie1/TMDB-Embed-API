'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const page = require('../lib/mmhub/hubcloudPage');
// HubCloud rows come from the engine (lib/providers/records.json, json-source); this file keeps the page and
// v2 payload readers it uses. The seal secrets are the record's (served to the app as hubcloud.sealSecrets).
const SEAL_SECRETS = require('../lib/providers/records').get('hubcloud').config.sealSecrets;
const KEY = 'public-page-key';
const URL = 'https://cdn.example/master.m3u8?token=fixture';
const ctx = { tmdbId: '1709391', type: 'movie' };
const seal = value => 'pa!~' + Buffer.from(value).map((b, i) => b ^ KEY.charCodeAt(i % KEY.length)).toString('base64url');
function html({ id = 1709391, type = 'movie', season = 1, episode = 1, urls = [URL] } = {}) {
    const item = { tmdb_id: id, imdb_id: type === 'movie' ? 'tt39390582' : 'tt1190634', runtime_minutes: type === 'movie' ? 150 : 62,
        ...(type === 'movie' ? {} : { season, episode }) };
    return `<script>window.__PA_SEAL_KEY__=${JSON.stringify(KEY)};window.__PA_PLAY__=${JSON.stringify({ ok: true, item, streams: urls.map(m3u8_url => ({ m3u8_url: seal(m3u8_url) })) })};</script>`;
}

test('parse the published JSON/prefix/XOR format without executing expressions', () => {
    assert.equal(page.unseal(seal(URL), KEY), URL);
    assert.equal(page.unseal(URL), URL);
    assert.equal(page.unseal(seal(URL), 'wrong-key'), null);
    for (const value of ['javascript:alert(1)', 'https://user:pass@cdn.example/m.m3u8', 'https://127.0.0.1/m.m3u8', 'https://localhost/m.m3u8', 'pa!~###'])
        assert.equal(page.unseal(value, KEY), null);
    assert.equal(page.assignment('window.__PA_PLAY__={"a":"}\\\""};', '__PA_PLAY__', true).a, '}"');
    assert.equal(page.assignment('window.__PA_PLAY__=function(){danger()};', '__PA_PLAY__', true), null);
    assert.throws(() => page.parse(html({ id: 1 }), ctx), /identity/);
    assert.throws(() => page.parse(html().replace('"ok":true', '"ok":true,"movie":{"tmdb_id":1}'), ctx), /contradictory/);
    assert.throws(() => page.parse('window.__PA_PLAY__={', ctx), /unavailable/);
});

// v2 seal: __PA_PLAY__.k (docs/diagnostics/2026-12-19-hubcloud-v2-payload.md).
const v2 = require('../lib/mmhub/hubcloudV2');
const SECRET = 'a'.repeat(64);
const WRONG = 'b'.repeat(64);
const V2_MASTER = 'https://primary.example/range/tok.js?e=1';
const RELAYS = ['https://relay-one.example', 'https://relay-two.example'];
const patches = (url = V2_MASTER, relays = RELAYS) => [
    [['p', 'streams', 0, 'm3u8_url'], url],
    [['p', 'streams', 0, 'thumbs_vtt_url'], 'https://primary.example/range/thumb.css'],
    [['p', 'streams', 0, 'thumbs_sprite_url'], 'https://primary.example/range/sprite.html'],
    [['p', 'item', 'thumbs_url'], 'https://primary.example/range/item-thumb.css'],
    [['p', 'item', 'video_url'], url],
    [['window', 'evil'], 'ignored'],
    [['p', 'rv'], [...relays, 'https://relay.example/with/path', 'http://plain.example', 'https://127.0.0.1']],
];
function htmlV2({ k = v2._encrypt(patches(), SECRET, { n: 4321 }), streams = [{ m3u8_url: '', label: 'Hindi' }] } = {}) {
    const item = { tmdb_id: 1709391, imdb_id: 'tt39390582', runtime_minutes: 150, video_url: '' };
    return `<script>window.__PA_SEAL_KEY__=${JSON.stringify(KEY)};window.__PA_PLAY__=${JSON.stringify({ ok: true, item, streams, k })};</script>`;
}
beforeEach(() => v2._resetMemo());

test('v2 round trip: decode applies only stream URL, label, thumbnails, video_url and rv patches', () => {
    const parsed = page.parse(htmlV2(), ctx, { secrets: [SECRET] });
    assert.deepEqual(parsed.sources, [{ url: V2_MASTER, label: 'Hindi',
        thumbs: { vtt: 'https://primary.example/range/thumb.css', sprite: 'https://primary.example/range/sprite.html' } }]);
    assert.deepEqual(parsed.relays, RELAYS);
    assert.equal(parsed.incomplete, false);
    assert.equal(v2._counters.pow, 1);
});

test('v2 secret fallback: a wrong first secret falls to the right second one', () => {
    const decoded = v2.decode(v2._encrypt(patches(), SECRET), [WRONG, 'not-hex', SECRET], { publicUrl: page.publicUrl });
    assert.equal(decoded.secretIndex, 1);
    assert.equal(decoded.streams[0].m3u8_url, V2_MASTER);
});

test('v2 all secrets fail is the distinct canary error; bad config secrets are rejected too', () => {
    assert.throws(() => page.parse(htmlV2(), ctx, { secrets: [WRONG] }), /^Error: HubCloud seal secret rejected$/);
    assert.throws(() => page.parse(htmlV2(), ctx, { secrets: ['F'.repeat(64), 'short'] }), /HubCloud seal secret rejected/);
});

test('v2 unknown version, bounded work and ciphertext are clear errors', () => {
    const k = v2._encrypt(patches(), SECRET);
    assert.throws(() => page.parse(htmlV2({ k: { ...k, v: 3 } }), ctx, { secrets: [SECRET] }), /HubCloud payload version 3 unsupported/);
    assert.throws(() => v2.decode({ ...k, m: 10 }, [SECRET], { publicUrl: page.publicUrl }), /proof of work not found/);
    assert.throws(() => v2.decode({ ...k, b: 'A'.repeat(200000) }, [SECRET], { publicUrl: page.publicUrl }), /ciphertext invalid/);
    const far = v2._encrypt(patches(), SECRET, { n: v2.POW_CAP + 5, m: v2.POW_CAP + 10 });
    assert.throws(() => v2.decode(far, [SECRET], { publicUrl: page.publicUrl, deadline: Date.now() - 1 }), /over budget/);
    const controller = new AbortController(); controller.abort(new Error('owner cancel'));
    assert.throws(() => v2.decode(k, [SECRET], { publicUrl: page.publicUrl, signal: controller.signal }), /owner cancel/);
});

test('v2 memo: a repeat decode skips the proof of work', () => {
    const k = v2._encrypt(patches(), SECRET, { n: 9000 });
    v2.decode(k, [SECRET], { publicUrl: page.publicUrl });
    v2.decode(k, [WRONG, SECRET], { publicUrl: page.publicUrl });
    assert.equal(v2._counters.pow, 1);
});

test('v1 page URL still wins when present; a k blob is not decoded for it', () => {
    const html1 = html().replace('"ok":true', `"ok":true,"k":${JSON.stringify({ v: 9 })}`);
    assert.deepEqual(page.parse(html1, ctx, { secrets: [SECRET] }).sources.map(s => s.url), [URL]);
    assert.equal(v2._counters.pow, 0);
});

test('real vector: HDPlay4u k for tt39390582 decodes with the configured secret', () => {
    const { k } = require('./fixtures/hubcloud-v2-k-tt39390582.json');
    const decoded = v2.decode(k, SEAL_SECRETS, { publicUrl: page.publicUrl });
    assert.equal(decoded.streams[0].m3u8_url, 'https://neopulse.vip/range/Rqg7F_uwvchksm8Xo35POvjtfGEzQCynSumrNlniYto-PsmITbobOQq2-bcpA3K4ItIPqogW1ViLmiNpt0eiDIy2iTGEemtZeWS5QAbggI50qxP1ic3PJA.js');
    assert.deepEqual(decoded.relays, ['https://furiosamedia.vip', 'https://zephyrin.fyi', 'https://motoko.vip']);
    assert.ok(SEAL_SECRETS.every(s => v2.SECRET_RE.test(s)));
    for (const f of ['../routes/resolve-config.json', '../web/public/resolve-config.json'])
        assert.deepEqual(require(f).hubcloud.sealSecrets, [...SEAL_SECRETS]);
});

test('real vector: the fixture k also carries the seek thumbnail VTT and sprite on the master host', () => {
    const { k } = require('./fixtures/hubcloud-v2-k-tt39390582.json');
    const decoded = v2.decode(k, SEAL_SECRETS, { publicUrl: page.publicUrl });
    assert.match(decoded.streams[0].thumbsVtt, /^https:\/\/neopulse\.vip\/range\/[A-Za-z0-9_-]+\.css$/);
    assert.match(decoded.streams[0].thumbsSprite, /^https:\/\/neopulse\.vip\/range\/[A-Za-z0-9_-]+\.html$/);
    assert.deepEqual(decoded.thumbs, { vtt: decoded.streams[0].thumbsVtt, sprite: decoded.streams[0].thumbsSprite });
});

test('thumbnail URLs never count as a playable master', () => {
    const only = [[['p', 'streams', 0, 'thumbs_vtt_url'], 'https://primary.example/range/thumb.css']];
    assert.throws(() => v2.decode(v2._encrypt(only, SECRET), [SECRET], { publicUrl: page.publicUrl }), /rejected/);
    const bad = [...patches(), [['p', 'streams', 1, 'thumbs_vtt_url'], 'http://plain.example/t.css'], [['p', 'streams', 1, 'm3u8_url'], V2_MASTER + '&b=2']];
    const decoded = v2.decode(v2._encrypt(bad, SECRET), [SECRET], { publicUrl: page.publicUrl });
    assert.equal(decoded.streams[1].thumbsVtt, undefined);
});

test('item-level thumbnails stand in when a stream has none', () => {
    const list = patches().filter(([p]) => p[3] !== 'thumbs_vtt_url' && p[3] !== 'thumbs_sprite_url');
    const parsed = page.parse(htmlV2({ k: v2._encrypt(list, SECRET, { n: 4321 }) }), ctx, { secrets: [SECRET] });
    assert.deepEqual(parsed.sources[0].thumbs, { vtt: 'https://primary.example/range/item-thumb.css' });
});

test('v1 page: plain thumbs_vtt_url on a stream reaches the row too', () => {
    const text = html().replace('"streams":[{', '"streams":[{"thumbs_vtt_url":"https://cdn.example/t.vtt","thumbs_sprite_url":"https://cdn.example/s.jpg",');
    assert.deepEqual(page.parse(text, ctx).sources[0].thumbs, { vtt: 'https://cdn.example/t.vtt', sprite: 'https://cdn.example/s.jpg' });
});
