'use strict';
// Redirect-as-fallback, table-driven over every covered path
// (lib/selfheal/redirectMove.js COVERAGE): mmhub, hubcloud, rediscover.
// For each: moved and proven = healed; moved and proof fails = refused;
// different brand = refused (and named); second hop = refused; no redirect =
// no extra request. Live shape measured from the VM 2026-12-23 19:09 UTC.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redirect-move-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'heals.json');

const page = require('../lib/mmhub/page');
const discovery = require('../lib/mmhub/siteDiscovery');
const hub = require('../providers/hubcloud');
const up = require('../utils/upstreamBase');
const { explain } = require('../lib/selfheal/classify');
const { humanAction } = require('../lib/selfheal/needs');

const CASES = ['proven', 'proof-fails', 'other-brand', 'second-hop', 'no-redirect'];

// ---- mmhub ----
const SEED = 'https://m1.multimovies.bar';
const LIVING = 'https://m1.multimovies.living';
const RRR = { tmdbId: '579974', type: 'movie' };
const watch = (id) => `const watchConfig = {"initialServers":[{"name":"HubCloud","url":"https:\\/\\/hdplay4u.tv\\/watch\\/tt8178634?embed=1"},{"name":"Vidrift","url":"https:\\/\\/embed.vidrift.net\\/embed\\/movie\\/${id}"}]};`;

function mmFixture(kind) {
    const calls = []; const logs = []; const persisted = [];
    const target = kind === 'other-brand' ? 'https://multimovies-mirror.example' : LIVING;
    const deps = {
        site: SEED, details: async () => ({ title: 'RRR' }), log: (l) => logs.push(l), sampleDir: dir,
        persistMove: (site, evidence, how) => persisted.push({ site, evidence, how }),
        fetch: async (url) => {
            calls.push(url);
            if (url === discovery.PUBLISHER) throw Object.assign(new Error('getaddrinfo ENOTFOUND multimovies.wtf'), { code: 'ENOTFOUND' });
            const u = new URL(url);
            if (u.origin === SEED) {
                if (kind === 'no-redirect') return u.pathname === '/api/search' ? Response.json({ results: [{ url: '/movie/rrr-10105' }] }) : new Response(watch('579974'));
                return new Response('', { status: 301, headers: { Location: target + u.pathname + u.search } });
            }
            if (u.origin === LIVING) {
                if (kind === 'second-hop') return new Response('', { status: 301, headers: { Location: 'https://m1.multimovies.xyz' + u.pathname + u.search } });
                if (u.pathname === '/api/search') return Response.json({ results: [{ url: '/movie/rrr-10105' }] });
                return new Response(watch(kind === 'proof-fails' ? '999' : '579974'));
            }
            throw new Error(`unexpected request ${url}`);
        },
    };
    return { calls, logs, persisted, deps };
}

for (const kind of CASES) {
    test(`mmhub: ${kind}`, async () => {
        page._reset();
        const f = mmFixture(kind);
        const result = await page.read(RRR, f.deps);
        const hosts = f.calls.map((u) => new URL(u).host);
        if (kind === 'proven') {
            assert.equal(result.site, LIVING);
            assert.equal(discovery.active(SEED), LIVING);
            assert.equal(f.persisted.length, 1);
            assert.equal(f.persisted[0].site, LIVING);
            assert.equal(f.persisted[0].how, 'redirect');
            assert.deepEqual(f.persisted[0].evidence, { redirect: 'HTTP 301 moved to m1.multimovies.living', tmdbId: '579974', previous: SEED });
            assert.ok(!hosts.includes('multimovies.wtf'), 'a proven redirect needs no publisher');
            // The next read goes straight to the new host.
            const before = f.calls.length;
            assert.equal((await page.read({ ...RRR, imdbId: 'tt8178634' }, f.deps)).site, LIVING);
            assert.ok(f.calls.slice(before).every((u) => u.startsWith(LIVING)));
        } else if (kind === 'no-redirect') {
            assert.equal(result.site, SEED);
            assert.deepEqual(hosts, ['m1.multimovies.bar', 'm1.multimovies.bar']);
            assert.equal(f.persisted.length, 0);
        } else {
            assert.equal(discovery.active(SEED), SEED);
            assert.equal(f.persisted.length, 0);
            assert.ok(!(result && result.servers && result.servers.length), 'nothing accepted');
            if (kind === 'other-brand') {
                assert.ok(!hosts.includes('multimovies-mirror.example'), 'a different brand is never requested');
                assert.ok(f.logs.some((l) => /moved to multimovies-mirror\.example, needs approval/.test(l)), f.logs.join('\n'));
            }
            if (kind === 'second-hop') assert.ok(!hosts.includes('m1.multimovies.xyz'), 'one hop only');
            // The publisher fallback ran and its failure is logged, not silent.
            assert.ok(f.logs.some((l) => /publisher unavailable .*ENOTFOUND/.test(l)), f.logs.join('\n'));
        }
    });
}

// ---- hubcloud ----
const KEY = 'public-page-key';
const MASTER_URL = 'https://cdn.example/master.m3u8?token=fixture';
const seal = (v) => 'pa!~' + Buffer.from(v).map((b, i) => b ^ KEY.charCodeAt(i % KEY.length)).toString('base64url');
const player = (id = 579974) => `<script>window.__PA_SEAL_KEY__=${JSON.stringify(KEY)};window.__PA_PLAY__=${JSON.stringify({ ok: true,
    item: { tmdb_id: id, imdb_id: 'tt8178634', runtime_minutes: 150 }, streams: [{ m3u8_url: seal(MASTER_URL) }] })};</script>`;
const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",URI="a-te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x536,AUDIO="a"\n720.m3u8\n';
const original = { ...hub._deps };
afterEach(() => { Object.assign(hub._deps, original); hub._reset(); });

function hubFixture(kind) {
    const calls = []; const persisted = [];
    const OLD = 'https://hdplay4u.tv'; const NEW = 'https://hdplay4u.net';
    const target = kind === 'other-brand' ? 'https://hdplay-mirror.example' : NEW;
    hub._reset();
    hub._deps.config = () => ({ ...hub.CONFIG_DEFAULTS, base: OLD });
    hub._deps.imdbId = async () => 'tt8178634';
    hub._deps.runtimeMinutes = async () => 150;
    hub._deps.persistBase = (base, evidence) => persisted.push({ base, evidence });
    hub._deps.read = async (url, options) => {
        calls.push({ url, headers: options.headers });
        const u = new URL(url);
        if (u.origin === OLD) {
            if (kind === 'no-redirect') return { status: 200, text: player() };
            return { status: 301, text: '', location: target + u.pathname + u.search };
        }
        if (u.origin === NEW) {
            if (kind === 'second-hop') return { status: 301, text: '', location: 'https://hdplay4u.org' + u.pathname + u.search };
            return { status: 200, text: player(kind === 'proof-fails' ? 1 : 579974) };
        }
        return { status: 200, text: url.includes('master') ? master : '#EXTM3U\n#EXTINF:9000,\ns.ts\n#EXT-X-ENDLIST\n' };
    };
    return { calls, persisted };
}

for (const kind of CASES) {
    test(`hubcloud: ${kind}`, async () => {
        const f = hubFixture(kind);
        const run = hub.getHubcloudStreams('579974');
        const hosts = () => f.calls.map((c) => new URL(c.url).host);
        if (kind === 'proven') {
            const rows = await run;
            assert.equal(rows.length, 1);
            assert.equal(rows[0].headers.Referer, 'https://hdplay4u.net/');
            assert.equal(rows[0].headers.Origin, 'https://hdplay4u.net');
            assert.equal(f.persisted.length, 1);
            assert.equal(f.persisted[0].base, 'https://hdplay4u.net');
            assert.deepEqual(f.persisted[0].evidence, { redirect: 'HTTP 301 moved to hdplay4u.net', tmdbId: '579974', previous: 'https://hdplay4u.tv' });
            // The candidate got the candidate's own Referer, never the old host's cookies or keys.
            const net = f.calls.find((c) => c.url.startsWith('https://hdplay4u.net/'));
            assert.equal(net.headers.Referer, 'https://hdplay4u.net/');
        } else if (kind === 'no-redirect') {
            assert.equal((await run).length, 1);
            assert.deepEqual(hosts().filter((h) => h.startsWith('hdplay4u')), ['hdplay4u.tv']);
            assert.equal(f.persisted.length, 0);
        } else {
            await assert.rejects(run, kind === 'other-brand' ? /moved to hdplay-mirror\.example, needs approval/
                : kind === 'second-hop' ? /moved to hdplay4u\.org, needs approval/ : /identity/);
            assert.equal(f.persisted.length, 0);
            assert.ok(!hosts().includes('hdplay-mirror.example'));
            assert.ok(!hosts().includes('hdplay4u.org'));
        }
    });
}

test('hubcloud: only the configured host is asked', async () => {
    const f = hubFixture('no-redirect');
    hub._deps.config = () => ({ ...hub.CONFIG_DEFAULTS, base: 'https://hdplay4u.net' });
    assert.equal((await hub.getHubcloudStreams('579974')).length, 1);
    assert.deepEqual(f.calls.map((c) => new URL(c.url).host).filter((h) => h.startsWith('hdplay4u')), ['hdplay4u.net']);
});

test('hubcloud: a 404 or another episode on a redirect candidate is not taken as "not listed"', async () => {
    hubFixture('proven');
    const read = hub._deps.read;
    hub._deps.read = async (url, options) => (url.startsWith('https://hdplay4u.net/') ? { status: 404, text: '' } : read(url, options));
    await assert.rejects(hub.getHubcloudStreams('579974'), (e) => e.status === 404 && e.titleEmpty === true);
});

// Review 2026-12-24 finding 2: the move is stored only once a source played.
test('hubcloud: a proven move with no playable source is not stored', async () => {
    const f = hubFixture('proven');
    const read = hub._deps.read;
    hub._deps.read = async (url, options) => (url.includes('master') ? { status: 404, text: '' } : read(url, options));
    await assert.rejects(hub.getHubcloudStreams('579974'), /no verified playable source/);
    assert.equal(f.persisted.length, 0);
});

// Review 2026-12-24 finding 3: a 429 from the moved host is the provider's.
test('hubcloud: a 429 from the moved host starts the provider cooldown', async () => {
    const f = hubFixture('proven');
    const read = hub._deps.read;
    hub._deps.read = async (url, options) => (url.startsWith('https://hdplay4u.net/')
        ? (f.calls.push({ url, headers: options.headers }), { status: 429, text: '', headers: { 'retry-after': '120' } }) : read(url, options));
    await assert.rejects(hub.getHubcloudStreams('579974'), (e) => e.status === 429);
    const before = f.calls.length;
    await assert.rejects(hub.getHubcloudStreams('579974'), /upstream cooldown/);
    assert.equal(f.calls.length, before, 'no request during the cooldown');
});

// ---- rediscover (every provider on providers/registry.js) ----
function res(status, location) {
    return { status, headers: { get: (k) => (k.toLowerCase() === 'location' ? location || null : null) }, text: async () => '', body: { resume() {} } };
}
for (const kind of CASES) {
    test(`rediscover: ${kind}`, async () => {
        up._reset();
        const calls = [];
        const target = { 'other-brand': 'https://mapple-mirror.example/', 'second-hop': 'https://mapple.rip/' }[kind] || 'https://mapple.rip/';
        const fetch = async (url, opts = {}) => {
            calls.push(`${opts.method || 'GET'} ${url}`);
            if (url === 'https://mapple.fun') return kind === 'no-redirect' ? res(200) : res(301, target);
            if (url === 'https://mapple.rip') return res(301, 'https://mapple.xyz/');
            return res(200);
        };
        // One provider name per case: an applied heal is stored (SQLite) and outlives _reset.
        const name = `mapple-${kind}`;
        const out = await up.rediscover(name, { seed: 'https://mapple.fun',
            verify: async (url) => kind !== 'proof-fails' && url === 'https://mapple.rip' }, { fetch });
        if (kind === 'proven' || kind === 'second-hop') {
            // second-hop: the candidate's own redirect is never followed; the candidate itself is proven or not.
            assert.equal(out.applied, 'https://mapple.rip');
            assert.ok(!calls.some((c) => c.includes('mapple.xyz')));
        } else {
            assert.equal(out.applied, null);
            assert.equal(up.getBase(name, 'https://mapple.fun'), 'https://mapple.fun');
        }
        if (kind === 'other-brand') {
            assert.ok(!out.candidates.some((c) => c.url.includes('mapple-mirror')));
            assert.equal(out.moved, 'HTTP 301 moved to mapple-mirror.example, needs approval (different brand)');
        }
        if (kind === 'no-redirect') assert.deepEqual(out.candidates, []);
    });
}

// ---- admin wording ----
test('a redirected host reads as moved, naming the new host', () => {
    for (const [message, want] of [
        ['[mm] site down m1.multimovies.bar HTTP 301 moved to m1.multimovies.living', /^moved to m1\.multimovies\.living/],
        ['HubCloud catalog lookup unavailable: HTTP 301 moved to m1.multimovies.living', /^moved to m1\.multimovies\.living/],
        ['HTTP 301 moved to other.example, needs approval (different brand)', /^moved to other\.example, needs approval/],
        ['HubCloud upstream HTTP 302', /^moved: the host redirects/],
    ]) {
        assert.equal(explain({ message }).rule, 'moved', message);
        assert.match(humanAction({ name: 'hubcloud', ledger: { state: 'drift', last_error: message } }).action, want, message);
    }
    assert.match(humanAction({ name: 'x', ledger: { state: 'drift', last_error: 'unexpected shape' } }).action, /^parser drift/);
});
