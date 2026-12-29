'use strict';
// Vidrift parts that outlive its old finder (deleted 2026-12-30; rows come from the engine): the heal's
// page check, the shared language table and the route table. Recorded pages: test/fixtures/vidrift.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vrHeal = require('../lib/selfheal/vidrift');
const { routeFor } = require('../lib/routing/providerRoutes');

const FX = path.join(__dirname, 'fixtures', 'vidrift');
const read = (f) => fs.readFileSync(path.join(FX, f), 'utf8');
const BASE = 'https://embed.vidrift.net';

test('heal validate: a RRR page with only a BigBang master passes', async () => {
    const H = 'https://embed.vidrift.in';
    const BB_URL = 'https://hazel9.grey58.top/p/00d01bb3c0001176/index.m3u8?cdn=e1';
    const routes = { [`${H}/embed/movie/579974`]: read('rrr-bigbang-page.html'), [BB_URL]: read('master-bigbang-rrr.m3u8') };
    const f = async (url) => {
        const u = String(url);
        if (routes[u] === undefined) throw new Error(`unexpected ${u}`);
        return { status: 200, ok: true, headers: { get: () => null }, text: async () => routes[u], body: { resume() {} } };
    };
    const run = vrHeal.createRun();
    const lines = [];
    const orig = console.warn; console.warn = (...a) => lines.push(a.join(' '));
    let ok;
    try { ok = await run.validate(H, { fetch: f }); } finally { console.warn = orig; }
    assert.equal(ok, true, lines.join('\n'));
});

test('R1: knownLanguage covers 2- and 3-letter Indian codes', () => {
    const { knownLanguage } = require('../utils/streamSchema');
    const want = { bn: 'Bengali', ben: 'Bengali', mr: 'Marathi', mar: 'Marathi', pa: 'Punjabi', pan: 'Punjabi',
        gu: 'Gujarati', guj: 'Gujarati', or: 'Odia', ori: 'Odia', oriya: 'Odia', as: 'Assamese', asm: 'Assamese',
        ur: 'Urdu', urd: 'Urdu' };
    for (const [k, v] of Object.entries(want)) assert.equal(knownLanguage(k), v, k);
});

test('route: web proxy, apk direct, on both hosts', () => {
    assert.deepEqual(routeFor('vidrift', `${BASE}/api/orion/a/master.m3u8`), { web: 'proxy', apk: 'direct' });
    assert.deepEqual(routeFor('vidrift', 'https://embed.vidrift.in/api/orion/a/master.m3u8'), { web: 'proxy', apk: 'direct' });
});
