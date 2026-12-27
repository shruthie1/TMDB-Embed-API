'use strict';
// canonicalLanguage now names any ISO 639 code (bho -> Bhojpuri). Words split
// from a title, file name or track label ("no", "so", "is", "it", "to", "am",
// "my") are ISO codes too, and must not become languages. Every server reader
// of free text is run here over 1245 real titles, labels and track names from
// the repo fixtures (test/fixtures/rowTextCorpus.json) plus those words.
const { test } = require('node:test');
const assert = require('node:assert');
const schema = require('../utils/streamSchema');
const { LANG_CANON, trackNameLanguage, languagesFromLabel, languagesFromReleaseName, normaliseStream } = schema;
const { resolveCapabilities } = require('../lib/media/capabilities');
const hybrid = require('../utils/hybridStream');
const CORPUS = require('./fixtures/rowTextCorpus.json');

const WORDS = ['no', 'so', 'is', 'it', 'to', 'am', 'my', 'as', 'or', 'be', 'he', 'an', 'in', 'new', 'sun', 'ts', 'pro', 'man', 'war', 'fan', 'may', 'ext'];
const TEXTS = [...CORPUS, ...WORDS, ...WORDS.map((w) => w.toUpperCase()), ...WORDS.map((w) => w[0].toUpperCase() + w.slice(1)),
    'No Time to Die (2021)', 'It (2017) 1080p', 'IT Chapter Two', 'My Name Is Khan', 'Is It Cake', 'So Long', 'To All the Boys', 'Am I OK'];
// Languages a free-text reader may name: the schema's own list, as before.
const ALLOWED = new Set([...Object.values(LANG_CANON), 'Odia', 'Assamese', 'Ukrainian']);
const ISO_NAMES = new Set(Object.values(require('./fixtures/jvmLanguageNames.json')).filter(Boolean));
// A language the text itself does not spell out, read from a word that is an ISO code.
const isoOnly = (l, text) => Boolean(l) && !ALLOWED.has(l) && ISO_NAMES.has(l) && !String(text).toLowerCase().includes(l.toLowerCase());

test('no word from a real title, label or track name becomes a language the schema did not know', () => {
    const bad = [];
    const check = (where, text, out) => { for (const l of [].concat(out || [])) if (isoOnly(l, text)) bad.push(`${where}: ${JSON.stringify(text)} -> ${l}`); };
    for (const t of TEXTS) {
        check('trackNameLanguage', t, trackNameLanguage(t));
        check('languagesFromLabel', t, languagesFromLabel(t));
        check('languagesFromReleaseName', t, languagesFromReleaseName(t));
        const row = normaliseStream({ url: 'https://h.example/a.m3u8', provider: 'x', subtitles: [{ url: 'https://h.example/s.vtt', label: t }] });
        check('subtitle label', t, row.subtitles.map((s) => s.lang));
        const cap = resolveCapabilities({ provider: 'x', url: 'https://h.example/a.m3u8' }, { ok: true, audio: [{ languageCode: null, name: t, url: 'a.m3u8' }] });
        check('rendition name', t, (cap && cap.audio || []).map((a) => a.language));
    }
    assert.deepEqual(bad.slice(0, 20), []);
});

test('a rendition NAME never matches a picked language by an ISO reading of a word', () => {
    // Viewer picks Norwegian; the only rendition is NAMEd "No" with no tag.
    assert.equal(hybrid.languageRenditionIndex([{ name: 'No' }], 'Norwegian'), -1);
    assert.equal(hybrid.languageRenditionIndex([{ name: 'Telugu' }], 'te'), 0);
});

test('NetMirror: a track NAME is text, its LANGUAGE is a code', () => {
    const { audioFromMaster } = require('../providers/netmirror');
    const line = (attrs) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",${attrs},URI="a.m3u8"`;
    const read = (attrs) => audioFromMaster(line(attrs)).map((a) => a.language);
    assert.deepEqual(read('NAME="No"'), ['No']);
    assert.deepEqual(read('NAME="[4] Telugu"'), ['Telugu']);
    assert.deepEqual(read('LANGUAGE="bho",NAME="Track 1"'), ['Bhojpuri']);
});
