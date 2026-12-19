'use strict';
const assert = require('node:assert');
const { test, beforeEach } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Review 2026-12-19 finding 2: device heal offers are bounded, public-only,
// tried after the provider's own candidates, and never crowd them out.
// Stubbed fetch keyed by URL; no network.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offr-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'remote.json');
delete process.env.RESOLVE_CONFIG_URL;
delete process.env.VIDRIFT_BASE;

const config = require('../lib/selfheal/config');
const up = require('../utils/upstreamBase');
const titlePage = require('../lib/selfheal/titlePage');
const vrHeal = require('../lib/selfheal/vidrift');
const vbHeal = require('../lib/selfheal/vidbolt');
const vidrift = require('../providers/vidrift');
const mm = require('../providers/multimovies');

const FX = path.join(__dirname, 'fixtures', 'selfheal');
const TITLE = fs.readFileSync(path.join(FX, 'mm-title.html'), 'utf8');
const RRR = fs.readFileSync(path.join(FX, 'vidrift-rrr.html'), 'utf8');
const SITE = 'https://multimovies.test';
const SCRAPER_URL = 'https://raw.test/nama/multimovies.js';
const MMCFG = { sites: [SITE], scrapers: [SCRAPER_URL], bases: ['https://vidbolt.xyz', 'https://vidbolt.pro'] };
const cfg = (p, f, d) => {
    if (p === 'multimovies' && MMCFG[f] !== undefined) return MMCFG[f];
    return config.cfg(p, f, d);
};
const AUDIO_MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",URI="a.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8\n';
const M3U8 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n';

function res(status, body = '', headers = {}) {
    return { status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] || null }, text: async () => body, body: { resume() {} } };
}
function fakeFetch(routes) {
    const calls = [];
    const f = async (url, opts = {}) => {
        const u = String(url);
        calls.push({ url: u, method: opts.method || 'GET' });
        const k = Object.keys(routes).find((key) => u === key || u.startsWith(`${key}?`));
        if (k === undefined) throw new Error(`getaddrinfo ENOTFOUND ${new URL(u).host}`);
        const r = routes[k];
        if (typeof r === 'function') return r();
        if (typeof r === 'number') return res(r);
        return res(200, r);
    };
    f.calls = calls;
    return f;
}
const LANDING = '<a href="https://m9.multimovies.test/">home</a><a href="https://m9.multimovies.test/x">x</a>';
const SEARCH = '<a href="/movie/inception-8559">Inception</a>';
const titleRoutes = (title = TITLE) => ({
    [`${SITE}/`]: LANDING,
    'https://m9.multimovies.test/search': SEARCH,
    'https://m9.multimovies.test/movie/inception-8559': title,
});
const NEW = 'https://embed.vidrift.new';
const goodHost = (h) => ({ [`${h}/embed/movie/579974`]: RRR, [`${h}/orion/36c0c007/master.m3u8`]: M3U8 });
const titleCalls = (f) => f.calls.filter((c) => c.url.includes('multimovies.test')).length;

function captureLogs() {
    const lines = [];
    const orig = { warn: console.warn, log: console.log };
    console.warn = (...a) => lines.push(a.join(' '));
    console.log = (...a) => lines.push(a.join(' '));
    return { lines, restore: () => Object.assign(console, orig) };
}
const has = (logs, p) => assert.ok(logs.lines.some((l) => l.startsWith(p)), `missing ${p}\n${logs.lines.join('\n')}`);

async function healVidrift(f, { ownResolve = async () => true, ownResolvePath = async () => true } = {}) {
    const run = vrHeal.createRun({ cfg, ownResolvePath });
    const out = await up.rediscover('vidrift', {
        seed: 'https://embed.vidrift.net', extra: run.extra, trails: run.trails, onApplied: run.onApplied,
        verify: async (cand, ctx) => (await run.validate(cand, ctx)) && ownResolve(cand),
    }, { fetch: f, budgetMs: 2000 });
    return { out, run };
}
async function healMm(f) {
    const run = vbHeal.createRun({ cfg });
    const out = await up.rediscover('multimovies', {
        seed: 'https://vidbolt.xyz', extra: run.extra, trails: run.trails, onApplied: run.onApplied,
        verify: async (cand, ctx) => run.validate(cand, ctx),
    }, { fetch: f, budgetMs: 2000 });
    return { out, run };
}

beforeEach(() => {
    const stores = require('../utils/store');
    stores._setStore(stores.openStore(':memory:'));
    up._reset(); titlePage._reset(); config.shared._setRemote(null); config.setHeals({});
    delete process.env.VIDRIFT_BASE;
    for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n), { force: true });
});


const PUBLIC = async () => [{ address: '93.184.216.34', family: 4 }];

test('finding 2: three junk device offers do not use up the cap; the title-page host is adopted', async () => {
    titlePage._setLookup(PUBLIC);
    for (const n of [1, 2, 3, 4]) titlePage.offer('vidrift', `https://junk${n}.example`, { from: 'device' });
    const f = fakeFetch({ ...titleRoutes(), ...goodHost(NEW) });
    const logs = captureLogs();
    let r;
    try { r = await healVidrift(f); } finally { logs.restore(); }
    assert.strictEqual(r.out.applied, NEW, logs.lines.join('\n'));
    const order = r.out.candidates.map((c) => c.url);
    assert.ok(!order.some((u) => /junk/.test(u)) || order.indexOf(NEW) < order.findIndex((u) => /junk/.test(u)), order.join(','));
});

// Review 2 N4: a device offer is handed out only after two distinct reporters.
const offer2 = (provider, host, opts = {}) => {
    titlePage.offer(provider, host, { ...opts, reporter: '198.51.100.1' });
    titlePage.offer(provider, host, { ...opts, reporter: '203.0.113.1' });
};

test('finding 2: offers are capped per provider, newest wins, and expire', () => {
    const t0 = 1766131200000;
    for (let i = 1; i <= 9; i++) offer2('vidrift', `https://h${i}.example`, { from: 'device', now: t0 + i });
    const kept = titlePage.takeOffers('vidrift', { now: t0 + 100 });
    assert.strictEqual(kept.length, titlePage.MAX_OFFERS);
    assert.ok(titlePage.MAX_OFFERS <= 5);
    assert.ok(kept.includes('https://h9.example') && !kept.includes('https://h1.example'), kept.join(','));
    offer2('vidrift', 'https://old.example', { from: 'device', now: t0 });
    assert.deepStrictEqual(titlePage.takeOffers('vidrift', { now: t0 + titlePage.OFFER_TTL_MS + 1 }), []);
});

test('finding 2: only public https hosts on 443 are accepted', async () => {
    for (const bad of ['https://10.0.0.1', 'https://[::1]', 'http://plain.example', 'https://a.example:8443',
        'https://localhost', 'https://x.internal']) {
        offer2('vidrift', bad, { from: 'device' });
    }
    assert.deepStrictEqual(titlePage.takeOffers('vidrift'), []);
    // A name that resolves to a private address is dropped after DNS.
    titlePage._setLookup(async (h) => (h === 'evil.example' ? [{ address: '192.168.1.5', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]));
    offer2('vidrift', 'https://evil.example', { from: 'device' });
    offer2('vidrift', 'https://fine.example', { from: 'device' });
    assert.deepStrictEqual(await titlePage.takePublicOffers('vidrift'), ['https://fine.example']);
    // A non-443 port is accepted only when the provider already knows that origin.
    offer2('vidrift', 'https://known.example:8443', { from: 'device', known: ['https://known.example:8443'] });
    assert.deepStrictEqual(titlePage.takeOffers('vidrift'), ['https://known.example:8443']);
});

test('finding 2: a run whose only failures are device offers does not count toward quarantine', async () => {
    titlePage._setLookup(PUBLIC);
    const ledger = require('../lib/selfheal/ledger');
    ledger._reset();
    titlePage.offer('vidrift', 'https://junk1.example', { from: 'device' });
    // The page names no vidrift host and the config hosts are dead: the run fails.
    const f = fakeFetch({ ...titleRoutes(TITLE.replace(/embed\.vidrift\.[a-z]+/g, 'nothing.invalid')) });
    const run = vrHeal.createRun({ cfg });
    await up.triggerRediscover('vidrift', {
        seed: 'https://embed.vidrift.net', extra: run.extra, trails: run.trails,
        verify: async (cand, ctx) => run.validate(cand, ctx),
    }, { fetch: f, budgetMs: 2000 });
    const row = ledger.ledger().get('vidrift');
    // One failed host heal counts once, the offer adds nothing.
    assert.ok(row.failed <= 1, `failed=${row.failed}`);
    assert.ok(!/offer/.test(String(row.last_result)), String(row.last_result));
});
