'use strict';
// A row GD mirror or Cineverse takes from a child server (MultiMovies,
// Vidrift, VIDOUT) is served with the child's own languages, audio, language
// source and tags-only flag. Before 2026-12-26 taggedChild rebuilt languages
// from audio tags only, so a Vidrift muxed master the page names Telugu
// (languages ["Telugu"], no AUDIO rendition) lost Telugu under GD mirror, and
// a "Telugu 5.1" track name came back as the language "Telugu 5.1".
// The child rows here go through normaliseStreams first, as the registry does
// before resolveLinked sees them; the parent rows go through it again, as the
// registry does for the GD mirror answer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normaliseStreams } = require('../utils/streamSchema');
const { resolveLinked } = require('../lib/mmhub/linkedResolver');

const CHILD = {
    multimovies: [
        { url: 'https://cdn.example/mm-name.m3u8', quality: '1080p', languages: ['Telugu 5.1'], audio: [{ language: 'Telugu 5.1', name: 'Telugu 5.1' }] },
        { url: 'https://cdn.example/mm-pmt.m3u8', quality: '720p', languages: ['Telugu'], languageSource: 'ts-pmt', audio: [{ language: 'Telugu', name: null, tagged: true }] },
        { url: 'https://cdn.example/mm-none.m3u8', quality: '480p', languages: [], audio: [] },
    ],
    vidrift: [
        { url: 'https://cdn.example/vf-muxed.m3u8', quality: '1080p', languages: ['Telugu'], audio: [],
            subtitles: [{ url: 'https://cdn.example/te.vtt', lang: 'te' }], headers: { Referer: 'https://embed.vidrift.net/' } },
    ],
    vidout: [
        { url: 'https://cdn.example/vo.m3u8', quality: '1080p', audioTagsOnly: true, audio: [{ languageCode: 'te', language: 'te', tagged: true }] },
    ],
};

function view(r) {
    return {
        languages: r.languages, languageSource: r.languageSource, audioTagsOnly: Boolean(r.audioTagsOnly),
        audio: r.audio.map((a) => a.language), subtitles: r.subtitles.length, quality: r.quality, headers: r.headers,
    };
}

test('a child row keeps its languages, audio, source and flags through GD mirror', async () => {
    const childRows = Object.fromEntries(Object.entries(CHILD).map(([name, rows]) => [name, normaliseStreams(rows.map((r) => ({ ...r, provider: name })))]));
    const seed = '<a data-url="https://vidbolt.xyz/movie/579974" data-platform="vidbolt"></a>'
        + '<a data-url="https://embed.vidrift.net/embed/movie/579974" data-platform="vidrift"></a>'
        + '<iframe src="https://vidout.pages.dev/embed/579974"></iframe>';
    const linked = await resolveLinked('https://streams.example/embed/movie/tt8178634', { tmdbId: '579974', type: 'movie' },
        { provider: 'gdmirror', display: 'GD mirror', seedText: seed, read: async () => ({ status: 404, text: '' }),
            runtimeMinutes: async () => 0, resolveService: async (name) => childRows[name] });
    const served = new Map(normaliseStreams(linked).map((r) => [r.url, r]));
    const all = Object.values(childRows).flat();
    assert.equal(served.size, all.length);
    for (const child of all) {
        const parent = served.get(child.url);
        assert.equal(parent.provider, 'gdmirror');
        assert.deepEqual(view(parent), view(child), child.url);
    }
    assert.deepEqual(served.get('https://cdn.example/vf-muxed.m3u8').languages, ['Telugu']);
    assert.deepEqual(served.get('https://cdn.example/mm-name.m3u8').languages, ['Telugu']);
});

test('a child row with an empty language list is still read from its coded audio track', () => {
    const { taggedChild } = require('../lib/mmhub/linkedResolver');
    const row = taggedChild({ url: 'https://cdn.example/coded.m3u8', languages: [], audio: [{ languageCode: 'te' }] }, 'gdmirror', 'GD mirror');
    assert.deepEqual(row.languages, ['Telugu']);
});
