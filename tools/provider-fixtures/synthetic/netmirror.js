'use strict';
// NetMirror upstream answers built from existing recorded test data, NOT from
// a live request (the server path fails today, 202 of 202 calls; owner rule:
// no live NetMirror request). Shapes come from
// test/netmirrorAllLanguages.test.js (Kalki 2898 AD, 801688): embed-tmdb mp4
// with one Telugu track, Netflix (nf) Telugu+Hindi HLS, Prime (pv)
// Kannada/Malayalam/Tamil/Telugu HLS, Hotstar (hs) empty search.
// The not-listed case answers every catalogue search with no result.

const LANGS = { nf: ['Telugu', 'Hindi'], pv: ['Kannada', 'Malayalam', 'Tamil', 'Telugu'] };
const master = (ott, langs) => ['#EXTM3U',
    ...langs.map((l, i) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="${l.slice(0, 3).toLowerCase()}",NAME="[${i}] ${l}",URI="https://cdn.example/a/${ott}/${i}.m3u8"`),
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="aud"',
    `https://cdn.example/v/${ott}/1080.m3u8`, ''].join('\n');
const json = (body, status = 200) => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const TITLES = {
    801688: { title: 'Kalki 2898 AD', original_title: 'Kalki 2898 AD', release_date: '2024-06-27', runtime: 181, original_language: 'te', imdb_id: 'tt12735488', listed: true },
    // A real title NetMirror's catalogues do not carry in the test data.
    1433117: { title: 'Kara', original_title: 'Kara', release_date: '2025-01-01', runtime: 120, original_language: 'ta', imdb_id: 'tt0000000', listed: false },
};

function handler(c) {
    const t = TITLES[c.tmdbId] || { title: `Title ${c.tmdbId}`, release_date: '2020-01-01', listed: false };
    return async ({ kind, url, headers }) => {
        if (kind === 'exec') {
            // mp4AudioProbe: the embed-tmdb mp4 carries one labelled Telugu track.
            return { stdout: JSON.stringify({ streams: [{ index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'tel' } }], format: { duration: '10860' } }) };
        }
        const u = String(url);
        const h = {};
        for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = v;
        const ott = h.ott;
        if (u.includes('themoviedb.org') || u.includes('api.tmdb.org')) {
            if (/external_ids/.test(u)) return json({ imdb_id: t.imdb_id || null });
            if (/\/search\//.test(u)) return json({ results: [] });
            return json({ id: Number(c.tmdbId), ...t, external_ids: { imdb_id: t.imdb_id || null }, alternative_titles: { titles: [] }, translations: { translations: [] }, production_countries: [{ iso_3166_1: 'IN', name: 'India' }] });
        }
        if (u.includes('cinemeta') || u.includes('imdb')) return json({});
        if (u.includes('/api/embed-tmdb/')) {
            return json(t.listed ? { ok: true, streams: [{ url: 'https://cdn.example/nf/1080.mp4', resolution: 1080, size: 100 }] } : { ok: false, streams: [] });
        }
        if (u.includes('/checknewtv.php')) return json({ token_hash: Buffer.from('https://newtv.example').toString('base64') });
        if (u.includes('/newtv/ott.php')) return json({ ott: ['nf', 'pv', 'hs'].map((value) => ({ value })) });
        if (u.includes('/newtv/search.php')) {
            if (!t.listed || !LANGS[ott]) return json({ searchResult: [] });
            return json({ searchResult: [{ id: `${ott}-1`, t: t.title }] });
        }
        if (u.includes('/newtv/post.php')) {
            return json({ type: 'm', year: t.release_date.slice(0, 4), main_id: `${ott}-1`, runtime: `${Math.floor(t.runtime / 60)}h ${t.runtime % 60}m`,
                lang: (LANGS[ott] || []).map((l) => ({ l, s: l.slice(0, 3).toLowerCase() })) });
        }
        if (u.includes('/newtv/player.php')) return json({ status: 'ok', video_link: `https://cdn.example/hls/${ott}/master.m3u8`, referer: 'https://newtv.example/' });
        const m = u.match(/^https:\/\/cdn\.example\/hls\/(\w+)\/master\.m3u8/);
        if (m) return { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' }, body: master(m[1], LANGS[m[1]] || []) };
        const v = u.match(/^https:\/\/cdn\.example\/(a|v)\/(\w+)\//);
        if (v) {
            return { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl' },
                body: '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg0.ts\n#EXTINF:6.0,\nseg1.ts\n#EXT-X-ENDLIST\n' };
        }
        if (u.startsWith('https://cdn.example/')) return { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-1023/104857600' }, body: Buffer.alloc(1024) };
        // Domain discovery and anything else: the mirror answers nothing.
        return { status: 404, headers: {}, body: '' };
    };
}

module.exports = { handler, TITLES };
