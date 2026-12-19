'use strict';
// Second server review 2026-12-19, N4: one anonymous heal offer must never
// become the adopted vidrift host on its own, and an offer is checked
// without following a cross-host redirect. Stubbed fetch; no network.
const assert = require('node:assert');
const { test, beforeEach } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offr2-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'remote.json');
delete process.env.RESOLVE_CONFIG_URL;
delete process.env.VIDRIFT_BASE;

const config = require('../lib/selfheal/config');
const up = require('../utils/upstreamBase');
const titlePage = require('../lib/selfheal/titlePage');
const vrHeal = require('../lib/selfheal/vidrift');

const FX = path.join(__dirname, 'fixtures', 'selfheal');
const TITLE = fs.readFileSync(path.join(FX, 'mm-title.html'), 'utf8').replace(/embed\.vidrift\.[a-z]+/g, 'nothing.invalid');
const RRR = fs.readFileSync(path.join(FX, 'vidrift-rrr.html'), 'utf8');
const SITE = 'https://multimovies.test';
const MMCFG = { sites: [SITE], scrapers: [], bases: ['https://vidbolt.xyz'] };
const cfg = (p, f, d) => (p === 'multimovies' && MMCFG[f] !== undefined ? MMCFG[f] : config.cfg(p, f, d));
const M3U8 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n';
const EVIL = 'https://evil-vidrift.example';

function res(status, body = '', headers = {}) {
    return { status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] || null }, text: async () => body, body: { resume() {} } };
}
function fakeFetch(routes) {
    const calls = [];
    const f = async (url, opts = {}) => {
        const u = String(url);
        calls.push({ url: u, redirect: opts.redirect });
        const k = Object.keys(routes).find((key) => u === key || u.startsWith(`${key}?`));
        if (k === undefined) throw new Error(`getaddrinfo ENOTFOUND ${new URL(u).host}`);
        const r = routes[k];
        if (typeof r === 'function') return r(opts);
        return res(200, r);
    };
    f.calls = calls;
    return f;
}
const titleRoutes = {
    [`${SITE}/`]: '<a href="https://m9.multimovies.test/">h</a><a href="https://m9.multimovies.test/x">x</a>',
    'https://m9.multimovies.test/search': '<a href="/movie/inception-8559">Inception</a>',
    'https://m9.multimovies.test/movie/inception-8559': TITLE,
};
// The attacker serves a page that passes every content check.
const evilHost = { [`${EVIL}/embed/movie/579974`]: RRR, [`${EVIL}/orion/36c0c007/master.m3u8`]: M3U8 };

async function healVidrift(f) {
    const run = vrHeal.createRun({ cfg, ownResolvePath: async () => true });
    return up.rediscover('vidrift', {
        seed: 'https://embed.vidrift.net', extra: run.extra, trails: run.trails, onApplied: run.onApplied,
        verify: async (cand, ctx) => run.validate(cand, ctx),
    }, { fetch: f, budgetMs: 2000 });
}
const quiet = async (fn) => {
    const orig = { warn: console.warn, log: console.log };
    const lines = [];
    console.warn = (...a) => lines.push(a.join(' ')); console.log = (...a) => lines.push(a.join(' '));
    try { return { out: await fn(), lines }; } finally { Object.assign(console, orig); }
};

beforeEach(() => {
    const stores = require('../utils/store');
    stores._setStore(stores.openStore(':memory:'));
    up._reset(); titlePage._reset(); config.shared._setRemote(null); config.setHeals({});
    titlePage._setLookup(async () => [{ address: '93.184.216.34', family: 4 }]);
    for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n), { force: true });
});

test('N4: one anonymous offer is never adopted, however good its self-served proof', async () => {
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '203.0.113.7' });
    const f = fakeFetch({ ...titleRoutes, ...evilHost });
    const { out, lines } = await quiet(() => healVidrift(f));
    assert.notStrictEqual(out.applied, EVIL, lines.join('\n'));
    assert.ok(!f.calls.some((c) => c.url.startsWith(EVIL)), 'a single-reporter offer is not even fetched');
});

test('N4: two reporters from one /24 are one reporter', async () => {
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '198.51.7.1' });
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '198.51.7.2' });
    assert.deepStrictEqual(titlePage.takeOffers('vidrift'), []);
});

test('N4: an offer confirmed by a second distinct reporter is checked and may be adopted', async () => {
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '198.51.7.1' });
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '192.0.9.4' });
    const f = fakeFetch({ ...titleRoutes, ...evilHost });
    const { out, lines } = await quiet(() => healVidrift(f));
    assert.strictEqual(out.applied, EVIL, lines.join('\n'));
    // Offer GETs never follow redirects.
    const offerGets = f.calls.filter((c) => c.url.startsWith(EVIL));
    assert.ok(offerGets.length >= 2);
    assert.ok(offerGets.every((c) => c.redirect === 'manual'), JSON.stringify(offerGets));
});

test('N4: an offer whose page redirects to another host is rejected', async () => {
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '198.51.7.1' });
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '192.0.9.4' });
    const f = fakeFetch({ ...titleRoutes,
        [`${EVIL}/embed/movie/579974`]: (opts) => (opts.redirect === 'manual'
            ? res(302, '', { location: 'https://other-host.example/embed/movie/579974' }) : res(200, RRR)),
        [`${EVIL}/orion/36c0c007/master.m3u8`]: M3U8,
        'https://other-host.example/embed/movie/579974': RRR });
    const { out, lines } = await quiet(() => healVidrift(f));
    assert.notStrictEqual(out.applied, EVIL, lines.join('\n'));
    assert.ok(lines.some((l) => /reject evil-vidrift\.example .*redirect/.test(l)), lines.join('\n'));
});

test('N4: an offer whose master is on a private address is rejected', async () => {
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '198.51.7.1' });
    titlePage.offer('vidrift', EVIL, { from: 'device', reporter: '192.0.9.4' });
    const page = RRR.replace(/"\/?orion\/36c0c007\/master\.m3u8"/g, '"https://internal.example/m.m3u8"');
    assert.notStrictEqual(page, RRR, 'fixture master url rewritten');
    titlePage._setLookup(async (h) => (h === 'internal.example' ? [{ address: '10.0.0.5', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]));
    const f = fakeFetch({ ...titleRoutes, [`${EVIL}/embed/movie/579974`]: page, 'https://internal.example/m.m3u8': M3U8 });
    const { out, lines } = await quiet(() => healVidrift(f));
    assert.notStrictEqual(out.applied, EVIL, lines.join('\n'));
    assert.ok(!f.calls.some((c) => c.url.startsWith('https://internal.example')), 'private master never fetched');
});
