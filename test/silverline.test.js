'use strict';
// Silverline (player.silverlinehub.org), measured 2026-12-26: a TMDB-keyed
// Next.js page carries one HLS master on media.silverlinehub.org with tagged
// audio (RRR: tel default + hin). Master, playlists and segments need no
// Referer; the token `e` lasts about 6 h. The first page can carry an expired
// token (master 410): one fresh page read fixes it. RRR's cut is 179 min
// against TMDB's 187: that is the same film and must pass.
const test = require('node:test');
const assert = require('node:assert/strict');
// Silverline is a json-source record (lib/providers/records.json); no code file.
const records = require('../lib/providers/records');
const jsonSource = require('../providers/types/json-source');
const _deps = {};
const sl = {
    _deps,
    getSilverlineStreams: (...a) => jsonSource.create(records.get('silverline'), { deps: {
        read: (url, o) => _deps.read(url, o), runtimeMinutes: (id) => _deps.runtimeMinutes(id),
    } }).resolveTitle(...a),
};
test.afterEach(() => { for (const k of Object.keys(_deps)) delete _deps[k]; });

const MEDIA = 'https://media.silverlinehub.org';
const MASTER = ['#EXTM3U', '#EXT-X-VERSION:6',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="audio_3",DEFAULT=YES,LANGUAGE="tel",URI="audio_0/index.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="audio_4",DEFAULT=NO,LANGUAGE="hin",URI="audio_1/index.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1243000,RESOLUTION=1720x720,CODECS="avc1.640028,mp4a.40.2",AUDIO="group_audio"', '720/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=858000,RESOLUTION=1146x480,CODECS="avc1.640028,mp4a.40.2",AUDIO="group_audio"', '480/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=440000,RESOLUTION=860x360,CODECS="avc1.640028,mp4a.40.2",AUDIO="group_audio"', '360/index.m3u8', ''].join('\n');
const media = (seconds) => ['#EXTM3U', '#EXT-X-TARGETDURATION:10', ...Array.from({ length: Math.ceil(seconds / 10) }, (_, i) => `#EXTINF:10.0,\nseg${i}.ts`), '#EXT-X-ENDLIST'].join('\n');

// The page as the site sends it: RSC records inside self.__next_f.push strings.
function page(props) {
    const rsc = `5:["$","$Lc",null,${JSON.stringify(props)}]\n`;
    return `<html><head><title>Player</title></head><body><script>self.__next_f.push([1,${JSON.stringify(rsc)}])</script></body></html>`;
}
const moviePage = (token, { tmdbId = '579974', title = 'RRR', subtitles = [] } = {}) => page({
    playback: { hls: `${MEDIA}/movies/8ba93d94cd4d/master.m3u8?e=${token}&st=sig`, poster: `${MEDIA}/movies/8ba93d94cd4d/thumbnail.jpg?e=${token}&st=sig`, subtitles, tmdbId,
        audioTracks: [{ index: 0, is_default: true, label: 'x', language: 'tel' }, { index: 1, is_default: false, label: 'x', language: 'hin' }] },
    meta: { title, year: 2022, runtimeMin: 187 }, vastTag: 'https://ad.example/vast.xml',
});
const episode = (n, token) => ({ assets: {}, audio_tracks: [{ index: 0, language: 'tam' }, { index: 1, language: 'tel' }], episode_number: n, is_ready: true,
    playback: { hls: `${MEDIA}/series/c9dc19e36352/s01/e0${n}/master.m3u8?e=${token}&st=sig` }, subtitles: [], title: 'dhootha_2023_(200946)' });
const seriesPage = (token, tmdbId = '200946') => page({ initialData: { data: { seasons: [{ episodes: [episode(1, token), episode(2, token)], season_number: 1 }],
    series: { id: 254, imdb_id: 'tt19868374', title: 'Dhootha', tmdb_id: tmdbId, year: 2023 } }, meta: { version: 'v1' } }, meta: { title: 'Dhootha', runtimeMin: null } });

function stub({ pages, masterStatus = () => 200, seconds = 10748, runtime = 187 } = {}) {
    const calls = [];
    let pageN = 0;
    sl._deps.read = async (url, options = {}) => {
        calls.push({ url, options });
        const u = new URL(url);
        if (u.hostname === 'player.silverlinehub.org') return { status: 200, text: pages[Math.min(pageN++, pages.length - 1)] };
        if (/master\.m3u8$/.test(u.pathname)) { const s = masterStatus(u.searchParams.get('e')); return { status: s, text: s === 200 ? MASTER : 'Gone' }; }
        if (/\/360\/index\.m3u8$/.test(u.pathname)) return { status: 200, text: media(seconds) };
        return { status: 404, text: '' };
    };
    sl._deps.runtimeMinutes = async () => runtime;
    return calls;
}

test('a film page gives one HLS row with the master\'s own audio tags', async () => {
    const calls = stub({ pages: [moviePage('9999999999')] });
    const rows = await sl.getSilverlineStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    const r = rows[0];
    assert.equal(r.provider, 'silverline');
    assert.equal(r.container, 'hls');
    assert.equal(new URL(r.url).hostname, 'media.silverlinehub.org');
    assert.deepEqual(r.languages, ['Telugu', 'Hindi']);
    assert.equal(r.audio.find((a) => a.default).language, 'Telugu');
    assert.equal(r.quality, '720p');
    assert.deepEqual(r.levels.map((l) => l.height), [720, 480, 360], 'every rung kept');
    for (const k of Object.keys(r.headers || {})) assert.doesNotMatch(k, /^(referer|origin)$/i);
    const pageCall = calls.find((c) => c.url.startsWith('https://player.silverlinehub.org/'));
    assert.match(pageCall.url, /^https:\/\/player\.silverlinehub\.org\/\?tmdb_id=579974&_=\d+$/);
});

test('an expired first token (410) reads the page once more', async () => {
    const calls = stub({ pages: [moviePage('1000000000'), moviePage('9999999999')], masterStatus: (e) => (e === '1000000000' ? 410 : 200) });
    const rows = await sl.getSilverlineStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    assert.match(rows[0].url, /e=9999999999/);
    assert.equal(calls.filter((c) => c.url.includes('player.silverlinehub.org')).length, 2);
});

test('a second 410 is an error, not a third page read', async () => {
    const calls = stub({ pages: [moviePage('1000000000')], masterStatus: () => 410 });
    await assert.rejects(sl.getSilverlineStreams('579974', 'movie'), /Silverline master HTTP 410/);
    assert.equal(calls.filter((c) => c.url.includes('player.silverlinehub.org')).length, 2);
});

test('RRR 8 minutes short is the same film; a short clip is dropped', async () => {
    stub({ pages: [moviePage('9999999999')], seconds: 10748, runtime: 187 });
    assert.equal((await sl.getSilverlineStreams('579974', 'movie')).length, 1);
    stub({ pages: [moviePage('9999999999')], seconds: 600, runtime: 187 });
    const rows = await sl.getSilverlineStreams('579974', 'movie');
    assert.equal(rows.length, 0);
    assert.equal(rows.titleMiss, true);
});

test('a page for another TMDB id is not this film', async () => {
    stub({ pages: [moviePage('9999999999', { tmdbId: '1' })] });
    const rows = await sl.getSilverlineStreams('579974', 'movie');
    assert.equal(rows.length, 0);
    assert.equal(rows.notListed, true);
});

test('a page with no playback is not listed', async () => {
    stub({ pages: [page({ meta: { title: 'x' } })] });
    assert.equal((await sl.getSilverlineStreams('5', 'movie')).notListed, true);
});

test('an episode is picked from the series page; a missing one is not listed', async () => {
    const calls = stub({ pages: [seriesPage('9999999999')] });
    const rows = await sl.getSilverlineStreams('200946', 'tv', 1, 2);
    assert.equal(rows.length, 1);
    assert.match(rows[0].url, /\/s01\/e02\/master\.m3u8/);
    assert.match(calls[0].url, /^https:\/\/player\.silverlinehub\.org\/\?tmdb_id=200946&type=series&_=\d+$/);
    stub({ pages: [seriesPage('9999999999')] });
    assert.equal((await sl.getSilverlineStreams('200946', 'tv', 2, 1)).notListed, true);
    stub({ pages: [seriesPage('9999999999', '1')] });
    assert.equal((await sl.getSilverlineStreams('200946', 'tv', 1, 1)).notListed, true);
});

test('page subtitles are kept', async () => {
    stub({ pages: [moviePage('9999999999', { subtitles: [{ url: `${MEDIA}/movies/x/en.vtt`, language: 'eng', label: 'English' }] })] });
    const [r] = await sl.getSilverlineStreams('579974', 'movie');
    assert.equal(r.subtitles.length, 1);
    assert.equal(r.subtitles[0].url, `${MEDIA}/movies/x/en.vtt`);
    assert.equal(r.subtitles[0].lang, 'English');
});

test('a changed page shape is broken, a site error is an error', async () => {
    stub({ pages: ['<html>nothing here</html>'] });
    await assert.rejects(sl.getSilverlineStreams('579974', 'movie'), /Silverline answer shape changed/);
    sl._deps.read = async () => ({ status: 503, text: '' });
    await assert.rejects(sl.getSilverlineStreams('579974', 'movie'), /Silverline request HTTP 503/);
});
