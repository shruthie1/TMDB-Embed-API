'use strict';
// Parity scenarios for the json-source type (providers/types/json-source.js).
// expected.json holds what the deleted providers/atlantic.js and
// providers/silverline.js returned for each scenario (rows, marks, errors and
// every request they sent), captured 2026-12-26 before they were deleted.
// The recorded answers (atl-recorded.json, sl-recorded.json) are real answers
// of 2026-12-26 with every query string replaced by ?sig=<n>.
const atlRec = require('./atl-recorded.json');
const slRec = require('./sl-recorded.json');

const CDN = 'https://bcdnt.hakunaymatata.com';
const MEDIA = 'https://media.silverlinehub.org';
const NOW = 1798250000000;

function mp4Head(seconds) {
    const ftyp = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex');
    if (seconds == null) return ftyp;
    const mvhd = Buffer.alloc(108); mvhd.writeUInt32BE(108, 0); mvhd.write('mvhd', 4);
    mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(Math.round(seconds * 1000), 24);
    const moov = Buffer.alloc(8); moov.writeUInt32BE(8 + mvhd.length, 0); moov.write('moov', 4);
    return Buffer.concat([ftyp, moov, mvhd]);
}
const track = (id, lang, quality, mode, path, codec = 'h264') => ({ id: String(id), url: `${CDN}/${path}.mp4?sign=abc&t=1798271910`, kind: 'mp4', quality, codec, size: 0, lang, mode });
const RRR = {
    expiresAt: '2026-12-26T11:00:12Z', server: 'Lyra', subtitles: [],
    tracks: [
        track(0, 'Original', '1080p', 'original', 'resource/orig1080'),
        track(1, 'Original', '480p', 'original', 'tran-audio/orig480'),
        track(3, 'Bengali', '1080p', 'dub', 'resource/ben1080', 'h265'),
        track(5, 'Hindi', '720p', 'dub', 'southfreak/hin720'),
        track(8, 'Telugu', '1080p', 'dub', 'tran-audio/tel1080'),
        track(9, 'Telugu', 'HD', 'dub', 'tran-audio/telhd'),
        { ...track(10, 'Tamil', '480p', 'dub', 'x/tam'), kind: 'hls' },
        track(8, 'Telugu', '1080p', 'dub', 'tran-audio/tel1080'),
    ],
};
const SUBS = [
    { url: 'https://cdn.example/en.srt', label: 'English', lang: 'en' },
    { url: 'http://cdn.example/plain.srt', label: 'Plain', lang: 'en' },
    { url: 'https://cdn.example/en.srt', label: 'Again', lang: 'en' },
    { url: 'https://cdn.example/te.srt', lang: 'te' },
    { url: 'https://cdn.example/x.srt', label: 'Klingon', lang: 'xyz' },
    { url: 'https://cdn.example/n.srt' },
];

const MASTER = ['#EXTM3U', '#EXT-X-VERSION:6',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="audio_3",DEFAULT=YES,LANGUAGE="tel",URI="audio_0/index.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_audio",NAME="audio_4",DEFAULT=NO,LANGUAGE="hin",URI="audio_1/index.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1243000,RESOLUTION=1720x720,CODECS="avc1.640028,mp4a.40.2",AUDIO="group_audio"', '720/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=440000,RESOLUTION=860x360,CODECS="avc1.640028,mp4a.40.2",AUDIO="group_audio"', '360/index.m3u8', ''].join('\n');
const media = (seconds) => ['#EXTM3U', '#EXT-X-TARGETDURATION:10', ...Array.from({ length: Math.ceil(seconds / 10) }, (_, i) => `#EXTINF:10.0,\nseg${i}.ts`), '#EXT-X-ENDLIST'].join('\n');
function page(props) {
    const rsc = `5:["$","$Lc",null,${JSON.stringify(props)}]\n`;
    return `<html><body><script>self.__next_f.push([1,${JSON.stringify(rsc)}])</script></body></html>`;
}
const moviePage = (token, { tmdbId = '579974', subtitles = [] } = {}) => page({
    playback: { hls: `${MEDIA}/movies/8ba9/master.m3u8?e=${token}&st=sig`, subtitles, tmdbId }, meta: { title: 'RRR' } });
const episode = (n, token, extra = {}) => ({ episode_number: n, is_ready: true, playback: { hls: `${MEDIA}/series/c9dc/s01/e0${n}/master.m3u8?e=${token}&st=sig` },
    subtitles: [{ file: 'https://cdn.example/ep.vtt', language: 'tel', label: '' }], ...extra });
const seriesPage = (token, { tmdbId = '200946', episodes } = {}) => page({ initialData: { data: {
    seasons: [{ season_number: 1, episodes: episodes || [episode(1, token), episode(2, token, { is_ready: false })] }],
    series: { tmdb_id: tmdbId, title: 'Dhootha' } } } });

const atlRecorded = (i) => ({ status: atlRec[i].status, text: atlRec[i].text });
const S = [
    // Atlantic: recorded answers.
    { name: 'atl rec RRR', provider: 'atlantic', args: ['579974', 'movie'], api: atlRecorded(0), headSeconds: 11093, runtime: 187 },
    { name: 'atl rec Dhootha S1E1', provider: 'atlantic', args: ['200946', 'tv', 1, 1], api: atlRecorded(1), headSeconds: 2700, runtime: null },
    { name: 'atl rec D54', provider: 'atlantic', args: ['1433117', 'movie'], api: atlRecorded(2), headSeconds: 7800, runtime: null },
    // Atlantic: built answers.
    { name: 'atl built tracks', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headSeconds: 11093, runtime: 187 },
    { name: 'atl cached Original tag', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headSeconds: 11093, runtime: 187,
        cachedTags: { 'resource/orig1080': [{ language: 'tel', channels: 2, codec: 'aac' }, { language: 'und', channels: 6, codec: 'ac3' }], 'tran-audio/orig480': [] } },
    { name: 'atl subtitles', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify({ ...RRR, subtitles: SUBS }) }, headSeconds: 11093, runtime: 187 },
    { name: 'atl short clip', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headSeconds: 600, runtime: 187 },
    { name: 'atl no length', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headSeconds: null, runtime: 187 },
    { name: 'atl episode no runtime', provider: 'atlantic', args: ['200946', 'tv', 1, 2], api: { status: 200, text: JSON.stringify(RRR) }, headSeconds: 600, runtime: 187 },
    { name: 'atl tv without episode', provider: 'atlantic', args: ['200946', 'tv', 1, null], api: { status: 200, text: JSON.stringify(RRR) } },
    { name: 'atl 404', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 404, text: '' } },
    { name: 'atl 429', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 429, text: '', retryAfter: '30' } },
    { name: 'atl 429 no retry-after', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 429, text: '' } },
    { name: 'atl 500', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 500, text: 'x' } },
    { name: 'atl not json', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: '<html>' } },
    { name: 'atl tracks not a list', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: '{"tracks":{}}' } },
    { name: 'atl no tracks', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: '{"tracks":[]}' } },
    { name: 'atl file 429', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headStatus: 429, headRetryAfter: '90' },
    { name: 'atl file 403', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headStatus: 403 },
    { name: 'atl file not mp4', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headBody: 'not a file at all' },
    { name: 'atl file unreachable', provider: 'atlantic', args: ['579974', 'movie'], api: { status: 200, text: JSON.stringify(RRR) }, headThrows: 'socket hang up' },
    // Silverline: recorded answers.
    { name: 'sl rec RRR', provider: 'silverline', args: ['579974', 'movie'], pages: [slRec[0].text], masters: { [slRec[1].url]: slRec[1].text }, runtime: null },
    { name: 'sl rec Dhootha S1E1', provider: 'silverline', args: ['200946', 'tv', 1, 1], pages: [slRec[2].text], masters: { [slRec[3].url]: slRec[3].text }, runtime: null },
    { name: 'sl rec Dhootha other id', provider: 'silverline', args: ['111', 'tv', 1, 1], pages: [slRec[2].text], masters: {}, runtime: null },
    // Silverline: built answers.
    { name: 'sl 410 then fresh', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('old'), moviePage('new')], expired: ['old'], seconds: 10748, runtime: 187 },
    { name: 'sl 410 twice', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('old'), moviePage('old2')], expired: ['old', 'old2'], runtime: 187 },
    { name: 'sl 410 then not listed', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('old'), page({ other: 1 })], expired: ['old'], runtime: 187 },
    { name: 'sl RRR 8 min short', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('a')], seconds: 10748, runtime: 187 },
    { name: 'sl short clip', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('a')], seconds: 600, runtime: 187 },
    { name: 'sl other film', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('a', { tmdbId: '12345' })], runtime: 187 },
    { name: 'sl no playback', provider: 'silverline', args: ['579974', 'movie'], pages: [page({ meta: { title: 'x' } })], runtime: 187 },
    { name: 'sl movie subtitles', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('a', { subtitles: SUBS })], seconds: 10748, runtime: 187 },
    { name: 'sl episode 1', provider: 'silverline', args: ['200946', 'tv', 1, 1], pages: [seriesPage('a')] },
    { name: 'sl episode not ready', provider: 'silverline', args: ['200946', 'tv', 1, 2], pages: [seriesPage('a')] },
    { name: 'sl episode missing', provider: 'silverline', args: ['200946', 'tv', 2, 1], pages: [seriesPage('a')] },
    { name: 'sl series other id', provider: 'silverline', args: ['200946', 'tv', 1, 1], pages: [seriesPage('a', { tmdbId: '9' })] },
    { name: 'sl page shape changed', provider: 'silverline', args: ['579974', 'movie'], pages: ['<html>no records</html>'] },
    { name: 'sl page 404', provider: 'silverline', args: ['579974', 'movie'], pageStatus: 404, pages: [''] },
    { name: 'sl page 500', provider: 'silverline', args: ['579974', 'movie'], pageStatus: 500, pages: [''] },
    { name: 'sl page 429', provider: 'silverline', args: ['579974', 'movie'], pageStatus: 429, pageRetryAfter: '45', pages: [''] },
    { name: 'sl master 429', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('a')], masterStatus: 429 },
    { name: 'sl master 403', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('a')], masterStatus: 403 },
    { name: 'sl master without variants', provider: 'silverline', args: ['579974', 'movie'], pages: [moviePage('a')], masterText: '#EXTM3U\n' },
];

/** The answers a scenario gives, and the requests it saw. read(url, { headers, bytes, maxBytes }). */
function mockDeps(sc) {
    const calls = [];
    let pageN = 0;
    async function read(url, opts = {}) {
        const u = new URL(url);
        const q = [...u.searchParams].filter(([k]) => k !== '_').map(([k, v]) => `${k}=${v}`).join('&');
        calls.push({ host: u.hostname, path: u.pathname, query: q, headers: opts.headers || {}, bytes: Boolean(opts.bytes), maxBytes: opts.bytes ? opts.maxBytes : undefined });
        if (sc.provider === 'atlantic') {
            if (opts.bytes) {
                if (sc.headThrows) throw new Error(sc.headThrows);
                const h = opts.headers || {};
                if (h.Referer || h.Origin) return { status: 429, bytes: Buffer.from('429') };
                return { status: sc.headStatus || 206, retryAfter: sc.headRetryAfter || null, bytes: sc.headBody ? Buffer.from(sc.headBody) : mp4Head(sc.headSeconds) };
            }
            return { status: sc.api.status, text: sc.api.text, retryAfter: sc.api.retryAfter || null };
        }
        if (u.hostname === 'player.silverlinehub.org') {
            return { status: sc.pageStatus || 200, text: sc.pages[Math.min(pageN++, sc.pages.length - 1)], retryAfter: sc.pageRetryAfter || null };
        }
        if (sc.masters && sc.masters[url] !== undefined) return { status: 200, text: sc.masters[url] };
        if (/master\.m3u8$/.test(u.pathname)) {
            if ((sc.expired || []).includes(u.searchParams.get('e'))) return { status: 410, text: 'Gone' };
            if (sc.masterStatus) return { status: sc.masterStatus, text: '', retryAfter: sc.masterStatus === 429 ? '20' : null };
            return { status: 200, text: sc.masterText || MASTER };
        }
        if (/\/360\/index\.m3u8$/.test(u.pathname) && sc.seconds) return { status: 200, text: media(sc.seconds) };
        return { status: 404, text: '' };
    }
    const tags = sc.cachedTags || {};
    return {
        calls,
        read,
        runtimeMinutes: async () => (sc.runtime === undefined ? null : sc.runtime),
        cachedTags: (url) => { const k = Object.keys(tags).find((p) => url.includes(`/${p}.mp4`)); return k ? tags[k] : undefined; },
        probeLater: (id, tmdbId, cold) => { calls.push({ probeLater: cold.length }); },
        now: () => NOW,
    };
}

/** The comparable result: rows with their marks, or the error's message and fields. */
async function outcome(fn, deps) {
    let result;
    try {
        const rows = await fn();
        result = { rows: JSON.parse(JSON.stringify(rows)), notListed: Boolean(rows.notListed), titleMiss: Boolean(rows.titleMiss) };
    } catch (e) {
        result = { error: { message: e.message, status: e.status, throttleScope: e.throttleScope, retryAfter: e.retryAfter } };
    }
    return { ...result, calls: JSON.parse(JSON.stringify(deps.calls)) };
}

module.exports = { SCENARIOS: S, mockDeps, outcome, mp4Head, NOW };
