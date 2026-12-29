'use strict';
// Part C (proof): language plan and stream checks. Review findings 1 to 4 first, from the current code's behaviour.
// "The current code" is the MultiMovies code removed after 67612af: its answers are frozen (test/helpers/frozen.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const old = require('./helpers/frozen')('engine4Proof');
const { sourceKey } = require('../lib/providers/shared/sourceKey');
const { statedLanguage: stated } = require('../providers/types/steps/proofStated');
const { claimPlan } = require('../providers/types/steps/proofPlan');
const { deadRenditions } = require('../providers/types/steps/proofAudio');

const CODES = { tel: 'Telugu', te: 'Telugu', tam: 'Tamil', ta: 'Tamil', kan: 'Kannada', kn: 'Kannada', hin: 'Hindi', hi: 'Hindi', mal: 'Malayalam', ml: 'Malayalam' };
// The old masterKey was sourceKey; the old sourceLanguage is statedLanguage with these words (M23 below).
const STATED_RULE = { none: ['original'], subtitleWords: true };
const OPTS = { language: 'Telugu', codes: CODES, keyOf: (x) => (x && x.url ? sourceKey(x.url) : null),
    statedOf: (x) => stated(x && x.language, STATED_RULE), isFile: (x) => x.kind === 'mp4', qualityOf: (x) => x.quality, twins: true };

const src = (id, language, kind = 'hls', quality = '1080p') => ({ id, language, kind, quality,
    url: kind === 'mp4' ? `https://files.example/v/${id}-${quality}.mp4` : `https://media.example/v/${id}/master.m3u8` });
const ev = (list) => new Map(list.filter(([, e]) => e).map(([s, e]) => [sourceKey(s.url), e]));
const plain = (p) => [...p.sources].map(([k, d]) => [k, d.language, d.drop]);

// The current code's plan, in the part's names.
function legacyPlan(lists, evidence) {
    const m = new Map([...evidence].map(([k, e]) => [k, e.header === 'file' ? { ...e, header: 'mp4' } : e]));
    const p = old.live('mm.mpdLanguagePlan', lists, m);
    const sources = new Map([...p.sources].map(([k, d]) => [k, { listed: d.listed, language: d.language, drop: d.drop,
        reason: d.reason === 'mpd' ? 'tag' : d.reason, tag: d.mpd }]));
    return { fallback: p.fallback, claims: p.claims, proven: p.tel, fixed: p.fixed, winner: p.fallback ? p.winner : null, sources };
}
const view = (p) => ({ fallback: p.fallback, claims: p.claims, proven: p.proven, fixed: p.fixed, winner: p.winner, sources: [...p.sources] });

function permutations(a) {
    if (a.length <= 1) return [a];
    return a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r]));
}
// Every way to cut an ordered list into answers (2^(n-1)).
function splits(a) {
    const out = [];
    for (let mask = 0; mask < 1 << (a.length - 1); mask++) {
        const lists = [[a[0]]];
        for (let i = 1; i < a.length; i++) { if (mask & (1 << (i - 1))) lists.push([]); lists[lists.length - 1].push(a[i]); }
        out.push(lists);
    }
    return out;
}
function rng(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; }; }
const STATED = ['Telugu', 'Telugu', 'Telugu', 'Tamil', 'Kurdish sub', 'Original', 'Hindi', 'English'];
const EVID = [null, { ok: true, lang: 'tel' }, { ok: true, lang: 'tam' }, { ok: true, lang: 'eng' }, { ok: true, lang: 'und' },
    { ok: false, error: 'timeout' }, { ok: true, lang: 'tel', header: 'file' }, { ok: true, lang: 'tam', header: 'file' },
    { ok: true, lang: 'hin' }];

test('finding 4 and 3: claim plan equals the current code for every answer order of three and four sources', () => {
    const r = rng(20261228);
    let layouts = 0;
    for (let f = 0; f < 160; f++) {
        const n = f % 2 ? 4 : 3;
        const pick = (a) => a[Math.floor(r() * a.length)];
        const all = Array.from({ length: n }, (_, i) => src(`s${f}x${i}`, pick(STATED), r() < 0.4 ? 'mp4' : 'hls', r() < 0.5 ? '1080p' : '480p'));
        const evidence = ev(all.map((s) => [s, pick(EVID)]));
        const frame = [];
        for (const order of permutations(all)) {
            for (const lists of splits(order)) {
                // and once with the first source listed again in the last answer
                for (const ls of [lists, lists.length > 1 ? [...lists.slice(0, -1), [...lists[lists.length - 1], order[0]]] : lists]) frame.push(ls);
            }
        }
        // One frozen digest per frame of layouts: the 67612af plans, in layout order.
        const got = frame.map((ls) => view(claimPlan(ls, evidence, OPTS)));
        assert.equal(old.hash(got), old.digest(`claim plan frame ${f}`, () => frame.map((ls) => view(legacyPlan(ls, evidence)))), `frame ${f}`);
        layouts += frame.length;
    }
    assert.ok(layouts > 10000, `layouts ${layouts}`);
});

test('finding 4: two claims in one answer, the last listed wins', () => {
    const a = src('a', 'Telugu'); const b = src('b', 'Telugu'); const c = src('c', 'Telugu');
    const p = claimPlan([[a, b], [c]], new Map(), OPTS);
    assert.equal(p.fallback, true);
    assert.deepEqual(plain(p).map((x) => x[2]), [true, false, true]);
});

test('finding 4: claims never listed together, none stands (every order)', () => {
    const a = src('a', 'Telugu'); const b = src('b', 'Telugu'); const c = src('c', 'Telugu');
    for (const order of permutations([[a], [b], [c]])) {
        const p = claimPlan(order, new Map(), OPTS);
        assert.equal(p.winner, '');
        assert.ok(plain(p).every((x) => x[1] === null && x[2] === true));
    }
});

test('finding 4: a proven claim never drops and a contradicted claim never wins, in every order', () => {
    const a = src('a', 'Telugu', 'mp4'); const b = src('b', 'Telugu'); const c = src('c', 'Telugu');
    const evidence = ev([[a, { ok: true, lang: 'tel', header: 'file' }], [c, { ok: true, lang: 'tam', header: 'file' }]]);
    for (const order of permutations([a, b, c])) {
        for (const lists of splits(order)) {
            const p = claimPlan(lists, evidence, OPTS);
            const d = (s) => p.sources.get(sourceKey(s.url));
            assert.equal(d(a).language, 'Telugu');
            assert.equal(d(c).drop, true);
            assert.equal(d(c).reason, 'tag');
        }
    }
});

test('finding 2: the winning file claim keeps its other-quality file twins; manifest twins do not', () => {
    const hi = src('w', 'Telugu', 'mp4', '1080p'); const lo = src('w', 'Telugu', 'mp4', '480p');
    const other = src('o', 'Telugu', 'mp4', '480p'); const m1 = src('m1', 'Telugu'); const m2 = src('m2', 'Telugu');
    const p = claimPlan([[other, lo, hi]], new Map(), OPTS);
    const d = (s) => p.sources.get(sourceKey(s.url));
    assert.equal(d(hi).drop, false);
    assert.equal(d(lo).language, 'Telugu');
    assert.equal(d(other).language, 'Telugu', 'a 480p file twin of the winning answer keeps the claim');
    const q = claimPlan([[m1, m2]], new Map(), OPTS);
    assert.deepEqual(plain(q).map((x) => x[2]), [true, false]);
    const off = claimPlan([[other, lo, hi]], new Map(), { ...OPTS, twins: false });
    assert.equal(off.sources.get(sourceKey(other.url)).drop, true, 'twins is opt-in');
});

test('finding 3: when every claim has a tag, the tags relabel every source', () => {
    const kurd = src('k', 'Kurdish sub'); const hindi = src('h', 'Hindi'); const tel = src('t', 'Telugu'); const eng = src('e', 'English');
    const evidence = ev([[kurd, { ok: true, lang: 'tel' }], [hindi, { ok: true, lang: 'tam' }], [tel, { ok: true, lang: 'kan' }], [eng, { ok: true, lang: 'eng' }]]);
    const p = claimPlan([[kurd, hindi], [tel, eng]], evidence, OPTS);
    assert.equal(p.fallback, false);
    const d = (s) => p.sources.get(sourceKey(s.url));
    assert.equal(d(kurd).language, 'Telugu', 'tel makes a subtitle source Telugu');
    assert.equal(d(hindi).language, 'Tamil', 'tam replaces another listed language');
    assert.equal(d(tel).drop, true);
    assert.equal(d(eng).language, 'English', 'eng is no evidence: the label stands');
    assert.deepEqual([p.proven, p.fixed], [1, 3]);
});

function server(routes) {
    return new Promise((resolve) => {
        const sockets = new Set();
        const s = http.createServer((req, res) => { const h = routes[req.url]; if (h) h(req, res); else { res.statusCode = 404; res.end(); } });
        s.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
        s.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${s.address().port}`,
            close: () => { for (const c of sockets) c.destroy(); s.close(); } }));
    });
}

test('finding 1: a hanging rendition stays, an error rendition goes (real hanging server)', async () => {
    const srv = await server({ '/ok.m3u8': (q, r) => r.end('#EXTM3U'), '/hang.m3u8': () => {}, '/gone.m3u8': (q, r) => { r.statusCode = 404; r.end(); },
        '/fail.m3u8': (q, r) => q.socket.destroy() });
    try {
        const u = (p) => `${srv.base}${p}`;
        const logs = [];
        const t0 = Date.now();
        const dead = await deadRenditions([u('/ok.m3u8'), u('/hang.m3u8'), u('/gone.m3u8'), u('/fail.m3u8')], { fetch, timeoutMs: 300, log: (m) => logs.push(m) });
        assert.deepEqual([...dead].sort(), [u('/fail.m3u8'), u('/gone.m3u8')].sort());
        assert.ok(Date.now() - t0 < 2000);
        assert.ok(logs.some((m) => /kept: no answer in 300ms/.test(m)));
    } finally { srv.close(); }
});

// ---- evidence reads (M25, M26, M27, M54) and stated language (M22, M23, M29) ----
const { mp4Head } = require('../lib/media/mp4Head');
const { mpdUrlOf, mpdAudioLang, mpdTag } = require('../providers/types/steps/proofMpd');
const { statedLanguage, renditionAudio } = require('../providers/types/steps/proofStated');

const box = (type, ...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
const packLang = (l) => ((l.charCodeAt(0) - 0x60) << 10) | ((l.charCodeAt(1) - 0x60) << 5) | (l.charCodeAt(2) - 0x60);
function mvhd(scale, dur) { const b = Buffer.alloc(100); b.writeUInt32BE(scale, 12); b.writeUInt32BE(dur, 16); return box('mvhd', b); }
function trak(handler, lang) {
    const md = Buffer.alloc(24); md.writeUInt32BE(1000, 12); md.writeUInt16BE(packLang(lang), 20);
    const hd = Buffer.alloc(24); hd.write(handler, 8, 'latin1');
    return box('trak', box('mdia', box('mdhd', md), box('hdlr', hd)));
}
const mp4File = (langs) => Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', mvhd(1000, 7200000), trak('vide', 'und'), ...langs.map((l) => trak('soun', l))), box('mdat', Buffer.alloc(300000))]);
function fileServer(bytes, { ranges = true } = {}) {
    const seen = [];
    return server({
        '/f.mp4': (q, r) => {
            seen.push(q.headers.range || 'none');
            const m = /bytes=(\d+)-(\d+)/.exec(q.headers.range || '');
            if (ranges && m) { const a = Number(m[1]); const b = Math.min(Number(m[2]), bytes.length - 1); r.statusCode = 206; r.end(bytes.subarray(a, b + 1)); } else r.end(bytes);
        },
        '/hang.mp4': () => {},
        '/gone.mp4': (q, r) => { r.statusCode = 403; r.end(); },
    }).then((s) => Object.assign(s, { seen }));
}

test('M27, M54: mp4 header language and length from range reads only; errors give no evidence', async () => {
    const srv = await fileServer(mp4File(['tel']));
    try {
        assert.deepEqual(await mp4Head(`${srv.base}/f.mp4`, { fetch, timeoutMs: 2000 }), { lang: 'tel', durationSec: 7200 });
        assert.ok(srv.seen.length >= 1 && srv.seen.every((h) => /^bytes=\d+-\d+$/.test(h)), srv.seen.join(','));
        const t0 = Date.now();
        assert.deepEqual(await mp4Head(`${srv.base}/hang.mp4`, { fetch, timeoutMs: 200 }), { lang: null, durationSec: null });
        assert.ok(Date.now() - t0 < 1500);
        assert.equal((await mp4Head(`${srv.base}/gone.mp4`, { fetch, timeoutMs: 500 })).lang, null);
    } finally { srv.close(); }
    const two = await fileServer(mp4File(['tel', 'tam']), { ranges: false });
    try { assert.equal((await mp4Head(`${two.base}/f.mp4`, { fetch, timeoutMs: 2000 })).lang, null, 'two audio languages: no single tag'); } finally { two.close(); }
});

test('M25, M26: manifest url and audio tag equal the current code', () => {
    const spec = { host: 'cdn.example', signParams: ['Policy', 'Signature', 'Key-Pair-Id'] };
    const real = (u) => old.call('mm.mpdUrlOf', u); const sign = 'Policy=p&Signature=s&Key-Pair-Id=k';
    // The current code is pinned to its own host; compare on that host, then prove the host is the record's.
    const H = 'sacdn.hakunaymatata.com';
    const urls = [`https://${H}/dash/abc/master.m3u8?${sign}`, `https://${H}/dash/abc/master.m3u8`, `https://w.example/p?url=${encodeURIComponent(`https://${H}/dash/x/a.m3u8`)}&${sign}`,
        `https://${H}/other/abc/master.m3u8?${sign}`, 'not a url'];
    for (const u of urls) assert.equal(mpdUrlOf(u, { ...spec, host: H }), real(u), u);
    assert.equal(mpdUrlOf(`https://cdn.example/dash/abc/m.m3u8?${sign}`, spec), `https://cdn.example/dash/abc/index.mpd?Policy=p&Signature=s&Key-Pair-Id=k`);
    const texts = ['<MPD><AdaptationSet contentType="audio" lang="TEL"></AdaptationSet></MPD>', '<AdaptationSet mimeType="audio/mp4" lang="tam"><AdaptationSet contentType="audio" lang="tel">',
        '<AdaptationSet contentType="video" lang="eng">', '<AdaptationSet contentType="audio" lang=" ">', ''];
    for (const t of texts) assert.equal(mpdAudioLang(t), old.call('mm.mpdAudioLang', t), t);
});

test('M26, M54: manifest tag read: ok, error status, not a manifest, timeout', async () => {
    const srv = await server({ '/ok.mpd': (q, r) => r.end('<MPD><AdaptationSet contentType="audio" lang="tel"/></MPD>'), '/gone.mpd': (q, r) => { r.statusCode = 403; r.end(); },
        '/html.mpd': (q, r) => r.end('<html>'), '/hang.mpd': () => {} });
    try {
        const o = { fetch, timeoutMs: 200 };
        assert.deepEqual(await mpdTag(`${srv.base}/ok.mpd`, { ...o, remember: () => ({ duration: 9000 }) }), { ok: true, lang: 'tel', durationSec: 9000 });
        assert.deepEqual(await mpdTag(`${srv.base}/gone.mpd`, o), { ok: false, error: 'HTTP 403' });
        assert.deepEqual(await mpdTag(`${srv.base}/html.mpd`, o), { ok: false, error: 'not an MPD' });
        assert.deepEqual(await mpdTag(`${srv.base}/hang.mpd`, o), { ok: false, error: 'no answer in 200ms' });
    } finally { srv.close(); }
});

test('M23: stated language equals the current code (sub and Original are none)', () => {
    const o = { none: ['original'], subtitleWords: true };
    for (const raw of ['Telugu', 'telugu', 'Telugu sub', 'Tamil subs', 'Hindi subtitles', 'Original', 'ORIGINAL', '', null, 'Hindi dubbed', 'Kurdish sub', 'English', 'Klingon'])
        assert.equal(statedLanguage(raw, o), old.call('mm.sourceLanguage', { language: raw }), String(raw));
});

test('M22, M29: one rendition stamped only when alone and generic; equals the current code', () => {
    const GEN = '^(audio|audio\\s*\\d+|track\\s*\\d*|default|main|aac|stereo|sound)$';
    const m = (rs) => `#EXTM3U\n${rs.map((r) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",${r}`).join('\n')}\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8\n`;
    const base = 'https://media.example/v/1/master.m3u8';
    const masters = [m([]), m(['NAME="Audio",URI="a1.m3u8"']), m(['NAME="Tamil",URI="a1.m3u8"']), m(['NAME="Audio",LANGUAGE="und",URI="a1.m3u8"']),
        m(['NAME="Track 1",LANGUAGE="te",URI="a1.m3u8"']), m(['NAME="Audio",URI="a1.m3u8"', 'NAME="Audio 2",URI="a2.m3u8"']), m(['NAME="[2] Hindi (Original)",URI="a1.m3u8"']), m(['URI="a1.m3u8"'])];
    for (const text of masters) {
        for (const stamp of [null, 'Telugu']) {
            for (const dead of [null, new Set(['https://media.example/v/1/a1.m3u8'])]) {
                assert.deepEqual(renditionAudio(text, base, { dead, stamp, genericNames: GEN }), old.call('mm.audioFromMaster', text, base, dead, stamp), `${text} ${stamp} ${Boolean(dead)}`);
            }
        }
    }
    const two = renditionAudio(m(['NAME="Audio",URI="a1.m3u8"', 'NAME="Audio",URI="a2.m3u8"']), base, { dead: new Set(['https://media.example/v/1/a2.m3u8']), stamp: 'Telugu', genericNames: GEN });
    assert.equal(two[0].language, null, 'two renditions counted before the dead one leaves: not stamped');
});

// ---- first segment verdicts (M39, M40, M48, S9, S22) ----
const seg = require('../providers/types/steps/proofSegment');
const { createHeaderBook } = require('../lib/selfheal/headerProfile');

test('M39: image and media heads equal the current code', () => {
    const heads = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [0x47, 0x40, 0x11, 0x10, 0x00, 0xff], [...Buffer.from('....ftypisom')],
        [...Buffer.from('ID3')], [0xff, 0xf1], [0x1a, 0x45, 0xdf, 0xa3], [...Buffer.from('<html>')], [...Buffer.from('GET text')], []];
    for (const h of heads) {
        assert.equal(seg.looksLikeImage(h), old.call('mm.looksLikeImage', h), String(h));
        assert.equal(seg.looksLikeMedia(h), old.call('mm.looksLikeMedia', h), String(h));
    }
});

// Moved from vidboltRelayPerRow (review 2026-12-24): one "G" at byte 0 is not an MPEG-TS sync on its own.
test('a direct file that answers with a GIF or text is not proven ok', () => {
    for (const b of [Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00', 'latin1'), Buffer.from('Gone away, sorry'), Buffer.from('<html><body>no</b')]) {
        assert.equal(seg.looksLikeMedia(b), false, b.toString('latin1'));
    }
    assert.equal(seg.looksLikeMedia(Buffer.from([0x47, 0x40, 0x11, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), true);
    assert.equal(seg.looksLikeMedia(Buffer.from('\0\0\0\x20ftypisom\0\0\0\0', 'latin1')), true);
});

test('M40, M48, S9: first segment verdict table, one alternate profile on 403 (real server)', async () => {
    const ts = Buffer.alloc(188 * 20, 0xff); ts[0] = 0x47; ts[1] = 0x40;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const level = (s) => (q, r) => r.end(`#EXTM3U\n#EXTINF:6,\n${s}\n#EXT-X-ENDLIST\n`);
    const srv = await server({
        '/ok/v.m3u8': level('s.ts'), '/ok/s.ts': (q, r) => r.end(ts),
        '/img/v.m3u8': level('s.ts'), '/img/s.ts': (q, r) => r.end(png),
        '/gone/v.m3u8': level('s.ts'), '/gone/s.ts': (q, r) => { r.statusCode = 404; r.end(); },
        '/lvl/v.m3u8': (q, r) => { r.statusCode = 500; r.end(); },
        '/html/v.m3u8': level('s.ts'), '/html/s.ts': (q, r) => r.end('<html><body>'),
        '/ref/v.m3u8': level('s.ts'), '/ref/s.ts': (q, r) => { if (q.headers.referer) r.end(ts); else { r.statusCode = 403; r.end(); } },
        '/hang/v.m3u8': level('s.ts'), '/hang/s.ts': () => {},
        '/f.mp4': (q, r) => r.end(Buffer.from('\0\0\0\x18ftypisom')), '/nof.mp4': (q, r) => { r.statusCode = 403; r.end(); },
    });
    const master = (dir) => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\n${srv.base}/${dir}/v.m3u8\n`;
    const run = (dir, extra = {}) => seg.firstSegment({ text: master(dir), url: `${srv.base}/${dir}/m.m3u8`, headers: {}, capMs: 400, fetch, book: createHeaderBook(), ...extra });
    try {
        assert.equal((await run('ok')).verdict, 'ok');
        assert.equal((await run('img')).verdict, 'disguised');
        assert.equal((await run('gone')).verdict, 404);
        assert.equal((await run('lvl')).verdict, 500);
        assert.equal((await run('html')).verdict, null);
        assert.equal((await run('ref')).verdict, 403, 'no alternate set: the 403 stands');
        const alt = await run('ref', { altHeaders: { Referer: 'https://page.example/' } });
        assert.equal(alt.verdict, 'ok');
        assert.equal(alt.profile, 'referer');
        assert.equal(alt.headers.Referer, 'https://page.example/');
        const t0 = Date.now();
        const hung = (await run('hang')).verdict;
        assert.ok(hung === undefined || hung === null, 'no answer in the cap: unknown, row unmarked (the cap and the read abort race, as today)');
        assert.ok(Date.now() - t0 < 1500);
        const withTracks = await run('ok', { tracks: true });
        assert.equal(withTracks.verdict, 'ok');
        const file = (p) => seg.firstSegment({ text: null, url: `${srv.base}${p}`, headers: {}, capMs: 400, fetch, book: createHeaderBook() });
        assert.equal((await file('/f.mp4')).verdict, 'ok');
        assert.equal((await file('/nof.mp4')).verdict, 403);
    } finally { srv.close(); }
});

// ---- file tags on untagged rows (M36) ----
const { tagLabel, applyTagLabel } = require('../providers/types/steps/proofTags');

test('M36: PMT tag matrix equals the current code (English never labels, never after a tag drop)', () => {
    const T = (...l) => l.map((language) => ({ language }));
    const trackSets = [T('Telugu'), T('English'), T('English', 'English'), T('Tamil', 'Telugu'), T('Hindi'), T(), T('English', 'Tamil')];
    const claims = [null, { reason: 'mpd', listed: 'Telugu' }, { reason: 'duplicate', listed: 'Telugu' }, { reason: 'duplicate', listed: 'Hindi' }, { reason: 'duplicate', listed: null }];
    for (const tracks of trackSets) {
        for (const claim of claims) {
            for (const languages of [[], ['Tamil']]) {
                const was = old.call('mm.labelFromSegment', { url: 'https://h.example/a.m3u8', quality: '1080p', languages: [...languages], title: 't' }, tracks, 1, claim);
                const row = { url: 'https://h.example/a.m3u8', quality: '1080p', languages: [...languages], title: 't' };
                const v = tagLabel(row, tracks, { language: 'Telugu', codes: CODES, ignore: ['English'], claim: claim && { ...claim, reason: claim.reason === 'mpd' ? 'tag' : claim.reason } });
                if (v && v.languages) applyTagLabel(row, v.languages);
                assert.deepEqual([row.languages, row.languageSource, row.audio], [was.languages, was.languageSource, was.audio], JSON.stringify({ tracks, claim, languages }));
            }
        }
    }
});

// ---- host guess (M9, M52) ----
const { hostGuess } = require('../providers/types/steps/proofGuess');
const Books = require('../providers/types/jsonSourceBooks');

test('M9, M52: host guess used once known, one background check per host, unknown not kept, ttl from the book', async () => {
    Books._reset();
    let now = 1000;
    const rec = { id: 'proofx', source: { a: 1 } };
    const book = Books.of(rec).scope('proof').book('hostGuess', { ttlMs: 6 * 3600 * 1000, max: 500, now: () => now });
    const inflight = new Map();
    let calls = 0;
    const check = async () => { calls += 1; return true; };
    assert.equal(hostGuess(book, inflight, 'https://a.example/v.m3u8', check), null, 'first sight: no guess yet');
    assert.equal(hostGuess(book, inflight, 'https://a.example/w.m3u8', check), null);
    await Promise.all(inflight.values());
    assert.equal(calls, 1, 'one check per host');
    assert.equal(hostGuess(book, inflight, 'https://a.example/x.m3u8', check), true, 'known: used at once');
    now += 6 * 3600 * 1000 + 1;
    assert.equal(hostGuess(book, inflight, 'https://a.example/x.m3u8', check), null, 'past the ttl: checked again');
    await Promise.all(inflight.values());
    const unknown = async () => null;
    hostGuess(book, inflight, 'https://b.example/v.m3u8', unknown);
    await Promise.all(inflight.values());
    assert.equal(book.has('b.example'), false, 'unknown is not kept');
    const trial = Books.of(rec, { trial: true }).scope('proof').book('hostGuess', { ttlMs: 1000, max: 5 });
    hostGuess(trial, new Map(), 'https://c.example/v.m3u8', check);
    assert.equal(book.has('c.example'), false, 'a trial keeps nothing in the record book');
});

test('C21: packager default tag not trusted (one eng tag on Telugu, Tamil, Kannada files); a single disagreeing file keeps its tag', () => {
    const { packagerDefaults } = require('../providers/types/steps/proofTags');
    const p = (lang, file, tags) => ({ row: { lang, file }, listed: [lang], file, tags });
    const adipurush = [p('Telugu', 'h/A_Telugu/', ['English']), p('Tamil', 'h/A_Tamil/', ['English']), p('Kannada', 'h/A_Kannada/', ['English'])];
    assert.equal(packagerDefaults(adipurush).size, 3);
    const inception = [p('English', 'h/I_en/', ['English']), p('Tamil', 'h/I_ta/', ['English']), p('Hindi', 'h/I_ost/', null)];
    assert.equal(packagerDefaults(inception).size, 0, 'one disagreeing file: its tag stands');
    const sameFile = [p('Telugu', 'h/one/', ['English']), p('Tamil', 'h/one/', ['English'])];
    assert.equal(packagerDefaults(sameFile).size, 0, 'one file listed twice is not two files');
    const multi = [p('Telugu', 'h/a/', ['English', 'Telugu']), p('Tamil', 'h/b/', ['English', 'Tamil'])];
    assert.equal(packagerDefaults(multi).size, 0, 'only a single tag can be a default');
});

// ---- through the real engine flow (jsonSource.create -> titleSteps -> call points), part loaded alone ----------
const fs = require('node:fs');
const path = require('node:path');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');

const quiet = async (fn, logs = []) => { const l = console.log; console.log = (...a) => logs.push(a.join(' ')); try { return await fn(); } finally { console.log = l; } };
const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const TEL_TS = fs.readFileSync(path.join(__dirname, 'fixtures/multimovies/vidbolt-leo-pmt-tel.ts'));
const tsWith = (code) => { const b = Buffer.from(TEL_TS); b.write(code, TEL_TS.indexOf(Buffer.from('tel'))); return b; };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
const MASTER = (v = 'v/720.m3u8', media = '') => `#EXTM3U\n${media}#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\n${v}\n`;
const MEDIA_PL = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg-0.ts\n#EXT-X-ENDLIST\n';

/** A real local server: route(host, path, headers) -> { status, body, delayMs } or 'hang'. read and fetch map https://<host>. */
async function flowServer(route) {
    const open = new Set();
    const seen = [];
    const srv = http.createServer((req, res) => {
        open.add(res); res.on('close', () => open.delete(res));
        seen.push({ host: req.headers['x-host'], path: req.url, headers: req.headers });
        const r = route(req.headers['x-host'], req.url, req.headers);
        if (r === 'hang') return;
        setTimeout(() => { if (res.destroyed) return; res.writeHead(r.status || 200); res.end(Buffer.isBuffer(r.body) ? r.body : typeof r.body === 'string' ? r.body : JSON.stringify(r.body)); }, r.delayMs || 0);
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const local = (url) => { const u = new URL(url); return `http://127.0.0.1:${srv.address().port}${u.pathname}${u.search}`; };
    const fetchOf = (url, o = {}) => fetch(local(url), { ...o, headers: { ...(o.headers || {}), 'x-host': new URL(url).hostname } });
    const read = async (url, o = {}) => {
        const sig = AbortSignal.any([AbortSignal.timeout(o.timeoutMs || 1500), ...(o.signal ? [o.signal] : []), ...(o.cancel ? [o.cancel] : [])]);
        const r = await fetchOf(url, { headers: o.headers || {}, signal: sig });
        const buf = Buffer.from(await r.arrayBuffer());
        return { status: r.status, text: buf.toString('utf8'), ...(o.bytes ? { bytes: buf } : {}), retryAfter: r.headers.get('retry-after'), url };
    };
    const close = () => new Promise((ok) => { for (const r of open) r.destroy(); srv.close(() => ok()); });
    return { read, fetch: fetchOf, seen, close };
}
const depsOf = (srv, more = {}) => ({ read: srv.read, fetch: srv.fetch, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(),
    cachedTags: () => null, probeLater: () => {}, verifyBytes: async () => ({ ok: true }), tsCached: () => null, later: () => {}, ...more });
const answer = (masters) => ({ status: 200, body: { data: { id: '9041', masters } } });
const ENGINE3 = { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: { 'User-Agent': 'UA1', Referer: 'https://api.example/' } };
let recN = 0;
const rec = (source) => ({ id: `fx4-proof-${++recN}`, label: 'fx', type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [], source: { ...ENGINE3, ...source } });
const mastersRec = (extra = {}, list = ['a', 'b', 'c'], mode = 'all') => rec({ base: 'https://api.example',
    requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }], pick: { item: 'data', titleId: 'id' }, output: 'master',
    fields: { list: 'masters', url: 'url', language: 'language' }, sources: { mode, askEach: { as: 'src', list, fromStep: 'answer' } }, ...extra });
const CLAIM = { oneClaimWins: { language: 'Telugu', acrossAnswers: true, evidence: { mpd: { host: 'mpd.example', signParams: ['sig'], codes: CODES }, timeoutMs: 800 } } };
const byName = (rows) => Object.fromEntries(rows.map((r) => [new URL(r.url).pathname.split('/').filter(Boolean).slice(-2).join('/'), r]));
async function run(record, srv, { deps = {}, trial = true, logs, limits } = {}) {
    assert.equal(errorOf(record), null);
    Books._reset();
    return quiet(() => jsonSource.create(record, { deps: depsOf(srv, deps), trial, ...(limits ? { limits } : {}) }).resolveTitle('9041', 'movie'), logs);
}
// Every part in the steps folder (asks, catalogue, proof, rows), as the server loads them.
const ALL_PARTS = () => [...STEPS.loadFrom(STEPS.STEPS_DIR).parts];
function withProof(extra = []) { return STEPS._use([...ALL_PARTS(), ...extra]); }

test('flow M24, finding 4: one plan over every answer; a failed source adds no wait; never-together claims: none stands', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (host === 'media.example') return { status: 200, body: MASTER() };
        if (p.endsWith('/a')) return answer([{ url: 'https://media.example/x/master.m3u8', language: 'Telugu' }]);
        if (p.endsWith('/b')) return { status: 500, body: 'no' };
        if (p.endsWith('/c')) return { ...answer([{ url: 'https://media.example/y/master.m3u8', language: 'Telugu' }, { url: 'https://media.example/z/master.m3u8', language: 'Tamil' }]), delayMs: 150 };
        if (p.endsWith('/d')) return answer([{ url: 'https://media.example/x/master.m3u8', language: 'Telugu' }, { url: 'https://media.example/y/master.m3u8', language: 'Telugu' }]);
        return { status: 404, body: '' };
    });
    try {
        const t0 = Date.now();
        const rows = await run(mastersRec({ languages: CLAIM }), srv);
        assert.ok(Date.now() - t0 < 900, `took ${Date.now() - t0}`);
        const by = byName(rows);
        assert.deepEqual([by['x/master.m3u8'].languages, by['y/master.m3u8'].languages, by['z/master.m3u8'].languages], [[], [], ['Tamil']]);
        // d lists both claims together, so the last listed (y) wins and x is unlabelled, wherever d answers.
        const two = byName(await run(mastersRec({ languages: CLAIM }, ['a', 'd']), srv));
        assert.deepEqual([two['x/master.m3u8'].languages, two['y/master.m3u8'].languages], [[], ['Telugu']]);
    } finally { await srv.close(); undo(); }
});

test('flow M28, finding 3: when every claim has a manifest tag, the tags relabel every source (tel names a "sub" source)', async () => {
    const undo = withProof();
    const mpd = (lang) => `<MPD><Period><AdaptationSet contentType="audio" lang="${lang}"></AdaptationSet></Period></MPD>`;
    const srv = await flowServer((host, p) => {
        if (host === 'mpd.example' && p.startsWith('/dash/k1/index.mpd')) return { status: 200, body: mpd('tam') };
        if (host === 'mpd.example' && p.startsWith('/dash/k2/index.mpd')) return { status: 200, body: mpd('tel') };
        if (host === 'mpd.example') return { status: 200, body: MASTER() };
        if (p.endsWith('/a')) return answer([{ url: 'https://mpd.example/dash/k1/master.m3u8?sig=1', language: 'Telugu' }, { url: 'https://mpd.example/dash/k2/master.m3u8?sig=2', language: 'Kurdish sub' }]);
        return { status: 404, body: '' };
    });
    try {
        const rows = await run(mastersRec({ languages: { ...CLAIM, statedText: { noSubtitleWords: true } } }, ['a']), srv);
        const by = byName(rows);
        assert.deepEqual(by['k1/master.m3u8'].languages, [], 'its own tag says Tamil: the Telugu claim is unlabelled');
        assert.deepEqual(by['k2/master.m3u8'].languages, ['Telugu'], 'tel tag: Telugu');
        assert.ok(srv.seen.some((x) => x.path === '/dash/k1/index.mpd?sig=1'));
    } finally { await srv.close(); undo(); }
});

// Real part A phased mode (sources.phased) and real part D late rows (late.lateRows): a cut source runs on, its rows
// are built late, kept by part D, and carried by the next call of the title. The phase's language plan decides them.
const lateRec = (extra = {}) => {
    const r = mastersRec({ languages: CLAIM, late: { lateRows: { keepMs: 300000, titlesMax: 500 } }, ...extra }, ['a', 'b', 'c'], 'phased');
    r.source.sources.phased = { stepMs: 300, lateMs: 3000 };
    return r;
};
const titleAnswer = (tmdb, masters) => ({ status: 200, body: { data: { id: tmdb, masters } } });

test('flow M55, R7, M17: real phased mode and part D late rows: a late Telugu claim without proof is not stamped when the phase had one; a proven one keeps Telugu; no claim in the phase: the late claim stands', async () => {
    const undo = withProof();
    const cFails = new Set();
    const mpd = (lang) => `<MPD><Period><AdaptationSet contentType="audio" lang="${lang}"></AdaptationSet></Period></MPD>`;
    const srv = await flowServer((host, p) => {
        if (host === 'mpd.example' && p.startsWith('/dash/p/index.mpd')) return { status: 200, body: mpd('tel') };
        if (host === 'media.example' || host === 'mpd.example') return { status: 200, body: MASTER() };
        const [, , tmdb, which] = p.split('/');
        const m = (n, language, h = 'media.example') => ({ url: `https://${h}/${tmdb}/${n}/master.m3u8${h === 'mpd.example' ? '?sig=1' : ''}`, language });
        if (which === 'b') return 'hang';
        if (tmdb === '9043') {
            if (which === 'a') return titleAnswer(tmdb, [m('x', 'Telugu'), m('w', 'Hindi')]);
            if (cFails.has(tmdb)) return { status: 500, body: 'no' };
            // Late, no proof: the phase's claim and a new claim together. Alone it would win (last listed).
            return { ...titleAnswer(tmdb, [m('x', 'Telugu'), m('l', 'Telugu'), m('t', 'Tamil')]), delayMs: 600 };
        }
        if (tmdb === '9041') {
            if (which === 'a') return titleAnswer(tmdb, [m('x', 'Telugu'), m('w', 'Hindi')]);
            if (cFails.has(tmdb)) return { status: 500, body: 'no' };
            // Late: the phase's claim again, an unproven claim, a claim its own manifest proves (tel), and a Tamil source.
            return { ...titleAnswer(tmdb, [m('x', 'Telugu'), m('l', 'Telugu'), { url: `https://mpd.example/dash/p/master.m3u8?sig=1`, language: 'Telugu' }, m('t', 'Tamil')]), delayMs: 600 };
        }
        if (which === 'a') return titleAnswer(tmdb, [m('w', 'Hindi')]);
        if (cFails.has(tmdb)) return { status: 500, body: 'no' };
        return { ...titleAnswer(tmdb, [m('l', 'Telugu')]), delayMs: 600 };
    });
    // One record for every call: part D keeps late rows per record and title.
    const record = lateRec();
    const call = (tmdb) => quiet(() => jsonSource.create(record, { deps: depsOf(srv), trial: false }).resolveTitle(tmdb, 'movie'));
    // The late end logs after the call returns: keep the wait quiet too.
    const settle = () => quiet(() => new Promise((ok) => setTimeout(ok, 1000)));
    const last2 = (r) => new URL(r.url).pathname.split('/').filter(Boolean).slice(-2).join('/');
    try {
        assert.equal(errorOf(record), null);
        Books._reset();
        const t0 = Date.now();
        const rows = await call('9041');
        assert.ok(Date.now() - t0 < 1000, `the hanging and the slow source do not hold the answer: took ${Date.now() - t0}`);
        const by = Object.fromEntries(rows.map((r) => [last2(r), r.languages]));
        assert.deepEqual([by['x/master.m3u8'], by['w/master.m3u8']], [['Telugu'], ['Hindi']]);
        assert.ok(!('l/master.m3u8' in by), 'c was cut by the phase');
        await settle();
        // The next call: c fails, so part D carries its late rows. Their labels are the phase plan's.
        cFails.add('9041');
        const next = Object.fromEntries((await call('9041')).map((r) => [last2(r), r]));
        assert.deepEqual(next['l/master.m3u8'] && next['l/master.m3u8'].languages, [], 'late Telugu, no proof, the phase had a claim: not stamped');
        assert.deepEqual(next['p/master.m3u8'] && next['p/master.m3u8'].languages, ['Telugu'], 'late Telugu proven by its own tag: kept');
        assert.deepEqual(next['t/master.m3u8'] && next['t/master.m3u8'].languages, ['Tamil'], 'a late non-claim keeps its language');
        assert.deepEqual(next['x/master.m3u8'].languages, ['Telugu']);
        // The duplicate rule alone: a late answer that lists the phase's claim with a new unproven claim.
        await call('9043');
        await settle();
        cFails.add('9043');
        const dup = Object.fromEntries((await call('9043')).map((r) => [last2(r), r.languages]));
        assert.deepEqual([dup['x/master.m3u8'], dup['l/master.m3u8'], dup['t/master.m3u8']], [['Telugu'], [], ['Tamil']], 'late claim after one in the phase: not stamped twice');
        // No claim in the phase: the only Telugu claim arrives late and stands.
        assert.ok(!('l/master.m3u8' in Object.fromEntries((await call('9042')).map((r) => [last2(r), 1]))));
        await settle();
        cFails.add('9042');
        const alone = Object.fromEntries((await call('9042')).map((r) => [last2(r), r.languages]));
        assert.deepEqual(alone['l/master.m3u8'], ['Telugu'], 'the only claim, late, carried with Telugu');
    } finally { await srv.close(); undo(); }
});

test('flow: one-after-another modes never stall on the plan (inTurn, hedge) and label from the answers so far', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (host === 'media.example') return { status: 200, body: MASTER() };
        if (p.endsWith('/a')) return { status: 500, body: 'no' };
        if (p.endsWith('/b')) return answer([{ url: 'https://media.example/x/master.m3u8', language: 'Telugu' }]);
        return answer([{ url: 'https://media.example/q/master.m3u8', language: 'Telugu' }]);
    });
    try {
        for (const mode of ['inTurn', 'hedge']) {
            const t0 = Date.now();
            const stall = new Promise((ok, no) => setTimeout(() => no(new Error(`${mode} stalled on the plan`)), 1500).unref());
            const rows = await Promise.race([stall, run(mastersRec({ languages: CLAIM, sources: { mode, ...(mode === 'hedge' ? { afterMs: 2000 } : {}), askEach: { as: 'src', list: ['a', 'b', 'c'], fromStep: 'answer' } } }), srv)]);
            assert.ok(Date.now() - t0 < 900, `${mode} took ${Date.now() - t0}`);
            assert.deepEqual(byName(rows)['x/master.m3u8'].languages, ['Telugu'], mode);
        }
    } finally { await srv.close(); undo(); }
});

test('flow M41, finding 1: a hanging audio rendition stays, a 404 rendition goes (real hanging server)', async () => {
    const undo = withProof();
    const media = '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",URI="a/te.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Tamil",LANGUAGE="ta",URI="a/ta.m3u8"\n';
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/te.m3u8')) return 'hang';
        if (p.endsWith('/ta.m3u8')) return { status: 404, body: '' };
        if (host === 'media.example') return { status: 200, body: MASTER('v/720.m3u8', media).replace('RESOLUTION=1280x720', 'RESOLUTION=1280x720,AUDIO="a"') };
        return answer([{ url: 'https://media.example/x/master.m3u8', language: 'Hindi' }]);
    });
    try {
        const logs = [];
        const t0 = Date.now();
        const rows = await run(mastersRec({ verify: { audioRenditions: { timeoutMs: 300 } } }, ['a']), srv, { logs });
        assert.ok(Date.now() - t0 < 1200);
        assert.deepEqual(rows[0].audio.map((a) => a.language), ['Telugu']);
        assert.deepEqual(rows[0].languages, ['Telugu']);
        assert.ok(logs.some((m) => /kept: no answer in 300ms/.test(m)) && logs.some((m) => /dropped: HTTP 404/.test(m)), logs.join('\n'));
    } finally { await srv.close(); undo(); }
});

test('flow M22, M29, finding 11: one generic rendition takes the plan language; a named one keeps its name; zero renditions stay unlabelled', async () => {
    const undo = withProof();
    const one = (name) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="${name}",URI="a/1.m3u8"\n`;
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/1.m3u8')) return { status: 200, body: MEDIA_PL };
        if (host === 'media.example' && p.startsWith('/g/')) return { status: 200, body: MASTER('v/720.m3u8', one('Audio')) };
        if (host === 'media.example' && p.startsWith('/n/')) return { status: 200, body: MASTER('v/720.m3u8', one('Tamil')) };
        if (host === 'media.example') return { status: 200, body: MASTER() };
        return answer(['g', 'n', 'z'].map((k) => ({ url: `https://media.example/${k}/master.m3u8`, language: 'Telugu' })));
    });
    try {
        const rows = await run(mastersRec({ languages: { stated: { oneRendition: { genericNames: '^(audio|track\\s*\\d*)$', zeroRenditions: false } } } }, ['a']), srv);
        const by = byName(rows);
        assert.deepEqual(by['g/master.m3u8'].languages, ['Telugu']);
        assert.deepEqual(by['n/master.m3u8'].languages, ['Tamil']);
        assert.deepEqual(by['z/master.m3u8'].languages, [], 'muxed master: not stamped');
    } finally { await srv.close(); undo(); }
});

test('flow M41 with stated languages: a dropped rendition does not move the others onto its address', async () => {
    const undo = withProof();
    const r = (name, code, uri) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="${name}",LANGUAGE="${code}",URI="a/${uri}.m3u8"\n`;
    const media = r('Telugu', 'te', 'a0') + r('Tamil', 'ta', 'a1') + r('Hindi', 'hi', 'a2');
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/a1.m3u8')) return { status: 500, body: '' };
        if (/\/a[02]\.m3u8$/.test(p)) return { status: 200, body: MEDIA_PL };
        if (host === 'media.example') return { status: 200, body: MASTER('v/720.m3u8', media).replace('RESOLUTION=1280x720', 'RESOLUTION=1280x720,AUDIO="a"') };
        return answer([{ url: 'https://media.example/x/master.m3u8', language: 'Telugu' }]);
    });
    try {
        const rec = mastersRec({ languages: { stated: { oneRendition: { genericNames: '^(audio)$', zeroRenditions: false } } }, verify: { audioRenditions: { timeoutMs: 1000 } } }, ['a']);
        const rows = await run(rec, srv);
        assert.deepEqual(rows[0].audio.map((a) => [a.language, a.uri && a.uri.split('/').pop()]), [['Telugu', 'a0.m3u8'], ['Hindi', 'a2.m3u8']]);
    } finally { await srv.close(); undo(); }
});

test('flow: a master with an untagged rendition of its own stays selectable when no language is known (old: any AUDIO rendition)', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/1.m3u8')) return { status: 200, body: MEDIA_PL };
        if (host === 'media.example') return { status: 200, body: MASTER('v/720.m3u8', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Audio",URI="a/1.m3u8"\n') };
        return answer([{ url: 'https://media.example/u/master.m3u8', language: null }]);
    });
    try {
        const rows = await run(mastersRec({ languages: { stated: { oneRendition: { genericNames: '^(audio)$', zeroRenditions: false } } } }, ['a']), srv);
        assert.deepEqual(rows[0].languages, []);
        assert.equal(rows[0].selectableAudio, true);
    } finally { await srv.close(); undo(); }
});

const SEG = (extra = {}) => ({ firstSegment: { on: ['master', 'file'], disguised: 'mark', refused: 'mark', timeoutMs: 400, ...extra } });
test('flow M39, M40, M52, M9: disguised and refused rows sink, never vanish; one alternate header profile on 403; host guess then own verdict', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p, h) => {
        if (p.endsWith('/720.m3u8')) return { status: 200, body: MEDIA_PL };
        if (host === 'img.example' && p.endsWith('seg-0.ts')) return { status: 206, body: PNG };
        if (host === 'ref.example' && p.endsWith('seg-0.ts')) return h.referer ? { status: 206, body: tsWith('tel') } : { status: 403, body: '' };
        if (host === 'no.example' && p.endsWith('seg-0.ts')) return { status: 403, body: '' };
        if (host === 'slow.example' && p.endsWith('seg-0.ts')) return 'hang';
        if (p.endsWith('/master.m3u8')) return { status: 200, body: MASTER() };
        return answer(['img', 'ref', 'no', 'slow'].map((k) => ({ url: `https://${k}.example/x/master.m3u8`, language: 'Hindi' })));
    });
    try {
        const r = mastersRec({ verify: SEG({ hostGuess: { cacheMs: 60000 } }), media: { headerProfiles: { alternate: { 'User-Agent': 'UA1', Referer: 'https://api.example/' } } } }, ['a']);
        r.source.playbackHeaders = { 'User-Agent': 'UA1' };
        const rows = await run(r, srv);
        const by = Object.fromEntries(rows.map((x) => [new URL(x.url).hostname, x]));
        assert.equal(rows.length, 4, 'every row kept');
        assert.deepEqual(by['img.example'].byteCheck, { ok: false, reason: 'disguised' });
        assert.deepEqual(by['ref.example'].byteCheck, { ok: true });
        assert.equal(by['ref.example'].headers.Referer, 'https://api.example/', 'the alternate profile that worked is the row headers');
        assert.deepEqual(by['no.example'].byteCheck, { ok: false, reason: 'segment http 403' });
        assert.equal(by['slow.example'].byteCheck, undefined, 'no answer in time: unmarked');
        assert.deepEqual(by['img.example'].languages, ['Hindi'], 'a sunk row keeps its language');
    } finally { await srv.close(); undo(); }
});

test('flow: checks stop at ctx.leftMs (a 5 s segment cap never runs past a 700 ms title budget)', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/720.m3u8')) return { status: 200, body: MEDIA_PL };
        if (p.endsWith('seg-0.ts')) return 'hang';
        if (p.endsWith('/master.m3u8')) return { status: 200, body: MASTER() };
        return answer([{ url: 'https://media.example/x/master.m3u8', language: 'Telugu' }]);
    });
    try {
        const r = mastersRec({ verify: SEG({ timeoutMs: 5000 }) }, ['a']);
        const t0 = Date.now();
        const rows = await run(r, srv, { limits: { budgetMs: 700 } });
        assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0}`);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].byteCheck, undefined);
    } finally { await srv.close(); undo(); }
});

test('flow: a master first segment read starts when its text is in hand, so a phase that ends late still marks a refused row', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/720.m3u8')) return { status: 200, body: MEDIA_PL };
        if (host === 'no.example' && p.endsWith('seg-0.ts')) return { status: 403, body: '', delayMs: 500 };
        if (p.endsWith('/master.m3u8')) return { status: 200, body: MASTER() };
        if (p.endsWith('/b')) return 'hang';
        return answer([{ url: 'https://no.example/x/master.m3u8', language: 'Telugu' }]);
    });
    try {
        const r = mastersRec({ languages: CLAIM, verify: SEG({ timeoutMs: 3000 }) }, ['a', 'b'], 'phased');
        r.source.sources.phased = { stepMs: 900 };
        const rows = await run(r, srv, { limits: { budgetMs: 1300 } });
        assert.equal(rows.length, 1);
        assert.deepEqual(rows[0].byteCheck, { ok: false, reason: 'segment http 403' }, 'the read began before the phase ended');
    } finally { await srv.close(); undo(); }
});

test('flow M36, finding 9: a segment tag labels an untagged row; English never; never after the claim was dropped for its own tag', async () => {
    const undo = withProof();
    const mpd = (lang) => `<MPD><AdaptationSet contentType="audio" lang="${lang}"></AdaptationSet></MPD>`;
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/index.mpd?sig=1')) return { status: 200, body: mpd('tam') };
        if (p.endsWith('/720.m3u8')) return { status: 200, body: MEDIA_PL };
        if (p.endsWith('seg-0.ts')) return { status: 206, body: host === 'eng.example' ? tsWith('eng') : TEL_TS };
        if (p.includes('master.m3u8')) return { status: 200, body: MASTER() };
        return answer([{ url: 'https://tel.example/x/master.m3u8' }, { url: 'https://eng.example/x/master.m3u8' },
            { url: 'https://mpd.example/dash/k1/master.m3u8?sig=1', language: 'Telugu' }]);
    });
    try {
        const r = mastersRec({ languages: CLAIM, verify: SEG({ tracks: true }), finish: { fileLanguages: { probe: 'ts', from: 'firstSegment', ignoreTags: ['English'] } } }, ['a']);
        const rows = await run(r, srv);
        const by = Object.fromEntries(rows.map((x) => [new URL(x.url).hostname, x]));
        assert.deepEqual(by['tel.example'].languages, ['Telugu']);
        assert.equal(by['tel.example'].languageSource, 'ts-pmt');
        assert.deepEqual(by['eng.example'].languages, [], 'a bare English tag never labels');
        assert.deepEqual(by['mpd.example'].languages, [], 'claim dropped for its own Tamil tag: the segment tel tag does not restore it');
    } finally { await srv.close(); undo(); }
});

const filesRec = (extra = {}, list = ['a']) => rec({ base: 'https://api.example',
    requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }], pick: { item: 'data', titleId: 'id' }, output: 'files',
    fields: { list: 'files', url: 'url', quality: 'quality', language: 'language' }, sources: { mode: 'all', askEach: { as: 'src', list, fromStep: 'answer' } }, ...extra });
const filesAnswer = (files, more = {}) => ({ status: 200, body: { data: { id: '9041', files, ...more } } });

test('flow M37, M48: the answer says noReferrer: every read (the engine head read too, through found.headers) and the rows carry only the kept headers; a refused file sinks, not dropped', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p, h) => {
        // This CDN answers 429 to any Referer, on every read.
        if (host === 'cdn.example') return h.referer ? { status: 429, body: '' } : { status: 206, body: MP4 };
        if (host === 'gone.example') return { status: 403, body: '' };
        return filesAnswer([{ url: 'https://cdn.example/f/te-1080.mp4', quality: '1080p', language: 'Telugu' }, { url: 'https://gone.example/f/ta-720.mp4', quality: '720p', language: 'Tamil' }], { noReferrer: true });
    });
    try {
        const rows = await run(filesRec({ verify: SEG(), fields: { list: 'files', url: 'url', quality: 'quality', language: 'language', noReferrer: { path: 'data.noReferrer', keep: ['User-Agent'] } } }), srv);
        const by = Object.fromEntries(rows.map((x) => [new URL(x.url).hostname, x]));
        // One check read, already without a Referer (no 429 and alternate retry needed).
        assert.deepEqual(srv.seen.filter((x) => x.host === 'cdn.example' && x.headers.range === 'bytes=0-15').map((x) => x.headers.referer || null), [null]);
        const cdn = srv.seen.filter((x) => x.host === 'cdn.example');
        assert.ok(cdn.length >= 2 && cdn.some((x) => x.headers.range === 'bytes=0-65535'), JSON.stringify(cdn.map((x) => x.headers.range)));
        assert.ok(cdn.every((x) => !x.headers.referer && x.headers['user-agent'] === 'UA1'), 'no read of the file sends a Referer');
        // gone.example is in the same answer: its reads carry the kept set too.
        assert.ok(srv.seen.filter((x) => x.host === 'gone.example').every((x) => !x.headers.referer));
        assert.deepEqual(by['cdn.example'].headers, { 'User-Agent': 'UA1' });
        assert.deepEqual(by['cdn.example'].byteCheck, { ok: true });
        assert.deepEqual(by['gone.example'].byteCheck, { ok: false, reason: 'segment http 403' });
        assert.deepEqual(by['gone.example'].languages, ['Tamil'], 'kept and labelled, it only sinks');
    } finally { await srv.close(); undo(); }
});

test('flow M27, M27b, finding 2: an mp4 header proves a Telugu file claim; its other-quality file twin keeps Telugu', async () => {
    const undo = withProof();
    const box = (type, ...parts) => { const body = Buffer.concat(parts); const hd = Buffer.alloc(8); hd.writeUInt32BE(8 + body.length); hd.write(type, 4, 'latin1'); return Buffer.concat([hd, body]); };
    const pack = (l) => ((l.charCodeAt(0) - 0x60) << 10) | ((l.charCodeAt(1) - 0x60) << 5) | (l.charCodeAt(2) - 0x60);
    const mdhd = (lang) => { const b = Buffer.alloc(24); b.writeUInt32BE(1000, 12); b.writeUInt32BE(5000, 16); b.writeUInt16BE(pack(lang), 20); return box('mdhd', b); };
    const hdlr = (t) => { const b = Buffer.alloc(24); b.write(t, 8, 'latin1'); return box('hdlr', b); };
    const mvhd = () => { const b = Buffer.alloc(100); b.writeUInt32BE(1000, 12); b.writeUInt32BE(5000, 16); return box('mvhd', b); };
    const file = (lang) => Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', mvhd(), box('trak', box('mdia', mdhd(lang), hdlr('soun'))))]);
    const srv = await flowServer((host, p, h) => {
        if (host === 'files.example') {
            const b = file(p.includes('/b-') ? 'tam' : 'tel');
            const m = /bytes=(\d+)-(\d+)/.exec(h.range || '');
            return { status: 206, body: m ? b.subarray(Number(m[1]), Number(m[2]) + 1) : b };
        }
        if (p.endsWith('/a')) return filesAnswer([{ url: 'https://files.example/v/a-1080p.mp4', quality: '1080p', language: 'Telugu' }, { url: 'https://files.example/v/a-480p.mp4', quality: '480p', language: 'Telugu' }]);
        return filesAnswer([{ url: 'https://files.example/v/b-1080p.mp4', quality: '1080p', language: 'Telugu' }]);
    });
    try {
        const claim = { oneClaimWins: { language: 'Telugu', acrossAnswers: true, keepQualityTwins: 'file', evidence: { mp4Head: true, mpd: { host: 'mpd.example', signParams: ['sig'], codes: CODES }, timeoutMs: 800 } } };
        const rows = await run(filesRec({ languages: claim }, ['a', 'b']), srv);
        const by = Object.fromEntries(rows.map((x) => [new URL(x.url).pathname.split('/').pop(), x.languages]));
        assert.deepEqual(by['b-1080p.mp4'], [], 'its own header says Tamil: never wins');
        assert.deepEqual(by['a-480p.mp4'], ['Telugu'], 'twin of the winning file keeps Telugu');
        assert.deepEqual(by['a-1080p.mp4'], ['Telugu']);
        assert.ok(srv.seen.filter((x) => x.host === 'files.example').every((x) => /^bytes=\d+-\d+$/.test(x.headers.range || '')), 'range reads only');
    } finally { await srv.close(); undo(); }
});

test('flow S9, S22: a dead first segment (short, html, text) fails the source and the next source is asked', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/master.m3u8')) return { status: 200, body: MASTER() };
        if (p.endsWith('/a')) return answer([{ url: 'https://dead.example/x/master.m3u8', language: 'Telugu' }]);
        return answer([{ url: 'https://live.example/x/master.m3u8', language: 'Telugu' }]);
    });
    try {
        const verifyBytes = async (row) => (row.url.includes('dead.example') ? { ok: false, reason: 'segment short (70 B)' } : { ok: true });
        const r = mastersRec({ verify: SEG({ short: 'nextSource', page: 'nextSource' }) }, ['a', 'b'], 'inTurn');
        const rows = await run(r, srv, { deps: { verifyBytes } });
        assert.deepEqual(rows.map((x) => new URL(x.url).hostname), ['live.example']);
    } finally { await srv.close(); undo(); }
});

test('flow S10, S23, S34: a cached mp4 tag labels now; a cold file is probed later and its row labelled in place', async () => {
    const undo = withProof();
    const srv = await flowServer((host) => (host === 'f.example' ? { status: 206, body: MP4 } : filesAnswer([{ url: 'https://f.example/hot.mp4', quality: '1080p' }, { url: 'https://f.example/cold.mp4', quality: '720p' }])));
    try {
        const works = [];
        let release = null;
        let probes = 0;
        const slow = new Promise((ok) => { release = ok; });
        const deps = { cachedTags: (u) => (u.endsWith('hot.mp4') ? [{ language: 'tel' }] : undefined), probeTags: () => { probes++; return slow; }, later: (id, t, w) => works.push(w) };
        const t0 = Date.now();
        const rows = await run(filesRec({ finish: { fileLanguages: { probe: 'mp4', when: 'cachedNowElseLater' } } }), srv, { deps });
        assert.ok(Date.now() - t0 < 800, 'the answer never waits for the probe');
        const by = Object.fromEntries(rows.map((x) => [new URL(x.url).pathname, x]));
        assert.deepEqual(by['/hot.mp4'].languages, ['Telugu']);
        assert.deepEqual(by['/cold.mp4'].languages, []);
        assert.equal(works.length, 1);
        release([{ language: 'tam' }]);
        const changed = await works[0]();
        assert.equal(probes, 1, 'the probe begun with the rows is not asked twice');
        assert.deepEqual([changed.length, by['/cold.mp4'].languages, by['/cold.mp4'].languageSource], [1, ['Tamil'], 'mp4-tag']);
    } finally { await srv.close(); undo(); }
});

test('flow N19: a cold file probe begins with the source rows, so a tag that lands before the answer labels it (as the old code)', async () => {
    const undo = withProof();
    const srv = await flowServer((host) => (host === 'f.example' ? { status: 206, body: MP4 } : filesAnswer([{ url: 'https://f.example/cold.mp4', quality: '720p' }])));
    try {
        const works = [];
        let probes = 0;
        const deps = { cachedTags: () => undefined, probeTags: async () => { probes++; return [{ language: 'tel' }]; }, later: (id, t, w) => works.push(w) };
        const rows = await run(filesRec({ finish: { fileLanguages: { probe: 'mp4', when: 'cachedNowElseLater' } } }), srv, { deps });
        assert.deepEqual([rows[0].languages, rows[0].languageSource], [['Telugu'], 'mp4-tag']);
        assert.deepEqual([works.length, probes], [0, 1]);
    } finally { await srv.close(); undo(); }
});

const itemsRec = (extra = {}) => rec({ base: 'https://api.example',
    requests: [{ name: 'tracks', url: { movie: '{base}/t/{tmdb}' }, take: { cid: 'data.id' } }, { name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
    sources: { mode: 'all', askEach: { as: 'src', list: ['7', '8', '9'], fromStep: 'answer' } },
    languages: { fromItems: { path: 'data.tracks', id: ['languageId', 'id'], label: ['languageName', 'name'] } }, ...extra });
const tracksAnswer = { status: 200, body: { data: { id: '9041', tracks: [{ languageId: 7, languageName: 'Telugu' }, { id: 8, name: 'Tamil' }, { id: 9, name: 'Kannada' }] } } };

test('flow C20, C29: each item names the rows it gave (id/name shapes); a file two items gave names both', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (host === 'media.example') return { status: 200, body: MEDIA_PL };
        if (p === '/t/9041') return tracksAnswer;
        if (p.endsWith('/7')) return answer([{ url: 'https://media.example/te.m3u8' }, { url: 'https://media.example/shared.m3u8' }]);
        if (p.endsWith('/8')) return answer([{ url: 'https://media.example/shared.m3u8' }]);
        return answer([{ url: 'https://media.example/kn.m3u8' }]);
    });
    try {
        const rows = await run(itemsRec({ media: { mediaPlaylistRow: true } }), srv);
        const langs = (n) => rows.filter((r) => r.url.endsWith(n)).map((r) => r.languages);
        assert.deepEqual(langs('/te.m3u8'), [['Telugu']]);
        assert.deepEqual(langs('/kn.m3u8'), [['Kannada']]);
        assert.ok(langs('/shared.m3u8').length >= 1 && langs('/shared.m3u8').every((l) => JSON.stringify(l) === '["Telugu","Tamil"]'), JSON.stringify(langs('/shared.m3u8')));
    } finally { await srv.close(); undo(); }
});

test('flow C21: one English tag on Telugu, Tamil and Kannada files is the packager default (listed kept); a single disagreeing tag labels', async () => {
    const undo = withProof();
    const srv = await flowServer((host, p) => {
        if (host === 'media.example') return { status: 200, body: MEDIA_PL };
        if (p === '/t/9041') return tracksAnswer;
        return answer([{ url: `https://media.example/${p.split('/').pop()}.m3u8` }]);
    });
    try {
        const tsCached = () => ({ languages: ['English'] });
        const rows = await run(itemsRec({ media: { mediaPlaylistRow: true }, finish: { fileLanguages: { probe: 'ts', when: 'later', defaultTagRule: true } } }), srv, { deps: { tsCached } });
        assert.deepEqual(rows.map((r) => [r.url.split('/').pop(), r.languages]).sort(), [['7.m3u8', ['Telugu']], ['8.m3u8', ['Tamil']], ['9.m3u8', ['Kannada']]]);
        const one = await run(itemsRec({ media: { mediaPlaylistRow: true }, sources: { mode: 'all', askEach: { as: 'src', list: ['7'], fromStep: 'answer' } }, finish: { fileLanguages: { probe: 'ts', when: 'later', defaultTagRule: true } } }), srv, { deps: { tsCached: () => ({ languages: ['Tamil'] }) } });
        assert.deepEqual(one[0].languages, ['Tamil'], 'one file: its own tag wins');
    } finally { await srv.close(); undo(); }
});

test('flow M9, M52: a kept host guess sinks a row whose own check has no answer; the own verdict replaces the guess', async () => {
    const undo = withProof();
    let hang = false;
    const srv = await flowServer((host, p) => {
        if (p.endsWith('/720.m3u8')) return { status: 200, body: MEDIA_PL };
        if (p.endsWith('seg-0.ts')) return hang ? 'hang' : { status: 206, body: hang === null ? TEL_TS : PNG };
        if (p.endsWith('/master.m3u8')) return { status: 200, body: MASTER() };
        return answer([{ url: 'https://img.example/x/master.m3u8', language: 'Telugu' }]);
    });
    try {
        const r = mastersRec({ verify: SEG({ hostGuess: { cacheMs: 60000 } }) }, ['a']);
        Books._reset();
        const call = () => quiet(() => jsonSource.create(r, { deps: depsOf(srv), trial: false }).resolveTitle('9041', 'movie'));
        assert.deepEqual((await call())[0].byteCheck, { ok: false, reason: 'disguised' });
        await new Promise((ok) => setTimeout(ok, 50));
        hang = true;
        const second = await call();
        assert.deepEqual(second[0].byteCheck, { ok: false, reason: 'disguised' }, 'the guess marks it; no own answer in time');
        assert.deepEqual(second[0].languages, ['Telugu'], 'kept with its language');
        hang = null;
        assert.deepEqual((await call())[0].byteCheck, { ok: true }, 'its own good segment replaces the guess');
    } finally { await srv.close(); undo(); }
});

// ---- C21, C34: the cold path for TS tags (read later through deps.fetch, every file of the title) ----------------
const tsLanguages = require('../lib/media/tsLanguages');
const ENG_TS = tsWith('eng');
const TAM_TS = tsWith('tam');
const coldRec = (list) => itemsRec({ media: { mediaPlaylistRow: true }, sources: { mode: 'all', askEach: { as: 'src', list, fromStep: 'answer' } },
    finish: { fileLanguages: { probe: 'ts', when: 'later', defaultTagRule: true } } });
const tsServer = (segs, host = 'media.example') => flowServer((h, p) => {
    if (p === '/t/9041') return tracksAnswer;
    const id = p.split('/')[1];
    if (p.endsWith('/pl.m3u8')) return { status: 200, body: MEDIA_PL };
    if (p.endsWith('/seg-0.ts')) return segs[id] ? { status: 206, body: segs[id] } : { status: 404, body: '' };
    return answer([{ url: `https://${host}/${p.split('/').pop()}/pl.m3u8` }]);
});
const langsOf = (rows) => Object.fromEntries(rows.map((r) => [new URL(r.url).pathname.split('/')[1], r.languages]));

test('flow C21, C34: cold files: listed labels now, TS tags read later through deps.fetch; one eng tag on three listed languages is the packager default', async () => {
    const undo = withProof();
    tsLanguages._cache.clear();
    const srv = await tsServer({ 7: ENG_TS, 8: ENG_TS, 9: ENG_TS });
    try {
        const works = [];
        const t0 = Date.now();
        const rows = await run(coldRec(['7', '8', '9']), srv, { deps: { tsCached: () => undefined, later: (id, t, w) => works.push(w) } });
        assert.ok(Date.now() - t0 < 800, 'the answer never waits for the tag read');
        assert.deepEqual(langsOf(rows), { 7: ['Telugu'], 8: ['Tamil'], 9: ['Kannada'] });
        assert.equal(srv.seen.filter((x) => x.path.endsWith('seg-0.ts')).length, 0, 'no segment read before the answer');
        assert.equal(works.length, 1);
        const changed = await quiet(() => works[0]());
        assert.deepEqual(changed, [], 'packager default: every listed label stays');
        assert.deepEqual(langsOf(rows), { 7: ['Telugu'], 8: ['Tamil'], 9: ['Kannada'] });
        const segs = srv.seen.filter((x) => x.path.endsWith('seg-0.ts'));
        assert.equal(segs.length, 3);
        assert.ok(segs.every((x) => /^bytes=0-\d+$/.test(x.headers.range) && x.headers['user-agent'] === 'UA1'), 'range reads with the row headers, through deps.fetch');
    } finally { await srv.close(); undo(); }
});

test('flow C21: a tag is checked against the row labels after a shared file joined its items (a Telugu tag on two files that both list Telugu is no packager default)', async () => {
    const undo = withProof();
    tsLanguages._cache.clear();
    // Item 7 (Telugu) gives both files; 8 (Tamil) gives a, 9 (Kannada) gives b. Joined labels Telugu/Tamil and
    // Telugu/Kannada; both files are tagged tel. 8 and 9 answer last, so each file's own item label is not Telugu.
    // (Replay: Kara 1433117, a Hindi file listed under five languages, became Telugu and Kannada.)
    const srv = await flowServer((h, p) => {
        if (p === '/t/9041') return tracksAnswer;
        if (h === 'media.example') return p.endsWith('/seg-0.ts') ? { status: 206, body: TEL_TS } : { status: 200, body: MEDIA_PL };
        if (p.endsWith('/7')) return answer([{ url: 'https://media.example/a/pl.m3u8' }, { url: 'https://media.example/b/pl.m3u8' }]);
        if (p.endsWith('/8')) return { ...answer([{ url: 'https://media.example/a/pl.m3u8' }]), delayMs: 150 };
        return { ...answer([{ url: 'https://media.example/b/pl.m3u8' }]), delayMs: 150 };
    });
    try {
        const works = [];
        const rows = await run(coldRec(['7', '8', '9']), srv, { deps: { tsCached: () => undefined, later: (id, t, w) => works.push(w) } });
        const byFile = () => Object.fromEntries(rows.map((r) => [new URL(r.url).pathname.split('/')[1], [[...r.languages].sort(), r.languageSource || null]]));
        assert.deepEqual(byFile(), { a: [['Tamil', 'Telugu'], 'record'], b: [['Kannada', 'Telugu'], 'record'] }, 'joined labels at answer time');
        await quiet(() => works[0]());
        assert.deepEqual(byFile(), { a: [['Telugu'], 'ts-pmt'], b: [['Telugu'], 'ts-pmt'] }, 'the tag is one of each row\'s listed languages: it labels');
    } finally { await srv.close(); undo(); }
});

test('flow C21: a cached tag that contradicts its listed language waits while other files are cold (never English on a Telugu file); a single file takes its own tag later', async () => {
    const undo = withProof();
    tsLanguages._cache.clear();
    const srv = await tsServer({ 7: ENG_TS, 8: ENG_TS, 9: ENG_TS });
    try {
        const works = [];
        // 7 is cached (eng), 8 and 9 are cold.
        const tsCached = (text, url) => (url.includes('/7/') ? { languages: ['English'] } : undefined);
        const rows = await run(coldRec(['7', '8', '9']), srv, { deps: { tsCached, later: (id, t, w) => works.push(w) } });
        assert.deepEqual(langsOf(rows)[7], ['Telugu'], 'eng alone at answer time does not relabel a Telugu file');
        await quiet(() => works[0]());
        assert.deepEqual(langsOf(rows), { 7: ['Telugu'], 8: ['Tamil'], 9: ['Kannada'] }, 'all three eng: the default, listed kept');
        // One file only (Inception: a single disagreeing file keeps its tag): Telugu listed, its own tag tam.
        tsLanguages._cache.clear();
        const srv2 = await tsServer({ 7: TAM_TS });
        try {
            const w2 = [];
            const one = await run(coldRec(['7']), srv2, { deps: { tsCached: () => undefined, later: (id, t, w) => w2.push(w) } });
            assert.deepEqual(one[0].languages, ['Telugu']);
            const changed = await quiet(() => w2[0]());
            assert.deepEqual([changed.length, one[0].languages, one[0].languageSource], [1, ['Tamil'], 'ts-pmt']);
        } finally { await srv2.close(); }
    } finally { await srv.close(); undo(); }
});

test('flow C21: the later tag read uses deps.fetch only: the default guarded fetch refuses a private address, the listed label stays', async () => {
    const undo = withProof();
    tsLanguages._cache.clear();
    const srv = await tsServer({ 7: ENG_TS }, '127.0.0.1');
    try {
        const works = [];
        const guarded = require('../providers/types/jsonSourceParts').defaultDeps().fetch;
        const rows = await run(coldRec(['7']), srv, { deps: { fetch: guarded, tsCached: () => undefined, later: (id, t, w) => works.push(w) } });
        assert.deepEqual(rows[0].languages, ['Telugu']);
        const changed = await quiet(() => works[0]());
        assert.deepEqual([changed, rows[0].languages], [[], ['Telugu']]);
        assert.equal(srv.seen.filter((x) => x.path.endsWith('seg-0.ts')).length, 0, 'no read reached the private address');
    } finally { await srv.close(); undo(); }
});

// ---- C20: the fallback ask (part A whenEmpty) is labelled with the default item only (castletv.js:752-758 at dae6da1) ----
const trackRec = (fromItems = {}) => rec({ base: 'https://api.example',
    requests: [{ name: 'details', url: { movie: '{base}/details/{tmdb}' }, take: { cid: 'data.id' } },
        { name: 'video', url: { movie: '{base}/video/{tmdb}?track={v.track}&res={v.res}' } }],
    pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
    sources: { mode: 'all', askEach: { as: 'track', fromStep: 'video', listPath: { from: 'step', path: 'data.tracks', idPath: ['languageId', 'id'], label: ['languageName', 'name', 'abbreviate'] },
        times: { as: 'res', list: ['3', '2'] }, fallbackWithout: { when: 'noRows', label: 'shared' } } },
    languages: { fromItems: { path: 'data.tracks', id: ['languageId', 'id'], label: ['languageName', 'name', 'abbreviate'], ...fromItems } } });

test('flow C20: no row from any item: the fallback ask is labelled with the flagged default item, else the first; never the other items; crossed values keep their item label', async () => {
    const undo = withProof();
    let tracks = [];
    let empty = true;
    const srv = await flowServer((host, p) => {
        if (host === 'media.example') return { status: 200, body: MASTER() };
        if (p.startsWith('/details/')) return { status: 200, body: { data: { id: '9041', tracks } } };
        const t = (/track=([a-z0-9]*)/.exec(p) || [])[1]; const r = (/res=(\d)/.exec(p) || [])[1];
        if (t !== 'shared' && empty) return answer([]);
        return answer([{ url: `https://media.example/${t}-${r}/master.m3u8` }]);
    });
    const labels = (rows) => Object.fromEntries(rows.map((x) => [new URL(x.url).pathname.split('/')[1], x.languages]));
    try {
        tracks = [{ id: 5, name: 'Hindi' }, { languageId: 7, languageName: 'Telugu', isDefault: true }, { id: 12, name: 'Ost' }];
        assert.deepEqual(labels(await run(trackRec({ defaultFlag: 'isDefault' }), srv)), { 'shared-3': ['Telugu'], 'shared-2': ['Telugu'] });
        tracks = [{ id: 5, abbreviate: 'Hindi' }, { languageId: 7, languageName: 'Telugu' }];
        assert.deepEqual(labels(await run(trackRec({ defaultFlag: 'isDefault' }), srv)), { 'shared-3': ['Hindi'], 'shared-2': ['Hindi'] }, 'no flag: the first item');
        assert.deepEqual(labels(await run(trackRec(), srv)), { 'shared-3': [], 'shared-2': [] }, 'opt-in: without defaultFlag the fallback stays unlabelled');
        // Items give rows: each crossed value (id~res) is labelled by its own item; the unknown-label item stays unlabelled.
        empty = false;
        tracks = [{ id: 5, name: 'Hindi' }, { languageId: 7, languageName: 'Telugu', isDefault: true }, { id: 12, name: 'Ost' }];
        assert.deepEqual(labels(await run(trackRec({ defaultFlag: 'isDefault' }), srv)),
            { '5-3': ['Hindi'], '5-2': ['Hindi'], '7-3': ['Telugu'], '7-2': ['Telugu'], '12-3': [], '12-2': [] });
    } finally { await srv.close(); undo(); }
});

// ---- M46, REVIEW finding 10 (P0B-REQUESTS B4): link.plan carries the plan's fallback; in it an MPD's own tag wins --
// Old rule: multimovies.js:1005-1008 at dae6da1 (dashJob: own = plan.fallback && m.lang ? MPD_EVIDENCE[m.lang]).
// Part B reads link.plan.fallback in mpdRow (media.route.mpdToHls.fallbackOwnTag, refs/chitram-snap/w4-part-b-final).
const SIGNED_MPD = 'https://sacdn.hakunaymatata.com/dash/1234567890_1080_h265_956/index.mpd?Policy=p&Signature=s&Key-Pair-Id=k';
const MPD_TAM = '<?xml version="1.0"?><MPD type="static" mediaPresentationDuration="PT2H30M0S"><Period>'
    + '<AdaptationSet contentType="video" mimeType="video/mp4"><SegmentTemplate timescale="1000" duration="4000" startNumber="1" media="v_$Number$.m4s" initialization="v_init.mp4"/>'
    + '<Representation id="v1" bandwidth="4000000" width="1920" height="1080" codecs="hev1.1.6.L120.90"/></AdaptationSet>'
    + '<AdaptationSet contentType="audio" mimeType="audio/mp4" lang="tam"><SegmentTemplate timescale="1000" duration="4000" startNumber="1" media="a_$Number$.m4s" initialization="a_init.mp4"/>'
    + '<Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/></AdaptationSet></Period></MPD>';
const mpdClaim = { oneClaimWins: { language: 'Telugu', acrossAnswers: true, evidence: { mpd: { host: 'sacdn.hakunaymatata.com', signParams: ['Policy', 'Signature', 'Key-Pair-Id'], codes: CODES }, timeoutMs: 800 } } };

test('flow M46, finding 10: the real plan passes fallback on link.plan; in the fallback the MPD own tag wins (record table), else the plan decides', async (t) => {
    const undo = withProof();
    let withPlain = true;
    const srv = await flowServer((host) => {
        if (host === 'sacdn.hakunaymatata.com') return { status: 200, body: MPD_TAM };
        if (host === 'media.example') return { status: 200, body: MASTER() };
        // The MPD source is a Telugu claim its own tag (tam) contradicts; x is a Telugu claim with no tag (the plan's fallback).
        return answer([{ url: SIGNED_MPD, language: 'Telugu' }, ...(withPlain ? [{ url: 'https://media.example/x/master.m3u8', language: 'Telugu' }] : [])]);
    });
    try {
        const r = mastersRec({ languages: mpdClaim, media: { route: { mpdToHls: { fallbackOwnTag: { tam: 'Tamil', tel: 'Telugu' } } } } }, ['a']);
        if (errorOf(r)) { t.skip(`part B fallbackOwnTag not in this base (refs/chitram-snap/w4-part-b-final has it): ${errorOf(r)}`); return; }
        const route = (rows) => rows.find((x) => /\/mm\/hls\//.test(x.url));
        const fb = await run(r, srv);
        assert.ok(route(fb), fb.map((x) => x.url).join(' '));
        assert.deepEqual(route(fb).languages, ['Tamil'], 'fallback (x has no tag): the MPD says tam');
        assert.deepEqual(fb.find((x) => x.url.includes('/x/')).languages, ['Telugu'], 'x is the fallback winner');
        withPlain = false;
        const proven = await run({ ...r, id: `${r.id}-b` }, srv);
        assert.deepEqual(route(proven).languages, [], 'every claim has its tag (no fallback): the plan decides, the contradicted claim is unlabelled');
    } finally { await srv.close(); undo(); }
});

// ---- B8 (P0B-REQUESTS): the plan passes durationSec and durationSource from the evidence reads it already does --
// A stand-in part after the proof part keeps each link's planWait; no part awaits it inside onAnswer.
const planSpy = (box) => ({ name: 'planSpy', owns: ['sources.planSpy'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.planSpy ? {} : null),
    steps: { onAnswer: async (s, ctx, found) => { for (const l of found.links) if (l.planWait) box.push([new URL(l.url).hostname, l.planWait]); return found; } } });
const plansOf = async (box) => Object.fromEntries(await Promise.all(box.map(async ([h, p]) => [h, await p])));

test('flow B8: the plan carries durationSec and durationSource from the MPD and mp4 header reads, with no extra request', async () => {
    const box = [];
    const undo = withProof([planSpy(box)]);
    const b = (type, ...parts) => { const body = Buffer.concat(parts); const hd = Buffer.alloc(8); hd.writeUInt32BE(8 + body.length); hd.write(type, 4, 'latin1'); return Buffer.concat([hd, body]); };
    const full = (sz) => { const x = Buffer.alloc(sz); x.writeUInt32BE(1000, 12); x.writeUInt32BE(7200000, 16); return x; };
    const mdhd = () => { const x = full(24); x.writeUInt16BE(((20) << 10) | ((5) << 5) | 12, 20); return b('mdhd', x); };
    const hdlr = () => { const x = Buffer.alloc(24); x.write('soun', 8, 'latin1'); return b('hdlr', x); };
    const file = Buffer.concat([b('ftyp', Buffer.from('isom0000')), b('moov', b('mvhd', full(100)), b('trak', b('mdia', mdhd(), hdlr())))]);
    const srv = await flowServer((host, p, h) => {
        if (host === 'sacdn.hakunaymatata.com') return { status: 200, body: MPD_TAM };
        if (host === 'files.example') { const m = /bytes=(\d+)-(\d+)/.exec(h.range || ''); return { status: 206, body: m ? file.subarray(Number(m[1]), Number(m[2]) + 1) : file }; }
        if (host === 'media.example') return { status: 200, body: MASTER() };
        if (p.endsWith('/a')) return answer([{ url: SIGNED_MPD, language: 'Telugu' }, { url: 'https://media.example/x/master.m3u8', language: 'Telugu' }]);
        return filesAnswer([{ url: 'https://files.example/v/a-1080p.mp4', quality: '1080p', language: 'Telugu' }]);
    });
    try {
        const mpd = mastersRec({ languages: mpdClaim, sources: { mode: 'all', askEach: { as: 'src', list: ['a'], fromStep: 'answer' }, planSpy: 1 } }, ['a']);
        await run(mpd, srv);
        const reads = srv.seen.filter((x) => x.host === 'sacdn.hakunaymatata.com').length;
        const p1 = await plansOf(box);
        assert.equal(p1['sacdn.hakunaymatata.com'].durationSec, 9000);
        assert.equal(p1['sacdn.hakunaymatata.com'].durationSource, 'mpd');
        // The same run with no plan reader reads the MPD as often: the length comes from the read already done.
        const before = srv.seen.length;
        await run(mastersRec({ languages: mpdClaim }, ['a']), srv);
        assert.equal(srv.seen.slice(before).filter((x) => x.host === 'sacdn.hakunaymatata.com').length, reads);
        box.length = 0;
        const claim = { oneClaimWins: { language: 'Telugu', acrossAnswers: true, evidence: { mp4Head: true, mpd: { host: 'mpd.example', signParams: ['sig'], codes: CODES }, timeoutMs: 800 } } };
        await run(filesRec({ languages: claim, sources: { mode: 'all', askEach: { as: 'src', list: ['b'], fromStep: 'answer' }, planSpy: 1 } }, ['b']), srv);
        const p2 = await plansOf(box);
        assert.equal(p2['files.example'].durationSec, 7200);
        assert.equal(p2['files.example'].durationSource, 'mp4-mvhd');
    } finally { await srv.close(); undo(); }
});

// ---- C5 (P0B-REQUESTS): onAnswer reads the filled page headers of its source --------------------------------
test('flow C5: ctx.pageHeaders gives the askEach.playbackHeaders set of the value, else source.playbackHeaders', async () => {
    const seen = {};
    const spy = { name: 'pageSpy', owns: ['sources.pageSpy'], checkKeys() {}, settingsOf: (src) => (src.sources && src.sources.pageSpy ? {} : null),
        steps: { onAnswer: async (s, ctx, found) => { seen[ctx.value] = ctx.pageHeaders(); return found; } } };
    const undo = withProof([spy]);
    const srv = await flowServer((host, p) => {
        if (host === 'media.example') return { status: 200, body: MASTER() };
        return answer([{ url: `https://media.example/${p.split('/').pop()}/master.m3u8` }]);
    });
    try {
        const r = mastersRec({ sources: { mode: 'all', pageSpy: 1, askEach: { as: 'src', list: ['a', 'b'], fromStep: 'answer',
            playbackHeaders: { a: { 'User-Agent': 'UA2', Referer: 'https://page-a.example/' } } } } }, ['a', 'b']);
        await run(r, srv);
        assert.deepEqual(seen.a, { 'User-Agent': 'UA2', Referer: 'https://page-a.example/' });
        assert.deepEqual(seen.b, { 'User-Agent': 'UA1', Referer: 'https://api.example/' });
    } finally { await srv.close(); undo(); }
});

// ---- B9 (P0B-REQUESTS): the MPD the evidence reads is kept for the route row (old: one MPD read) ------------
test('flow B9: the MPD the evidence reads is kept in the route store, so a route row needs no second read', async () => {
    const store = require('../lib/media/mmDash');
    store._clear();
    const undo = withProof();
    const srv = await flowServer((host) => {
        if (host === 'sacdn.hakunaymatata.com') return { status: 200, body: MPD_TAM };
        if (host === 'media.example') return { status: 200, body: MASTER() };
        return answer([{ url: SIGNED_MPD, language: 'Telugu' }, { url: 'https://media.example/x/master.m3u8', language: 'Telugu' }]);
    });
    try {
        assert.equal(store._cached(SIGNED_MPD), null);
        await run(mastersRec({ languages: mpdClaim }, ['a']), srv);
        const kept = store._cached(SIGNED_MPD);
        assert.ok(kept && kept.text === MPD_TAM, 'kept with the text read');
    } finally { await srv.close(); undo(); store._clear(); }
});
