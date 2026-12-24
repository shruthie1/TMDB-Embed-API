'use strict';
// getCastletvStreams end to end (Castle API faked, encrypted like
// castletvNotListed.test.js): with two same-year "Leo" rows the video is
// asked for Vijay's Leo (9688 s, India), not the first catalogue row (the
// animated Leo, 6407 s), which HEAD (7ad8cd3) served for 949229 on 2026-12-24.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { createCipheriv } = require('crypto');

function stub(rel, exports) {
    const id = require.resolve(path.join(__dirname, '..', rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, getDetails: async () => ({ title: 'Leo', original_title: 'லியோ', release_date: '2023-09-18',
    runtime: 163, original_language: 'ta', production_countries: [{ name: 'India' }] }) });
const castle = require('../providers/castletv');

const SEC = Buffer.from('0123456789abcdef').toString('base64');
function enc(obj) {
    const key = castle._deriveKey(SEC);
    const c = createCipheriv('aes-128-cbc', key, key);
    return Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]).toString('base64');
}
const ROWS = [
    { id: '7223864306456576', title: 'Leo', publishTime: 1700560800000, countries: ['Australia', 'United States'] },
    { id: '7119084510617600', title: 'Leo', publishTime: 1697644800000, countries: ['India'] },
];
const DETAILS = {
    '7223864306456576': { countries: ['Australia', 'United States'], episodes: [{ id: 21, number: 1, duration: 6407, tracks: [{ languageId: 1, languageName: 'Telugu', isDefault: true }] }] },
    '7119084510617600': { countries: ['India'], firstLanguage: 'Tamil', episodes: [{ id: 22, number: 1, duration: 9688, tracks: [{ languageId: 1, languageName: 'Telugu', isDefault: true }] }] },
};

test('two same-year rows: the video is asked for the row whose runtime, country and language fit', async (t) => {
    const real = global.fetch;
    t.after(() => { global.fetch = real; });
    const asked = [];
    global.fetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('getSecurityKey')) return new Response(JSON.stringify({ code: 200, data: SEC }), { status: 200 });
        if (u.includes('searchByKeyword')) return new Response(JSON.stringify({ data: enc({ data: { rows: ROWS } }) }), { status: 200 });
        const m = /movieId=(\d+)/.exec(u);
        if (/\/movie\?/.test(u) && m) return new Response(JSON.stringify({ data: enc({ data: DETAILS[m[1]] }) }), { status: 200 });
        if (u.includes('getVideo')) { try { asked.push(String(JSON.parse(opts.body).movieId)); } catch { asked.push('?'); } return new Response('bad', { status: 502 }); }
        return new Response('', { status: 404 });
    };
    await castle.getCastletvStreams('949229', 'movie').catch(() => null);
    assert.ok(asked.length > 0, 'a video call was made');
    assert.deepStrictEqual([...new Set(asked)], ['7119084510617600']);
});
