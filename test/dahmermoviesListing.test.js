'use strict';
const { test, mock } = require('node:test');
const assert = require('node:assert');
const axios = require('axios');

process.env.TMDB_API_KEY = process.env.TMDB_API_KEY || 'test-key';
const { getDahmermoviesStreams } = require('../providers/dahmermovies');

// File names from the real RRR (2022) listing, fetched from VM1 on
// 2026-12-23 05:32Z (a.111477.xyz/movies/RRR%20(2022)/, HTTP 200, 18073 B).
// The 4K-first sort used to be followed by paths.slice(0, 5), which dropped
// the Multi-audio release: an audio-bearing file lost to save nothing
// (CLAUDE.md rule 1).
const RRR_FILES = [
    'RRR.2022.1080p.AV1.DDP.Atmos.[UnAV1Chain].mkv',
    'RRR.2022.1080p.Telugu.WEBRip.DDP5.1.Atmos.x264-SMURF-AsRequested.mkv',
    'RRR.2022.1080p.WEBRip.DDP.5.1.H.265.-iVy.mkv',
    'RRR.2022.2160p.Hindi.WEB-DL.H.264.SDR.DDP5.1-NbT.mkv',
    'RRR.2022.2160p.REPACK2.IMAX.UHD.Blu-ray.Remux.DV.HDR.HEVC.TrueHD.Atmos.7.1-CiNEPHiLES.mkv',
    'RRR.2022.IMAX.1080p.BluRay.DDP7.1.Atmos.x264-ZoroSenpai.mkv',
    'RRR.Rise.Roar.Revolt.2022.IMAX.UHD.BluRay.1080p.Multi.DD.Atmos.5.1.HDR10.x265-SM737.mkv',
];

function listingHtml(files) {
    const rows = files.map((f) =>
        `<tr><td><a href="/movies/RRR%20%282022%29/${encodeURIComponent(f)}">${f}</a></td><td>4.2 GB</td></tr>`);
    return `<table><tr><td><a href="../">../</a></td></tr>${rows.join('')}</table>`;
}

test('dahmermovies: every file in the listing becomes a stream (no top-5 cut)', async (t) => {
    const get = mock.method(axios, 'get', async (url) => {
        if (url.includes('api.tmdb.org')) return { data: { title: 'RRR', release_date: '2022-03-24' } };
        if (url.includes('a.111477.xyz/movies/')) return { data: listingHtml(RRR_FILES) };
        throw new Error(`unexpected url ${url}`);
    });
    t.after(() => get.mock.restore());

    const streams = await getDahmermoviesStreams('579974', 'movie');

    assert.equal(streams.length, RRR_FILES.length);
    const multi = streams.find((s) => /Multi DD Atmos/.test(s.title));
    assert.ok(multi, 'the Multi-audio release is kept');
    assert.equal(multi.selectableAudio, true);
    const telugu = streams.find((s) => s.languages.includes('telugu'));
    assert.ok(telugu, 'the Telugu release is kept');
    // 4K still sorts first; nothing is dropped behind it.
    assert.match(streams[0].quality, /2160p/);
});
