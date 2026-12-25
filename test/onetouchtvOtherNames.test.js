'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { createCipheriv } = require('crypto');

// TMDB 1322273 on 2026-12-25: title "A STAR IN THE SKY", romanised name only in
// alternative_titles ("Aakasam Lo Oka Tara"). Joined words now match.
function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const RENAMED = {
    title: 'A STAR IN THE SKY', original_title: 'ఆకాశం లో ఒక తార', original_language: 'te', release_date: '2026-03-01',
    alternative_titles: { titles: [{ title: 'AOT' }, { title: 'Aakasam Lo Oka Tara' }] },
};
let details = RENAMED;
stub('utils/tmdb.js', { getDetails: async () => details, resolveImdbId: async () => null });
stub('utils/cinemetaEpisodes.js', { getEpisodesPerSeason: async () => [] });
stub('utils/tmdbTitleToImdb.js', { tmdbTitleToImdbId: async () => null });

const { getOnetouchtvStreams, _internal } = require('../providers/onetouchtv');

const KEY = Buffer.from('im72charPasswordofdInitVectorStm', 'utf8');
const IV = Buffer.from('im72charPassword', 'utf8');
const enc = (result) => {
    const c = createCipheriv('aes-256-cbc', KEY, IV);
    return Buffer.concat([c.update(JSON.stringify({ result })), c.final()]).toString('base64');
};
const ok = (result) => ({ ok: true, status: 200, text: async () => enc(result) });
const DETAIL = { episodes: [{ episode: '1', playId: 'p1' }] };
const EPISODE = { sources: [{ url: 'https://cdn.example/a.m3u8', quality: '1080p', type: 'hls' }] };

let searched;
function route(byKeyword) {
    global.fetch = async (url) => {
        const u = new URL(String(url));
        if (u.pathname.includes('/vod/search')) {
            const k = u.searchParams.get('keyword');
            searched.push(k);
            const h = byKeyword[k] || ok([]);
            return typeof h === 'function' ? h() : h;
        }
        return u.pathname.includes('/detail') ? ok(DETAIL) : ok(EPISODE);
    };
}
beforeEach(() => { searched = []; details = RENAMED; _internal.cache.clear(); _internal.lastGood.clear(); _internal.timing.notFoundRetryMs = 0; });

// Review 2026-12-25: OneTouchTV has no runtime or language to prove an
// other-name hit, and a year alone is not proof, so it asks the title only.
test('other name: never searched, so a romanised-only listing stays not listed', async () => {
    route({ 'Aakasam Lo Oka Tara': ok([{ id: 7, title: 'Aakasam Lo Oka Tara', year: '2026', type: 'movie' }]) });
    assert.equal((await getOnetouchtvStreams(1322273, 'movie')).notListed, true);
    assert.ok(!searched.includes('Aakasam Lo Oka Tara'));
});

test('joined words: "Aakasamlo Oka Tara" finds "Aakasam Lo Oka Tara"', async () => {
    details = { title: 'Aakasamlo Oka Tara', original_language: 'te', release_date: '2026-03-01' };
    route({ 'Aakasamlo Oka Tara': ok([{ id: 7, title: 'Aakasam Lo Oka Tara', year: '2026', type: 'movie' }]) });
    assert.equal((await getOnetouchtvStreams(1322273, 'movie')).length, 1);
});
