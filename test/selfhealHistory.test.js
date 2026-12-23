'use strict';
// Repair history (lib/selfheal/history.js) and admin undo (utils/upstreamBase.js undo).
const { test } = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-history-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
const { openStore, _setStore } = require('../utils/store');
const { createHistory, redact, valueHash } = require('../lib/selfheal/history');

function fresh() {
    const store = openStore(':memory:');
    _setStore(store);
    require('../lib/selfheal/history')._reset();
    const up = require('../utils/upstreamBase');
    up._reset();
    const cloud = require('../lib/selfheal/cloudConfig');
    const enqueue = cloud.enqueue;
    cloud.enqueue = () => {};
    return { store, up, restore: () => { cloud.enqueue = enqueue; } };
}

test('secret values are stored only as a short hash; hosts and paths are kept', () => {
    a.match(redact('key', 'abcdef0123456789abcdef0123456789'), /^sha256:[0-9a-f]{12}$/);
    a.match(redact('iv', 'x'), /^sha256:/);
    a.match(redact('sealSecrets', ['a'.repeat(64)]), /^sha256:/);
    a.match(redact('nextAction', '6083fa9bf317439b0ab1f882f7ba7ccd49d1369361'), /^sha256:/);
    a.equal(redact('base', 'https://embed.vidrift.in'), 'https://embed.vidrift.in');
    a.equal(redact('moviePath', '/movie/{id}'), '/movie/{id}');
    a.equal(redact('site', null), null);
    a.ok(redact('list', 'x'.repeat(2000)).length <= 400);
});

test('a replayed event is one row; record never throws on a broken store', () => {
    const store = openStore(':memory:');
    const h = createHistory({ store, now: () => 1000, log: () => {}, revision: () => 170 });
    const e = { provider: 'vidrift', field: 'base', status: 'applied', oldValue: 'https://a.example', newValue: 'https://b.example', how: 'redirect', proof: 'own resolve + title proof', key: 5 };
    a.ok(h.record(e));
    a.equal(h.record(e), null);
    a.equal(h.record({ ...e }), null);
    const rows = h.list({ provider: 'vidrift' });
    a.equal(rows.length, 1);
    a.equal(rows[0].revision, 170);
    a.equal(rows[0].old_value, 'https://a.example');
    a.equal(rows[0].new_hash, valueHash('https://b.example'));
    const broken = createHistory({ store: { selfhealHistoryAdd: () => { throw new Error('disk'); } }, log: () => {} });
    a.equal(broken.record(e), null);
    a.equal(h.record({ provider: 'x', field: 'y', status: 'bogus' }), null);
    store.close();
});

test('setField records applied and replaced; the key value never reaches history', () => {
    const { store, up, restore } = fresh();
    try {
        up.setField('vidrock', 'key', 'SECRETKEYVALUE0123456789abcdefABCDEF', 'bundle');
        up.setField('vidrock', 'key', 'SECRETKEYVALUE0123456789abcdefNEWNEW', 'bundle');
        const rows = store.selfhealHistoryList({ provider: 'vidrock' });
        a.deepEqual(rows.map((r) => r.status).sort(), ['applied', 'applied', 'replaced']);
        a.equal(JSON.stringify(rows).includes('SECRETKEYVALUE'), false);
        a.ok(rows.every((r) => r.pushed === 0));
    } finally { restore(); store.close(); }
});

test('undo a field heal restores the earlier heal and refuses the undone value again', () => {
    const { store, up, restore } = fresh();
    try {
        up.setField('vidrift', 'moviePath', '/good/{id}', 'titlepage');
        up.setField('vidrift', 'moviePath', '/bad/{id}', 'titlepage');
        a.equal(up.getField('vidrift', 'moviePath').value, '/bad/{id}');
        const r = up.undo('vidrift', 'moviePath', { by: 'admin' });
        a.equal(r.ok, true);
        a.equal(r.restored, '/good/{id}');
        a.equal(up.getField('vidrift', 'moviePath').value, '/good/{id}');
        const undone = store.selfhealHistoryList({ provider: 'vidrift' }).find((x) => x.status === 'undone');
        a.equal(undone.old_value, '/bad/{id}');
        a.equal(undone.new_value, '/good/{id}');
        // Straight back to the bad value: refused.
        a.equal(up.setField('vidrift', 'moviePath', '/bad/{id}', 'titlepage'), false);
        a.equal(up.getField('vidrift', 'moviePath').value, '/good/{id}');
        // A different new value still heals.
        up.setField('vidrift', 'moviePath', '/other/{id}', 'titlepage');
        a.equal(up.getField('vidrift', 'moviePath').value, '/other/{id}');
        a.equal(up.undo('vidrift', 'nothing').ok, false);
    } finally { restore(); store.close(); }
});

test('undo a field heal with no earlier heal drops it, so the remote/built-in value serves', () => {
    const { store, up, restore } = fresh();
    try {
        up.setField('mmhub', 'site', 'https://bad.example', 'publisher', 'https://shipped.example');
        const r = up.undo('mmhub', 'site');
        a.equal(r.ok, true);
        a.equal(r.restored, 'https://shipped.example');
        a.equal(up.getField('mmhub', 'site'), null);
    } finally { restore(); store.close(); }
});

test('undo a host heal restores the previous host and rediscover skips the undone host', async () => {
    const { store, up, restore } = fresh();
    try {
        up.getBase('vidrift', 'https://seed.com');
        const moved = (to) => ({ fetch: async () => ({ status: 301, headers: { get: (k) => (k === 'location' ? to : null) } }) });
        const first = await up.rediscover('vidrift', { seed: 'https://seed.com', verify: async () => true }, moved('https://seed.net'));
        a.equal(first.applied, 'https://seed.net');
        a.equal(up.getBase('vidrift', 'https://seed.com'), 'https://seed.net');
        const applied = store.selfhealHistoryList({ provider: 'vidrift' }).find((x) => x.status === 'applied');
        a.equal(applied.field, 'base');
        a.equal(applied.new_value, 'https://seed.net');
        a.match(applied.proof, /title/);
        const evicted = [];
        const off = up.onHostApplied((n, to, from) => evicted.push([n, to, from]));
        const r = up.undo('vidrift', 'base');
        off();
        a.equal(r.ok, true);
        a.equal(r.restored, 'https://seed.com');
        a.equal(up.getBase('vidrift', 'https://seed.com'), 'https://seed.com');
        a.deepEqual(evicted, [['vidrift', 'https://seed.com', 'https://seed.net']]);
        // The seed fails; the only candidate is the undone host: not adopted.
        const again = await up.rediscover('vidrift', { seed: 'https://seed.com', verify: async () => true }, moved('https://seed.net'));
        a.equal(again.applied, null);
        a.equal(up.getBase('vidrift', 'https://seed.com'), 'https://seed.com');
    } finally { restore(); store.close(); }
});

test('a remote edit that drops a heal is recorded as replaced', () => {
    const { store, up, restore } = fresh();
    try {
        up.setField('mmhub', 'site', 'https://heal.example', 'publisher', 'https://old.example');
        up.dropField('mmhub', 'site', 'remote-edit');
        const rows = store.selfhealHistoryList({ provider: 'mmhub' });
        const rep = rows.find((x) => x.status === 'replaced');
        a.equal(rep.old_value, 'https://heal.example');
        a.equal(rep.how, 'remote-edit');
    } finally { restore(); store.close(); }
});

test('expiry sweep records once per heal', () => {
    const store = openStore(':memory:');
    let t = 10_000;
    const h = createHistory({ store, now: () => t, log: () => {}, revision: () => null });
    const doc = { mmhub: { fields: { site: { value: 'https://x.example', verifiedAt: 1000, expiresAt: 5000 } } },
        castletv: { base: { base: 'https://c.example', seed: 'https://s.example', updatedAt: 100, checkedAt: 100 } } };
    a.equal(h.sweepExpired(doc, { ttlMs: 5000 }), 2);
    t += 60000;
    a.equal(h.sweepExpired(doc, { ttlMs: 5000 }), 0);
    a.deepEqual(h.list().map((r) => r.status), ['expired', 'expired']);
    store.close();
});

test('retention is bounded with or without Supabase', () => {
    const store = openStore(':memory:');
    let t = 1;
    const h = createHistory({ store, now: () => t, log: () => {}, revision: () => null });
    for (let i = 0; i < 30; i++) { t = i + 1; h.record({ provider: 'p', field: 'base', status: 'applied', newValue: `https://h${i}.example`, key: i }); }
    store.selfhealHistoryPrune({ before: 0, max: 10 });
    a.equal(store.selfhealHistoryList({ limit: 500 }).length, 10);
    store.selfhealHistoryPrune({ before: 25, max: 100 });
    a.equal(store.selfhealHistoryList({ limit: 500 }).length, 6);
    store.close();
});

function supabase({ missing = false } = {}) {
    const rows = new Map();
    const calls = [];
    const fetch = async (url, opts = {}) => {
        const u = new URL(url);
        calls.push({ method: opts.method || 'GET', path: u.pathname, search: u.search, prefer: opts.headers?.Prefer });
        a.equal(opts.redirect, 'error');
        if (missing) return new Response('{"code":"PGRST205"}', { status: 404 });
        if (opts.method === 'POST') {
            for (const r of JSON.parse(opts.body)) if (!rows.has(r.id)) rows.set(r.id, r);
            return new Response(null, { status: 201 });
        }
        if (opts.method === 'DELETE') return new Response(null, { status: 204 });
        return Response.json([...rows.values()]);
    };
    return { rows, calls, fetch };
}
const creds = () => ({ url: 'https://project.supabase.co', key: 'test-service-secret' });

test('sync pushes the outbox once, ignores duplicates, and a fresh VM pulls the shared record', async () => {
    const sb = supabase();
    const a1 = openStore(':memory:');
    const h1 = createHistory({ store: a1, fetch: sb.fetch, credentials: creds, log: () => {}, revision: () => 7 });
    h1.record({ provider: 'vidrift', field: 'base', status: 'applied', oldValue: 'https://a.example', newValue: 'https://b.example', key: 1 });
    h1.record({ provider: 'vidrock', field: 'key', status: 'applied', oldValue: 'k1', newValue: 'K'.repeat(40), key: 2 });
    const r = await h1.sync();
    a.equal(r.pushed, 2);
    a.equal(sb.rows.size, 2);
    a.ok(sb.calls.some((c) => c.prefer === 'resolution=ignore-duplicates,return=minimal'));
    a.equal(JSON.stringify([...sb.rows.values()]).includes('K'.repeat(40)), false);
    a.equal(a1.selfhealHistoryUnpushed(10).length, 0);
    const posts = sb.calls.filter((c) => c.method === 'POST').length;
    await h1.sync();
    a.equal(sb.calls.filter((c) => c.method === 'POST').length, posts);
    // New VM: empty local table, restored from Supabase, no duplicate on re-pull.
    const b1 = openStore(':memory:');
    const h2 = createHistory({ store: b1, fetch: sb.fetch, credentials: creds, log: () => {} });
    a.equal((await h2.sync()).pulled, 2);
    a.equal(h2.list().length, 2);
    a.equal(b1.selfhealHistoryUnpushed(10).length, 0);
    a1.close(); b1.close();
});

test('missing Supabase table: one log line, local history continues, no throw', async () => {
    const sb = supabase({ missing: true });
    const logs = [];
    const store = openStore(':memory:');
    let t = 1000;
    const h = createHistory({ store, fetch: sb.fetch, credentials: creds, log: (l) => logs.push(l), now: () => t });
    h.record({ provider: 'p', field: 'base', status: 'applied', newValue: 'https://x.example', key: 1 });
    a.deepEqual(await h.sync(), { skipped: 'no_table' });
    t += 1000;
    a.deepEqual(await h.sync(), { skipped: 'no_table' });
    t += 86400000 + 1;
    await h.sync();
    a.equal(logs.filter((l) => /table chitram_selfheal_history missing/.test(l)).length, 1);
    a.equal(sb.calls.length, 2);
    a.ok(h.record({ provider: 'p', field: 'base', status: 'applied', newValue: 'https://y.example', key: 2 }));
    a.equal(store.selfhealHistoryUnpushed(10).length, 2);
    store.close();
});

test('the JSON fallback store keeps the same history', () => {
    const file = path.join(dir, 'json-store');
    const store = openStore(file, { backend: 'json' });
    const h = createHistory({ store, log: () => {}, revision: () => null });
    a.ok(h.record({ provider: 'p', field: 'base', status: 'undone', oldValue: 'https://bad.example', newValue: null, key: 1 }));
    a.equal(h.blocked('p', 'base', 'https://bad.example'), true);
    a.equal(h.blocked('p', 'base', 'https://good.example'), false);
    store.close();
});

test('a secret inside an object or a url query is hashed; plain ones are kept', () => {
    a.match(redact('headers', { 'x-api-key': 'abcd1234' }), /^sha256:/);
    a.match(redact('cfg', { a: [{ token: 's' }] }), /^sha256:/);
    a.match(redact('apiBase', 'https://h.example/?token=abc'), /^sha256:/);
    a.equal(redact('apiBase', 'https://h.example/?page=2'), 'https://h.example/?page=2');
    a.equal(redact('headers', { Referer: 'https://h.example/' }), '{"Referer":"https://h.example/"}');
});

test('names fit the Supabase limits, and a refused push logs once', async () => {
    const store = openStore(':memory:');
    const lines = [];
    let sent = null;
    const h = createHistory({ store, now: () => 1000, log: (l) => lines.push(l), revision: () => 1,
        credentials: () => ({ url: 'https://db.example', key: 'k' }),
        fetch: async (u, o) => { sent = JSON.parse(o.body); return { status: 400, ok: false, text: async () => '', json: async () => null, headers: new Map() }; } });
    a.ok(h.record({ provider: 'p'.repeat(90), field: 'f'.repeat(90), status: 'applied', newValue: 'https://b.example' }));
    for (let i = 0; i < 3; i++) await h.sync();
    a.equal(sent[0].provider.length, 40);
    a.equal(sent[0].field.length, 60);
    a.equal(lines.filter((l) => /push failed: HTTP 400/.test(l)).length, 1);
});

// 2026-12-23 VM: the stored cloud config (provider_heal_state
// chitram-supabase-config) pins mmhub.site m1.multimovies.bar and hubcloud.base
// hdplay4u.tv, and wins over routes/resolve-config.json. A proven redirect move
// is a heal, which wins over the cloud value, and writes one history row each.
test('a proven redirect move overrides a cloud-pinned old host and writes one history row', async () => {
    const { store, up, restore } = fresh();
    const config = require('../lib/selfheal/config');
    const page = require('../lib/mmhub/page');
    const hub = require('../providers/hubcloud');
    const saved = { ...hub._deps };
    const version = require('../routes/resolve-config.json').version;
    config.shared.setCloud({ version, mmhub: { site: 'https://m1.multimovies.bar' }, hubcloud: { base: 'https://hdplay4u.tv' } });
    try {
        a.equal(config.cfg('mmhub', 'site', null), 'https://m1.multimovies.bar');
        a.equal(config.cfg('hubcloud', 'base', null), 'https://hdplay4u.tv');
        page._reset();
        const watch = 'const watchConfig = {"initialServers":[{"name":"HubCloud","url":"https:\\/\\/hdplay4u.tv\\/watch\\/tt8178634?embed=1"},{"name":"Vidrift","url":"https:\\/\\/embed.vidrift.net\\/embed\\/movie\\/579974"}]};';
        const fetch = async (url) => {
            const u = new URL(url);
            if (u.host === 'm1.multimovies.bar') return new Response('', { status: 301, headers: { Location: `https://m1.multimovies.living${u.pathname}${u.search}` } });
            if (u.pathname === '/api/search') return Response.json({ results: [{ url: '/movie/rrr-10105' }] });
            return new Response(watch);
        };
        const r = await page.read({ tmdbId: '579974', type: 'movie' }, { fetch, details: async () => ({ title: 'RRR' }), log: () => {} });
        a.equal(r.site, 'https://m1.multimovies.living');
        a.equal(config.cfg('mmhub', 'site', null), 'https://m1.multimovies.living');
        const mm = store.selfhealHistoryList({ provider: 'mmhub' }).filter((x) => x.status === 'applied');
        a.equal(mm.length, 1);
        a.equal(mm[0].new_value, 'https://m1.multimovies.living');
        a.equal(mm[0].how, 'redirect');

        const KEY = 'k';
        const sealed = (v) => 'pa!~' + Buffer.from(v).map((b, i) => b ^ KEY.charCodeAt(i % KEY.length)).toString('base64url');
        const html = `<script>window.__PA_SEAL_KEY__="${KEY}";window.__PA_PLAY__=${JSON.stringify({ ok: true, item: { tmdb_id: 579974, imdb_id: 'tt8178634', runtime_minutes: 150 },
            streams: [{ m3u8_url: sealed('https://cdn.example/master.m3u8') }] })};</script>`;
        hub._reset();
        hub._deps.catalog = async () => ({ servers: [{ name: 'HubCloud', url: 'https://hdplay4u.tv/watch/tt8178634?embed=1' }] });
        hub._deps.runtimeMinutes = async () => 150;
        hub._deps.read = async (url) => {
            const u = new URL(url);
            if (u.host === 'hdplay4u.tv') return { status: 301, text: '', location: `https://hdplay4u.net${u.pathname}${u.search}` };
            if (u.host === 'hdplay4u.net') return { status: 200, text: html };
            return { status: 200, text: url.includes('master') ? '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",URI="te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO="a"\n720.m3u8\n' : '#EXTM3U\n#EXTINF:9000,\ns.ts\n#EXT-X-ENDLIST\n' };
        };
        a.equal((await hub.getHubcloudStreams('579974')).length, 1);
        a.equal(config.cfg('hubcloud', 'base', null), 'https://hdplay4u.net');
        // The APK reads hubcloud.base from /api/resolve-config: it gets the healed host.
        a.equal(config.snapshot().hubcloud.base, 'https://hdplay4u.net');
        const hc = store.selfhealHistoryList({ provider: 'hubcloud' }).filter((x) => x.status === 'applied');
        a.equal(hc.length, 1);
        a.equal(hc[0].new_value, 'https://hdplay4u.net');
        // The next call goes straight to the new host: no second history row.
        a.equal((await hub.getHubcloudStreams('579974')).length, 1);
        a.equal(store.selfhealHistoryList({ provider: 'hubcloud' }).filter((x) => x.status === 'applied').length, 1);
    } finally {
        Object.assign(hub._deps, saved); hub._reset(); page._reset();
        config.shared.setCloud(null); restore(); store.close();
    }
});

// Review 2026-12-24 findings 1, 4, 5: a proven redirect move lives the normal
// 7-day TTL and is renewed by use; admin undo of hubcloud.base works; an
// undone value is not served or re-accepted.
function moveFixture() {
    const page = require('../lib/mmhub/page');
    const hub = require('../providers/hubcloud');
    const discovery = require('../lib/mmhub/siteDiscovery');
    const saved = { ...hub._deps };
    const watch = 'const watchConfig = {"initialServers":[{"name":"HubCloud","url":"https:\\/\\/hdplay4u.tv\\/watch\\/tt8178634?embed=1"},{"name":"Vidrift","url":"https:\\/\\/embed.vidrift.net\\/embed\\/movie\\/579974"}]};';
    const fetch = async (url) => {
        const u = new URL(url);
        if (u.host === 'multimovies.wtf') throw Object.assign(new Error('getaddrinfo ENOTFOUND multimovies.wtf'), { code: 'ENOTFOUND' });
        if (u.host === 'm1.multimovies.bar') return new Response('', { status: 301, headers: { Location: `https://m1.multimovies.living${u.pathname}${u.search}` } });
        if (u.pathname === '/api/search') return Response.json({ results: [{ url: '/movie/rrr-10105' }] });
        return new Response(watch);
    };
    const mm = (extra = {}) => page.read({ tmdbId: '579974', type: 'movie', ...extra }, { fetch, details: async () => ({ title: 'RRR' }), log: () => {} });
    const KEY = 'k';
    const sealed = (v) => 'pa!~' + Buffer.from(v).map((b, i) => b ^ KEY.charCodeAt(i % KEY.length)).toString('base64url');
    const html = `<script>window.__PA_SEAL_KEY__="${KEY}";window.__PA_PLAY__=${JSON.stringify({ ok: true, item: { tmdb_id: 579974, imdb_id: 'tt8178634', runtime_minutes: 150 },
        streams: [{ m3u8_url: sealed('https://cdn.example/master.m3u8') }] })};</script>`;
    hub._reset();
    hub._deps.catalog = async () => ({ servers: [{ name: 'HubCloud', url: 'https://hdplay4u.tv/watch/tt8178634?embed=1' }] });
    hub._deps.runtimeMinutes = async () => 150;
    hub._deps.read = async (url) => {
        const u = new URL(url);
        if (u.host === 'hdplay4u.tv') return { status: 301, text: '', location: `https://hdplay4u.net${u.pathname}${u.search}` };
        if (u.host === 'hdplay4u.net') return { status: 200, text: html };
        return { status: 200, text: url.includes('master') ? '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",URI="te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO="a"\n720.m3u8\n' : '#EXTM3U\n#EXTINF:9000,\ns.ts\n#EXT-X-ENDLIST\n' };
    };
    page._reset(); discovery._reset();
    // The config mirror of the heals (lib/selfheal/config.js) outlives up._reset.
    require('../lib/selfheal/config').setHeals({});
    return { page, hub, discovery, mm, restore: () => { Object.assign(hub._deps, saved); hub._reset(); page._reset(); discovery._reset(); } };
}

test('a proven redirect move lives 7 days, is renewed by use past half life, and adds no history row', async () => {
    const { store, up, restore } = fresh();
    const config = require('../lib/selfheal/config');
    const version = require('../routes/resolve-config.json').version;
    config.shared.setCloud({ version, mmhub: { site: 'https://m1.multimovies.bar' }, hubcloud: { base: 'https://hdplay4u.tv' } });
    const f = moveFixture();
    const real = Date.now;
    let offset = 0;
    Date.now = () => real() + offset;
    const DAY = 24 * 3600 * 1000;
    try {
        a.equal((await f.mm()).site, 'https://m1.multimovies.living');
        a.equal((await f.hub.getHubcloudStreams('579974')).length, 1);
        for (const [name, field] of [['mmhub', 'site'], ['hubcloud', 'base']]) {
            const h = up.getField(name, field);
            a.ok(h.expiresAt - Date.now() > 6 * DAY, `${name}.${field} lease ${(h.expiresAt - Date.now()) / 3600000} h`);
        }
        // Past the old 6 h lease the stored and in-memory views both still say moved.
        offset = 7 * 3600 * 1000;
        f.page._reset();
        a.equal(config.cfg('mmhub', 'site', null), 'https://m1.multimovies.living');
        a.equal(config.cfg('hubcloud', 'base', null), 'https://hdplay4u.net');
        // 4 days on (under half life left): a successful read renews it.
        offset = 4 * DAY;
        f.page._reset();
        a.equal((await f.mm({ imdbId: 'tt8178634' })).site, 'https://m1.multimovies.living');
        a.equal((await f.hub.getHubcloudStreams('579974')).length, 1);
        for (const [name, field] of [['mmhub', 'site'], ['hubcloud', 'base']]) {
            a.ok(up.getField(name, field).expiresAt - Date.now() > 6 * DAY, `${name}.${field} renewed`);
            a.equal(up.getField(name, field).how, 'redirect');
            a.equal(store.selfhealHistoryList({ provider: name }).filter((x) => x.status === 'applied').length, 1);
        }
    } finally {
        Date.now = real;
        f.restore(); config.shared.setCloud(null); restore(); store.close();
    }
});

test('admin undo of a moved hubcloud.base restores the old host; the next redirect is not re-accepted or served', async () => {
    const { store, up, restore } = fresh();
    const config = require('../lib/selfheal/config');
    const version = require('../routes/resolve-config.json').version;
    config.shared.setCloud({ version, mmhub: { site: 'https://m1.multimovies.bar' }, hubcloud: { base: 'https://hdplay4u.tv' } });
    const f = moveFixture();
    try {
        a.equal((await f.hub.getHubcloudStreams('579974')).length, 1);
        a.equal(config.cfg('hubcloud', 'base', null), 'https://hdplay4u.net');
        const u = up.undo('hubcloud', 'base');
        a.equal(u.ok, true, JSON.stringify(u));
        a.equal(u.restored, 'https://hdplay4u.tv');
        a.equal(config.cfg('hubcloud', 'base', null), 'https://hdplay4u.tv');
        await a.rejects(f.hub.getHubcloudStreams('579974'), /undone/);
        a.equal(up.getField('hubcloud', 'base'), null);
        a.equal(store.selfhealHistoryList({ provider: 'hubcloud' }).filter((x) => x.status === 'applied').length, 1);
    } finally {
        f.restore(); config.shared.setCloud(null); restore(); store.close();
    }
});

test('an undone mmhub site is not accepted in memory or served by the next redirect', async () => {
    const { store, up, restore } = fresh();
    const config = require('../lib/selfheal/config');
    const version = require('../routes/resolve-config.json').version;
    config.shared.setCloud({ version, mmhub: { site: 'https://m1.multimovies.bar' } });
    const f = moveFixture();
    try {
        a.equal((await f.mm()).site, 'https://m1.multimovies.living');
        a.equal(up.undo('mmhub', 'site').ok, true);
        f.page._reset(); f.discovery._reset();
        const again = await f.mm({ imdbId: 'tt8178634' });
        a.ok(!(again && again.site === 'https://m1.multimovies.living'), 'the undone host is not served');
        a.equal(f.discovery.active('https://m1.multimovies.bar'), 'https://m1.multimovies.bar');
        a.equal(config.cfg('mmhub', 'site', null), 'https://m1.multimovies.bar');
    } finally {
        f.restore(); config.shared.setCloud(null); restore(); store.close();
    }
});
