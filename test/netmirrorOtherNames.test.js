'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const path = require('path');

// TMDB 1322273 on 2026-12-25: title "A STAR IN THE SKY", the romanised name
// "Aakasam Lo Oka Tara" only in alternative_titles. NetMirror searched the
// English title alone. No network: every fetch below is stubbed.
process.env.NETMIRROR_PLATFORM_GAP_MS = '1';
process.env.NETMIRROR_BUDGET_CALLS = '1000';
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const RENAMED = {
    title: 'A STAR IN THE SKY', original_title: 'ఆకాశం లో ఒక తార', original_language: 'te', release_date: '2026-03-01', runtime: 159,
    alternative_titles: { titles: [{ title: 'AOT' }, { title: 'Aakasam Lo Oka Tara' }] },
};
let details = RENAMED;
stub('utils/tmdb.js', { getDetails: async () => details });
stub('lib/media/mp4AudioProbe.js', { probeAudioTracks: async () => [] });

const { getNetmirrorStreams } = require('../providers/netmirror');
const { guard } = require('../utils/netmirrorGuard');

const resp = (status, text) => ({
    ok: status >= 200 && status < 300, status,
    json: async () => JSON.parse(text), text: async () => text,
    arrayBuffer: async () => new ArrayBuffer(0), headers: new Map(),
});
const json = (body) => resp(200, JSON.stringify(body));
const master = (fileId) => ['#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="tel",NAME="[0] Telugu",URI="https://cdn.example/files/1001/a/0.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="aud"',
    `https://cdn.example/files/${fileId}/1080.m3u8`, ''].join('\n');

let searched;
// pv lists the film as `listed` (title) with post year `postYear`; its master serves `videoId`.
// otts: catalogues ott.php lists; only pv carries the film. runtime: post.php runtime.
function route({ listed = 'Aakasam Lo Oka Tara', postYear = '2026', videoId = '1001', otts = ['pv'], runtime = '2h 36m', lang = [{ l: 'Telugu', s: 'tel' }] } = {}) {
    searched = [];
    global.fetch = async (url, init) => {
        const u = String(url);
        const ott = init && init.headers && init.headers.Ott;
        if (u.includes('/api/embed-tmdb/')) return json({ ok: false });
        if (u.includes('/checknewtv.php')) return json({ token_hash: Buffer.from('https://newtv.example').toString('base64') });
        if (u.includes('/newtv/ott.php')) return json({ ott: otts.map((value) => ({ value })) });
        if (u.includes('/newtv/search.php')) {
            const q = new URL(u).searchParams.get('s');
            searched.push(q);
            const hit = ott === 'pv' && (q === listed || q.replace(/ /g, '').toLowerCase() === listed.replace(/ /g, '').toLowerCase() || q === 'Aakasam Lo Oka Tara');
            return json({ searchResult: hit ? [{ id: '1001', t: listed }] : [] });
        }
        if (u.includes('/newtv/post.php')) return json({ type: 'm', year: postYear, main_id: '1001', runtime, lang });
        if (u.includes('/newtv/player.php')) return json({ status: 'ok', video_link: 'https://cdn.example/hls/pv/master.m3u8', referer: 'https://newtv.example/' });
        if (u === 'https://cdn.example/hls/pv/master.m3u8') return resp(200, master(videoId));
        if (u.startsWith('https://cdn.example/')) return resp(206, '');
        throw new Error(`unexpected fetch ${u}`);
    };
}
let n = 0;
const id = () => 1322273000 + (n += 1); // a fresh cache key per test
beforeEach(() => { guard.reset(); details = RENAMED; });

test('other name: found by the romanised name after the title finds nothing', async () => {
    route();
    const out = await getNetmirrorStreams(id(), 'movie');
    assert.equal(out.length, 1);
    assert.equal(out[0].url, 'https://cdn.example/hls/pv/master.m3u8');
    assert.equal(searched[0], 'A STAR IN THE SKY', 'main title first');
    assert.ok(searched.includes('Aakasam Lo Oka Tara'));
    assert.ok(!searched.includes('AOT'), 'abbreviations are not searched');
});

test('other name: the post must state a year within one of TMDB', async () => {
    route({ postYear: '' });
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 0);
    guard.reset(); // drop the kept newtv answers of the first half
    route({ postYear: '2011' });
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 0);
});

test('other name: masterMatchesTitle still rejects a decoy master (CLAUDE.md rule 4)', async () => {
    route({ videoId: '220884' });
    // Rejected and reported as a throttle, never served and never "no streams".
    await assert.rejects(getNetmirrorStreams(id(), 'movie'), /throttled/);
});

test('other name: not asked when the title matches', async () => {
    route({ listed: 'A STAR IN THE SKY' });
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 1);
    assert.deepEqual(searched, ['A STAR IN THE SKY']);
});

test('joined words: "Aakasamlo Oka Tara" matches the row "Aakasam Lo Oka Tara"', async () => {
    details = { title: 'Aakasamlo Oka Tara', original_language: 'te', release_date: '2026-03-01' };
    route();
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 1);
});

test('other name: an unlabelled Netflix mp4 gets its language from the post found by the other name', async () => {
    const probe = require.cache[require.resolve(path.join(__dirname, '..', 'lib/media/mp4AudioProbe.js'))].exports;
    probe.probeAudioTracks = async () => [{ language: null, codec: 'aac', channels: 2 }];
    try {
        route();
        const inner = global.fetch;
        global.fetch = async (url, init) => {
            const u = String(url);
            if (u.includes('/api/embed-tmdb/')) return json({ ok: true, streams: [{ url: 'https://cdn.example/nf/1080.mp4', resolution: 1080, size: 100 }] });
            if (u.includes('/newtv/ott.php')) return json({ ott: [{ value: 'nf' }] });
            if (u.includes('/newtv/search.php')) {
                const q = new URL(u).searchParams.get('s');
                searched.push(q);
                return json({ searchResult: q === 'Aakasam Lo Oka Tara' ? [{ id: '1001', t: q }] : [] });
            }
            return inner(url, init);
        };
        const out = await getNetmirrorStreams(id(), 'movie');
        const mp4 = out.find((s) => s.url === 'https://cdn.example/nf/1080.mp4');
        assert.ok(mp4, 'Netflix mp4 row kept');
        assert.deepEqual(mp4.languages, ['Telugu']);
    } finally {
        probe.probeAudioTracks = async () => [];
    }
});

const otherSearches = () => searched.filter((q) => q !== 'A STAR IN THE SKY');

test('other name: exactly one extra search per lookup on a miss, 0 when the title matches', async () => {
    route({ listed: 'Not Here At All', otts: ['nf', 'pv', 'hs'] });
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 0);
    assert.deepEqual(otherSearches(), ['Aakasam Lo Oka Tara'], 'one other name, one search, not one per catalogue');
    guard.reset(); // drop the kept newtv answers of the first half
    route({ listed: 'A STAR IN THE SKY', otts: ['nf', 'pv', 'hs'] });
    await getNetmirrorStreams(id(), 'movie');
    assert.deepEqual(otherSearches(), []);
});

test('other name: the best-ranked name only (home-country title before translations)', async () => {
    details = { ...RENAMED, production_countries: [{ iso_3166_1: 'IN' }], alternative_titles: { titles: [
        { title: 'Une Etoile Dans Le Ciel', iso_3166_1: 'FR' }, { title: 'Ein Stern Am Himmel', iso_3166_1: 'DE' },
        { title: 'Una Estrella En El Cielo', iso_3166_1: 'ES' }, { title: 'Aakasam Lo Oka Tara', iso_3166_1: 'IN' }] } };
    route();
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 1);
    assert.deepEqual(otherSearches(), ['Aakasam Lo Oka Tara']);
});

test('other name: a runtime that does not fit TMDB is another film', async () => {
    route({ runtime: '1h 50m' });
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 0);
});

test('other name: no runtime and no original language listed is no proof (a year alone is not enough)', async () => {
    route({ runtime: '', lang: [{ l: 'Hindi', s: 'hin' }] });
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 0);
    guard.reset(); // drop the kept newtv answers of the first half
    route({ runtime: '', lang: [{ l: 'Hindi', s: 'hin' }, { l: 'Telugu', s: 'tel' }] });
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 1, 'original language listed is proof');
});

test('other name: exact forms only, "Pushpa Raj" never finds the sequel "Pushpa Raj 2"', async () => {
    details = { title: 'Pushpa: The Rise', original_title: 'Pushpa Raj', original_language: 'te', release_date: '2021-12-17', runtime: 179 };
    route({ listed: 'Pushpa Raj 2', postYear: '2022', runtime: '3h 20m' });
    global.fetch = ((inner) => async (url, init) => {
        const u = String(url);
        if (u.includes('/newtv/search.php')) {
            const q = new URL(u).searchParams.get('s');
            searched.push(q);
            return json({ searchResult: q === 'Pushpa Raj' ? [{ id: '1001', t: 'Pushpa Raj 2' }] : [] });
        }
        return inner(url, init);
    })(global.fetch);
    assert.equal((await getNetmirrorStreams(id(), 'movie')).length, 0);
    assert.deepEqual(searched.filter((q) => q === 'Pushpa Raj'), ['Pushpa Raj']);
});

test('other name: skipped when the request budget cannot pay for search, post and player', async () => {
    route();
    while (guard.tokens(false) >= 3) guard.take(false);
    await getNetmirrorStreams(id(), 'movie').catch(() => []);
    assert.deepEqual(otherSearches(), []);
});
