'use strict';
// HubCloud 656908 (2026-12-27): a track tagged `bho` reached the row as "Bho"
// (canonicalLanguage title-cased every code outside LANG_CANON). The app names
// any ISO 639 code its JVM names (Ranking.codeName): Bhojpuri. The server must
// say the same, keep unknown codes visible, and leave Telugu as it was.
// test/fixtures/jvmLanguageNames.json: JDK 17 Locale English names for every
// getISOLanguages code and its 3-letter form (Ranking.codeName rule).
const { test } = require('node:test');
const assert = require('node:assert');
const { canonicalLanguage, normaliseStream, isoLanguageName } = require('../utils/streamSchema');
const tagged = require('../lib/media/taggedHlsRow');
const JVM = require('./fixtures/jvmLanguageNames.json');
const { NOT_ONE_LANGUAGE } = require('../utils/streamSchema');

// ISO 639-2 collective codes (a family, not one spoken language), Bihari
// included, and the special codes. Same list as web subtitles.js and the app.
const COLLECTIVE = ['afa', 'alg', 'apa', 'art', 'ath', 'aus', 'bad', 'bai', 'bat', 'ber', 'bh', 'bih', 'bnt', 'btk', 'cai', 'cau', 'cel',
    'cmc', 'cpe', 'cpf', 'cpp', 'crp', 'cus', 'day', 'dra', 'fiu', 'gem', 'him', 'ijo', 'inc', 'ine', 'ira', 'iro', 'kar', 'khi', 'kro',
    'map', 'mkh', 'mno', 'mun', 'myn', 'nah', 'nai', 'nic', 'nub', 'oto', 'paa', 'phi', 'pra', 'roa', 'sai', 'sal', 'sem', 'sgn', 'sio',
    'sit', 'sla', 'smi', 'son', 'ssa', 'tai', 'tup', 'tut', 'wak', 'wen', 'ypk', 'znd'];
const SPECIAL = ['mis', 'mul', 'und', 'zxx', 'qaa', 'qtz'];

test('a 3-letter code with no 2-letter form gets its name, in any case or with a region', () => {
    for (const v of ['bho', 'BHO', 'Bho', 'bho-IN', 'bho_IN']) assert.equal(canonicalLanguage(v), 'Bhojpuri', v);
    assert.equal(canonicalLanguage('mai'), 'Maithili');
    assert.equal(canonicalLanguage('swe'), 'Swedish');
});

test('unknown codes stay visible as before; und/mul/zxx stay null; Telugu and Bengali unchanged', () => {
    assert.equal(canonicalLanguage('xqz'), 'Xqz');
    assert.equal(canonicalLanguage('qaa'), 'Qaa');
    for (const v of ['und', 'mul', 'zxx']) assert.equal(canonicalLanguage(v), null);
    for (const v of ['te', 'tel', 'tel-IN', 'TELUGU']) assert.equal(canonicalLanguage(v), 'Telugu');
    for (const v of ['bn', 'ben']) assert.equal(canonicalLanguage(v), 'Bengali');
});

test('a tagged row with a bho track lists Bhojpuri, after Telugu as tagged', () => {
    const master = [
        '#EXTM3U',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="tel",NAME="Telugu",DEFAULT=YES,URI="t.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="bho",NAME="Track 2",URI="b.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,AUDIO="a"', 'v.m3u8', '',
    ].join('\n');
    const n = normaliseStream(tagged.rowFromMaster(master, 'https://h.example/m.m3u8', { provider: 'hubcloud', display: 'HubCloud', headers: {} }));
    assert.deepEqual(n.languages, ['Telugu', 'Bhojpuri']);
});

test('collective and special codes get no language name: 76c71ec behaviour', () => {
    assert.deepEqual([...NOT_ONE_LANGUAGE].sort(), [...COLLECTIVE.filter((c) => c.length === 3), ...SPECIAL.slice(0, 4)].sort());
    for (const c of [...COLLECTIVE, ...SPECIAL]) {
        assert.equal(isoLanguageName(c), null, c);
        // 76c71ec (checked against `git show 76c71ec:utils/streamSchema.js`): title-cased; und, mul, zxx null.
        for (const v of [c, c.toUpperCase(), `${c}-IN`]) {
            const k = v.toLowerCase();
            assert.equal(canonicalLanguage(v), ['und', 'mul', 'zxx'].includes(k) ? null : k[0].toUpperCase() + k.slice(1), v);
        }
    }
    assert.equal(canonicalLanguage('sgn'), 'Sgn');
    assert.equal(canonicalLanguage('bh'), 'Bh');
    // Bihari keeps its Bhojpuri identity in hybridStream (asked-language matching).
    assert.equal(require('../utils/hybridStream').defaultAudioIndex([{ language: 'eng' }, { language: 'bih' }], 'Bhojpuri'), 1);
});

test('every code the app names gets the same name on the server', () => {
    const diffs = [];
    for (const [code, name] of Object.entries(JVM)) {
        if (COLLECTIVE.includes(code) || SPECIAL.includes(code)) continue;
        if (name && isoLanguageName(code) !== name) diffs.push(`${code}: ${isoLanguageName(code)} vs ${name}`);
        if (!name && isoLanguageName(code)) diffs.push(`${code}: ${isoLanguageName(code)} vs none`);
    }
    // twi: the JVM's 3-letter map lacks it (tw names Twi); the server names it Twi too.
    assert.deepEqual(diffs, ['twi: Twi vs none']);
});
