'use strict';
// Engine 3 (engine3 SPEC section 5): the address guard and the secret rules on
// every new request path: titleSearch spellings, askEach runs, find.retry,
// hosts.followMove, relay master reads, the decode block hook. Public hosts
// are stubs; a private address goes to the real safeFetch.read, where the
// address guard refuses it before any connection. No request leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const safe = require('../lib/providers/safeFetch');
const J = require('../providers/types/json-source');
const hooks = require('../providers/types/jsonSourceHooks');
const js3 = require('../providers/types/jsonSourceBlocks');

const SECRET = 'Guard3SecretValue-9876';
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\n720/index.m3u8\n';
const quiet = async (fn) => {
    const keep = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = () => {};
    try { return await fn(); } finally { Object.assign(console, keep); }
};
const recordOf = (source, extra = {}) => ({ id: 'guard3', label: 'Guard3', type: 'json-source', state: 'on', resolveOn: source.secrets ? 'server' : 'both',
    source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.g3.example', ...source },
    checks: { runtime: false }, hostRoutes: [], ...extra });
const depsWith = (read, o = {}) => ({ read, secret: (ref) => ({ GUARD3_KEY: SECRET, GUARD3_OTHER: 'Guard3OtherValue' })[ref] || null, runtimeMinutes: async () => null,
    titleInfo: async () => ({ title: o.title || 'Leo', year: '2023' }), cachedTags: () => null, probeLater: () => {}, now: () => Date.now(),
    imdbOf: async () => null, storeBase: () => true, renewBase: () => false, baseOf: (id, seed) => seed });
const run = (rec, read, o) => { js3._reset(); return quiet(() => J.create(rec, { deps: depsWith(read, o) }).resolveTitle('579974', 'movie')); };
const errOf = (p) => p.then(() => null, (e) => e);
const answer = (url, body, status = 200, headers = {}) => ({ status, url, text: typeof body === 'string' ? body : JSON.stringify(body), ...headers });
const holds = (x) => JSON.stringify(x).includes(SECRET);
const masterAt = { pick: { item: '', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url', language: 'lang' } };
const PRIVATE = 'https://10.0.0.5';
const RUNTIME = { checks: { runtime: true } }; // a titleSearch film proves itself by length

// ---- titleSearch spellings (2.6) -----------------------------------------------------

/** Step 1 at base gives the search address; step 2 is the titleSearch step on {v.u}. */
const searchSource = (o = {}) => ({
    requests: [{ name: 'meta', url: '{base}/meta/{tmdb}', take: { u: 'next' } },
        { name: 'search', url: '{v.u}?q={title}', ...(o.step || {}), take: { id: 'id' } },
        { name: 'detail', url: '{base}/title/{v.id}' }],
    find: { titleSearch: { step: 'search', list: 'results', title: 'name', year: 'year', ...(o.search || {}) } },
    pageProof: { sameTitle: {} }, ...masterAt, pick: { item: '' }, ...(o.source || {}) });

test('titleSearch: a spelling request to a private address is refused by the address guard', async () => {
    const seen = [];
    const err = await errOf(run(recordOf(searchSource(), RUNTIME), async (url, o) => {
        seen.push(url);
        if (url.startsWith('https://api.g3.example/meta/')) return answer(url, { next: `${PRIVATE}/s` });
        return safe.read(url, o);
    }));
    assert.ok(err, 'refused');
    assert.equal(err.code, 'EPRIVATEADDR', err.message);
    assert.deepEqual(seen, ['https://api.g3.example/meta/579974', `${PRIVATE}/s?q=Leo`]);
});

test('titleSearch: a spelling that fills a secret goes only to a listed origin, each spelling checked', async () => {
    const step = { headers: { 'X-Key': '{secret.k}' } };
    const src = () => ({ ...searchSource({ step, search: { spellings: {} } }), secrets: { k: 'GUARD3_KEY' } });
    const seen = [];
    const err = await errOf(run(recordOf(src(), RUNTIME), async (url) => {
        seen.push(url);
        if (url.startsWith('https://api.g3.example/meta/')) return answer(url, { next: 'https://evil.example/s' });
        return answer(url, { results: [] });
    }));
    assert.equal(err && err.code, 'ESECRETHOST', err && err.message);
    assert.deepEqual(seen, ['https://api.g3.example/meta/579974'], 'evil.example got nothing');
    // The listed base: every spelling carries the secret, and each one is its own guarded request.
    const reqs = [];
    const rows = await run(recordOf(src(), RUNTIME), async (url, o) => {
        reqs.push({ url, key: o.headers['X-Key'] });
        if (url.startsWith('https://api.g3.example/meta/')) return answer(url, { next: 'https://api.g3.example/s' });
        if (url.startsWith('https://api.g3.example/s?')) return answer(url, { results: url.endsWith('q=Kantara%20A%20Legend') ? [{ name: 'Kantara: A Legend', id: '5' }] : [] });
        if (url.endsWith('/title/5')) return answer(url, { masters: [{ url: 'https://media.g3.example/5.m3u8', lang: 'te' }], id: '579974' });
        return answer(url, MASTER);
    }, { title: 'Kantara: A Legend' });
    assert.equal(rows.length, 1);
    assert.deepEqual(reqs.slice(1, 3), [
        { url: 'https://api.g3.example/s?q=Kantara%3A%20A%20Legend', key: SECRET },
        { url: 'https://api.g3.example/s?q=Kantara%20A%20Legend', key: SECRET }]);
    assert.ok(!holds(rows), 'no row holds the secret');
});

// ---- askEach runs (2.11) -----------------------------------------------------------------

const askSource = (o = {}) => ({
    requests: [{ name: 'meta', url: '{base}/meta/{tmdb}', take: { u: 'next' } }, { name: 'src', url: '{v.u}/{v.s}', ...(o.step || {}) }],
    sources: { mode: 'inTurn', askEach: { as: 's', list: ['a', 'b.c'], fromStep: 'src' } }, ...masterAt, ...(o.source || {}) });

test('askEach: every run is a request step: the guard refuses a private address for each value', async () => {
    const seen = [];
    const err = await errOf(run(recordOf(askSource()), async (url, o) => {
        seen.push(url);
        if (url.startsWith('https://api.g3.example/meta/')) return answer(url, { next: PRIVATE });
        return safe.read(url, o);
    }));
    assert.equal(err && err.code, 'EPRIVATEADDR', err && err.message);
    assert.deepEqual(seen, ['https://api.g3.example/meta/579974', `${PRIVATE}/a`, `${PRIVATE}/b.c`]);
});

test('askEach: a run that fills a secret goes only to a listed origin; a list value is never a host', async () => {
    const seen = [];
    const rec = recordOf({ ...askSource({ step: { headers: { 'X-Key': '{secret.k}' } } }), secrets: { k: 'GUARD3_KEY' } });
    const err = await errOf(run(rec, async (url) => {
        seen.push(url);
        if (url.startsWith('https://api.g3.example/meta/')) return answer(url, { next: 'https://evil.example' });
        return answer(url, { id: '579974', masters: [] });
    }));
    assert.equal(err && err.code, 'ESECRETHOST', err && err.message);
    assert.deepEqual(seen, ['https://api.g3.example/meta/579974'], 'evil.example got nothing');
    const urls = [];
    await errOf(run(recordOf(askSource({ source: { requests: [{ name: 'src', url: '{base}/x/{v.s}' }] } })), async (url) => {
        urls.push(url);
        return answer(url, { id: '579974', masters: [] });
    }));
    assert.deepEqual(urls, ['https://api.g3.example/x/a', 'https://api.g3.example/x/b.c'], 'list values fill the path on the record host');
});

// ---- find.retry (2.3) ----------------------------------------------------------------------

const reset = () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });

test('find.retry: the retried request is checked by the guard again', async () => {
    const seen = [];
    const rec = recordOf({ base: PRIVATE, requestUrls: { movie: '{base}/m/{tmdb}' }, find: { retry: { on: 'reset', times: 1, delayMs: 0 } }, ...masterAt });
    const err = await errOf(run(rec, async (url, o) => {
        seen.push(url);
        if (seen.length === 1) throw reset();
        return safe.read(url, o);
    }));
    assert.equal(err && err.code, 'EPRIVATEADDR', err && err.message);
    assert.deepEqual(seen, [`${PRIVATE}/m/579974`, `${PRIVATE}/m/579974`]);
});

test('find.retry: a retried request with a secret keeps the listed-origin rule', async () => {
    const step = { headers: { 'X-Key': '{secret.k}' } };
    const src = { requests: [{ name: 'meta', url: '{base}/meta/{tmdb}', take: { u: 'next' } }, { name: 'g', url: '{v.u}', ...step }],
        find: { retry: { on: 'reset', times: 2, delayMs: 0 } }, secrets: { k: 'GUARD3_KEY' }, ...masterAt };
    const seen = [];
    const err = await errOf(run(recordOf(src), async (url) => {
        seen.push(url);
        if (url.startsWith('https://api.g3.example/meta/')) return answer(url, { next: 'https://evil.example/g' });
        throw reset();
    }));
    assert.equal(err && err.code, 'ESECRETHOST');
    assert.deepEqual(seen, ['https://api.g3.example/meta/579974']);
    const keys = [];
    const err2 = await errOf(run(recordOf({ ...src, requests: [{ name: 'g', url: '{base}/g/{tmdb}', ...step }] }), async (url, o) => {
        keys.push([url, o.headers['X-Key']]);
        throw reset();
    }));
    assert.equal(err2 && err2.code, 'ECONNRESET');
    assert.deepEqual(keys, Array(3).fill(['https://api.g3.example/g/579974', SECRET]), 'three tries, each to the listed base');
});

// ---- hosts.followMove (2.4) ------------------------------------------------------------------

const moveSource = (o = {}) => ({ base: 'https://fxg3.net', requests: [{ name: 'page', url: '{base}/m/{tmdb}', headers: { Referer: '{base}/', ...(o.headers || {}) } }],
    hosts: { followMove: {} }, playbackHeaders: { Referer: '{base}/' }, ...masterAt, ...(o.source || {}) });

test('followMove: every hop goes through the reader one at a time; a private or other-brand target is refused', async () => {
    for (const [to, why] of [[`${PRIVATE}/m/579974`, 'not a public origin'], ['https://other.org/m/579974', 'different brand'], ['http://fxg3.org/m/579974', 'not https']]) {
        const seen = [];
        const err = await errOf(run(recordOf(moveSource()), async (url, o) => {
            seen.push([url, o.followRedirects]);
            if (url === 'https://fxg3.net/m/579974') return { status: 301, url, text: '', location: to };
            return safe.read(url, o);
        }));
        assert.ok(err, to);
        assert.match(err.message, new RegExp(`untrusted redirect to .* \\(${why}\\)`), err.message);
        assert.deepEqual(seen, [['https://fxg3.net/m/579974', false]], `${to}: never asked`);
    }
});

test('followMove: a secret never goes to a move candidate: a secret header is dropped, a secret in the URL is refused', async () => {
    // engine3 SPEC 10 R4: the secret-filled header is dropped before the hop and never re-filled.
    const seen = [];
    const rec = recordOf({ ...moveSource({ headers: { 'X-Key': '{secret.k}' } }), secrets: { k: 'GUARD3_KEY' } });
    const rows = await run(rec, async (url, o) => {
        seen.push({ url, headers: o.headers || {} });
        if (url === 'https://fxg3.net/m/579974') return { status: 301, url, text: '', location: 'https://fxg3.org/m/579974' };
        if (url.startsWith('https://fxg3.org/')) return answer(url, { id: '579974', masters: [{ url: 'https://media.g3.example/1.m3u8', lang: 'te' }] });
        return answer(url, MASTER);
    });
    assert.equal(rows.length, 1);
    assert.equal(seen[0].headers['X-Key'], SECRET);
    assert.deepEqual(seen[1], { url: 'https://fxg3.org/m/579974', headers: { Referer: 'https://fxg3.org/' } }, 'the candidate got no secret');
    assert.ok(!holds(seen.slice(1)));
    const seen2 = [];
    const inUrl = recordOf({ ...moveSource(), requests: [{ name: 'page', url: '{base}/m/{tmdb}?k={secret.k}' }], secrets: { k: 'GUARD3_KEY' } });
    const err = await errOf(run(inUrl, async (url) => {
        seen2.push(url);
        if (url.startsWith('https://fxg3.net/m/')) return { status: 301, url, text: '', location: url.replace('fxg3.net', 'fxg3.org') };
        return answer(url, { id: '579974', masters: [{ url: 'https://media.g3.example/1.m3u8', lang: 'te' }] });
    }));
    assert.equal(err && err.code, 'ESECRETHOST', err && err.message);
    assert.equal(seen2.length, 1, 'the candidate got nothing');
    assert.ok(!holds(err.message));
});

// ---- relay master reads (2.5) ------------------------------------------------------------------

test('relays: an answer relay that is not a public https origin is never asked', async () => {
    const seen = [];
    const rec = recordOf({ requestUrls: { movie: '{base}/m/{tmdb}' }, hosts: { relays: { from: 'relays' } }, ...masterAt });
    const err = await errOf(run(rec, async (url) => {
        seen.push(url);
        if (url.startsWith('https://api.g3.example/m/')) {
            return answer(url, { id: '579974', masters: [{ url: 'https://media.g3.example/q/1.m3u8', lang: 'te' }],
                relays: [PRIVATE, 'https://127.0.0.1', 'https://[::1]', 'http://r1.g3.example', 'https://u:p@r2.g3.example', 'https://r3.g3.example/x'] });
        }
        return answer(url, '', 500);
    }));
    assert.ok(err);
    assert.deepEqual(seen, ['https://api.g3.example/m/579974', 'https://media.g3.example/q/1.m3u8'], 'no relay asked');
});

test('relays: a relay read goes through the guarded reader and sends playback headers only, never a secret', async () => {
    const reads = [];
    const rec = recordOf({ requests: [{ name: 'm', url: '{base}/m/{tmdb}', headers: { 'X-Key': '{secret.k}' } }], secrets: { k: 'GUARD3_KEY' },
        hosts: { relays: { list: ['https://relay.g3.example'] } }, playbackHeaders: { Referer: '{base}/' }, ...masterAt });
    const err = await errOf(run(rec, async (url, o) => {
        reads.push({ url, headers: o.headers });
        if (url.startsWith('https://api.g3.example/m/')) return answer(url, { id: '579974', masters: [{ url: 'https://media.g3.example/q/1.m3u8', lang: 'te' }] });
        return answer(url, '', 500);
    }));
    assert.equal(err && err.status, 500, err && err.message);
    assert.deepEqual(reads.slice(1), [
        { url: 'https://media.g3.example/q/1.m3u8', headers: { Referer: 'https://api.g3.example/' } },
        { url: 'https://relay.g3.example/q/1.m3u8', headers: { Referer: 'https://api.g3.example/' } }]);
    // engine3 SPEC 10 R20: an IP literal relay is refused by its text, before any connect.
    const ipList = recordOf({ ...rec.source, hosts: { relays: { list: [PRIVATE] } } });
    assert.equal((await errOf(run(ipList, async () => answer('x', '', 500)))).code, 'RECORD_INVALID');
});

// ---- decode block hook (2.8) ---------------------------------------------------------------------

/** Runs with the decode block hook "sealedPage" replaced by fn (the registry is read at call time). */
async function withDecode(fn, body) {
    const keep = hooks.getBlock;
    hooks.getBlock = (kind, name) => (kind === 'decode' && name === 'sealedPage' ? fn : keep(kind, name));
    try { return await body(); } finally { hooks.getBlock = keep; }
}
const decodeSource = (o = {}) => ({ requestUrls: { movie: '{base}/m/{tmdb}' }, secrets: { k: 'GUARD3_KEY', other: 'GUARD3_OTHER' },
    requestHeaders: { 'X-O': '{secret.other}' }, decode: { hook: 'sealedPage', secrets: ['k'] },
    pick: { item: '', titleId: 'id' }, output: 'master', fields: { list: 'decoded.masters', url: 'url', language: 'lang' }, ...o });
const pageRead = (extra) => async (url, o) => {
    if (url.startsWith('https://api.g3.example/m/')) return answer(url, { id: '579974' });
    if (extra) return extra(url, o);
    return answer(url, MASTER);
};

test('decode: ctx.secret gives only names in decode.secrets', async () => {
    const got = {};
    const rows = await withDecode((root, ctx) => {
        got.k = ctx.secret('k');
        try { ctx.secret('other'); got.other = 'read'; } catch (e) { got.other = e.message; }
        got.names = ctx.secretNames;
        return { value: { masters: [{ url: 'https://media.g3.example/d.m3u8', lang: 'te' }] }, partial: false };
    }, () => run(recordOf(decodeSource()), pageRead()));
    assert.equal(rows.length, 1);
    assert.equal(got.k, SECRET);
    assert.equal(got.other, 'Guard3 secret other is not listed in decode.secrets');
    assert.deepEqual(got.names, ['k']);
});

test('decode: a hook request is guarded, and one carrying a secret goes only to a listed origin', async () => {
    const seen = [];
    const err = await withDecode(async (root, ctx) => {
        await ctx.request({ url: `https://evil.example/k?x=${ctx.secret('k')}` });
        return { value: { masters: [] } };
    }, () => errOf(run(recordOf(decodeSource()), pageRead((url) => { seen.push(url); return answer(url, '{}'); }))));
    assert.match(err.message, /hook decode "sealedPage" failed: Guard3 hook request: a secret is never sent to evil\.example/, err.message);
    assert.deepEqual(seen, [], 'evil.example got nothing');
    assert.ok(!holds(err.message));
    const err2 = await withDecode(async (root, ctx) => {
        await ctx.request({ url: `${PRIVATE}/x` });
        return { value: { masters: [] } };
    }, () => errOf(run(recordOf(decodeSource()), pageRead((url, o) => safe.read(url, o)))));
    assert.match(err2.message, /hook decode "sealedPage" failed: .*refused non-public address/, err2.message);
});

test('decode: a row holding a secret is dropped, never published', async () => {
    const err = await withDecode((root, ctx) => ({ value: { masters: [{ url: `https://media.g3.example/d.m3u8?k=${ctx.secret('k')}`, lang: 'te' }] } }),
        () => errOf(run(recordOf(decodeSource()), pageRead())));
    assert.equal(err && err.code, 'ESECRETROW', err && err.message);
    assert.ok(!holds(err.message));
});

// ---- imdb lookup (2.2) and heal store (2.13): no site request ----------------------------------------

test('ids.imdb and heal.redirectMove make no site request', async () => {
    const seen = [];
    const rec = recordOf({ ...moveSource({ source: { requests: [{ name: 'page', url: '{base}/w/{imdb}', headers: { Referer: '{base}/' } }] } }),
        ids: { imdb: { optional: true, fallback: 'tmdb-{tmdb}', waitMs: 5 } }, heal: { redirectMove: {}, on: 'server' } });
    const rows = await run(rec, async (url) => {
        seen.push(url);
        if (url === 'https://fxg3.net/w/tmdb-579974') return answer(url, { id: '579974', masters: [{ url: 'https://media.g3.example/1.m3u8', lang: 'te' }] });
        return answer(url, MASTER);
    });
    assert.equal(rows.length, 1);
    assert.deepEqual(seen, ['https://fxg3.net/w/tmdb-579974', 'https://media.g3.example/1.m3u8']);
});
