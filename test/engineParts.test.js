'use strict';
// Shared parts (lib/providers/shared, lib/media/masterRow): each part gives what its old brand
// copy gave, and the old names still answer. Step 3 of the engine 3 design,
// 2026-12-26.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sourceKey, unwrap } = require('../lib/providers/shared/sourceKey');
const { lastClaimWins } = require('../lib/providers/shared/claimWinner');
const { sideCall, waitWithin } = require('../lib/providers/shared/sideCall');
const { matchServer, extractorFor } = require('../lib/providers/shared/hostTable');
const { normaliseStreams } = require('../utils/streamSchema');
const { resolveLinked, serviceFor } = require('../lib/mmhub/linkedResolver');

test('masterRow: one module at lib/media/masterRow builds rows and checks length', () => {
    assert.equal(typeof require('../lib/media/masterRow').lengthVerdict, 'function');
    assert.equal(typeof require('../lib/media/masterRow').rowFromMaster, 'function');
});

test('sourceKey: encode id, unwrapped 3 deep, else host + path', () => {
    const cases = [
        'https://sacdn.hakunaymatata.com/dash/5820588283537016992_0_0/master.m3u8?Policy=a&Signature=b',
        'https://bridge.example/hls?url=' + encodeURIComponent('https://cdn.example/x/master.m3u8?sig=1'),
        'https://a.example/p?url=' + encodeURIComponent('https://b.example/q?url=' + encodeURIComponent('https://c.example/1234567890_x/m.m3u8')),
        'not a url?x=1',
    ];
    assert.deepEqual(cases.map((u) => sourceKey(u)), ['5820588283537016992', 'cdn.example/x/master.m3u8', '1234567890', 'not a url']);
    // The old MultiMovies masterKey (removed after 67612af) was sourceKey itself: the literals above are its answers.
    assert.equal(unwrap('https://a.example/?u=https%3A%2F%2Fb.example%2Fz', { unwrapQuery: 'u' }), 'https://b.example/z');
});

test('lastClaimWins: same answers as both teluguClaimWinner copies (the MultiMovies one is the 67612af rule, rebuilt)', () => {
    const a = 'https://sacdn.hakunaymatata.com/dash/5820588283537016992_0/master.m3u8';
    const b = 'https://sacdn.hakunaymatata.com/dash/5355663801620775816_0/master.m3u8';
    // The MultiMovies copy at 67612af: lastClaimWins over stated-Telugu sources, keyed by sourceKey.
    const { statedLanguage } = require('../providers/types/steps/proofStated');
    const mm = { teluguClaimWinner: (lists) => lastClaimWins(lists, { isClaim: (x) => Boolean(x && x.url && statedLanguage(x.language, { none: ['original'], subtitleWords: true }) === 'Telugu'), keyOf: (x) => sourceKey(x.url), out: () => false }) };
    const s = (url, language) => ({ url, language });
    assert.equal(mm.teluguClaimWinner([[s(a, 'Telugu'), s(b, 'Telugu')]]), '5355663801620775816');
    assert.equal(mm.teluguClaimWinner([[s(a, 'Telugu'), s(b, 'Hindi')]]), null);
    assert.equal(mm.teluguClaimWinner([[s(a, 'Telugu')], [s(b, 'Telugu')]]), '');
    assert.equal(mm.teluguClaimWinner([[s(a, 'Telugu'), s(`${a}?Signature=x`, 'Telugu')]]), null);
    // The Vidrift copy at a26cc8b: lastClaimWins over page entries whose label after "·" is Telugu, keyed by index.
    const label = (e) => String((e && e.name) || '').replace(/^.*·\s*/, '').replace(/\s*\(.*\)\s*$/, '').trim().toLowerCase();
    const vf = { teluguClaimWinner: (entries) => lastClaimWins([entries || []], { isClaim: (e) => ['te', 'tel', 'telugu'].includes(label(e)), keyOf: (_e, i) => i, noneTogether: null }) };
    assert.equal(vf.teluguClaimWinner([{ name: 'Telugu' }, { name: 'Tamil' }, { name: 'Telugu' }]), 2);
    assert.equal(vf.teluguClaimWinner([{ name: 'Telugu' }, { name: 'Tamil' }]), null);
    assert.equal(vf.teluguClaimWinner(null), null);
    const isClaim = (x) => x.lang === 'ml';
    assert.equal(lastClaimWins([[{ lang: 'ml', k: 1 }, { lang: 'ml', k: 2 }]], { isClaim, keyOf: (x) => x.k }), 2);
});

// Same vectors as the APK twin (engine/parts/ClaimWinner.kt): fixtures/claim-vectors.json.
test('lastClaimWins with out: shared claim vectors', () => {
    const { cases } = require('./fixtures/claim-vectors.json');
    assert.ok(cases.length >= 7);
    for (const c of cases) {
        const got = lastClaimWins(c.lists, {
            isClaim: (x) => x.lang === 'te',
            keyOf: (x) => x.k,
            out: (k) => c.out.includes(k),
        });
        assert.equal(got, c.expect, c.name);
    }
});

test('sideCall: asked once, waited a bounded time, late answer is null', async () => {
    let asked = 0;
    const call = sideCall((v) => { asked++; return Promise.resolve([v]); });
    assert.equal(call.started(), false);
    call.start('a'); call.start('b');
    assert.equal(asked, 1);
    assert.deepEqual(await call.within(50), ['a']);
    assert.equal(await waitWithin(new Promise(() => {}), 5), null);
});

test('sideCall: answer() feeds languagesLater.subtitlesWithin, so a late answer is kept', async () => {
    const later = require('../lib/media/languagesLater');
    later._lateSubs.clear();
    let release;
    const call = sideCall(() => new Promise((r) => { release = r; }));
    assert.equal(call.answer(), null, 'no promise before start');
    call.start();
    const title = { type: 'movie', tmdbId: '424242' };
    const rows = [{ url: 'https://x/sc.m3u8', provider: 'p', subtitles: [] }];
    const got = await later.subtitlesWithin({ provider: 'p', tmdbId: '424242', title, key: '/sc', answer: call.answer(), waitMs: 20, rows });
    assert.equal(got, null, 'not answered within the wait');
    release([{ url: 'https://s/te.vtt', lang: 'Telugu', label: 'Telugu' }]);
    await new Promise((r) => setTimeout(r, 20));
    const joined = later.apply([{ url: 'https://x/sc.m3u8', provider: 'p', subtitles: [] }], title);
    assert.deepEqual(joined[0].subtitles.map((x) => x.lang), ['Telugu'], 'late answer joined the row');
    const again = await later.subtitlesWithin({ provider: 'p', tmdbId: '424242', key: '/sc', answer: sideCall(() => new Promise(() => {})).start(), waitMs: 20, rows });
    assert.deepEqual(again.map((x) => x.lang), ['Telugu'], 'next run has it at once');
    later._lateSubs.clear();
});

test('hostTable: host first, then name; limited to the allowed servers', () => {
    const list = [{ name: '^vidbolt$', hosts: ['vidbolt.xyz'], extractor: 'multimovies' }, { name: '^hubcloud$', hosts: ['hdplay4u.net'], extractor: 'hubcloud' }];
    assert.deepEqual(matchServer(list, 'VIDBOLT.XYZ', 'x'), { entry: list[0], byHost: true });
    assert.deepEqual(matchServer(list, 'other', 'HubCloud'), { entry: list[1], byHost: false });
    assert.equal(extractorFor('https://hdplay4u.net/a', '', { list, extractors: ['multimovies'] }), null);
    assert.equal(extractorFor('https://x.example/a', 'VidBolt', { list, extractors: ['multimovies'] }), 'multimovies');
    // serviceFor keeps every mapping its old literal table had.
    const old = [['https://vidbolt.xyz/a', '', 'multimovies'], ['https://vidbolt.pro/a', '', 'multimovies'], ['https://embed.vidrift.net/a', '', 'vidrift'],
        ['https://embed.vidrift.in/a', '', 'vidrift'], ['https://vidout.pages.dev/a', '', 'vidout'], ['https://x.example/a', 'Vidrift', 'vidrift'],
        ['https://x.example/a', 'VIDBOLT', 'multimovies'], ['https://x.example/a', 'vidout', 'vidout'], ['https://x.example/a', 'hubcloud', null],
        ['https://hdplay4u.net/a', '', null], ['not a url', 'vidrift', null]];
    for (const [u, p, want] of old) assert.equal(serviceFor(u, p), want, `${u} ${p}`);
});

// Live bug guard (DESIGN.md section 8, fixed in bf20c96): a child row the page
// states as Telugu, with no separate audio track, stays Telugu when GD mirror
// or Cineverse serves it. Before, the parent rebuilt languages from audio tags
// only and the row came back unlabelled.
for (const parent of [{ id: 'gdmirror', label: 'GD mirror' }, { id: 'cineverse', label: 'Cineverse' }]) {
    test(`a Telugu child row stays Telugu through ${parent.label}`, async () => {
        const child = normaliseStreams([{ provider: 'vidrift', url: 'https://cdn.example/vf-muxed.m3u8', quality: '1080p', languages: ['Telugu'], audio: [] }]);
        const bare = normaliseStreams([{ provider: 'vidout', url: 'https://cdn.example/vo.m3u8', quality: '720p', audioTagsOnly: true, audio: [{ languageCode: 'te', language: 'te', tagged: true }] }]);
        const rows = { vidrift: child, vidout: bare };
        const seed = '<a data-url="https://embed.vidrift.net/embed/movie/579974" data-platform="vidrift"></a>'
            + '<iframe src="https://vidout.pages.dev/embed/579974"></iframe>';
        const linked = await resolveLinked('https://streams.example/embed/movie/tt8178634', { tmdbId: '579974', type: 'movie' },
            { provider: parent.id, display: parent.label, seedText: seed, read: async () => ({ status: 404, text: '' }),
                runtimeMinutes: async () => 0, resolveService: async (name) => rows[name] });
        const served = new Map(normaliseStreams(linked).map((r) => [r.url, r]));
        const vf = served.get('https://cdn.example/vf-muxed.m3u8');
        assert.equal(vf.provider, parent.id);
        assert.deepEqual(vf.languages, ['Telugu']);
        assert.equal(Boolean(vf.audioTagsOnly), Boolean(child[0].audioTagsOnly));
        assert.deepEqual(served.get('https://cdn.example/vo.m3u8').languages, ['Telugu']);
    });
}
