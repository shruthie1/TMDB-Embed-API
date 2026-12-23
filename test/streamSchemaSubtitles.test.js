'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normaliseStream } = require('../utils/streamSchema');

test('row subtitles: Telugu, English, then upstream order; labels are kept', () => {
    const subtitles = ['Arabic', 'English', 'Hindi', 'Telugu'].map((lang) => ({ url: `https://h.example/${lang}.vtt`, lang }));
    subtitles.push({ url: 'https://h.example/f.vtt', lang: 'English', label: 'English - English (forced)' });
    const row = normaliseStream({ url: 'https://h.example/a.m3u8', provider: 'x', name: 'x', subtitles }, 'x');
    assert.deepEqual(row.subtitles.map((s) => s.lang), ['Telugu', 'English', 'English', 'Arabic', 'Hindi']);
    assert.equal(row.subtitles[2].label, 'English - English (forced)');
    assert.equal('label' in row.subtitles[0], false);
});
