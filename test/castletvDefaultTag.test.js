'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

// Measured live 2026-12-23 (laptop) and in VM logs 2026-12-19..23. Adipurush
// 734253: Castle serves one file per language, paths
// /myhls_mps/8yue/Adipurush_Telugu/ and .../Adipurush_Tamil/ (also Kannada,
// Malayalam), and every one of those files has ONE AAC PID tagged `eng`. The
// per-file rule turned the Telugu file into an "English" row, so the
// Telugu-first ranking lost it. VM 12-20: Mansion 24 (tv 236438) did the same
// to its Hindi, Telugu and Tamil files. One tag repeated on distinct files that
// Castle lists as different languages is a packager default, not evidence.

const { _internal: { withFileLanguages, fileLanguagesNow, readColdFiles, _fileVerdicts, _rememberVerdict } } = require('../providers/castletv');

const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg0.ts\n#EXT-X-ENDLIST\n';
const get = async () => ({ status: 200, text: MEDIA });
const eng = async () => ({ tracks: [{ pid: 257, code: 'eng', language: 'English' }], languages: ['English'] });

function row(lang, file) {
    return { name: `CastleTV [${lang}] | 1080p`, url: `https://img1.example.com/myhls_mps/8yue/${file}/index.m3u8?t=1`, provider: 'CastleTV', headers: {} };
}
const adipurush = () => [
    row('Telugu', 'Adipurush_Telugu'), row('Tamil', 'Adipurush_Tamil'),
    row('Kannada', 'Adipurush_Kannada'), row('Malayalam', 'Adipurush_Malayalam'),
];

beforeEach(() => _fileVerdicts.clear());

test('castle default tag: one eng tag on distinct Telugu/Tamil/... files keeps the listed languages', async () => {
    const rows = adipurush();
    await withFileLanguages(rows, { get, probe: eng });
    assert.deepEqual(rows.map((s) => s.name), [
        'CastleTV [Telugu] | 1080p', 'CastleTV [Tamil] | 1080p',
        'CastleTV [Kannada] | 1080p', 'CastleTV [Malayalam] | 1080p',
    ]);
    assert.ok(rows.every((s) => s.languageSource !== 'ts-pmt'));
});

test('castle default tag: background read (readColdFiles) keeps Telugu too', async () => {
    const rows = adipurush();
    const changed = await readColdFiles(rows, { get, probe: eng })();
    assert.equal(rows[0].name, 'CastleTV [Telugu] | 1080p');
    assert.equal(changed.length, 0);
});

test('castle default tag: cached verdicts (fileLanguagesNow) keep Telugu too', () => {
    const rows = adipurush();
    for (const s of rows) _rememberVerdict(s.url, { tracks: [], languages: ['English'] });
    const cold = fileLanguagesNow(rows);
    assert.equal(cold.length, 0);
    assert.equal(rows[0].name, 'CastleTV [Telugu] | 1080p');
    assert.equal(rows[1].name, 'CastleTV [Tamil] | 1080p');
});

test('castle default tag: a row listed as the tagged language keeps it', async () => {
    const rows = [...adipurush(), row('English', 'Adipurush_English')];
    await withFileLanguages(rows, { get, probe: eng });
    assert.equal(rows[4].name, 'CastleTV [English] | 1080p');
    assert.equal(rows[0].name, 'CastleTV [Telugu] | 1080p');
});

test('castle default tag: a single disagreeing file still takes its tag (Inception rule unchanged)', async () => {
    const rows = [row('Tamil', 'Inception_Tamil')];
    await withFileLanguages(rows, { get, probe: eng });
    assert.equal(rows[0].name, 'CastleTV [English] | 1080p');
});

test('castle default tag: different tags on different files are real evidence', async () => {
    const rows = [row('Telugu', 'X_Telugu'), row('Tamil', 'X_Tamil')];
    const tags = { X_Telugu: 'Hindi', X_Tamil: 'English' };
    const probe = async (t, url) => ({ tracks: [], languages: [tags[/8yue\/(\w+)\//.exec(url)[1]]] });
    await withFileLanguages(rows, { get, probe });
    assert.equal(rows[0].name, 'CastleTV [Hindi] | 1080p');
    assert.equal(rows[1].name, 'CastleTV [English] | 1080p');
});

test('castle default tag: two resolutions of one listed language are not two languages', async () => {
    const rows = [row('Tamil', 'Y_Tamil_1080'), row('Tamil', 'Y_Tamil_480')];
    await withFileLanguages(rows, { get, probe: eng });
    assert.ok(rows.every((s) => s.name === 'CastleTV [English] | 1080p'));
});
