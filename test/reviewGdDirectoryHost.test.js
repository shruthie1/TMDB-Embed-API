'use strict';
// Review 2026-12-19 finding 9: a GD-mirror directory page (FinalID=) on a host
// the gdmirror config does not list was skipped without a word. It is logged
// once per host so the missing config entry shows up.
const { test } = require('node:test');
const assert = require('node:assert');

test('finding 9: a directory page on an unlisted host is logged once', async () => {
    const { resolveLinked } = require('../lib/mmhub/linkedResolver');
    const page = 'let FinalID="579974";let idType="tmdbid";';
    const lines = [];
    const orig = { warn: console.warn, log: console.log };
    console.warn = (...a) => lines.push(a.join(' '));
    console.log = (...a) => lines.push(a.join(' '));
    try {
        for (let i = 0; i < 2; i++) {
            await resolveLinked('https://dir.unlisted.example/embed/579974', { tmdbId: '579974', type: 'movie' },
                { provider: 'gdmirror', display: 'GD mirror', seedText: page, read: async () => ({ status: 404, text: '' }),
                    runtimeMinutes: async () => 0, resolveService: async () => [] }).catch(() => {});
        }
    } finally { Object.assign(console, orig); }
    const hits = lines.filter((l) => /directory/i.test(l) && l.includes('dir.unlisted.example'));
    assert.strictEqual(hits.length, 1, lines.join('\n'));
});
