'use strict';
// Compat 2026-12-19 item 7: server and web language-name maps disagreed.
// Server lacked Vietnamese, Dutch, Persian; web lacked FRA, DEU and Odia.
// No new 2-letter codes (they collide with English words in labels).
const { test } = require('node:test');
const assert = require('node:assert');

const { knownLanguage, trackNameLanguage } = require('../utils/streamSchema');

test('server: Vietnamese, Dutch and Persian resolve by name and 3-letter code', () => {
    for (const [v, want] of [['vie', 'Vietnamese'], ['Vietnamese', 'Vietnamese'], ['nld', 'Dutch'], ['dut', 'Dutch'],
        ['Dutch', 'Dutch'], ['fas', 'Persian'], ['per', 'Persian'], ['Persian', 'Persian']]) {
        assert.strictEqual(knownLanguage(v), want, v);
    }
    assert.strictEqual(knownLanguage('vi'), null);
    assert.strictEqual(knownLanguage('nl'), null);
    assert.strictEqual(knownLanguage('fa'), null);
    if (trackNameLanguage) assert.strictEqual(trackNameLanguage('Telugu 5.1'), 'Telugu');
});

test('web: FRA, DEU and Odia resolve', async () => {
    const { languageName } = await import('../web/lib/subtitles.js');
    assert.strictEqual(languageName('FRA'), 'French');
    assert.strictEqual(languageName('deu'), 'German');
    assert.strictEqual(languageName('ori'), 'Odia');
    assert.strictEqual(languageName('te'), 'Telugu');
});

// web/lib/player/languageSources.js imports '../subtitles' without an
// extension (bundler style). Load a copy with that one import made absolute.
async function webLanguageSources() {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { pathToFileURL } = require('node:url');
    const root = path.join(__dirname, '..', 'web', 'lib');
    const src = fs.readFileSync(path.join(root, 'player', 'languageSources.js'), 'utf8')
        .replace(/from '\.\.\/subtitles'/g, `from '${pathToFileURL(path.join(root, 'subtitles.js')).href}'`)
        // Provider flags play no part in language names; the module needs a bundler for its JSON.
        .replace(/import \{ providerMuxedTs \} from '\.\.\/providers';/, 'const providerMuxedTs = () => false;');
    assert.ok(!/from '\.{1,2}\//.test(src), 'languageSources.js has another relative import');
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'langsrc-')), 'languageSources.mjs');
    fs.writeFileSync(file, src);
    return import(pathToFileURL(file).href);
}

test('web: bare IT, ID, AR in an all-caps label are not languages; ITA, IND, ARA still are', async () => {
    const web = await webLanguageSources();
    const server = require('../utils/streamSchema');
    for (const label of ['IT', 'ID', 'AR', 'Telugu IT']) {
        assert.strictEqual(web.trackNameLanguage(label), server.trackNameLanguage(label), label);
    }
    assert.strictEqual(web.trackNameLanguage('IT'), null);
    assert.notStrictEqual(web.languageFromTrackName('AR'), 'Arabic');
    assert.notStrictEqual(web.languageFromTrackName('IT'), 'Italian');
    assert.strictEqual(web.trackNameLanguage('ITA'), 'Italian');
    assert.strictEqual(web.trackNameLanguage('IND'), 'Indonesian');
    assert.strictEqual(web.trackNameLanguage('ARA'), 'Arabic');
    assert.strictEqual(web.trackNameLanguage('TEL'), 'Telugu');
});
