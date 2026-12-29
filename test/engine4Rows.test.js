'use strict';
// Part B (rows) helpers. Where the old code exports the function, the helper is
// compared with it on the same input; else the expected value is read from the
// old code at dae6da1 (file:line in the test name's comment).

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const Q = require('../providers/types/steps/rowsQuality');
const MEDIA = require('../providers/types/steps/rowsMedia');
const KIND = require('../providers/types/steps/rowsKind');
const PICK = require('../providers/types/steps/rowsPick');
const HEAD = require('../providers/types/steps/rowsHeaders');
const mpdRoute = require('../lib/media/routes/mpdRoute');
const inlineRoute = require('../lib/media/routes/inlineRoute');
// The MultiMovies code these helpers were compared with was removed after 67612af: its answers are frozen.
const frozen = require('./helpers/frozen')('engine4Rows');
const mm = {
    tierOf: (l) => frozen.call('mm.tierOf', l),
    streamFromMaster: (...a) => frozen.call('mm.streamFromMaster', ...a),
    streamFromFile: (...a) => frozen.call('mm.streamFromFile', ...a),
    masterKey: (u) => frozen.call('mm.masterKey', u),
};

const master = (levels, extra = '') => ['#EXTM3U', extra,
    ...levels.map((l, i) => `#EXT-X-STREAM-INF:BANDWIDTH=${l.bw || 1000 - i},RESOLUTION=${l.w}x${l.h}${l.codecs ? `,CODECS="${l.codecs}"` : ''}\nv${i}.m3u8`)].join('\n');
const SRC = 'https://cdn.example.net/a/1234567890_1080_h265_956/master.m3u8';

// ---- M30: quality, masters width first, then listed quality, then Auto (multimovies.js:525-537, 584)
test('M30 letterboxed 1080p stays 1080p: width-first tier equals the old tierOf', () => {
    const cases = [[1920, 800], [1920, 1080], [3840, 1600], [2560, 1080], [1280, 536], [854, 356], [640, 268], [0, 0], [0, 720], [100, 0], [3199, 1999]];
    for (const [w, h] of cases) assert.equal(Q.widthFirstTier({ width: w, height: h }), mm.tierOf({ width: w, height: h }), `${w}x${h}`);
    assert.equal(Q.widthFirstTier({ width: 1920, height: 800 }), '1080p');
});

test('M30 master quality from [width, field] matches the old row on the same master', () => {
    const inputs = [
        { levels: [{ w: 1920, h: 800 }], listed: '720p' },
        { levels: [{ w: 0, h: 0 }], listed: '480p HD' },
        { levels: [{ w: 0, h: 0 }], listed: 'HD' },
        { levels: [{ w: 3840, h: 2160 }], listed: '' },
    ];
    for (const { levels, listed } of inputs) {
        const text = master(levels).replace(/RESOLUTION=0x0,?/g, '');
        const old = mm.streamFromMaster({ url: SRC, quality: listed, language: 'Hindi' }, text, SRC);
        const lvl = levels[0].w ? { width: levels[0].w, height: levels[0].h } : {};
        assert.equal(Q.qualityFrom(['width', 'field'], { level: lvl, listed }, 'Auto'), old.quality, JSON.stringify({ levels, listed }));
    }
});

test('M38 file row: quality from the listed height only, matching the old file row', () => {
    for (const listed of ['1080p', '480p', '4K', '', 'Auto', 'HD 720p']) {
        const old = mm.streamFromFile({ url: 'https://f.example.net/a.mp4', quality: listed, language: 'Telugu' });
        assert.equal(Q.qualityFrom(['listedHeight'], { listed }, 'Auto'), old.quality, listed);
    }
});

// ---- S20: one url, Auto or 1080p; h sets the tier (showsst.js:313-323)
test('S20 h=720 Auto = 720p; h=1012 = 1080p; a quality list is not lifted', () => {
    assert.deepEqual(Q.liftAuto([{ url: 'u', quality: 'Auto' }], 720), [{ url: 'u', quality: '720p' }]);
    assert.equal(Q.liftAuto([{ url: 'u', quality: 'Auto' }], 1012)[0].quality, '1080p');
    assert.equal(Q.liftAuto([{ url: 'u', quality: '1080p' }], 720)[0].quality, '1080p');
    const two = [{ url: 'a', quality: 'Auto' }, { url: 'b', quality: 'Auto' }];
    assert.equal(Q.liftAuto(two, 720), two);
    assert.equal(Q.liftAuto([{ url: 'u', quality: 'Auto' }], 0)[0].quality, 'Auto');
});

// ---- C15: quality matrix (castletv.js:200-244, 297)
test('C15 quality matrix: description, 4K word, path height, entry number, url tokens, else the asked label', () => {
    const from = ['description', 'pathHeight', 'entryNumber', 'urlTokens'];
    const q = (url, description, entryNumber, def = '1080p') => Q.qualityFrom(from, { url, description, entryNumber }, def);
    assert.equal(q('https://c.example/x/index.m3u8', 'FHD 1080P', 3), '1080p');
    assert.equal(q('https://c.example/x/index.m3u8', 'UHD', 0), '4K');
    assert.equal(q('https://c.example/x/index.m3u8', '4K', 0), '4K');
    assert.equal(q('https://c.example/h/480/index_preview_12.m3u8?t=1', '', 3), '480p');
    assert.equal(q('https://c.example/h/999/index.m3u8', '', 2), '720p');
    assert.equal(q('https://c.example/h/index.m3u8', '', 4), '4K');
    assert.equal(q('https://c.example/h/movie_720_x.m3u8', '', 0), '720p');
    assert.equal(q('https://c.example/h/movie.m3u8', '', 0, '2p'), '2p');
    assert.equal(q('https://c.example/h/movie.m3u8', 'HD 1000', 0, '480p'), '480p');
    assert.throws(() => Q.qualityFrom(['nope'], {}), /unknown reader nope/);
});

// ---- M32: codec (multimovies.js:547-553)
test('M32 codec from url, never a drop; x265 url not hevc; stated CODECS first', () => {
    const rule = { pattern: '_h265_' };
    const plain = master([{ w: 1920, h: 1080 }]);
    const cases = [
        [plain, SRC],
        [plain, 'https://bridge.example/h?url=' + encodeURIComponent(SRC)],
        [plain, 'https://cdn.example.net/a/movie.x265.1080p/master.m3u8'],
        [master([{ w: 1280, h: 720, codecs: 'avc1.64001f,mp4a.40.2' }]), SRC],
        [master([{ w: 1280, h: 720, codecs: 'hvc1.1.6.L120,mp4a.40.2' }]), 'https://cdn.example.net/p.m3u8'],
    ];
    for (const [text, url] of cases) {
        const old = mm.streamFromMaster({ url, quality: '1080p', language: 'Hindi' }, text, url);
        assert.equal(MEDIA.codecFromMaster(text, url, rule), old.videoCodec, url);
    }
    assert.equal(MEDIA.codecFromMaster(plain, 'https://cdn.example.net/a/movie.x265.1080p/master.m3u8', rule), null);
    assert.equal(MEDIA.codecFromMaster(plain, SRC, null), null, 'no rule: no url guess');
});

// ---- M33: subtitles from the master, files only (multimovies.js:559-569, 586-588)
test('M33 playlist subtitle left out; vtt and srt kept as the old row lists them', () => {
    const text = master([{ w: 1280, h: 720 }],
        ['#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="te",NAME="Telugu",URI="https://s.example/te.vtt"',
            '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",LANGUAGE="en",NAME="English",URI="https://s.example/en/index.m3u8"',
            '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Hindi",URI="https://s.example/hi.srt"',
            '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",URI="https://w.example/x?url=' + encodeURIComponent('https://s.example/ta.m3u8') + '"',
            '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",URI="https://s.example/kn.vtt"'].join('\n'));
    const old = mm.streamFromMaster({ url: SRC, quality: '720p', language: 'Hindi' }, text, SRC);
    const mine = MEDIA.masterSubtitleFiles(text, SRC, { idPrefix: 'mm-sub' });
    assert.deepEqual(mine, old.subtitles);
    assert.deepEqual(mine.map((s) => s.lang), ['te', 'Hindi', 'Subtitle 3']);
});

// ---- S26 / S28 subtitle answer shape (showsst.js:289-295)
test('S26 answer subtitles: file or url, label or display or lang, numbered ids', () => {
    const shape = { url: ['file', 'url'], lang: ['label', 'display', 'lang'], idPrefix: 'sst-u' };
    const list = [{ label: 'Telugu', file: 'https://s.example/te.vtt' }, null, { display: 'English', url: 'https://s.example/en.srt' }, { label: 'none' }, { lang: 'hi', file: 'https://s.example/hi.vtt' }, { file: 'https://s.example/x.vtt' }];
    assert.deepEqual(MEDIA.answerSubtitles(list, shape), [
        { url: 'https://s.example/te.vtt', lang: 'Telugu', id: 'sst-u-0' },
        { url: 'https://s.example/en.srt', lang: 'English', id: 'sst-u-1' },
        { url: 'https://s.example/hi.vtt', lang: 'hi', id: 'sst-u-2' },
        { url: 'https://s.example/x.vtt', lang: 'Subtitle 4', id: 'sst-u-3' },
    ]);
    assert.deepEqual(MEDIA.answerSubtitles({ error: 'no subtitles found' }, shape), []);
});

// ---- C18: subtitle url and id (castletv.js:297-305)
test('C18 subtitle url and id: spaces to %20, abbreviate or title or Unknown, id by languageId, abbreviate or index', () => {
    const shape = { url: ['url'], urlString: true, spaces: true, lang: ['abbreviate', 'title'], langDefault: 'Unknown', id: ['languageId', 'abbreviate'], idPrefix: 'castle' };
    const list = [
        { url: 'https://s.example/Telugu sub.srt', abbreviate: 'te', languageId: 1037 },
        { url: '', abbreviate: 'en' },
        { url: 'https://s.example/b.srt', title: 'Hindi' },
        { url: 42 },
        { url: 'https://s.example/c.srt' },
    ];
    assert.deepEqual(MEDIA.answerSubtitles(list, shape), [
        { url: 'https://s.example/Telugu%20sub.srt', lang: 'te', id: 'castle-1037' },
        { url: 'https://s.example/b.srt', lang: 'Hindi', id: 'castle-1' },
        { url: 'https://s.example/c.srt', lang: 'Unknown', id: 'castle-2' },
    ]);
});

// ---- M47: duration and its source from evidence already read (multimovies.js:1093-1096, 1205-1206, 1216, 1036-1039)
test('M47 duration and source from mvhd, MPD or a finished media playlist', () => {
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.04,\na.ts\n#EXTINF:5.01,\nb.ts\n#EXT-X-ENDLIST\n';
    const order = ['mp4Head', 'mpd', 'mediaPlaylist'];
    assert.deepEqual(MEDIA.durationFrom(order, { mp4Head: 10234.5 }), { durationSec: 10234.5, durationSource: 'mp4-mvhd' });
    assert.deepEqual(MEDIA.durationFrom(order, { mpd: 9000 }), { durationSec: 9000, durationSource: 'mpd' });
    assert.deepEqual(MEDIA.durationFrom(order, { mediaPlaylist: media }), { durationSec: 11.1, durationSource: 'hls-playlist' });
    assert.equal(MEDIA.durationFrom(order, { mediaPlaylist: media.replace('#EXT-X-ENDLIST\n', '') }), null, 'no ENDLIST: no length');
    assert.equal(MEDIA.durationFrom(order, { mediaPlaylist: master([{ w: 1, h: 1 }]) }), null, 'a master states no length');
    assert.equal(MEDIA.durationFrom(order, { mp4Head: 0 }), null);
    const row = { url: 'x', durationSec: 50 };
    assert.equal(MEDIA.withDuration(row, { durationSec: 9, durationSource: 'mpd' }), row, 'a row length wins');
    assert.deepEqual(MEDIA.withDuration({ url: 'x' }, { durationSec: 9, durationSource: 'mpd' }), { url: 'x', durationSec: 9, durationSource: 'mpd' });
});

// ---- M42: kinds (multimovies.js:926-941, 1287-1293)
test('M42 dash kind counted once per url; hls and mp4 kept; items without url left out', () => {
    const rule = { path: 'kind', as: { hls: 'master', mp4: 'file' } };
    const list = [{ url: 'a', kind: 'hls' }, { url: 'b', kind: 'mp4' }, { url: 'c', kind: 'dash' }, { kind: 'hls' }, null, { url: 'd' }, { url: 'e', kind: 'averyveryverylongkindname' }];
    const r = KIND.splitByKind(list, rule);
    assert.deepEqual(r.items.map((x) => [x.item.url, x.as]), [['a', 'master'], ['b', 'file']]);
    assert.deepEqual(r.unsupported, [{ url: 'c', kind: 'dash' }, { url: 'd', kind: '?' }, { url: 'e', kind: 'averyveryverylon' }]);
    const seen = new Set();
    assert.equal(KIND.newUnsupported(seen, r.unsupported).length, 3);
    assert.equal(KIND.newUnsupported(seen, [{ url: 'c', kind: 'dash' }]).length, 0, 'a second answer listing c counts nothing');
});

// ---- S3, S8, S21: container probe (showsst.js:127-147)
const fakeRes = (bytes, type) => ({ headers: { get: (n) => (n === 'content-type' ? type : null) }, arrayBuffer: async () => Uint8Array.from(Buffer.from(bytes)).buffer });
test('S8 probe matrix: extension, then 16 bytes or content type, else the fallback', async () => {
    const asked = [];
    const probe = (url, res, fallback = 'hls') => KIND.probeContainer(url, { 'User-Agent': 'UA' }, {
        fallback, timeoutMs: 1000, fetchImpl: async (u, o) => { asked.push(o.headers.Range); return res; },
    });
    assert.equal(await probe('https://h.example/a.m3u8?x=1', null), 'hls');
    assert.equal(await probe('https://h.example/a.MKV', null), 'mp4');
    assert.equal(asked.length, 0, 'an extension needs no read');
    assert.equal(await probe('https://h.example/api?d=1', fakeRes('#EXTM3U\n#EXT', '')), 'hls');
    assert.equal(await probe('https://h.example/api?d=1', fakeRes('\0\0\0\x18ftypmp42', '')), 'mp4');
    assert.equal(await probe('https://h.example/api?d=1', fakeRes('xx', 'application/vnd.apple.mpegurl')), 'hls');
    assert.equal(await probe('https://h.example/api?d=1', fakeRes('xx', 'video/mp4')), 'mp4');
    assert.equal(await probe('https://h.example/api?d=1', fakeRes('xx', 'video/x-matroska')), 'mkv');
    assert.equal(await probe('https://h.example/api?d=1', fakeRes('<html>', 'text/html'), 'mp4'), 'mp4');
    assert.deepEqual([...new Set(asked)], ['bytes=0-15']);
});

test('S3 probe hang falls back (real hanging server)', async () => {
    const server = http.createServer(() => { /* never answers */ });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const logs = [];
    try {
        const t0 = Date.now();
        const kind = await KIND.probeContainer(`http://127.0.0.1:${server.address().port}/api?d=1`, {}, { fallback: 'mp4', timeoutMs: 150, fetchImpl: fetch, log: (m) => logs.push(m) });
        assert.equal(kind, 'mp4');
        assert.ok(Date.now() - t0 < 2000);
        assert.match(logs[0], /container probe failed: .*; assuming mp4/);
    } finally { server.closeAllConnections(); server.close(); }
});

// ---- S11: url suffix (showsst.js:178-180)
test('S11 suffix on file row only', () => {
    assert.equal(KIND.fileUrlSuffix('https://h.example/api?d=1', 'mp4'), 'https://h.example/api?d=1#.mp4');
    assert.equal(KIND.fileUrlSuffix('https://h.example/api?d=1', 'mkv'), 'https://h.example/api?d=1#.mkv');
    assert.equal(KIND.fileUrlSuffix('https://h.example/a.m3u8', 'hls'), 'https://h.example/a.m3u8');
});

// ---- S19: HEVC drop (showsst.js:309-315)
test('S19 all hevc: one Auto row from the source url; some hevc: dropped and counted', () => {
    const rule = { codecs: ['hevc'], path: 'codec', allDroppedRow: 'sourceUrl' };
    const single = { url: 'https://h.example/src', quality: '1080p' };
    const all = PICK.dropCodecs([{ url: 'a', codec: 'hevc', quality: '1080p' }, { url: 'b', codec: 'hevc', quality: '720p' }], single, rule);
    assert.deepEqual(all, { files: [{ url: 'https://h.example/src', quality: 'Auto' }], dropped: 2 });
    const some = PICK.dropCodecs([{ url: 'a', codec: 'hevc', quality: '1080p' }, { url: 'b', codec: 'h264' }, { codec: 'h264' }], single, rule);
    assert.deepEqual(some, { files: [{ url: 'b', quality: 'Auto' }], dropped: 1 });
    assert.deepEqual(PICK.dropCodecs(undefined, single, rule), { files: [single], dropped: 0 });
    assert.deepEqual(PICK.dropCodecs([{ url: 'a', codec: 'hevc' }], single, { codecs: ['hevc'] }).files, [], 'without allDroppedRow nothing stays');
});

// ---- C14: one row per url (castletv.js:309-361)
test('C14 metadata-only entries give the videoUrl row; same url keeps the highest resolution', () => {
    const rank = (v) => Number(v.resolution) || 0;
    const meta = [{ resolution: 3, size: 1 }, { resolution: 2, size: 2 }];
    assert.deepEqual(PICK.filesOfAnswer(meta, 'https://c.example/v.m3u8', rank), [{ entry: null, url: 'https://c.example/v.m3u8' }]);
    assert.deepEqual(PICK.filesOfAnswer([], null, rank), []);
    const e1 = { url: 'u1', resolution: 1 }; const e2 = { url: 'u1', resolution: 3 }; const e3 = { url: 'u2', resolution: 2 }; const e4 = { url: 'u1', resolution: 3, size: 9 };
    assert.deepEqual(PICK.filesOfAnswer([e1, e3, e2, e4], 'x', rank), [{ entry: e2, url: 'u1' }, { entry: e3, url: 'u2' }]);
});

// ---- C17: gates (castletv.js:254-278, 784-787)
test('C17 all gated not listed; a playable or no-url drop keeps it listed', () => {
    const rule = { flags: ['permissionDenied', 'isPreview'], urlPattern: '/index_preview_\\d+\\.m3u8', urls: ['videoUrl', 'videos[].url'] };
    assert.equal(PICK.gateOf({ permissionDenied: true, isPreview: true }, rule), 'permissionDenied');
    assert.equal(PICK.gateOf({ isPreview: true }, rule), 'isPreview');
    assert.equal(PICK.gateOf({ videoUrl: 'https://c.example/480/index_preview_3.m3u8', videos: [{ url: 'https://c.example/480/index_preview_9.m3u8' }, { size: 1 }] }, rule), 'preview-url');
    assert.equal(PICK.gateOf({ videoUrl: 'https://c.example/480/index_preview_3.m3u8', videos: [{ url: 'https://c.example/1080/index.m3u8' }] }, rule), null);
    assert.equal(PICK.gateOf({}, rule), null);
    assert.equal(PICK.allGated(0, ['isPreview', 'preview-url', 'isPreview'], ['isPreview', 'permissionDenied', 'preview-url']), true);
    assert.equal(PICK.allGated(0, ['isPreview', 'no-url'], ['isPreview', 'permissionDenied', 'preview-url']), false);
    assert.equal(PICK.allGated(1, ['isPreview'], ['isPreview']), false);
    assert.equal(PICK.allGated(0, [], ['isPreview']), false);
});

// ---- C19: same file, rotating suffix (castletv.js:366-375, 722-748)
test('C19 same file different suffix grouped; languages joined in order', () => {
    const rule = { key: 'pathNoQuery', suffixPattern: '(_\\d+)\\.m3u8$' };
    assert.equal(PICK.sameFileKey('https://a.example/h/480/index_preview_123.m3u8?sig=1', rule), '/h/480/index_preview.m3u8');
    assert.equal(PICK.sameFileKey('https://b.example/h/480/index_preview_999.m3u8?sig=2', rule), '/h/480/index_preview.m3u8');
    assert.equal(PICK.sameFileKey('https://b.example/h/480/index.m3u8', rule), '/h/480/index.m3u8');
    const items = [
        { url: 'https://a.example/h/1/index_1.m3u8?s=1', lang: 'Telugu' },
        { url: 'https://a.example/h/2/index_1.m3u8', lang: 'Hindi' },
        { url: 'https://a.example/h/1/index_2.m3u8?s=2', lang: 'Tamil' },
        { url: 'https://a.example/h/1/index_3.m3u8?s=3', lang: 'Telugu' },
    ];
    const g = PICK.groupSameFile(items, (i) => PICK.sameFileKey(i.url, rule), (i) => i.lang);
    assert.deepEqual(g.map((x) => [x.first.url, x.labels]), [[items[0].url, ['Telugu', 'Tamil']], [items[1].url, ['Hindi']]]);
});

// ---- M20: same file on two servers (multimovies.js:306-312, 1294-1298)
test('M20 same file two servers: first kept as variant', () => {
    const a = { url: 'https://p.example/x?url=' + encodeURIComponent('https://s.example/v/1234567890_720/master.m3u8?sig=a'), server: 'orion' };
    const b = { url: 'https://s.example/v/1234567890_720/master.m3u8?sig=b', server: 'luna' };
    const c = { url: 'https://s.example/v/other/master.m3u8?sig=c', server: 'luna' };
    const g = PICK.groupSameFile([a, b, c], (i) => PICK.sameFileKey(i.url, { key: 'sourceKey' }));
    assert.deepEqual(g.map((x) => [x.key, x.first.server]), [['1234567890', 'orion'], ['s.example/v/other/master.m3u8', 'luna']]);
    for (const it of [a, b, c]) assert.equal(PICK.sameFileKey(it.url, { key: 'sourceKey' }), mm.masterKey(it.url));
    assert.throws(() => PICK.sameFileKey('x', { key: 'nope' }), /unknown key nope/);
});

// ---- C6: keep-alive (castletv.js:46-56; DESIGN 5.1)
test('C6 keep-alive only via flag, rows only; a record Connection header is refused', () => {
    const rec = { 'User-Agent': 'UA', Accept: 'video/*', 'Accept-Language': 'en-US,en;q=0.9', 'Accept-Encoding': 'identity', 'Sec-Fetch-Dest': 'video', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Site': 'cross-site', DNT: '1' };
    const row = HEAD.withKeepAlive(HEAD.rowHeaders(rec), { keepAliveConnection: true });
    assert.equal(row.Connection, 'keep-alive');
    assert.equal(Object.keys(row).length, 9);
    assert.equal(HEAD.withKeepAlive(HEAD.rowHeaders(rec), {}).Connection, undefined);
    assert.equal(HEAD.withKeepAlive(HEAD.rowHeaders(rec), { keepAliveConnection: 'yes' }).Connection, undefined);
    for (const name of ['Connection', 'connection', 'Keep-Alive', 'Transfer-Encoding']) {
        assert.throws(() => HEAD.rowHeaders({ ...rec, [name]: 'x' }), /may not be set by a record/);
    }
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`X-H${i}`, 'v']));
    assert.throws(() => HEAD.rowHeaders(eleven), /at most 10/);
});

// ---- M46 (route part) and S18: neutral route entries over the unchanged helpers
test('M46 MPD route row master: route url, one Audio rendition, MPD video codec', () => {
    // The route accepts one fixed host and three signed params (mmDash.js:25-26), so the test uses that host.
    const mpdUrl = 'https://sacdn.hakunaymatata.com/dash/1234567890_1080_h265_956/index.mpd?Policy=p&Signature=s&Key-Pair-Id=k';
    const parsed = {
        duration: 9000,
        reps: [
            { id: 'v1', kind: 'video', bandwidth: 4000000, width: 1920, height: 1080, codecs: 'hev1.1.6.L120.90' },
            { id: 'a1', kind: 'audio', bandwidth: 128000, lang: 'tel', codecs: 'mp4a.40.2' },
        ],
    };
    const url = mpdRoute.masterUrl('https://api.example', mpdUrl, 'Telugu');
    const direct = require('../lib/media/mmDash').masterUrlFor('https://api.example', mpdUrl, 'Telugu');
    assert.equal(url, direct);
    assert.match(url, /^https:\/\/api\.example\/mm\/hls\/1234567890\/master\.m3u8\?s=.*&l=Telugu/);
    assert.equal(mpdRoute.masterUrl('https://api.example', mpdUrl.replace('&Signature=s', ''), 'Telugu'), null, 'an unsigned MPD gives no route');
    const text = mpdRoute.routeMaster(parsed, url);
    assert.match(text, /^https:\/\/api\.example\/mm\/hls\/1234567890\/v1\.m3u8$/m);
    assert.match(text, /#EXT-X-MEDIA:TYPE=AUDIO[^\n]*NAME="Audio"/);
    assert.doesNotMatch(text, /LANGUAGE=/);
    assert.equal(mpdRoute.statedVideoCodec(parsed), 'hevc');
    assert.equal(mpdRoute.statedVideoCodec({ reps: [] }), null);
});

test('S18 inline route: names are the caller pattern on a safe base rule; the text is served from the route', () => {
    const text = '#EXTM3U\n#EXTINF:6,\nhttps://seg.example/a.ts\n#EXT-X-ENDLIST\n';
    assert.equal(inlineRoute.usable(text), true);
    assert.equal(inlineRoute.usable('#EXTM3U\n#EXTINF:6,\n/rel/a.ts\n'), false, 'relative segment urls cannot be served');
    const where = { scope: 'rec-a', tmdbId: '1737773', mediaType: 'movie', variant: 'x12' };
    assert.match(inlineRoute.urlFor(where, text, 'https://api.example/', { names: 'x[0-9]{1,2}|default' }), /^https:\/\/api\.example\/media\/inline\/rec-a~movie-1737773-x12\.m3u8$/);
    assert.equal(inlineRoute.urlFor({ ...where, variant: 's1' }, text, 'https://api.example', { names: 'x[0-9]{1,2}' }), null, 'a name outside the caller pattern');
    assert.equal(inlineRoute.urlFor({ ...where, variant: '../x' }, text, 'https://api.example', { names: '.*' }), null, 'the safe base rule holds whatever the pattern');
    assert.equal(inlineRoute.urlFor({ ...where, scope: 'Bad Scope' }, text, 'https://api.example', { names: '.*' }), null);
    assert.throws(() => inlineRoute.namesRule('x'.repeat(81)), /1 to 80/);
    assert.deepEqual(inlineRoute.parseName('rec-a~tv-9-1-2-default'), { scope: 'rec-a', mediaType: 'tv', tmdbId: '9', season: 1, episode: 2, variant: 'default' });
    assert.equal(inlineRoute.parseName('rec-a~tv-9-default'), null, 'tv needs season and episode');
    inlineRoute._clear();
});

// ---- Part B through the real engine flow (steps/4rows.js loaded from the step folder, a real local server) ----
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const quiet = async (fn) => { const log = console.log; const lines = []; console.log = (...a) => lines.push(a.join(' ')); try { return await fn(); } finally { console.log = log; } };
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const ENGINE3 = { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {} };
const rec4 = (id, source) => ({ id, label: id, type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [], source: { ...ENGINE3, ...source } });

/** A real local server: routes(host, path) gives { status, body, delayMs, type } or 'hang'. The read maps https://<host> to it. */
async function localSource(routes) {
    const open = new Set();
    const srv = http.createServer((req, res) => {
        open.add(res);
        res.on('close', () => open.delete(res));
        const r = routes(req.headers['x-host'] || req.headers.host, req.url, req);
        if (r === 'hang') return;
        setTimeout(() => {
            if (res.destroyed) return;
            res.writeHead(r.status || 200, r.type ? { 'content-type': r.type } : {});
            res.end(Buffer.isBuffer(r.body) || typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
        }, r.delayMs || 0);
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const seen = [];
    const probes = [];
    const read = async (url, o = {}) => {
        seen.push(url);
        if (o.bytes && o.maxBytes === 16) probes.push(url);
        const u = new URL(url);
        const signals = [AbortSignal.timeout(o.timeoutMs || 1500), ...(o.signal ? [o.signal] : []), ...(o.cancel ? [o.cancel] : [])];
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.any(signals) });
        if (o.bytes) return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()).subarray(0, o.maxBytes || Infinity), retryAfter: null, url };
        return { status: r.status, text: await r.text(), retryAfter: r.headers.get('retry-after'), url };
    };
    // deps.fetch (P0B C2) to the same server: a web Response with its headers. A Range of the first 16 bytes is a probe.
    read.fetch = async (url, o = {}) => {
        seen.push(url);
        const h = o.headers || {};
        if (/^bytes=0-15$/.test(String(h.Range || ''))) probes.push(url);
        const u = new URL(url);
        return fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { method: o.method || 'GET', headers: { ...h, 'x-host': u.hostname }, signal: o.signal });
    };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, seen, probes, close, port };
}
const depsOf = (read, extra = {}) => ({ read, fetch: read.fetch, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {},
    verifyBytes: async () => ({ ok: true }), ...extra });
const answerOf = (masters) => ({ status: 200, body: { data: { id: '9041', masters } } });
const masterRec = (id, extra = {}) => rec4(id, { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url', language: 'language' }, ...extra });
const resolveWith = (rec, deps) => quiet(() => jsonSource.create(rec, { deps }).resolveTitle('9041', 'movie'));

test('flow: the rows part loads from the step folder and checks its own keys', () => {
    assert.ok(STEPS.parts().some((p) => p.name === 'rows'), STEPS.parts().map((p) => p.name).join(','));
    assert.equal(errorOf(masterRec('fx4-rows-chk', { playback: { headers: { Referer: 'https://front.example/' }, keepAliveConnection: true } })), null);
    assert.match(errorOf(masterRec('fx4-rows-chk', { playback: { headers: { Connection: 'keep-alive' } } })), /source\.playback\.headers\.Connection: set by keepAliveConnection only/);
    assert.match(errorOf(masterRec('fx4-rows-chk', { playback: { keepAliveConnection: 'yes' } })), /keepAliveConnection: true or false/);
    assert.match(errorOf(masterRec('fx4-rows-chk', { fields: { list: 'masters', url: 'url', qualityFrom: ['nope'] } })), /source\.fields\.qualityFrom/);
    assert.match(errorOf(masterRec('fx4-rows-chk', { pick: { item: 'data', titleId: 'id', sameFile: { key: 'host' } } })), /source\.pick\.sameFile/);
    assert.match(errorOf(masterRec('fx4-rows-chk', { media: { containerProbe: { timeoutMs: 5 } } })), /source\.media\.containerProbe/);
    assert.match(errorOf(masterRec('fx4-rows-chk', { media: { route: { inline: true } } })), /source\.media\.route/);
});

const LETTERBOX = ['#EXTM3U',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="https://media.example/subs/en.vtt"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Telugu",LANGUAGE="te",URI="https://media.example/subs/te.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x800,SUBTITLES="s"', 'v0.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x534,SUBTITLES="s"', 'v1.m3u8'].join('\n');

test('flow M30 M32 M33 S6 C6: master rows take width-first quality, codec from url, file subtitles only, record headers and keep-alive', async () => {
    const src = await localSource((host, p) => (host === 'media.example' ? { body: LETTERBOX } : answerOf([{ url: 'https://media.example/a/1234_1080_h265_956/master.m3u8', language: 'Telugu' }])));
    try {
        const rec = masterRec('fx4-rows-master', { fields: { list: 'masters', url: 'url', language: 'language', qualityFrom: ['width', 'field'], codecPattern: { pattern: '_h265_', codec: 'hevc' } },
            subtitles: { fromMasterFiles: { idPrefix: 'mm' } }, playback: { headers: { Referer: 'https://front.example/', 'User-Agent': 'UA1' }, keepAliveConnection: true } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.equal(rows.length, 1);
        const r = rows[0];
        assert.equal(r.quality, '1080p', 'letterboxed 1920x800 stays 1080p (M30)');
        assert.equal(r.videoCodec, 'hevc', 'codec from the url when the master states none (M32)');
        assert.deepEqual(r.subtitles.map((x) => x.url), ['https://media.example/subs/en.vtt'], 'a playlist subtitle is left out (M33)');
        assert.deepEqual(r.headers, { Referer: 'https://front.example/', 'User-Agent': 'UA1', Connection: 'keep-alive' }, 'S6 headers, C6 keep-alive on the row');
        assert.deepEqual(r.languages, ['Telugu']);
        // Without the flag no Connection header (C6), and the request headers never carry it.
        const rows2 = await resolveWith(masterRec('fx4-rows-master2', { playback: { headers: { Referer: 'https://front.example/' } } }), depsOf(src.read));
        assert.deepEqual(rows2[0].headers, { Referer: 'https://front.example/' });
    } finally { await src.close(); }
});

test('flow: qualityFrom width then field: a 3840 wide master is 2160p; a master with no size takes the quality its answer entry lists', async () => {
    const UHD = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=3840x1600', 'v0.m3u8'].join('\n');
    const NORES = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=2000000', 'v0.m3u8'].join('\n');
    const src = await localSource((host, p) => (host === 'media.example' ? { body: p.startsWith('/uhd/') ? UHD : NORES }
        : answerOf([{ url: 'https://media.example/uhd/master.m3u8', language: 'Telugu', kind: 'hls', quality: '1080p' },
            { url: 'https://media.example/nores/master.m3u8', language: 'Telugu', kind: 'hls', quality: '480p' }])));
    try {
        const rec = masterRec('fx4-rows-qlisted', { fields: { list: 'masters', url: 'url', language: 'language', qualityFrom: ['width', 'field'], fileEntries: { kind: 'kind', kinds: ['mp4'], quality: 'quality' } } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        const by = Object.fromEntries(rows.map((r) => [new URL(r.url).pathname.split('/')[1], r.quality]));
        assert.deepEqual(by, { uhd: '2160p', nores: '480p' });
    } finally { await src.close(); }
});

const MEDIA_PL = ['#EXTM3U', '#EXT-X-TARGETDURATION:10', '#EXTINF:10.0,', 's0.ts', '#EXTINF:10.0,', 's1.ts', '#EXTINF:4.25,', 's2.ts', '#EXT-X-ENDLIST'].join('\n');
test('flow M47: a finished one-level playlist gives the row its length and source', async () => {
    const src = await localSource((host) => (host === 'media.example' ? { body: MEDIA_PL } : answerOf([{ url: 'https://media.example/one/index.m3u8', language: 'Telugu' }])));
    try {
        const rec = masterRec('fx4-rows-dur', { fields: { list: 'masters', url: 'url', language: 'language', durationFrom: ['mediaPlaylist'] }, media: { mediaPlaylistRow: true } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.equal(rows.length, 1);
        assert.equal(rows[0].durationSec, 24.3);
        assert.equal(rows[0].durationSource, 'hls-playlist');
    } finally { await src.close(); }
});

// A reader with safeFetch.read's size rule: text over maxBytes fails (ETOOBIG), or with cut is cut at a whole line.
const sizeLimited = (read) => {
    const safe = require('../lib/providers/safeFetch');
    const r = async (url, o = {}) => {
        const res = await read(url, o);
        if (o.bytes || typeof res.text !== 'string' || !o.maxBytes) return res;
        const buf = Buffer.from(res.text, 'utf8');
        if (buf.length <= o.maxBytes) return res;
        if (o.cut) return { ...res, text: safe.cutText(buf, o.maxBytes), cut: true };
        throw Object.assign(new Error(`answer larger than ${o.maxBytes} bytes`), { code: 'ETOOBIG' });
    };
    r.fetch = read.fetch;
    return r;
};
// A long media playlist of about `bytes` bytes: 6 s segments, finished (ENDLIST).
const longPlaylist = (bytes) => {
    const seg = (i) => `#EXTINF:6.000000,\nhttps://seg.example/long/film/part-${String(i).padStart(7, '0')}.ts\n`;
    const n = Math.ceil(bytes / seg(0).length);
    return { text: `#EXTM3U\n#EXT-X-TARGETDURATION:6\n${Array.from({ length: n }, (_, i) => seg(i)).join('')}#EXT-X-ENDLIST\n`, seconds: n * 6 };
};
test('flow M48: a playlist up to 4 MiB is read whole with its length; past 4 MiB the row stays without a length', async () => {
    let pl = longPlaylist(1.5 * 1024 * 1024);
    const src = await localSource((host) => (host === 'media.example' ? { body: pl.text } : answerOf([{ url: 'https://media.example/one/index.m3u8', language: 'Telugu' }])));
    try {
        const rec = (id) => masterRec(id, { fields: { list: 'masters', url: 'url', language: 'language', durationFrom: ['mediaPlaylist'] }, media: { mediaPlaylistRow: true } });
        assert.ok(Buffer.byteLength(pl.text) > 1024 * 1024 && Buffer.byteLength(pl.text) < 4 * 1024 * 1024);
        let rows = await resolveWith(rec('fx4-rows-big1'), depsOf(sizeLimited(src.read)));
        assert.equal(rows.length, 1, 'a 1.5 MiB playlist keeps its row');
        assert.equal(rows[0].durationSec, pl.seconds);
        pl = longPlaylist(5 * 1024 * 1024);
        rows = await resolveWith(rec('fx4-rows-big2'), depsOf(sizeLimited(src.read)));
        assert.equal(rows.length, 1, 'a 5 MiB playlist keeps its row');
        assert.ok(!(rows[0].durationSec > 0), `no length from a cut playlist (got ${rows[0].durationSec})`);
    } finally { await src.close(); }
});

test('flow M49: a length read of a cut playlist (read.cut) is unknown, never a wrong film', async () => {
    const tagged = require('../lib/media/masterRow');
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nhttps://media.example/v/720.m3u8\n';
    const part = longPlaylist(64 * 1024).text.replace('#EXT-X-ENDLIST\n', '');
    const rc = await tagged.runtimeCheck(master, 'https://media.example/m.m3u8', 150, async () => ({ status: 200, text: part, cut: true }));
    assert.deepEqual(rc, { verdict: 'unknown', seconds: null });
});

test('flow M20 C19: rows of one file are joined; first kept, or first with the languages in order', async () => {
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
    const list = [{ url: 'https://media.example/f/abc~x1.m3u8?t=1', language: 'Telugu' }, { url: 'https://media.example/f/abc~x2.m3u8?t=2', language: 'Tamil' },
        { url: 'https://media.example/f/other.m3u8', language: 'Hindi' }];
    const src = await localSource((host) => (host === 'media.example' ? { body: MASTER } : answerOf(list)));
    try {
        const base = (sameFile) => masterRec(`fx4-rows-same-${sameFile.join}`, { pick: { item: 'data', titleId: 'id', sameFile } });
        const rule = { key: 'pathNoQuery', suffixPattern: '(~x\\d+)\\.m3u8$' };
        const first = await resolveWith(base({ ...rule, join: 'first' }), depsOf(src.read));
        assert.equal(first.length, 2);
        assert.deepEqual(first.map((r) => r.languages), [['Telugu'], ['Hindi']]);
        const joined = await resolveWith(base({ ...rule, join: 'languages' }), depsOf(src.read));
        assert.deepEqual(joined.map((r) => r.languages), [['Telugu', 'Tamil'], ['Hindi']]);
        // Without the key every row stays.
        assert.equal((await resolveWith(masterRec('fx4-rows-same-none'), depsOf(src.read))).length, 3);
    } finally { await src.close(); }
});

const MPD_TEXT = '<?xml version="1.0"?><MPD type="static" mediaPresentationDuration="PT2H30M0S"><Period>'
    + '<AdaptationSet contentType="video" mimeType="video/mp4"><SegmentTemplate timescale="1000" duration="4000" startNumber="1" media="v_$Number$.m4s" initialization="v_init.mp4"/>'
    + '<Representation id="v1" bandwidth="4000000" width="1920" height="1080" codecs="hev1.1.6.L120.90"/></AdaptationSet>'
    + '<AdaptationSet contentType="audio" mimeType="audio/mp4" lang="tam"><SegmentTemplate timescale="1000" duration="4000" startNumber="1" media="a_$Number$.m4s" initialization="a_init.mp4"/>'
    + '<Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/></AdaptationSet></Period></MPD>';
test('flow M46: a signed MPD gets the route row from the plan (no master read, no byte check); the MPD tag is not used', async () => {
    const mpdUrl = 'https://sacdn.hakunaymatata.com/dash/1234567890_1080_h265_956/index.mpd?Policy=p&Signature=s&Key-Pair-Id=k';
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
    const src = await localSource((host) => (host === 'sacdn.hakunaymatata.com' ? { body: MPD_TEXT } : host === 'media.example' ? { body: MASTER }
        : answerOf([{ url: mpdUrl, language: 'Telugu' }, { url: 'https://media.example/b.m3u8', language: 'Telugu' }])));
    const verified = [];
    // A stand-in for part C: the plan on each link (Telugu for the MPD although the MPD says tam).
    const planPart = { name: 'planProbe', owns: ['sources.planProbe'], checkKeys() {}, settingsOf: (s) => (s.sources && s.sources.planProbe ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => { for (const l of found.links) l.plan = { language: 'Telugu', drop: false, reason: null }; return found; } } };
    const rowsPart = STEPS.parts().find((p) => p.name === 'rows');
    const undo = STEPS._use([planPart, rowsPart]);
    try {
        const rec = masterRec('fx4-rows-mpd', { media: { route: { mpdToHls: true } }, sources: { planProbe: 1 } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read, { verifyBytes: async (row) => { verified.push(row.url); return { ok: true }; } }));
        const route = rows.find((r) => /\/mm\/hls\/1234567890\/master\.m3u8/.test(r.url));
        assert.ok(route, rows.map((r) => r.url).join(' '));
        assert.deepEqual(route.languages, ['Telugu']);
        assert.match(route.url, /&l=Telugu/);
        assert.equal(route.videoCodec, 'hevc');
        assert.equal(route.dashDirect, true);
        // The route's one untagged rendition carries the plan's language, and it can be switched (old dashJob: streamFromMaster stamp, selectable).
        assert.equal(route.audio.length, 1);
        assert.equal(route.audio[0].language, 'Telugu');
        assert.equal(route.selectableAudio, true);
        assert.deepEqual(route.headers, {});
        assert.deepEqual(src.seen.filter((u) => u.includes('sacdn')), [mpdUrl], 'the MPD is read once, no master read of it');
        assert.ok(!verified.some((u) => u.includes('/mm/hls/')), 'no byte check on the route row');
    } finally { undo(); await src.close(); }
});

test('flow M5: a master that hangs past media.timeoutMs fails alone; the other row comes back', async () => {
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
    const src = await localSource((host, p) => (host === 'media.example' ? (p.startsWith('/hang') ? 'hang' : { body: MASTER })
        : answerOf([{ url: 'https://media.example/hang/master.m3u8', language: 'Telugu' }, { url: 'https://media.example/ok/master.m3u8', language: 'Tamil' }])));
    try {
        const rec = masterRec('fx4-rows-hang', { media: { timeoutMs: 500 }, playback: { headers: {} } });
        assert.equal(errorOf(rec), null);
        const t0 = Date.now();
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.url), ['https://media.example/ok/master.m3u8']);
        assert.ok(Date.now() - t0 < 1450, `took ${Date.now() - t0} ms`);
    } finally { await src.close(); }
});

const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(4)]);
test('flow M38 S8 S11 S21: one 16-byte probe per source on its first row; every file row of the source takes that kind and the suffix', async () => {
    const files = [{ url: 'https://media.example/f/noext?x=1', quality: '1080', language: 'Telugu' }, { url: 'https://media.example/f/b.mkv', quality: '720', language: 'Tamil' },
        { url: 'https://media.example/hang/c', quality: '480', language: 'Hindi' }];
    const src = await localSource((host, p) => (host === 'media.example' ? (p.startsWith('/hang') ? 'hang' : { status: 206, body: MP4_HEAD })
        : { body: { id: '9041', files } }));
    try {
        const rec = rec4('fx4-rows-file', { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}' } }], pick: { item: '', titleId: 'id' },
            output: 'files', fields: { list: 'files', url: 'url', quality: 'quality', language: 'language' }, media: { containerProbe: { timeoutMs: 300, fallback: 'mkv', urlSuffix: true } } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        const by = Object.fromEntries(rows.map((r) => [r.languages[0], r]));
        assert.equal(by.Telugu.container, 'mp4', '16 bytes: ftyp (S8)');
        assert.equal(by.Telugu.url, 'https://media.example/f/noext?x=1#.mp4', 'suffix on the file row (S11)');
        assert.equal(by.Telugu.quality, '1080p', 'file quality from the listed height (M38)');
        assert.equal(by.Tamil.container, 'mp4');
        assert.equal(by.Hindi.container, 'mp4', 'the source kind, no read of its own (old showsst.js:325-330)');
        assert.deepEqual(src.probes, ['https://media.example/f/noext?x=1'], 'one probe per source (S21)');
    } finally { await src.close(); }
});

test('flow S26: answer subtitles reach every row within finish.subtitles.waitMs; a later answer adds none (engine key, rows part on)', async () => {
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
    let subsDelay = 50;
    const src = await localSource((host, p) => (host === 'media.example' ? { body: MASTER }
        : p.startsWith('/subs/') ? { delayMs: subsDelay, body: { subs: [{ file: 'https://subs.example/te.vtt', label: 'Telugu' }] } }
            : answerOf([{ url: 'https://media.example/a.m3u8', language: 'Telugu' }])));
    try {
        const rec = masterRec('fx4-rows-subs', { subtitles: { request: { url: { movie: '{base}/subs/{tmdb}' } }, list: 'subs', url: ['file'], language: ['label'] },
            finish: { subtitles: { waitMs: 400 } }, playback: { headers: {} } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows[0].subtitles.map((x) => x.url), ['https://subs.example/te.vtt']);
        subsDelay = 1200;
        const late = await resolveWith({ ...rec, id: 'fx4-rows-subs2' }, depsOf(src.read));
        assert.deepEqual(late[0].subtitles || [], []);
    } finally { await src.close(); }
});

// ---- Round 3 (on w4-join1, all four parts loaded): the open rows through the real flow ----
// fields.files builds each row from the answer item without a read (P0B B1 link.rowWait, C3 found.item).
const express = require('express');
const PLAYLIST = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://seg.example/a.ts\n#EXT-X-ENDLIST\n';
const itemRec = (id, extra = {}, ask = ['x12']) => rec4(id, { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}?src={v.src}' } }],
    pick: { item: 'source', titleId: 'id' }, output: 'master', fields: { url: 'url' }, sources: { mode: 'all', askEach: { as: 'src', list: ask, fromStep: 'answer' } }, ...extra });
const sourceAnswer = (source, extra = {}) => ({ status: 200, body: { source: { id: '9041', ...source }, ...extra } });
const FILES = { path: 'qualities', url: 'url', quality: 'quality', codec: 'codec', else: 'url', height: 'h', qualityDefault: '1080p' };
const allParts = () => STEPS.parts().map((p) => p.name).join(',');

test('flow S18: the answer playlist plays from the inline route for a general ask name; a name outside the pattern plays the stated url', async () => {
    assert.equal(allParts(), 'asks,catalogue,proof,rows');
    const src = await localSource(() => sourceAnswer({ url: 'https://media.example/src.m3u8', manifest: PLAYLIST }));
    const app = express();
    inlineRoute.registerRoutes(app);
    const srv = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
    try {
        const rec = itemRec('fx4-rows-inline', { fields: { url: 'url', files: FILES }, media: { route: { inlinePlaylist: { path: 'manifest', names: 'x[0-9]{1,2}|default' } } } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.equal(rows.length, 1);
        assert.match(rows[0].url, /\/media\/inline\/fx4-rows-inline~movie-9041-x12\.m3u8$/);
        assert.equal(rows[0].container, 'hls');
        assert.equal(rows[0].quality, 'Auto');
        const served = await fetch(`http://127.0.0.1:${srv.address().port}${new URL(rows[0].url).pathname}`);
        assert.equal(served.status, 200);
        assert.equal(await served.text(), PLAYLIST);
        // The caller's pattern refuses the name: the stated url plays, still 'Auto' (the answer stated a playlist).
        const other = await resolveWith(itemRec('fx4-rows-inline2', { fields: { url: 'url', files: FILES }, media: { route: { inlinePlaylist: { path: 'manifest', names: 's[0-9]' } } } }), depsOf(src.read));
        assert.deepEqual(other.map((r) => [r.url, r.quality]), [['https://media.example/src.m3u8', 'Auto']]);
        assert.match(errorOf(itemRec('fx4-rows-inline3', { media: { route: { inlinePlaylist: { path: 'manifest', names: '(' } } } })), /source\.media\.route/);
    } finally { inlineRoute._clear(); srv.close(); await src.close(); }
});

test('flow S19: listed qualities of a dropped codec give no row; all dropped = one Auto row from the stated url', async () => {
    let qualities = [];
    const src = await localSource(() => sourceAnswer({ url: 'https://media.example/src', qualities }));
    try {
        const rec = itemRec('fx4-rows-hevc', { fields: { url: 'url', files: FILES }, pick: { item: 'source', titleId: 'id', dropCodecs: { codecs: ['hevc'], path: 'codec', allDroppedRow: 'sourceUrl' } } });
        assert.equal(errorOf(rec), null);
        qualities = [{ url: 'https://media.example/q1080.mp4', quality: '1080p', codec: 'hevc' }, { url: 'https://media.example/q720.mp4', quality: '720p', codec: 'h264' }];
        let rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows.map((r) => [r.url, r.quality, r.videoCodec]), [['https://media.example/q720.mp4', '720p', 'avc']]);
        qualities = [{ url: 'https://media.example/q1080.mp4', quality: '1080p', codec: 'hevc' }, { url: 'https://media.example/q720.mp4', quality: '720p', codec: 'hevc' }];
        rows = await resolveWith({ ...rec, id: 'fx4-rows-hevc2' }, depsOf(src.read));
        assert.deepEqual(rows.map((r) => [r.url, r.quality]), [['https://media.example/src', 'Auto']]);
        assert.match(errorOf(itemRec('fx4-rows-hevc3', { pick: { item: 'source', titleId: 'id', dropCodecs: { codecs: ['hevc'] } } })), /dropCodecs: needs fields\.files/);
    } finally { await src.close(); }
});

test('flow S20: one stated url is 1080p; a stated height lifts an Auto row (h=720 is 720p, h=1012 is 1080p); a list is not lifted', async () => {
    let source = { url: 'https://media.example/one' };
    const src = await localSource(() => sourceAnswer(source));
    try {
        const route = { inlinePlaylist: { path: 'manifest', names: 'x[0-9]{1,2}' } };
        const run = async (id) => (await resolveWith(itemRec(id, { fields: { url: 'url', files: FILES }, media: { route } }), depsOf(src.read))).map((r) => r.quality);
        assert.deepEqual(await run('fx4-rows-h0'), ['1080p']);
        source = { url: 'https://media.example/one', manifest: 'not a playlist', h: 720 };
        assert.deepEqual(await run('fx4-rows-h1'), ['720p'], 'Auto (a stated playlist) lifted by h');
        source = { url: 'https://media.example/one', qualities: [{ url: 'https://media.example/a.mp4' }], h: 1012 };
        assert.deepEqual(await run('fx4-rows-h2'), ['1080p'], 'one listed Auto quality lifted by h');
        source = { url: 'https://media.example/one', qualities: [{ url: 'https://media.example/a.mp4' }, { url: 'https://media.example/b.mp4' }], h: 720 };
        assert.deepEqual(await run('fx4-rows-h3'), ['Auto', 'Auto']);
    } finally { await src.close(); }
});

test('flow S28: the side subtitle call runs on the host that answered; with the answer\'s own it joins late, no file twice', async () => {
    let subs = [];
    let sideMs = 0;
    const src = await localSource((host, p) => {
        if (p.startsWith('/subs/')) return { delayMs: sideMs, body: { subtitles: [{ file: `https://subs.example/${host}.vtt`, label: 'Telugu' }, { file: 'https://subs.example/own.vtt', label: 'English' }] } };
        if (host === 'w1.example') return { status: 503, body: 'down' };
        return sourceAnswer({ url: 'https://media.example/one.mp4' }, { subtitles: subs });
    });
    try {
        const rec = itemRec('fx4-rows-side', { base: 'https://w1.example', hosts: { walk: { list: ['https://w2.example'] } },
            // The answer's subtitles sit beside its source: the item is the whole answer.
            pick: { item: '', titleId: 'source.id' }, fields: { url: 'source.url', files: { ...FILES, path: 'source.qualities', else: 'source.url', height: 'source.h' } },
            subtitles: { list: 'subtitles', url: ['file'], language: ['label'], idPrefix: 'sst', request: { url: { movie: '{base}/subs/{tmdb}' } } },
            finish: { subtitles: { waitMs: 500, keepLate: true, onlyWhenNone: true, onAnsweringHost: true } } });
        assert.equal(errorOf(rec), null);
        let rows = await resolveWith(rec, depsOf(src.read, { subtitlesWithin: async (o) => Promise.race([o.answer, new Promise((ok) => setTimeout(() => ok(null), o.waitMs))]) }));
        assert.deepEqual(src.seen.filter((u) => u.includes('/subs/')), ['https://w2.example/subs/9041'], 'asked once, on the host that answered');
        assert.deepEqual(rows[0].subtitles.map((x) => x.url), ['https://subs.example/w2.example.vtt', 'https://subs.example/own.vtt']);
        // The answer has its own: the side list is still asked, the rows do not wait for it (a 300 ms list, a 500 ms
        // wait), and it joins late beside the own ones with the shared file once (ShowSST RRR: 103 own + 215 side).
        const later = require('../lib/media/languagesLater');
        later._lateSubs.clear();
        subs = [{ file: 'https://subs.example/own.vtt', label: 'English' }];
        sideMs = 300;
        src.seen.length = 0;
        const t0 = Date.now();
        rows = await resolveWith({ ...rec, id: 'fx4-rows-side2' }, depsOf(src.read, { subtitlesWithin: (o) => later.subtitlesWithin(o) }));
        assert.ok(Date.now() - t0 < 250, `rows waited ${Date.now() - t0} ms`);
        assert.deepEqual(src.seen.filter((u) => u.includes('/subs/')), ['https://w2.example/subs/9041'], 'the side list is asked');
        assert.deepEqual(rows[0].subtitles.map((x) => x.url), ['https://subs.example/own.vtt']);
        await new Promise((r) => setTimeout(r, 450));
        const joined = later.apply(rows, { type: 'movie', tmdbId: '9041' })[0].subtitles;
        // Telugu first (the side Telugu), then the own English; the side copy of own.vtt does not repeat.
        assert.deepEqual(joined.map((x) => [x.lang, x.url]), [['Telugu', 'https://subs.example/w2.example.vtt'], ['English', 'https://subs.example/own.vtt']]);
        later._lateSubs.clear();
    } finally { await src.close(); }
});

// The catalogue shape: one answer per ask (a resolution), entries with their own url, else one url.
const catRec = (id, extra = {}) => rec4(id, { base: 'https://api.example', requests: [{ name: 'answer', url: { movie: '{base}/v/{tmdb}?res={v.res}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { url: ['videoUrl', 'videos.0.url'],
        files: { path: 'videos', url: 'url', else: 'videoUrl', rank: 'resolution', description: 'resolutionDescription', qualityFrom: ['description', 'pathHeight', 'entryNumber', 'urlTokens'], qualityDefault: { value: 'res' } } },
    sources: { mode: 'all', askEach: { as: 'res', list: ['2'], fromStep: 'answer' } }, ...extra });
const catAnswer = (data) => ({ status: 200, body: { data: { id: '9041', ...data } } });

test('flow C14: metadata-only entries give the one videoUrl row; the same url twice keeps the highest resolution', async () => {
    let data = { videoUrl: 'https://cdn.example/v/main.m3u8', videos: [{ resolution: 1, size: 1 }, { resolution: 3, size: 2 }] };
    const src = await localSource(() => catAnswer(data));
    try {
        const rec = catRec('fx4-rows-c14');
        assert.equal(errorOf(rec), null);
        let rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows.map((r) => [r.url, r.quality, r.container]), [['https://cdn.example/v/main.m3u8', '720p', 'hls']], 'videoUrl; quality from the asked res 2');
        data = { videoUrl: 'https://cdn.example/v/main.m3u8', videos: [{ url: 'https://cdn.example/v/a.m3u8', resolution: 1 }, { url: 'https://cdn.example/v/a.m3u8', resolution: 3 }, { url: 'https://cdn.example/v/b.m3u8', resolution: 2 }] };
        rows = await resolveWith({ ...rec, id: 'fx4-rows-c14b' }, depsOf(src.read));
        assert.deepEqual(rows.map((r) => [r.url, r.quality]), [['https://cdn.example/v/a.m3u8', '1080p'], ['https://cdn.example/v/b.m3u8', '720p']]);
        assert.ok(!src.seen.some((u) => u.includes('cdn.example')), 'no master read: rows from the answer');
    } finally { await src.close(); }
});

test('flow C15: quality from description, 4K word, path height, entry number, url tokens, else the asked res label', async () => {
    const videos = [{ url: 'https://cdn.example/a.m3u8', resolutionDescription: 'FHD 1080p' }, { url: 'https://cdn.example/b.m3u8', resolutionDescription: 'UHD' },
        { url: 'https://cdn.example/h/480/index.m3u8', resolution: 3 }, { url: 'https://cdn.example/c.m3u8', resolution: 4 }, { url: 'https://cdn.example/d_720_x.m3u8' },
        { url: 'https://cdn.example/e.m3u8' }];
    const src = await localSource(() => catAnswer({ videos }));
    try {
        const rows = await resolveWith(catRec('fx4-rows-c15', { sources: { mode: 'all', askEach: { as: 'res', list: ['5'], fromStep: 'answer' } } }), depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.quality), ['1080p', '4K', '480p', '4K', '720p', '5p']);
    } finally { await src.close(); }
});

test('flow C17: every answer gated = not listed; one playable answer keeps the title listed', async () => {
    let open = false;
    const src = await localSource((host, p) => {
        const res = new URL(`https://x${p}`).searchParams.get('res');
        if (res === '3') return catAnswer({ isPreview: true, videoUrl: 'https://cdn.example/a/480/index_preview_123.m3u8' });
        return catAnswer(open ? { videoUrl: 'https://cdn.example/full.m3u8' } : { videos: [{ url: 'https://cdn.example/a/index_preview_7.m3u8' }] });
    });
    try {
        const gated = { flags: ['permissionDenied', 'isPreview'], urlPattern: '/index_preview_\\d+\\.m3u8', urls: ['videoUrl', 'videos[].url'], notListedWhenAll: true };
        const rec = catRec('fx4-rows-c17', { pick: { item: 'data', titleId: 'id', gated }, sources: { mode: 'all', askEach: { as: 'res', list: ['3', '2'], fromStep: 'answer' } } });
        assert.equal(errorOf(rec), null);
        const none = await resolveWith(rec, depsOf(src.read));
        assert.equal(none.length, 0);
        assert.equal(none.notListed, true, 'all gated: not listed, not an outage');
        open = true;
        const rows = await resolveWith({ ...rec, id: 'fx4-rows-c17b' }, depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.url), ['https://cdn.example/full.m3u8']);
        assert.match(errorOf(catRec('fx4-rows-c17c', { pick: { item: 'data', titleId: 'id', gated: { flags: 'isPreview' } } })), /source\.pick\.gated/);
    } finally { await src.close(); }
});

test('flow C18: answer subtitles: spaces to %20, abbreviate or title or Unknown, id by languageId, abbreviate or index', async () => {
    const subtitles = [{ url: 'https://subs.example/a b.srt', abbreviate: 'te', languageId: 7 }, { url: '', title: 'skip' }, { url: 'https://subs.example/c.srt', title: 'Tamil' },
        { url: 'https://subs.example/d.srt', abbreviate: 'hi' }, { url: 'https://subs.example/e.srt' }];
    const src = await localSource(() => catAnswer({ videoUrl: 'https://cdn.example/full.m3u8', subtitles }));
    try {
        const rec = catRec('fx4-rows-c18', { fields: { ...catRec('x').source.fields, subtitles: { path: 'subtitles', url: ['url'], urlString: true, spaces: true,
            lang: ['abbreviate', 'title'], langDefault: 'Unknown', id: ['languageId', 'abbreviate'], idPrefix: 'castle' } } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows[0].subtitles, [
            { url: 'https://subs.example/a%20b.srt', lang: 'te', id: 'castle-7' }, { url: 'https://subs.example/c.srt', lang: 'Tamil', id: 'castle-1' },
            { url: 'https://subs.example/d.srt', lang: 'hi', id: 'castle-hi' }, { url: 'https://subs.example/e.srt', lang: 'Unknown', id: 'castle-3' }]);
    } finally { await src.close(); }
});

test('flow M42: a listed kind the record does not play is counted once per url in the title drop account', async () => {
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
    const src = await localSource((host, p) => {
        if (host === 'media.example') return { body: MASTER };
        const s = new URL(`https://x${p}`).searchParams.get('src');
        return answerOf([{ url: `https://media.example/${s}.m3u8`, kind: 'hls', language: 'Telugu' }, { url: 'https://media.example/same.mpd', kind: 'dash' },
            { url: `https://media.example/${s}.mpd`, kind: 'dash' }, { url: `https://media.example/${s}.mp4`, kind: 'mp4' }]);
    });
    try {
        const rec = masterRec('fx4-rows-kinds', { requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}?src={v.src}' } }], fileKind: 'hls',
            fields: { list: 'masters', url: 'url', language: 'language', kind: 'kind' }, pick: { item: 'data', titleId: 'id', countOtherKinds: { keep: ['mp4'] } },
            sources: { mode: 'all', askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer' } } });
        assert.equal(errorOf(rec), null);
        const rows = await quiet(() => jsonSource.create(rec, { deps: depsOf(src.read), trial: true }).resolveTitle('9041', 'movie'));
        assert.equal(rows.length, 2);
        assert.equal(rows.drops.drops['unsupported-kind'], 3, 'same.mpd once, a.mpd, b.mpd; mp4 kept out of the count');
        assert.match(errorOf(masterRec('fx4-rows-kinds2', { pick: { item: 'data', titleId: 'id', countOtherKinds: {} } })), /countOtherKinds: needs fields\.kind/);
    } finally { await src.close(); }
});

test('flow M46 M47: in the plan fallback the MPD own tag wins (record table); the MPD length goes on the route row', async () => {
    const mpdUrl = 'https://sacdn.hakunaymatata.com/dash/1234567890_1080_h265_956/index.mpd?Policy=p&Signature=s&Key-Pair-Id=k';
    const src = await localSource((host) => (host === 'sacdn.hakunaymatata.com' ? { body: MPD_TEXT } : answerOf([{ url: mpdUrl, language: 'Telugu' }])));
    // A stand-in for part C's plan with its fallback flag (P0B-REQUESTS B4: part C to pass plan.fallback on link.plan).
    let fallback = true;
    const planPart = { name: 'planProbe', owns: ['sources.planProbe'], checkKeys() {}, settingsOf: (s) => (s.sources && s.sources.planProbe ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => { for (const l of found.links) l.plan = { language: 'Telugu', drop: false, reason: null, fallback }; return found; } } };
    const parts = STEPS.parts();
    const undo = STEPS._use([...parts.filter((p) => p.name !== 'rows'), planPart, parts.find((p) => p.name === 'rows')]);
    try {
        const rec = masterRec('fx4-rows-mpd2', { media: { route: { mpdToHls: { fallbackOwnTag: { tam: 'Tamil', tel: 'Telugu' } } } }, sources: { planProbe: 1 },
            fields: { list: 'masters', url: 'url', language: 'language', durationFrom: ['mpd'] } });
        assert.equal(errorOf(rec), null);
        let rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows[0].languages, ['Tamil'], 'fallback: the MPD says tam');
        assert.equal(rows[0].durationSec, 9000);
        assert.equal(rows[0].durationSource, 'mpd');
        fallback = false;
        rows = await resolveWith({ ...rec, id: 'fx4-rows-mpd3' }, depsOf(src.read));
        assert.deepEqual(rows[0].languages, ['Telugu'], 'no fallback: the plan decides');
        assert.match(errorOf(masterRec('fx4-rows-mpd4', { media: { route: { mpdToHls: { fallbackOwnTag: { tam: 'Klingon' } } } } })), /source\.media\.route/);
    } finally { undo(); await src.close(); }
});

const box = (t, b) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + b.length); h.write(t, 4, 'latin1'); return Buffer.concat([h, b]); };
const MVHD = (() => { const b = Buffer.alloc(100); b.writeUInt32BE(1000, 12); b.writeUInt32BE(9000500, 16); return b; })();
const MP4_FILE = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('moov', box('mvhd', MVHD))]);
const rangeOf = (req, body) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    return m ? { status: 206, body: body.subarray(Number(m[1]), Number(m[2]) + 1) } : { body };
};

test('flow S8 content type: matroska content type on the first row gives mkv to the source', async () => {
    const src = await localSource((host, p) => {
        if (host === 'media.example') return { status: 206, type: 'video/x-matroska', body: Buffer.alloc(16) };
        return sourceAnswer({ url: 'https://media.example/one', qualities: [{ url: 'https://media.example/mkv/f', quality: '1080p' }, { url: 'https://media.example/mkv/g', quality: '720p' }] });
    });
    try {
        const rec = itemRec('fx4-rows-ctype', { fields: { url: 'url', files: FILES }, media: { containerProbe: { timeoutMs: 1000, fallback: 'hls' } } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows.map((r) => [r.quality, r.container]), [['1080p', 'mkv'], ['720p', 'mkv']]);
        assert.equal(src.probes.length, 1);
    } finally { await src.close(); }
});

// ---- Round 4 (final2): the last differences from the old servers, through the real flow ----
// A stand-in for part C's plan with the length its own evidence read (P0B-REQUESTS B8: part C to pass it on link.plan).
const planWith = (byUrl) => ({ name: 'planProbe', owns: ['sources.planProbe'], checkKeys() {}, settingsOf: (s) => (s.sources && s.sources.planProbe ? {} : null),
    steps: { onAnswer: async (s, ctx, found) => { for (const l of found.links) if (byUrl[l.url]) l.plan = byUrl[l.url]; return found; } } });
const withPart = async (part, fn) => {
    const parts = STEPS.parts();
    const undo = STEPS._use([...parts.filter((p) => p.name !== 'rows'), part, parts.find((p) => p.name === 'rows')]);
    try { return await fn(); } finally { undo(); }
};
const MIXED_MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
const FILE_ENTRIES = { kind: 'kind', kinds: ['mp4'], quality: 'quality' };

test('flow R4.1: an answer with master and mp4 file entries gives both rows; the file row is built without a read (old multimovies.js:1050-1069)', async () => {
    const list = [{ url: 'https://media.example/a.m3u8', kind: 'hls', language: 'Telugu' }, { url: 'https://files.example/get?id=7', kind: 'mp4', quality: '1080p', language: 'Telugu' },
        { url: 'https://files.example/get?id=8', kind: 'mp4', quality: 'HD', language: 'Original' }];
    const src = await localSource((host) => (host === 'media.example' ? { body: MIXED_MASTER } : host === 'files.example' ? { status: 206, body: MP4_HEAD } : answerOf(list)));
    try {
        const rec = masterRec('fx4-rows-mixed', { fields: { list: 'masters', url: 'url', language: 'language', fileEntries: FILE_ENTRIES } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        const file = rows.find((r) => r.url === 'https://files.example/get?id=7');
        assert.ok(rows.some((r) => r.url === 'https://media.example/a.m3u8' && r.container === 'hls'), 'the master row stays');
        assert.ok(file, 'the mp4 entry is a row');
        assert.equal(file.container, 'mp4');
        assert.equal(file.quality, '1080p', 'listed height');
        assert.deepEqual(file.levels, [{ height: 1080, quality: '1080p', bandwidth: 0, codecs: null }]);
        assert.deepEqual(file.languages, ['Telugu']);
        assert.equal(rows.find((r) => r.url === 'https://files.example/get?id=8').quality, 'Auto', 'no listed height = Auto');
        assert.ok(!src.seen.some((u) => u.startsWith('https://files.example/')), 'no master read of a file entry');
        assert.match(errorOf(masterRec('fx4-rows-mixed2', { fields: { list: 'masters', url: 'url', fileEntries: { kind: 'kind', kinds: [] } } })), /source\.fields\.fileEntries/);
        // The file row carries the page playback headers, as the master row does (old rowHeaders(src), multimovies.js:658).
        const rows2 = await resolveWith(masterRec('fx4-rows-mixed3', { playbackHeaders: { 'User-Agent': 'UA9' }, fields: { list: 'masters', url: 'url', language: 'language', fileEntries: FILE_ENTRIES } }), depsOf(src.read));
        assert.deepEqual(rows2.find((r) => r.url === 'https://files.example/get?id=7').headers, rows2.find((r) => r.url === 'https://media.example/a.m3u8').headers);
        assert.equal(rows2.find((r) => r.url === 'https://files.example/get?id=7').headers['User-Agent'], 'UA9');
    } finally { await src.close(); }
});

test('flow R4.1b: a stated word the language rule reads as no language ("Original") still names a row with no language (old multimovies.js:590)', async () => {
    const list = [{ url: 'https://media.example/o.m3u8', language: 'Original' }, { url: 'https://media.example/t.m3u8', language: 'Telugu' }];
    const src = await localSource((host) => (host === 'media.example' ? { body: MIXED_MASTER } : answerOf(list)));
    try {
        const text = { name: '{label} | {quality} | {word}', title: '{label} · {word}< ({langs})>', words: { none: 'Unknown', stated: { Original: 'Original' } } };
        const rec = masterRec('fx4-rows-orig', { fields: { list: 'masters', url: 'url', language: 'language', rowText: text }, languages: { statedText: { none: ['Original'] } } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        const orig = rows.find((r) => r.url === 'https://media.example/o.m3u8');
        assert.deepEqual(orig.languages, [], 'no language guessed from the word');
        assert.equal(orig.title, 'fx4-rows-orig · Original');
        assert.equal(rows.find((r) => r.url === 'https://media.example/t.m3u8').title, 'fx4-rows-orig · Telugu (Telugu)');
    } finally { await src.close(); }
});

test('rows text: a dropped claim keeps its note when a later tag restores that language (old labelFromSegment keeps the note)', () => {
    const TXT = require('../providers/types/steps/rowsText');
    const notes = { tag: ' [audio tag disagrees, unverified]', else: ' [duplicate listing, unverified]' };
    assert.equal(TXT.noteOf(['Telugu'], { drop: true, listed: 'Telugu', reason: 'duplicate' }, notes), ' [duplicate listing, unverified]');
    assert.equal(TXT.noteOf([], { drop: true, listed: 'Telugu', reason: 'tag' }, notes), ' [audio tag disagrees, unverified]');
    assert.equal(TXT.noteOf(['Telugu'], { drop: false, listed: 'Telugu' }, notes), '');
    assert.equal(TXT.noteOf([], { drop: true, listed: null }, notes), '');
});

test('flow: qualityFrom led by width labels each level the same way (old tierOf for row and levels, multimovies.js:584, 609)', async () => {
    const WIDE = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=3840x1600\nv/4k.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=1920x800\nv/hd.m3u8\n';
    const src = await localSource((host) => (host === 'media.example' ? { body: WIDE } : answerOf([{ url: 'https://media.example/w.m3u8', language: 'Telugu' }])));
    try {
        const rows = await resolveWith(masterRec('fx4-rows-wide', { fields: { list: 'masters', url: 'url', language: 'language', qualityFrom: ['width', 'field'] } }), depsOf(src.read));
        assert.equal(rows[0].quality, '2160p');
        assert.deepEqual(rows[0].levels.map((l) => l.quality), ['2160p', '1080p']);
        const plain = await resolveWith(masterRec('fx4-rows-wide2', { fields: { list: 'masters', url: 'url', language: 'language' } }), depsOf(src.read));
        assert.deepEqual(plain[0].levels.map((l) => l.quality), ['1440p', '1080p'], 'without the rule the levels keep the shared tier');
    } finally { await src.close(); }
});

test('flow R4.2: file row titles carry the file size (old castletv.js:331, 354)', async () => {
    let data = { videos: [{ url: 'https://cdn.example/a.m3u8', resolution: 3, size: 1500000000 }, { url: 'https://cdn.example/b.m3u8', resolution: 2, size: 700000000 },
        { url: 'https://cdn.example/c.m3u8', resolution: 1 }] };
    const src = await localSource(() => catAnswer(data));
    try {
        const base = catRec('x').source.fields;
        const rec = catRec('fx4-rows-size', { fields: { ...base, files: { ...base.files, size: 'size' } } });
        assert.equal(errorOf(rec), null);
        let rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.title.split('\n')[1]), ['1080p | 1.50 GB | fx4-rows-size', '720p | 700 MB | fx4-rows-size', '480p | Unknown | fx4-rows-size']);
        data = { videoUrl: 'https://cdn.example/main.m3u8', size: 2200000000, videos: [{ resolution: 3 }] };
        rows = await resolveWith({ ...rec, id: 'fx4-rows-size2' }, depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.title.split('\n')[1]), ['720p | 2.20 GB | fx4-rows-size'], 'the one url row takes the item size');
    } finally { await src.close(); }
});

test('flow R4.3: one probe per source; a probe with no answer falls back by the answer shape (list = file, one url = playlist; old showsst.js:325-330)', async () => {
    let source = { url: 'https://hang.example/one', qualities: [{ url: 'https://hang.example/q1', quality: '1080p' }, { url: 'https://hang.example/q2', quality: '720p' }] };
    const src = await localSource((host) => (host === 'hang.example' ? 'hang' : host === 'media.example' ? { status: 206, body: MP4_HEAD } : sourceAnswer(source)));
    try {
        const probe = { timeoutMs: 200, fallback: 'hls', fallbackWhenListed: 'mp4' };
        const rec = itemRec('fx4-rows-once', { fields: { url: 'url', files: FILES }, media: { containerProbe: probe } });
        assert.equal(errorOf(rec), null);
        let rows = await resolveWith(rec, depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.container), ['mp4', 'mp4'], 'a list: file');
        assert.deepEqual(src.probes, ['https://hang.example/q1'], 'one probe for the source, on its first row');
        source = { url: 'https://hang.example/one' };
        src.probes.length = 0;
        rows = await resolveWith({ ...rec, id: 'fx4-rows-once2' }, depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.container), ['hls'], 'one url: playlist');
        assert.equal(src.probes.length, 1);
        source = { url: 'https://media.example/one', qualities: [{ url: 'https://media.example/q1', quality: '1080p' }, { url: 'https://media.example/q2', quality: '720p' }, { url: 'https://media.example/q3', quality: '480p' }] };
        src.probes.length = 0;
        rows = await resolveWith({ ...rec, id: 'fx4-rows-once3' }, depsOf(src.read));
        assert.deepEqual(rows.map((r) => r.container), ['mp4', 'mp4', 'mp4']);
        assert.equal(src.probes.length, 1, 'three rows, one probe');
        assert.match(errorOf(itemRec('fx4-rows-once4', { media: { containerProbe: { fallbackWhenListed: 'zip' } } })), /source\.media\.containerProbe/);
    } finally { await src.close(); }
});

test('flow R4.4: the length comes from the evidence the plan already read: no header read of its own (old multimovies.js:1167-1206)', async () => {
    const list = [{ url: 'https://media.example/a.m3u8', language: 'Telugu' }, { url: 'https://files.example/get?id=7', kind: 'mp4', quality: '1080p', language: 'Telugu' },
        { url: 'https://files.example/get?id=9', kind: 'mp4', quality: '720p', language: 'Tamil' }];
    const src = await localSource((host, p, req) => (host === 'media.example' ? { body: MIXED_MASTER } : host === 'files.example' ? rangeOf(req, MP4_FILE) : answerOf(list)));
    try {
        const plan = { 'https://files.example/get?id=7': { language: 'Telugu', drop: false, reason: null, durationSec: 9000.5, durationSource: 'mp4-mvhd' },
            'https://media.example/a.m3u8': { language: 'Telugu', drop: false, reason: null, durationSec: 7200, durationSource: 'mpd' } };
        const rec = masterRec('fx4-rows-len', { sources: { planProbe: 1 }, fields: { list: 'masters', url: 'url', language: 'language', fileEntries: FILE_ENTRIES, durationFrom: ['mp4Head', 'mpd'] } });
        const rows = await withPart(planWith(plan), () => { assert.equal(errorOf(rec), null); return resolveWith(rec, depsOf(src.read)); });
        const by = Object.fromEntries(rows.map((r) => [r.url, r]));
        assert.equal(by['https://files.example/get?id=7'].durationSec, 9000.5);
        assert.equal(by['https://files.example/get?id=7'].durationSource, 'mp4-mvhd');
        assert.equal(by['https://media.example/a.m3u8'].durationSec, 7200, 'a master row takes the MPD length the plan read');
        assert.equal(by['https://media.example/a.m3u8'].durationSource, 'mpd');
        assert.equal(by['https://files.example/get?id=9'].durationSec, undefined, 'no evidence read: no length, no read');
        assert.equal(src.seen.filter((u) => u.startsWith('https://files.example/')).length, 0, 'no header read of its own');
    } finally { await src.close(); }
});

test('flow R4.5 (B6): subtitles beside the item reach every file row when the item is the whole answer (old showsst.js:307, body.subtitles beside body.source)', async () => {
    const src = await localSource(() => sourceAnswer({ url: 'https://media.example/one', qualities: [{ url: 'https://media.example/q1.mp4', quality: '1080p' }, { url: 'https://media.example/q2.mp4', quality: '720p' }] },
        { subtitles: [{ file: 'https://subs.example/te.vtt', label: 'Telugu' }, { url: 'https://subs.example/x.srt', display: 'Tamil' }] }));
    try {
        const rec = itemRec('fx4-rows-beside', { pick: { item: '', titleId: 'source.id' },
            fields: { url: 'source.url', files: { ...FILES, path: 'source.qualities', else: 'source.url', height: 'source.h' },
                subtitles: { path: 'subtitles', url: ['file', 'url'], lang: ['label', 'display', 'lang'], idPrefix: 'sst' } } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.equal(rows.length, 2);
        for (const r of rows) assert.deepEqual(r.subtitles.map((x) => [x.url, x.lang]), [['https://subs.example/te.vtt', 'Telugu'], ['https://subs.example/x.srt', 'Tamil']]);
    } finally { await src.close(); }
});

test('flow: bareRows keeps the default audio track the master states (review F6)', async () => {
    const TWO = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Hindi",LANGUAGE="hi",URI="hi.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",DEFAULT=YES,AUTOSELECT=YES,URI="te.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720,AUDIO="a"', 'v/720.m3u8'].join('\n');
    const src = await localSource((host) => (host === 'media.example' ? { body: TWO } : answerOf([{ url: 'https://media.example/two/master.m3u8', language: 'Telugu' }])));
    try {
        const rec = masterRec('fx4-rows-baredefault', { fields: { list: 'masters', url: 'url', language: 'language', bareRows: true } });
        assert.equal(errorOf(rec), null);
        const rows = await resolveWith(rec, depsOf(src.read));
        assert.equal(rows.length, 1);
        const te = rows[0].audio.find((a) => /telugu/i.test(a.language || a.name || ''));
        assert.equal(te && te.default, true, JSON.stringify(rows[0].audio));
        assert.notEqual(rows[0].audio.find((a) => /hindi/i.test(a.language || '')).default, true, 'no default the master did not state');
    } finally { await src.close(); }
});
