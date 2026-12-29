'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Each run gets its own state file, inside a dir that does not exist yet:
// a missing data/ dir must be the same as "no heals".
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upstream-'));
const FILE = path.join(dir, 'missing', 'provider-bases.json');
process.env.UPSTREAM_BASES_FILE = FILE;
delete process.env.SHOWSST_API_BASE;
delete process.env.SHOWSST_ORIGIN;

const up = require('../utils/upstreamBase');

// node-fetch-shaped stub: res.status, res.headers.get, res.text().
function res(status, { location, body = '' } = {}) {
    return {
        status,
        headers: { get: (k) => (k.toLowerCase() === 'location' ? location || null : null) },
        text: async () => body,
        body: { resume() {} },
    };
}
function fakeFetch(routes) {
    const calls = [];
    const f = async (url, opts = {}) => {
        calls.push(`${opts.method || 'GET'} ${url}`);
        const r = routes[`${opts.method || 'GET'} ${url}`] || routes[url];
        if (!r) throw new Error(`getaddrinfo ENOTFOUND ${new URL(url).host}`);
        return typeof r === 'function' ? r() : r;
    };
    f.calls = calls;
    return f;
}

beforeEach(() => {
    const stores = require('../utils/store');
    stores._setStore(stores.openStore(':memory:')); up._reset(); fs.rmSync(path.dirname(FILE), { recursive: true, force: true }); });
afterEach(() => { up._reset(); });

test('getBase returns the seed when the state file and its dir are missing', () => {
    assert.equal(fs.existsSync(path.dirname(FILE)), false);
    assert.equal(up.getBase('mapple', 'https://mapple.fun/'), 'https://mapple.fun');
    assert.equal(up.isHealed('mapple', 'https://mapple.fun'), false);
});

test('a corrupt state file is ignored, not fatal', () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, '{not json');
    assert.equal(up.getBase('mapple', 'https://mapple.fun'), 'https://mapple.fun');
});

// 2026-12-23 (lib/selfheal/redirectMove.js): only a same-brand sibling on the
// same path is a candidate; a different brand or path is refused and named.
test('followRedirect only counts a 3xx to a same-brand sibling host', async () => {
    const f = fakeFetch({
        'HEAD https://brand.com': res(301, { location: 'https://brand.net/' }),
        'HEAD https://old.example': res(301, { location: 'https://new.example/watch' }),
        'HEAD https://same.example': res(302, { location: '/home' }),
        'HEAD https://ok.example': res(200),
    });
    assert.equal(await up.followRedirect('https://brand.com', { fetch: f }), 'https://brand.net');
    const refused = [];
    assert.equal(await up.followRedirect('https://old.example', { fetch: f, onRefused: (t) => refused.push(t) }), null);
    assert.deepEqual(refused, ['HTTP 301 moved to new.example, needs approval (different path)']);
    assert.equal(await up.followRedirect('https://same.example', { fetch: f }), null);
    assert.equal(await up.followRedirect('https://ok.example', { fetch: f }), null);
    assert.equal(await up.followRedirect('https://dead.example', { fetch: f }), null);
});

test('followRedirect retries with GET when HEAD is rejected', async () => {
    const f = fakeFetch({
        'HEAD https://nohead.com': res(405),
        'GET https://nohead.com': res(301, { location: 'https://nohead.org/' }),
    });
    assert.equal(await up.followRedirect('https://nohead.com', { fetch: f }), 'https://nohead.org');
});

test('apiHostsFromPlayer reads the api host out of a same-origin bundle', async () => {
    const f = fakeFetch({
        'https://player.new.example': res(200, { body: '<script src="/assets/app.123.js"></script><a href="https://cdn.other.example">' }),
        'https://player.new.example/assets/app.123.js': res(200, { body: 'const A="https://api.new.example/v1";const B="https://player.new.example"' }),
    });
    assert.deepEqual(await up.apiHostsFromPlayer('https://player.new.example', { fetch: f }), ['https://api.new.example']);
});

test('a verified candidate is persisted and getBase returns it', async () => {
    const f = fakeFetch({ 'HEAD https://mapple.fun': res(301, { location: 'https://mapple.rip/' }) });
    const tried = [];
    const out = await up.rediscover('mapple', {
        seed: 'https://mapple.fun',
        verify: async (url) => { tried.push(url); return url === 'https://mapple.rip'; },
    }, { fetch: f });
    assert.equal(out.applied, 'https://mapple.rip');
    assert.deepEqual(tried, ['https://mapple.rip']);
    assert.equal(up.getBase('mapple', 'https://mapple.fun'), 'https://mapple.rip');

    // Heal document shape (2026-11-21): { name: { base: {...}, fields? } }.
    // 2026-12-23: saved in SQLite; the JSON file is no longer written.
    const saved = require('../utils/store').getStore().healsGet(FILE).mapple.base;
    assert.equal(fs.existsSync(FILE), false);
    assert.equal(saved.base, 'https://mapple.rip');
    assert.equal(saved.previous, 'https://mapple.fun');
    assert.equal(saved.how, 'redirect');

    // A restart reads it back.
    up._reset();
    assert.equal(up.getBase('mapple', 'https://mapple.fun'), 'https://mapple.rip');
    // A person changing the seed (code or env) wins over the heal.
    assert.equal(up.getBase('mapple', 'https://mapple.example'), 'https://mapple.example');
});

test('nothing is applied when verify rejects, throws, or times out', async () => {
    const f = fakeFetch({ 'HEAD https://seed.com': res(301, { location: 'https://seed.net/' }) });
    for (const verify of [async () => false, async () => { throw new Error('boom'); }, () => new Promise(() => {})]) {
        up._reset();
        const out = await up.rediscover('castletv', { seed: 'https://seed.com', verify }, { fetch: f, budgetMs: 50 });
        assert.equal(out.applied, null);
        assert.equal(out.candidates[0].url, 'https://seed.net');
        assert.equal(up.getBase('castletv', 'https://seed.com'), 'https://seed.com');
    }
    assert.equal(fs.existsSync(FILE), false);
});

test('verifyCapped tells a timeout apart from a clean miss', async () => {
    assert.deepEqual(await up.verifyCapped(async () => null, 'x', 1000), { ok: false });
    assert.deepEqual(await up.verifyCapped(() => new Promise(() => {}), 'x', 20), { ok: false, timedOut: true });
    assert.deepEqual(await up.verifyCapped(async () => ({ masterUrl: 'm' }), 'x', 1000), { ok: true });
});

test('a stale heal falls back to the seed and is re-verified as a candidate', async () => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const old = Date.now() - up.TTL_MS - 1000;
    fs.writeFileSync(FILE, JSON.stringify({ vaplayer: { base: 'https://va.new', seed: 'https://vaplayer.ru', updatedAt: old, checkedAt: old } }));
    assert.equal(up.getBase('vaplayer', 'https://vaplayer.ru'), 'https://vaplayer.ru');
    const out = await up.rediscover('vaplayer', { verify: async (u) => u === 'https://va.new' }, { fetch: fakeFetch({}) });
    assert.equal(out.applied, 'https://va.new');
    assert.equal(up.getBase('vaplayer', 'https://vaplayer.ru'), 'https://va.new');
});

test('noteOk resets the streak; noteFail counts up', () => {
    for (let i = 1; i <= 3; i++) assert.equal(up.noteFail('x'), i);
    up.noteOk('x');
    assert.equal(up.failStreak('x'), 0);
});

test('triggerRediscover is single-flight and then cooled down', async () => {
    let runs = 0;
    up._setDeps({ fetch: fakeFetch({}) });
    const opts = { seed: 'https://s.example', verify: async () => { runs++; return false; } };
    const a = up.triggerRediscover('p', opts);
    const b = up.triggerRediscover('p', opts);
    assert.equal(a, b);
    await a;
    assert.equal(up.triggerRediscover('p', opts), null);
    assert.equal(runs, 0); // no candidates, so verify never ran
});

// showsst now runs on the shared engine (wave 4). These two tests pin the old
// provider file's heal path, so they run it through the switch back
// (PROVIDER_ENGINE_LEGACY). The engine's fetch does not go through global.fetch,
// so without the switch these stubs would not stop real requests. Every guarded
// connection (the engine's) gets ENOTFOUND here, so nothing leaves the machine.
async function onOldShowsst(fn) {
    const prev = process.env.PROVIDER_ENGINE_LEGACY;
    const guard = require('../lib/net/addressGuard');
    process.env.PROVIDER_ENGINE_LEGACY = 'showsst';
    guard._setLookupForTests((host, opts, cb) => process.nextTick(() => (typeof opts === 'function' ? opts : cb)(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }))));
    try { return await fn(); } finally {
        guard._setLookupForTests(null);
        if (prev === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = prev;
    }
}

// End to end through the real registry and the real showsst provider: the
// api host dies, five failures in a row trip the streak, discovery follows a
// 301 to a new host, verify carries a real title through showsst on it, and
// the next request is served from the new host. No real upstream is called.
test('registry: a failure streak heals showsst onto the host its old api redirects to', () => onOldShowsst(async () => {
    const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom')]);
    const BODY = { source: { label: 'MovieBox', url: 'https://frame.example/api?d=A', qualities: [{ quality: '1080p', codec: 'h264', url: 'https://frame.example/api?d=A' }] } };
    const realFetch = global.fetch;
    const hits = [];
    global.fetch = async (url) => {
        const host = new URL(url).hostname;
        hits.push(host);
        if (host === 'api.vidgold.site') return new Response(JSON.stringify(BODY), { status: 200 });
        if (host === 'frame.example') return new Response(MP4_HEAD, { status: 206, headers: { 'content-type': 'video/mp4' } });
        throw new Error(`getaddrinfo ENOTFOUND ${host}`);
    };
    // Review I3: the candidate must serve the validation title (Inception,
    // 148 min). The heal run reads the MP4 row's mvhd duration.
    const mvhd = Buffer.alloc(32);
    mvhd.write('mvhd', 0); mvhd.writeUInt32BE(1000, 16); mvhd.writeUInt32BE(148 * 60 * 1000, 20);
    const redirects = fakeFetch({ 'HEAD https://q.vidgold.vip': res(301, { location: 'https://api.vidgold.site/' }) });
    const proof = require('../lib/selfheal/proof');
    proof._setDeps({
        getDetails: async () => ({ runtime: 148 }),
        fetch: async () => new Response(Buffer.concat([MP4_HEAD, mvhd]), { status: 206 }),
    });
    up._setDeps({
        fetch: async (url, opts) => (new URL(url).hostname === 'frame.example'
            ? new Response(Buffer.concat([MP4_HEAD, mvhd]), { status: 206 })
            : redirects(url, opts)),
        budgetMs: 2000,
    });
    try {
        const { getProvider } = require('../providers/registry');
        const p = getProvider('showsst');
        const ctx = { type: 'movie', tmdbId: '550' };
        for (let i = 0; i < up.FAIL_STREAK; i++) {
            await assert.rejects(p.fetch(ctx), /all \d+ mirrors failed/);
        }
        const job = up.pending('showsst');
        assert.ok(job, 'streak started a background rediscover');
        const out = await job;
        assert.equal(out.applied, 'https://api.vidgold.site');
        assert.equal(up.getBase('showsst', 'https://q.vidgold.vip'), 'https://api.vidgold.site');

        hits.length = 0;
        const streams = await p.fetch(ctx);
        assert.ok(streams.length > 0);
        assert.equal(hits[0], 'api.vidgold.site', `healed host tried first: ${hits.join(',')}`);
        assert.equal(up.failStreak('showsst'), 0);
    } finally {
        global.fetch = realFetch;
        proof._setDeps({});
    }
}));

test('registry: an empty answer on a non-mainstream title does not count as a failure', () => onOldShowsst(async () => {
    const realFetch = global.fetch;
    global.fetch = async () => new Response(JSON.stringify({ source: null }), { status: 200 });
    try {
        const { getProvider } = require('../providers/registry');
        const p = getProvider('showsst');
        assert.deepEqual([...await p.fetch({ type: 'movie', tmdbId: '999999' })], []);
        assert.equal(up.failStreak('showsst'), 0);
        // On the validation title, HTTP 200 JSON source:null is upstream-empty
        // (2026-12-19), as in the canary: no drift, no host streak.
        assert.deepEqual([...await p.fetch({ type: 'movie', tmdbId: '27205' })], []);
        assert.equal(up.failStreak('showsst'), 0);
        assert.notEqual(require('../lib/selfheal/ledger').ledger().get('showsst').state, 'drift');
    } finally {
        global.fetch = realFetch;
    }
}));

test('registry: showsst source:null on the validation title writes no ledger drift', () => {
    const { _noteUpstream } = require('../providers/registry');
    const L = require('../lib/selfheal/ledger').ledger();
    _noteUpstream({ name: 'showsst' }, { UPSTREAM: { name: 'showsst' } }, 'empty', { tmdbId: '27205' }, null, { notListed: true });
    assert.equal(L.get('showsst').state, 'ok');
    assert.equal(up.failStreak('showsst'), 0);
});

test('registry: an empty that is not a source:null answer on the validation title is still drift', () => {
    const { _noteUpstream } = require('../providers/registry');
    const L = require('../lib/selfheal/ledger').ledger();
    // showsst with no notListed marker: the canary would call it drift too.
    _noteUpstream({ name: 'showsst' }, { UPSTREAM: { name: 'showsst' } }, 'empty', { tmdbId: '27205' });
    assert.equal(L.get('showsst').state, 'drift');
    // A provider the canary gives no second title keeps drift on notListed.
    _noteUpstream({ name: 'castletv' }, { UPSTREAM: { name: 'castletv' } }, 'empty', { tmdbId: '27205' }, null, { notListed: true });
    assert.equal(L.get('castletv').state, 'drift');
});

test('registry: showsst unexpected page shape on the validation title is still drift', () => {
    const { _noteUpstream } = require('../providers/registry');
    const L = require('../lib/selfheal/ledger').ledger();
    const err = Object.assign(new Error('no embedMeta on the page'), { status: 200 });
    _noteUpstream({ name: 'showsst' }, { UPSTREAM: { name: 'showsst' } }, 'fail', { tmdbId: '27205' }, err);
    assert.equal(L.get('showsst').state, 'drift');
});

test('mapple, castletv and vaplayer read their host per call', async () => {
    const mapple = require('../providers/mapple');
    assert.equal(mapple.streamHeaders().Origin, mapple.BASE);
    up.withBase('mapple', 'https://mapple.rip', () => {
        assert.equal(mapple.streamHeaders().Origin, 'https://mapple.rip');
    });
    for (const m of ['castletv', 'vaplayer', 'mapple', 'showsst']) {
        const u = require(`../providers/${m}`).UPSTREAM;
        assert.equal(u.name, m);
        assert.match(u.seed, /^https:\/\//);
    }
    // vaplayer: a heal moves both the wrapper and its streamdata api host.
    const realFetch = global.fetch;
    const urls = [];
    global.fetch = async (url) => { urls.push(String(url)); throw new Error('stop'); };
    const tmdb = require('../utils/tmdb');
    const realResolve = tmdb.resolveImdbId;
    tmdb.resolveImdbId = async () => 'tt1375666';
    delete require.cache[require.resolve('../providers/vaplayer')];
    const va = require('../providers/vaplayer');
    try {
        await up.withBase('vaplayer', 'https://vaplayer.new', () =>
            assert.rejects(va.getVaplayerStreams('27205', 'movie'), /stop/));
        assert.match(urls[0], /^https:\/\/vaplayer\.new\/embed\/va_src\.php/);
    } finally {
        global.fetch = realFetch;
        tmdb.resolveImdbId = realResolve;
    }
});
