'use strict';
// Audit 2026-12-23: the insertunit page lists subtitle files next to the
// master. Movie (RRR tt8178634, live): `cc: [{"url":"https://<x>.interkh.com/
// .../<id>.vtt?<signed>","name":"Рус. форсированные - 1"}]` (WEBVTT, CORS *).
// Series episodes carry `"cc": [...]` per episode (Breaking Bad S1E1 live:
// "Рус. форсированные - 1", "Рус. полные - 2", "Eng. full - 3").
// lib/media/taggedHlsRow.js hard-coded subtitles: [], so none reached a row.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const iu = require('../providers/insertunit');
const tagged = require('../lib/media/taggedHlsRow');
const { normaliseStream } = require('../utils/streamSchema');

const FX = path.join(__dirname, 'fixtures', 'insertunit');
const read = (f) => fs.readFileSync(path.join(FX, f), 'utf8');
const RRR_MASTER = read('rrr-master.m3u8');
const TV_PAGE = read('tv-page.html');
const CC = 'https://hye1eaipby4w.interkh.com/08_07_22/08/07/00/STAFAYWT/sub.vtt?sig=REDACTED';
const RRR_PAGE = read('rrr-page.html').replace(/(\t+audio: .*\n)/, `$1\t\t\t\tcc: [{"url":"${CC}","name":"Рус. форсированные - 1"}],\n`);
const MURL = 'https://hye1eaipby4w.interkh.com/08_07_22/08/07/03/A47E2JHN/5TE334TV.mp4/master.m3u8?sig=REDACTED';

const realDeps = { ...iu._deps };
afterEach(() => { Object.assign(iu._deps, realDeps); });
function stub(page) {
    iu._deps.imdbOf = async () => 'tt8178634';
    iu._deps.runtimeMinutes = async () => null;
    iu._deps.fetchText = async (url) => {
        if (url.startsWith('https://api.insertunit.ws/')) return { status: 200, text: page };
        if (url.includes('/master.m3u8')) return { status: 200, text: RRR_MASTER };
        return { status: 404, text: '' };
    };
}

test('rowFromMaster passes subtitles through; none given stays []', () => {
    const subs = [{ url: CC, lang: 'Russian', label: 'Рус. форсированные - 1', id: 'iu-cc-0' }];
    assert.deepEqual(tagged.rowFromMaster(RRR_MASTER, MURL, { provider: 'insertunit', display: 'Insertunit', headers: {}, subtitles: subs }).subtitles, subs);
    assert.deepEqual(tagged.rowFromMaster(RRR_MASTER, MURL, { provider: 'insertunit', display: 'Insertunit', headers: {} }).subtitles, []);
});

test('movie page cc list is parsed: url, label as written, language from the name', () => {
    assert.deepEqual(iu.subtitlesFromPage(RRR_PAGE, 'movie'), [{ url: CC, lang: 'Russian', label: 'Рус. форсированные - 1', id: 'iu-cc-0' }]);
    assert.deepEqual(iu.subtitlesFromPage('<html>none</html>', 'movie'), []);
});

test('series page: the episode\'s own cc list', () => {
    const subs = iu.subtitlesFromPage(TV_PAGE, 'tv', 1, 1);
    assert.ok(subs.length >= 1);
    for (const s of subs) assert.match(s.url, /^https:\/\/[a-z0-9]+\.interkh\.com\/.+\.vtt\?sig=REDACTED$/);
    assert.deepEqual(iu.subtitlesFromPage(TV_PAGE, 'tv', 1, 99), []);
});

test('getInsertunitStreams: the RRR row carries the page subtitles and Telugu audio', async () => {
    stub(RRR_PAGE);
    const rows = await iu.getInsertunitStreams('579974', 'movie');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].subtitles.length, 1);
    assert.equal(rows[0].subtitles[0].url, CC);
    const n = normaliseStream(rows[0]);
    assert.equal(n.subtitles[0].lang, 'Russian');
    assert.ok(n.languages.includes('Telugu'));
});

test('subtitle language: known prefixes only, otherwise the name as written', () => {
    const page = (cc) => `<script>var o={source:{hls: "${MURL}",\ncc: ${JSON.stringify(cc)}}}</script>`;
    const got = iu.subtitlesFromPage(page([
        { url: 'https://a.interkh.com/1.vtt', name: 'Eng. full - 3' },
        { url: 'https://a.interkh.com/2.vtt', name: 'Укр. - 4' },
        { url: 'https://a.interkh.com/3.vtt', name: 'Forced' },
        { url: 'https://a.interkh.com/1.vtt', name: 'Eng. full - 3' },
        { url: 'not a url', name: 'x' },
    ]), 'movie');
    assert.deepEqual(got.map((s) => s.lang), ['English', 'Ukrainian', 'Forced']);
});
