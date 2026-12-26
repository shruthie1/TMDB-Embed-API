'use strict';
// VidBolt revive (2026-12-19, docs/diagnostics/2026-12-19-vidbolt-revive.md).
// Live O.M (1384528), laptop, 16:39-16:46Z:
//  - plain resolve (server atlas): 12 sources, kind "mp4", stream.noReferrer
//    true, bcdnt.hakunaymatata.com/...mp4?sign=&t=. Telugu 1080p, no Referer:
//    206 ftyp isom avc1 (3701603290 B). With Referer https://vidbolt.xyz/: 429.
//  - only=vega: 4 hls sources whose url is a MEDIA playlist (no variants).
//    Telugu: 3515 segments, first segment 200 108100 B 0x47, a deep one 200.
//  - only=dracula: the multi-audio master. Its segments 403 "upstream refused".
// The resolver kept only kind "hls" and dropped every playlist with no
// variants ("master has no variants"), so only the dead dracula row reached
// the player. These pin the two working shapes.
const { test } = require('node:test');
const assert = require('node:assert');

const MP4_TE_1080 = 'https://bcdnt.example/cms/te1080.mp4?sign=a&t=1';
const MP4_TE_480 = 'https://bcdnt.example/bt/te480.mp4?sign=b&t=1';
const MP4_HI_1080 = 'https://bcdnt.example/cms/hi1080.mp4?sign=c&t=1';
const MEDIA_TE = 'https://proxy.vidbolt.test/m/te720?f=.m3u8';
const MEDIA_TEXT = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:13\n#EXTINF:4.0,\n/s/seg0.mp4\n#EXTINF:2.0,\n/s/seg1.mp4\n#EXT-X-ENDLIST\n';
const body = (stream) => JSON.stringify({ stream });
const only = (u) => (/[?&]only=([^&]+)/.exec(u) || [])[1] || null;
const TS = Buffer.from([0x47, 0x40, 0x11, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const FTYP = Buffer.from('000000206674797069736f6d00000200', 'hex');

function stubFetch(t, route) {
    const real = global.fetch;
    const calls = [];
    global.fetch = (url, opts = {}) => {
        const u = String(url);
        calls.push({ url: u, headers: { ...(opts.headers || {}) } });
        const r = route(u, opts);
        return Promise.resolve(r).then((b) => (b instanceof Response ? b : new Response(b == null ? '' : b, { status: b == null ? 404 : 200 })));
    };
    t.after(() => { global.fetch = real; });
    return calls;
}

function setup(t, servers) {
    const mm = require('../providers/multimovies');
    const saved = { ...mm._config };
    Object.assign(mm._config, { audioTimeoutMs: 300, segmentCheckMs: 2000 });
    mm._clearServerList();
    mm._setServerList(servers);
    t.after(async () => { Object.assign(mm._config, saved); mm._clearServerList(); await mm._disguiseSettled(); });
    return mm;
}

const atlas = { server: 'atlas', noReferrer: true, sources: [
    { url: MP4_TE_1080, kind: 'mp4', quality: '1080p', language: 'Telugu' },
    { url: MP4_HI_1080, kind: 'mp4', quality: '1080p', language: 'Hindi' },
    { url: MP4_TE_480, kind: 'mp4', quality: '480p', language: 'Telugu' }] };

test('vidbolt mp4 sources become progressive rows with no Referer (noReferrer)', async (t) => {
    const mm = setup(t, ['atlas']);
    const calls = stubFetch(t, (u, o) => {
        if (/\/api\/resolve/.test(u)) return new Response(body(atlas), { status: 200 });
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        if (/bcdnt\.example/.test(u)) {
            const h = o.headers || {};
            if (h.Referer || h.referer || h.Origin) return new Response('<html>429</html>', { status: 429 });
            return new Response(FTYP, { status: 206 });
        }
        return null;
    });
    const rows = await mm.getMultimoviesStreams('1384528', 'movie');
    const te = rows.find((r) => r.url === MP4_TE_1080);
    assert.ok(te, `no Telugu 1080p mp4 row: ${JSON.stringify(rows.map((r) => r.url))}`);
    assert.equal(te.container, 'mp4');
    assert.equal(te.quality, '1080p');
    assert.deepEqual(te.languages, ['Telugu']);
    assert.equal(te.audio[0].language, 'Telugu');
    assert.equal(te.headers.Referer, undefined);
    assert.equal(te.headers.Origin, undefined);
    assert.ok(te.headers['User-Agent']);
    assert.deepEqual(te.byteCheck, { ok: true }, 'its own first bytes passed');
    // Both Telugu files are one listing at two qualities: both keep Telugu.
    const te480 = rows.find((r) => r.url === MP4_TE_480);
    assert.ok(te480);
    assert.deepEqual(te480.languages, ['Telugu']);
    assert.deepEqual(rows.find((r) => r.url === MP4_HI_1080).languages, ['Hindi']);
    // The byte check went out without a Referer.
    const probes = calls.filter((c) => /bcdnt\.example/.test(c.url));
    assert.ok(probes.length >= 1);
    for (const p of probes) assert.equal(p.headers.Referer, undefined);
});

test('vidbolt mp4 refused at its first bytes is kept and sinks (byteCheck)', async (t) => {
    const mm = setup(t, ['atlas']);
    stubFetch(t, (u) => {
        if (/\/api\/resolve/.test(u)) return new Response(body({ ...atlas, sources: [atlas.sources[0]] }), { status: 200 });
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        if (/bcdnt\.example/.test(u)) return new Response('no', { status: 403 });
        return null;
    });
    const rows = await mm.getMultimoviesStreams('1384529', 'movie');
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].byteCheck, { ok: false, reason: 'segment http 403' });
    assert.deepEqual(rows[0].languages, ['Telugu']);
});

test('vidbolt media playlist (no variants) is a row, labelled from the source', async (t) => {
    const mm = setup(t, ['vega']);
    const calls = stubFetch(t, (u) => {
        if (/\/api\/resolve/.test(u)) {
            if (only(u) === 'vega') return new Response(body({ server: 'vega', sources: [{ url: MEDIA_TE, kind: 'hls', quality: '720p', language: 'Telugu' }] }), { status: 200 });
            return new Response(body({ server: 'atlas', sources: [] }), { status: 200 });
        }
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        if (u === MEDIA_TE) return MEDIA_TEXT;
        if (u === 'https://proxy.vidbolt.test/s/seg0.mp4') return new Response(TS, { status: 206 });
        return null;
    });
    const rows = await mm.getMultimoviesStreams('1384530', 'movie');
    assert.equal(rows.length, 1, JSON.stringify(rows));
    const r = rows[0];
    assert.equal(r.url, MEDIA_TE);
    assert.equal(r.container, 'hls');
    assert.equal(r.quality, '720p');
    assert.deepEqual(r.languages, ['Telugu']);
    assert.equal(r.audio[0].language, 'Telugu');
    assert.equal(r.headers.Referer, 'https://vidbolt.xyz/');
    assert.deepEqual(r.byteCheck, { ok: true });
    assert.ok(calls.some((c) => c.url === 'https://proxy.vidbolt.test/s/seg0.mp4'), 'first segment of the media playlist checked');
});

test('vidbolt media playlist whose first segment is refused sinks, never dropped', async (t) => {
    const mm = setup(t, ['vega']);
    stubFetch(t, (u) => {
        if (/\/api\/resolve/.test(u)) {
            if (only(u) === 'vega') return new Response(body({ server: 'vega', sources: [{ url: MEDIA_TE, kind: 'hls', quality: '720p', language: 'Telugu' }] }), { status: 200 });
            return new Response(body({ server: 'atlas', sources: [] }), { status: 200 });
        }
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        if (u === MEDIA_TE) return MEDIA_TEXT;
        if (/\/s\/seg0/.test(u)) return new Response('{"ok":false,"error":"upstream refused","upstream":403}', { status: 403 });
        return null;
    });
    const rows = await mm.getMultimoviesStreams('1384531', 'movie');
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].byteCheck, { ok: false, reason: 'segment http 403' });
    assert.deepEqual(rows[0].languages, ['Telugu']);
});

test('mpdLanguagePlan: mp4 quality siblings of the Telugu winner keep Telugu; other claims still drop', () => {
    const mm = require('../providers/multimovies');
    const lists = [
        [{ url: MEDIA_TE, kind: 'hls', language: 'Telugu' }],
        atlas.sources,
    ];
    const plan = mm.mpdLanguagePlan(lists, new Map());
    assert.equal(plan.fallback, true);
    const by = (u) => plan.sources.get(mm.masterKey(u));
    assert.equal(by(MP4_TE_480).language, 'Telugu');
    assert.equal(by(MP4_TE_1080).language, 'Telugu');
    assert.equal(by(MEDIA_TE).drop, true);
    // Two HLS Telugu claims in one answer: the old rule (last listed wins) holds.
    const hlsPlan = mm.mpdLanguagePlan([[{ url: 'https://a.test/1.m3u8', kind: 'hls', quality: '1080p', language: 'Telugu' },
        { url: 'https://a.test/2.m3u8', kind: 'hls', quality: '480p', language: 'Telugu' }]], new Map());
    assert.equal(hlsPlan.sources.get(mm.masterKey('https://a.test/1.m3u8')).drop, true);
    assert.equal(hlsPlan.sources.get(mm.masterKey('https://a.test/2.m3u8')).language, 'Telugu');
});

// 2026-12-23. Every atlas Telugu file is a bcdnt mp4 with no MPD, so the
// title always fell back to "last listed Telugu wins" (VM 22 Dec: 1737773,
// 656908, 1641520 "mpd-lang fallback ... no mpd for Telugu claim"). The file's
// own header names its audio language (Srimathi 480p: sound track mdhd "tel").
// A Telugu claim whose sound track says "tel" is proven; it is not dropped
// as a duplicate.
const { buildTestMp4 } = require('./fixtures/multimovies/mp4Fixture');
const MP4_TE_1080B = 'https://bcdnt.example/bt/te1080b.mp4?sign=d&t=1';
function rangeServe(files) {
    return (u, o) => {
        const buf = files[u.split('?')[0]];
        if (!buf) return null;
        const h = (o && o.headers) || {};
        const m = /bytes=(\d+)-(\d*)/.exec(h.Range || h.range || '');
        if (!m) return new Response(buf, { status: 200 });
        const s = Number(m[1]);
        const e = Math.min(buf.length - 1, m[2] ? Number(m[2]) : buf.length - 1);
        return new Response(buf.subarray(s, e + 1), { status: 206, headers: { 'content-range': `bytes ${s}-${e}/${buf.length}` } });
    };
}
const twoTe = { server: 'atlas', noReferrer: true, sources: [
    { url: MP4_TE_1080, kind: 'mp4', quality: '1080p', language: 'Telugu' },
    { url: MP4_TE_1080B, kind: 'mp4', quality: '1080p', language: 'Telugu' },
    { url: MP4_HI_1080, kind: 'mp4', quality: '1080p', language: 'Hindi' }] };

test('mp4 Telugu claims proven by their sound track (mdhd tel) all keep Telugu: no fallback', async (t) => {
    const mm = setup(t, ['atlas']);
    const tel = buildTestMp4({ tracks: [{ handler: 'vide', lang: 'tel', pad: 100000 }, { handler: 'soun', lang: 'tel' }] });
    const serve = rangeServe({
        'https://bcdnt.example/cms/te1080.mp4': tel,
        'https://bcdnt.example/bt/te1080b.mp4': tel,
        'https://bcdnt.example/cms/hi1080.mp4': buildTestMp4({ tracks: [{ handler: 'vide', lang: 'hin' }, { handler: 'soun', lang: 'hin' }] }),
    });
    const calls = stubFetch(t, (u, o) => {
        if (/\/api\/resolve/.test(u)) return new Response(body(twoTe), { status: 200 });
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        return serve(u, o);
    });
    const rows = await mm.getMultimoviesStreams('1737773', 'movie');
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.find((r) => r.url === MP4_TE_1080).languages, ['Telugu']);
    assert.deepEqual(rows.find((r) => r.url === MP4_TE_1080B).languages, ['Telugu']);
    assert.deepEqual(rows.find((r) => r.url === MP4_HI_1080).languages, ['Hindi']);
    // Header reads go out with the row's own headers (no Referer: bcdnt 429s one).
    for (const c of calls.filter((x) => /bcdnt\.example/.test(x.url))) assert.equal(c.headers.Referer, undefined);
});

test('mp4 Telugu claim whose header says another language never wins and drops Telugu; the proven one keeps it', async (t) => {
    const mm = setup(t, ['atlas']);
    const serve = rangeServe({
        // te1080 header tel (proven), te1080b header tam (contradicted): before
        // 2026-12-26 the tam file won as the last listed claim and the proven
        // one lost Telugu. Every row stays.
        'https://bcdnt.example/cms/te1080.mp4': buildTestMp4({ tracks: [{ handler: 'vide', lang: 'tel' }, { handler: 'soun', lang: 'tel' }] }),
        'https://bcdnt.example/bt/te1080b.mp4': buildTestMp4({ tracks: [{ handler: 'vide', lang: 'tam' }, { handler: 'soun', lang: 'tam' }] }),
        'https://bcdnt.example/cms/hi1080.mp4': buildTestMp4({ tracks: [{ handler: 'soun', lang: 'hin' }] }),
    });
    stubFetch(t, (u, o) => {
        if (/\/api\/resolve/.test(u)) return new Response(body(twoTe), { status: 200 });
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        return serve(u, o);
    });
    const rows = await mm.getMultimoviesStreams('1737774', 'movie');
    assert.equal(rows.length, 3, 'never dropped');
    assert.deepEqual(rows.find((r) => r.url === MP4_TE_1080).languages, ['Telugu']);
    assert.deepEqual(rows.find((r) => r.url === MP4_TE_1080B).languages, []);
    assert.deepEqual(rows.find((r) => r.url === MP4_HI_1080).languages, ['Hindi']);
});

// The coordinator's case 2 (2026-12-26): a file whose own header proves
// another language must not win "last listed Telugu" over an unproven claim.
test('mpdLanguagePlan fallback: a claim whose header says tam never wins over an unproven Telugu claim, in either order', () => {
    const mm = require('../providers/multimovies');
    const hls = { url: 'https://proxy.vidbolt.test/m/teA?f=.m3u8', kind: 'hls', quality: '720p', language: 'Telugu' };
    const tam = { url: MP4_TE_1080, kind: 'mp4', quality: '1080p', language: 'Telugu' };
    const ev = new Map([[mm.masterKey(tam.url), { ok: true, lang: 'tam', header: 'mp4' }]]);
    for (const lists of [[[hls, tam]], [[tam, hls]], [[hls], [tam]], [[tam], [hls]]]) {
        const plan = mm.mpdLanguagePlan(lists, ev);
        const name = lists.map((l) => l.map((x) => x.kind).join('+')).join(' | ');
        assert.equal(plan.fallback, true, name);
        assert.deepEqual([plan.sources.get(mm.masterKey(hls.url)).drop, plan.sources.get(mm.masterKey(hls.url)).language], [false, 'Telugu'], name);
        const d = plan.sources.get(mm.masterKey(tam.url));
        assert.deepEqual([d.drop, d.language, d.reason], [true, null, 'mpd'], name);
    }
    // Alone, a tam-header claim keeps today's label: nothing to choose between.
    const alone = mm.mpdLanguagePlan([[tam]], ev);
    assert.equal(alone.sources.get(mm.masterKey(tam.url)).language, 'Telugu');
    // eng is no evidence (Vikram's Tamil MPD said eng): the old rule holds.
    const eng = mm.mpdLanguagePlan([[tam, hls]], new Map([[mm.masterKey(tam.url), { ok: true, lang: 'eng', header: 'mp4' }]]));
    assert.equal(eng.sources.get(mm.masterKey(tam.url)).drop, true, 'hls listed last wins');
    const eng2 = mm.mpdLanguagePlan([[hls, tam]], new Map([[mm.masterKey(tam.url), { ok: true, lang: 'eng', header: 'mp4' }]]));
    assert.equal(eng2.sources.get(mm.masterKey(tam.url)).drop, false, 'eng file listed last wins, as before');
});

// 2026-12-26, Dhootha S1E1 (200946), live check 12. The atlas mp4 files
// (1080p, 720p, 360p) were "header tel - proven", but two VidBolt HLS Telugu
// claims had no MPD, so the title fell back to "last listed Telugu wins".
// When the HLS answer was the first to list two claims, a VidBolt row won and
// the three proven files lost Telugu (languages [], ranked 49+). On another
// run (Leo 949229) atlas came first and they kept it. A label proven by the
// file's own sound track never drops, in either order; an unproven claim keeps
// the old rule.
const HLS_TE_A = 'https://proxy.vidbolt.test/m/teA?f=.m3u8';
const HLS_TE_B = 'https://proxy.vidbolt.test/m/teB?f=.m3u8';
const MP4_TE_720 = 'https://bcdnt.example/cms/te720.mp4?sign=e&t=1';
const proven = { server: 'atlas', noReferrer: true, sources: [
    { url: MP4_TE_1080, kind: 'mp4', quality: '1080p', language: 'Telugu' },
    { url: MP4_TE_720, kind: 'mp4', quality: '720p', language: 'Telugu' },
    { url: MP4_TE_480, kind: 'mp4', quality: '480p', language: 'Telugu' }] };
const twoHls = { server: 'vega', sources: [
    { url: HLS_TE_A, kind: 'hls', quality: '720p', language: 'Telugu' },
    { url: HLS_TE_B, kind: 'hls', quality: '720p', language: 'Telugu' }] };

test('mpdLanguagePlan fallback: a header-proven Telugu file keeps Telugu whichever answer lists first', () => {
    const mm = require('../providers/multimovies');
    const evidence = new Map(proven.sources.map((s) => [mm.masterKey(s.url), { ok: true, lang: 'tel' }]));
    const orders = {
        'HLS answer first': [twoHls.sources, proven.sources],
        'atlas answer first': [proven.sources, twoHls.sources],
        'one answer, HLS last': [[...proven.sources, ...twoHls.sources]],
        'one answer, HLS first': [[...twoHls.sources, ...proven.sources]],
    };
    for (const [name, lists] of Object.entries(orders)) {
        const plan = mm.mpdLanguagePlan(lists, evidence);
        assert.equal(plan.fallback, true, name);
        for (const s of proven.sources) {
            const d = plan.sources.get(mm.masterKey(s.url));
            assert.equal(d.drop, false, `${name}: ${s.quality} proven, never dropped`);
            assert.equal(d.language, 'Telugu', `${name}: ${s.quality}`);
        }
        // The unproven HLS claims keep the old rule: only the winner, if any, stands.
        const winner = mm.teluguClaimWinner(lists);
        for (const s of twoHls.sources) {
            const k = mm.masterKey(s.url);
            assert.equal(plan.sources.get(k).drop, winner !== k, `${name}: ${s.url}`);
        }
    }
    // Without proof the old rule is unchanged: HLS first -> its last claim wins, the files drop.
    const bare = mm.mpdLanguagePlan([twoHls.sources, proven.sources], new Map());
    for (const s of proven.sources) assert.equal(bare.sources.get(mm.masterKey(s.url)).drop, true);
});

for (const hlsFirst of [true, false]) {
    test(`header-proven Telugu mp4 rows keep Telugu when the ${hlsFirst ? 'HLS' : 'atlas'} answer lands first`, async (t) => {
        const mm = setup(t, ['atlas', 'vega']);
        const tel = buildTestMp4({ tracks: [{ handler: 'vide', lang: 'tel', pad: 100000 }, { handler: 'soun', lang: 'tel' }] });
        const serve = rangeServe({
            'https://bcdnt.example/cms/te1080.mp4': tel,
            'https://bcdnt.example/cms/te720.mp4': tel,
            'https://bcdnt.example/bt/te480.mp4': tel,
        });
        const later = (v) => new Promise((r) => setTimeout(() => r(v), 150));
        stubFetch(t, (u, o) => {
            if (/\/api\/resolve/.test(u)) {
                if (only(u) === 'vega') return hlsFirst ? new Response(body(twoHls), { status: 200 }) : later(new Response(body(twoHls), { status: 200 }));
                if (only(u) === 'atlas') return hlsFirst ? later(new Response(body(proven), { status: 200 })) : new Response(body(proven), { status: 200 });
                return later(new Response(body({ server: 'atlas', sources: [] }), { status: 200 }));
            }
            if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
            if (u === HLS_TE_A || u === HLS_TE_B) return MEDIA_TEXT;
            if (u === 'https://proxy.vidbolt.test/s/seg0.mp4') return new Response(TS, { status: 206 });
            return serve(u, o);
        });
        const rows = await mm.getMultimoviesStreams(hlsFirst ? '200946' : '200947', 'tv', 1, 1);
        for (const s of proven.sources) {
            const row = rows.find((r) => r.url === s.url);
            assert.ok(row, `${s.quality} row missing: ${JSON.stringify(rows.map((r) => r.url))}`);
            assert.deepEqual(row.languages, ['Telugu'], s.quality);
            assert.equal(row.audio[0] && row.audio[0].language, 'Telugu', s.quality);
        }
    });
}
