'use strict';
// Engine 3 repairs after review (engine3 SPEC section 10, R1 to R21), Node side.
// Each test names its rule. Stub reads only: no request leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const J = require('../providers/types/json-source');
const hooks = require('../providers/types/jsonSourceHooks');
const js3 = require('../providers/types/jsonSourceBlocks');
const check3 = require('../providers/types/jsonSourceBlocksCheck');
const relayHosts = require('../lib/media/relayHosts');
const { scriptValue } = require('../lib/media/pageScript');
const hc2 = require('../lib/mmhub/hubcloudV2');

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\n720/index.m3u8\n';
const VARIANT = (sec) => `#EXTM3U\n#EXT-X-TARGETDURATION:${sec}\n#EXTINF:${sec},\nseg0.ts\n#EXT-X-ENDLIST\n`;
const logs = [];
const quiet = async (fn) => {
    const keep = { log: console.log, warn: console.warn, error: console.error };
    console.log = (...a) => { logs.push(a.join(' ')); };
    console.warn = console.error = () => {};
    try { return await fn(); } finally { Object.assign(console, keep); }
};
const recordOf = (source, extra = {}) => ({ id: 'fix3', label: 'Fix3', type: 'json-source', state: 'on', resolveOn: 'both',
    source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.fixsite.com', ...source },
    checks: { runtime: true }, hostRoutes: [], ...extra });
const depsWith = (read, o = {}) => ({ read, secret: () => null, runtimeMinutes: async () => (o.runtime === undefined ? null : o.runtime),
    titleInfo: async () => ({ title: o.title || 'Leo', year: '2023' }), cachedTags: () => null, probeLater: () => {}, now: () => Date.now(),
    imdbOf: async () => null, storeBase: o.storeBase || (() => true), renewBase: () => false, baseOf: o.baseOf || ((id, seed) => seed) });
const answer = (url, body, status = 200, extra = {}) => ({ status, url, text: typeof body === 'string' ? body : JSON.stringify(body), ...extra });
const run = (rec, read, o = {}, title = '579974') => quiet(() => J.create(rec, { deps: depsWith(read, o) }).resolveTitle(title, 'movie'));
const errOf = (p) => p.then(() => null, (e) => e);
const problems = (rec) => { try { J.assertRunnable(rec); return ''; } catch (e) { return e.message; } };
const masterPick = { output: 'master', pick: { item: '', titleId: 'id' }, fields: { url: 'url' } };

// ---- R1: hooks.pick refuses the keys the hook would skip ------------------------------

// Point hooks are gone (wave 0 fault 7): the named hook is unknown, and the key rules still hold.
test('R1: with hooks.pick, answerOk, idOnPage, episodeOnPage, thumbs and pageRuntime are refused; idOnPage is no proof', () => {
    {
        const base = { requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], hooks: { pick: 'pickFixture' }, output: 'master', pick: { item: '' },
            fields: { url: 'url', list: 'masters' } };
        const cases = [
            [{ pick: { item: '', answerOk: 'ok' } }, 'source.pick.answerOk: not with hooks.pick'],
            [{ pageProof: { idOnPage: { path: 'id' } } }, 'source.pageProof.idOnPage: not with hooks.pick'],
            [{ pageProof: { episodeOnPage: { season: 's', episode: 'e' } } }, 'source.pageProof.episodeOnPage: not with hooks.pick'],
            [{ fields: { url: 'url', list: 'masters', thumbs: { vtt: 'v' } } }, 'source.fields.thumbs: not with hooks.pick'],
            [{ lengthProof: { pageRuntime: ['rt'] } }, 'source.lengthProof.pageRuntime: not with hooks.pick'],
        ];
        for (const [add, text] of cases) assert.ok(problems(recordOf({ ...base, ...add })).includes(text), `${text}: ${problems(recordOf({ ...base, ...add }))}`);
        assert.equal(problems(recordOf(base)), 'fix3: source.hooks.pick: unknown hook; registered: none');
        assert.equal(check3.idOnPageProves({ ...base, engine: 3, pageProof: { idOnPage: { path: 'id' } } }), false);
        assert.equal(check3.idOnPageProves({ engine: 3, pageProof: { idOnPage: { path: 'id' } } }), true);
    }
});

// ---- R2: hooks.extract refuses a script extract ------------------------------------------

test('R2: with hooks.extract, requests[i].extract from script is refused', () => {
    const rec = recordOf({ requests: [{ name: 'request', url: '{base}/t/{tmdb}', extract: { from: 'script', names: { play: 'PLAY' } } }],
        hooks: { extract: 'extractFixture' }, ...masterPick });
    assert.ok(problems(rec).includes('source.requests.0.extract: not with hooks.extract'), problems(rec));
});

// ---- R3: settings that work together run on the same side ---------------------------------

test('R3: sameTitle and titleSearch on different sides are refused; heal.redirectMove needs followMove on a server side', () => {
    const steps = { requests: [{ name: 'search', url: '{base}/s?q={title}', take: { id: 'id' } }, { name: 'detail', url: '{base}/d/{v.id}' }] };
    const split = recordOf({ ...steps, find: { titleSearch: { step: 'search', list: 'results', title: 'name' }, on: 'device' },
        pageProof: { sameTitle: {}, on: 'server' }, ...masterPick, pick: { item: '' } });
    const p = problems(split);
    assert.ok(p.includes('source.pageProof.sameTitle: needs find.titleSearch on the same side'), p);
    assert.ok(p.includes('source.find.titleSearch: needs pageProof.sameTitle on the same side'), p);
    const same = recordOf({ ...steps, find: { titleSearch: { step: 'search', list: 'results', title: 'name' }, on: 'server' },
        pageProof: { sameTitle: {}, on: 'server' }, ...masterPick, pick: { item: '' } }, { resolveOn: 'server' });
    assert.equal(problems(same), '');
    const heal = recordOf({ requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], hosts: { followMove: {}, on: 'device' }, heal: { redirectMove: {} }, ...masterPick });
    assert.ok(problems(heal).includes('source.heal.redirectMove: needs hosts.followMove on a side that includes the server'), problems(heal));
    const healOk = recordOf({ requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], hosts: { followMove: {}, on: 'both' }, heal: { redirectMove: {} }, ...masterPick });
    assert.equal(problems(healOk), '');
});

// ---- R4: followMove reads follow spec 3.4 ----------------------------------------------------

const postSource = (headers = {}) => ({ requests: [{ name: 'request', url: '{base}/search', method: 'POST', headers, body: { type: 'form', fields: { q: '{tmdb}' } } }],
    hosts: { followMove: {} }, ...masterPick });

test('R4: followMove 302 after POST on the same origin continues as GET with no body', async () => {
    js3._reset();
    const seen = [];
    const rows = await run(recordOf(postSource()), async (u, o) => {
        seen.push(`${o.method || 'GET'} ${u} ${o.body === undefined ? '-' : o.body} ${o.headers && o.headers['Content-Type'] ? 'ct' : 'noct'}`);
        if (u.endsWith('/search')) return answer(u, '', 302, { location: '/results?id=1' });
        if (u.includes('/results')) return answer(u, { id: '579974', url: 'https://cdn.fixsite.com/m.m3u8' });
        return answer(u, MASTER);
    });
    assert.equal(rows.length, 1);
    assert.deepEqual(seen.slice(0, 2), ['POST https://api.fixsite.com/search q=579974 ct', 'GET https://api.fixsite.com/results?id=1 - noct']);
});

test('R4: followMove 307 keeps method and body on the same origin; a body to a candidate origin is refused (EREDIRECTBODY)', async () => {
    js3._reset();
    const seen = [];
    const rows = await run(recordOf(postSource()), async (u, o) => {
        seen.push(`${o.method || 'GET'} ${u} ${o.body === undefined ? '-' : o.body}`);
        if (u.endsWith('/search')) return answer(u, '', 307, { location: '/search2' });
        if (u.endsWith('/search2')) return answer(u, { id: '579974', url: 'https://cdn.fixsite.com/m.m3u8' });
        return answer(u, MASTER);
    });
    assert.equal(rows.length, 1);
    assert.equal(seen[1], 'POST https://api.fixsite.com/search2 q=579974');
    js3._reset();
    const seen2 = [];
    const err = await errOf(run(recordOf(postSource()), async (u, o) => {
        seen2.push(u);
        if (u === 'https://api.fixsite.com/search') return answer(u, '', 307, { location: 'https://api.fixsite.net/search' });
        if (u.startsWith('https://cdn.')) return answer(u, MASTER);
        return answer(u, { id: '579974', url: 'https://cdn.fixsite.com/m.m3u8' });
    }));
    assert.ok(err, 'refused');
    assert.equal(err.code, 'EREDIRECTBODY', err.message);
    assert.deepEqual(seen2, ['https://api.fixsite.com/search']);
});

test('R4: followMove drops Cookie, Authorization, Proxy-Authorization and secret-filled headers on an origin change', async () => {
    // A validated step cannot hold Cookie (engine 2 header rule); the reader is called
    // directly so the drop is checked whatever the headers hold.
    const seen = [];
    // The real header fill runs (no api stub since wave 0): credential names and {secret.*} values are never re-filled.
    const s = { label: 'Fix3', signal: null, statuses: { notListed: [404], throttled: [429] }, run: { blocks: { followMove: true }, base: 'https://site.fixsite.com' },
        rec: { id: 'fix3', source: {} }, d: {}, secretValues: new Set(),
        read: async (u, o) => {
            seen.push({ u, h: o.headers || {} });
            if (u === 'https://site.fixsite.com/api') return answer(u, '', 301, { location: 'https://site.fixsite.net/api' });
            return answer(u, '{}');
        } };
    const st = { lookup: (n) => (n === 'base' ? 'https://site.fixsite.com' : null) };
    const step = { name: 'search', headers: { Referer: '{base}/', 'X-Key': '{secret.k}', Cookie: 'cf=1', Authorization: 'a', 'Proxy-Authorization': 'p' } };
    await js3.stepRead(s, st, step, { url: 'https://site.fixsite.com/api', method: 'GET', headers: { Cookie: 'cf=1', Referer: 'https://site.fixsite.com/', 'X-Key': 'secret-value' } });
    assert.equal(seen.length, 2);
    assert.equal(seen[1].u, 'https://site.fixsite.net/api');
    assert.deepEqual(seen[1].h, { Referer: 'https://site.fixsite.net/' });
});

// ---- R5: admin undo of a stored move --------------------------------------------------------

const moveSource = (pick = { item: '', titleId: 'id' }) => ({ requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], hosts: { followMove: {} }, heal: { redirectMove: {} },
    output: 'master', pick, fields: { url: 'url' } });
const moveRead = (seen, body = (u) => ({ id: u.split('/').pop(), url: 'https://cdn.fixsite.com/m.m3u8' }), variantSec = null) => async (u) => {
    seen.push(u);
    if (u.startsWith('https://api.fixsite.com/t/')) return answer(u, '', 301, { location: u.replace('fixsite.com', 'fixsite.net') });
    if (u.startsWith('https://api.fixsite.net/t/')) return answer(u, body(u));
    if (u.endsWith('/720/index.m3u8')) return variantSec ? answer(u, VARIANT(variantSec)) : answer(u, '', 404);
    return answer(u, MASTER);
};

test('R5: store answering false clears the in-memory move; with heal on the next title starts from getBase', async () => {
    js3._reset();
    const seen = [];
    const o = { storeBase: () => false, baseOf: (id, seed) => seed };
    const err = await errOf(run(recordOf(moveSource()), moveRead(seen), o));
    assert.match(String(err && err.message), /move to api\.fixsite\.net refused: the value was undone by an admin/);
    assert.equal(js3._state.get('fix3').moved, null);
    seen.length = 0;
    await errOf(run(recordOf(moveSource()), moveRead(seen), o, '100'));
    assert.equal(seen[0], 'https://api.fixsite.com/t/100');
});

test('R5: with heal on, a kept move in memory never beats getBase', async () => {
    js3._reset();
    const seen = [];
    await run(recordOf(moveSource()), moveRead(seen), { storeBase: () => true });
    seen.length = 0;
    // The admin undid the move between titles: getBase now gives the seed.
    await run(recordOf(moveSource()), moveRead(seen), { storeBase: () => true, baseOf: (id, seed) => seed }, '100');
    assert.equal(seen[0], 'https://api.fixsite.com/t/100');
});

// ---- R6: a move is kept only with proof ----------------------------------------------------

test('R6: a move with no id proof and an unknown length serves this title only', async () => {
    js3._reset();
    const stored = [];
    const seen = [];
    const rows = await run(recordOf(moveSource({ item: '' })), moveRead(seen, () => ({ url: 'https://cdn.fixsite.com/m.m3u8' })), { storeBase: (...a) => { stored.push(a); return true; } });
    assert.equal(rows.length, 1);
    assert.deepEqual(stored, []);
    assert.equal(js3._state.get('fix3').moved, null);
});

test('R6: a shorter copy does not keep the move; a full length does', async () => {
    js3._reset();
    const stored = [];
    const o = { runtime: 150, storeBase: (...a) => { stored.push(a); return true; } };
    const body = () => ({ url: 'https://cdn.fixsite.com/m.m3u8' });
    const short = await run(recordOf(moveSource({ item: '' })), moveRead([], body, 100 * 60), o);
    assert.equal(short.length, 1);
    assert.deepEqual(stored, []);
    js3._reset();
    const full = await run(recordOf(moveSource({ item: '' })), moveRead([], body, 150 * 60), o);
    assert.equal(full.length, 1);
    assert.deepEqual(stored.map((a) => a.slice(0, 3)), [['fix3', 'base', 'https://api.fixsite.net']]);
    js3._reset();
    stored.length = 0;
    await run(recordOf(moveSource()), moveRead([]), o);
    assert.deepEqual(stored.map((a) => a.slice(0, 3)), [['fix3', 'base', 'https://api.fixsite.net']], 'id proof keeps it');
});

// ---- R7, R17: relay host marks -------------------------------------------------------------

const relaySource = (extra = {}) => ({ requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], hosts: { relays: { list: ['https://relay.fixcdn.org'] } },
    ...masterPick, ...extra });

test('R7: our own abort never marks a host bad; the next host is asked', async () => {
    js3._reset();
    const rows = await run(recordOf(relaySource(), { checks: { runtime: false } }), async (u) => {
        if (u.includes('/t/')) return answer(u, { id: '579974', url: 'https://cdn.fixcdn.com/m.m3u8' });
        if (u.startsWith('https://cdn.fixcdn.com/')) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError', type: 'aborted' });
        return answer(u, MASTER);
    });
    assert.equal(rows.length, 1);
    assert.deepEqual([...js3._state.get('fix3').relay.bad.keys()], []);
});

test('R7: a network error and a non-playlist answer still mark the host', async () => {
    js3._reset();
    await run(recordOf(relaySource(), { checks: { runtime: false } }), async (u) => {
        if (u.includes('/t/')) return answer(u, { id: '579974', url: 'https://cdn.fixcdn.com/m.m3u8' });
        if (u.startsWith('https://cdn.fixcdn.com/')) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        return answer(u, MASTER);
    });
    assert.deepEqual([...js3._state.get('fix3').relay.bad.keys()], ['https://cdn.fixcdn.com']);
});

test('R17: a relay host 503 is not a throttle even when statuses.throttled lists it: marked for badHostMs, next host asked', async () => {
    js3._reset();
    const rows = await run(recordOf(relaySource({ statuses: { throttled: [429, 503] } }), { checks: { runtime: false } }), async (u) => {
        if (u.includes('/t/')) return answer(u, { id: '579974', url: 'https://cdn.fixcdn.com/m.m3u8' });
        if (u.startsWith('https://cdn.fixcdn.com/')) return answer(u, 'busy', 503, { retryAfter: 5 });
        return answer(u, MASTER);
    });
    assert.equal(rows.length, 1);
    const left = js3._state.get('fix3').relay.bad.get('https://cdn.fixcdn.com') - Date.now();
    assert.ok(left > 43000000, `badHostMs, not Retry-After: ${left}`);
});

test('R17: a relay host literal 429 marks it for min(retryAfter, 86400) s and stops that master', async () => {
    js3._reset();
    const seen = [];
    const err = await errOf(run(recordOf(relaySource(), { checks: { runtime: false } }), async (u) => {
        seen.push(u);
        if (u.includes('/t/')) return answer(u, { id: '579974', url: 'https://cdn.fixcdn.com/m.m3u8' });
        if (u.startsWith('https://cdn.fixcdn.com/')) return answer(u, 'slow down', 429, { retryAfter: 90 });
        return answer(u, MASTER);
    }));
    assert.equal(err && err.status, 429);
    assert.equal(err.throttleScope, undefined);
    assert.equal(seen.some((u) => u.startsWith('https://relay.fixcdn.org')), false);
    const left = js3._state.get('fix3').relay.bad.get('https://cdn.fixcdn.com') - Date.now();
    assert.ok(left > 85000 && left <= 90000, String(left));
});

// ---- R8: a repeat mark keeps the later end (Node already did; this pins it) ------------------

test('R8: a repeat bad-host mark or cool-down keeps the later end time', () => {
    const st = relayHosts.newState();
    relayHosts.markBad(st, 'https://h.example', 86400000, 1000);
    relayHosts.markBad(st, 'https://h.example', 60000, 2000);
    assert.equal(st.bad.get('https://h.example'), 86401000);
    const s = { now: 0, run: { startBase: 'https://api.fixsite.com', base: 'https://api.fixsite.com', moved: null, state: { cool: new Map() }, blocks: { coolDown: { maxSec: 86400 } } } };
    js3.coolDownSet(s, 'https://api.fixsite.com/x', { retryAfter: 3600 });
    js3.coolDownSet(s, 'https://api.fixsite.com/x', { retryAfter: 5 });
    assert.equal(s.run.state.cool.get('https://api.fixsite.com'), 3600000);
});

// ---- R9: hedge cancels losers ----------------------------------------------------------------

test('R9: hedge aborts every loser once a winner is taken; a loser makes no further request and is not partial', async () => {
    js3._reset();
    const seen = [];
    const signals = [];
    let returned = false;
    const delay = (ms, signal) => new Promise((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
    });
    const src = { requests: [{ name: 'request', url: '{base}/t/{tmdb}/{v.src}' }], sources: { mode: 'hedge', afterMs: 100, askEach: { as: 'src', list: ['a', 'b'], fromStep: 'request' } },
        ...masterPick };
    const rows = await run(recordOf(src, { checks: { runtime: false } }), async (u, o) => {
        seen.push({ u, after: returned });
        if (u.endsWith('/a')) { await delay(150, o.signal); return answer(u, { id: '579974', url: 'https://cdn.fixsite.com/a.m3u8' }); }
        if (u.endsWith('/b')) { signals.push(o.signal); await delay(250, o.signal); return answer(u, { id: '579974', url: 'https://cdn.fixsite.com/b.m3u8' }); }
        return answer(u, MASTER);
    });
    returned = true;
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(rows.map((r) => r.url), ['https://cdn.fixsite.com/a.m3u8']);
    assert.equal(rows.upstreamError, undefined, 'a cancelled loser is not partial');
    assert.equal(signals.length, 1);
    assert.equal(signals[0] && signals[0].aborted, true, 'the loser read was aborted');
    assert.deepEqual(seen.filter((x) => x.after).map((x) => x.u), [], 'no request after the title returned');
    assert.equal(seen.some((x) => x.u.endsWith('/b.m3u8')), false);
});

// ---- R10: find.retry never on the subtitle request ------------------------------------------

test('R10: find.retry does not repeat the subtitle request', async () => {
    js3._reset();
    const seen = [];
    const src = { requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], find: { retry: { on: 'reset', times: 3, delayMs: 0 } },
        subtitles: { list: 'subs', url: ['f'], language: ['l'], request: { url: '{base}/subs/{tmdb}' } }, ...masterPick };
    const rows = await run(recordOf(src, { checks: { runtime: false } }), async (u) => {
        seen.push(u);
        if (u.includes('/subs/')) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        if (u.includes('/t/')) return answer(u, { id: '579974', url: 'https://cdn.fixsite.com/m.m3u8' });
        return answer(u, MASTER);
    });
    assert.equal(rows.length, 1);
    assert.equal(seen.filter((u) => u.includes('/subs/')).length, 1);
});

// ---- R11, R12: sealedPage label and yielding work proof --------------------------------------

test('R11: decode hook errors carry the record label, never a site name; the old code keeps its texts', async () => {
    const fn = hooks.getBlock('decode', 'sealedPage');
    const plainNone = { play: { ok: true, item: { tmdb_id: 1 }, streams: [] } };
    const badK = { play: { ok: true, item: { tmdb_id: 1 }, streams: [{ m3u8_url: '' }], k: { v: 9 } } };
    const noSecret = { play: { ok: true, item: { tmdb_id: 1 }, streams: [{ m3u8_url: '' }], k: hc2._encrypt([[['p', 'item', 'video_url'], 'https://cdn.fix.example/m.m3u8']], 'a'.repeat(64)) } };
    const msg = async (root) => { try { await fn(root, { label: 'Fix3' }); return 'no error'; } catch (e) { return e.message; } };
    assert.equal(await msg(plainNone), 'Fix3 player has no supported public HLS source');
    assert.equal(await msg(badK), 'Fix3 payload version 9 unsupported');
    assert.equal(await msg(noSecret), 'Fix3 seal secret rejected: no valid secret configured');
    for (const m of [await msg(plainNone), await msg(badK), await msg(noSecret)]) assert.doesNotMatch(m, /HubCloud/);
    assert.throws(() => hc2.decode({ v: 9 }, []), /^Error: HubCloud payload version 9 unsupported$/);
});

test('R12: the sealedPage work proof yields to the event loop and stops on the title signal', async () => {
    hc2._resetMemo();
    const fn = hooks.getBlock('decode', 'sealedPage');
    const k = { v: 2, s: 'abc', c: 'f'.repeat(64), m: 1000000, b: Buffer.from('x').toString('base64') };
    const root = { play: { ok: true, item: { tmdb_id: 1 }, streams: [{ m3u8_url: '' }], k } };
    const ctl = new AbortController();
    let ticks = 0;
    const tick = setInterval(() => { ticks++; }, 5);
    setTimeout(() => ctl.abort(), 50);
    const t0 = Date.now();
    let err = null;
    try { await fn(root, { label: 'Fix3', signal: ctl.signal, secretNames: ['s'], secret: () => 'b'.repeat(64) }); } catch (e) { err = e; } finally { clearInterval(tick); }
    const ms = Date.now() - t0;
    assert.ok(err, 'stopped');
    assert.equal(err.name, 'AbortError', err.message);
    assert.ok(ticks > 0, `timer ticks during the work: ${ticks}`);
    assert.ok(ms < 400, `stopped soon after the abort: ${ms} ms`);
});

test('R12: the yielding work proof keeps its result and its limit', async () => {
    hc2._resetMemo();
    const SECRET = 'b'.repeat(64);
    const k = hc2._encrypt([[['p', 'item', 'video_url'], 'https://cdn.fix.example/m.m3u8']], SECRET, { n: 23456, m: 30000 });
    const fn = hooks.getBlock('decode', 'sealedPage');
    const root = { play: { ok: true, item: { tmdb_id: 1 }, streams: [{ m3u8_url: '' }], k } };
    const ctx = { label: 'Fix3', secretNames: ['s'], secret: () => SECRET };
    const out = await fn(root, ctx);
    assert.deepEqual(out.value.sources.map((x) => x.url), ['https://cdn.fix.example/m.m3u8']);
    hc2._resetMemo();
    await assert.rejects(Promise.resolve().then(() => fn(root, { ...ctx, maxIterations: 20000 })), /^Error: Fix3 proof of work not found$/);
});

// ---- R13: script extract takes the first assignment -------------------------------------------

test('R13: script extract skips ==, ===, !=, <=, >=, => and takes the first assignment', () => {
    assert.deepEqual(scriptValue('if (window.X == "a") {} window.X = {"a":1};', 'X'), { a: 1 });
    assert.equal(scriptValue('window.X === 1 && go(); window.X = "s";', 'X'), 's');
    assert.equal(scriptValue('window.X = "first"; window.X = "second";', 'X'), 'first');
    assert.equal(scriptValue('window.X => 1', 'X'), undefined);
});

// ---- R14: titleSearch log names the pass --------------------------------------------------------

test('R14: the titleSearch match log ends "by pass <n>"', async () => {
    js3._reset();
    logs.length = 0;
    const src = { requests: [{ name: 'search', url: '{base}/s?q={title}', take: { id: 'id' } }, { name: 'detail', url: '{base}/d/{v.id}' }],
        find: { titleSearch: { step: 'search', list: 'results', title: 'name' } }, pageProof: { sameTitle: {} }, output: 'master', pick: { item: '' }, fields: { url: 'url' } };
    await run(recordOf(src, { checks: { runtime: true } }), async (u) => {
        if (u.includes('/s?')) return answer(u, { results: [{ name: 'Leon', id: 'n' }, { name: 'Leo', id: 'x' }] });
        if (u.includes('/d/')) return answer(u, { url: 'https://cdn.fixsite.com/m.m3u8' });
        return answer(u, MASTER);
    });
    assert.ok(logs.some((l) => /same title "Leo" by pass 1$/.test(l)), logs.join('\n'));
});

// ---- R15: find.retry repeats the whole request ---------------------------------------------------

test('R15: find.retry repeats the whole request from the step URL, redirect chain included', async () => {
    js3._reset();
    const seen = [];
    let resets = 0;
    const src = { requests: [{ name: 'request', url: '{base}/api/{tmdb}' }], find: { retry: { on: 'reset', times: 1, delayMs: 0 } }, hosts: { followMove: {} }, ...masterPick };
    const rows = await run(recordOf(src, { checks: { runtime: false } }), async (u) => {
        seen.push(new URL(u).pathname);
        if (u.includes('/api/')) return answer(u, '', 302, { location: '/next' });
        if (u.endsWith('/next')) {
            if (resets++ === 0) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
            return answer(u, { id: '579974', url: 'https://cdn.fixsite.com/m.m3u8' });
        }
        return answer(u, MASTER);
    });
    assert.equal(rows.length, 1);
    assert.deepEqual(seen.slice(0, 4), ['/api/579974', '/next', '/api/579974', '/next']);
});

// ---- R18: any not-listed status from a candidate is an error --------------------------------------

test('R18: a move candidate answering a not-listed status (410) is an error, never not listed', async () => {
    js3._reset();
    const src = { requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], hosts: { followMove: {} }, statuses: { notListed: [404, 410] }, ...masterPick };
    const err = await errOf(run(recordOf(src), async (u) => {
        if (u.startsWith('https://api.fixsite.com/')) return answer(u, '', 301, { location: u.replace('fixsite.com', 'fixsite.net') });
        return answer(u, 'gone', 410);
    }));
    assert.ok(err, 'error, not not listed');
    assert.equal(err.status, 410);
    assert.equal(err.message, 'Fix3 request HTTP 410');
});

// ---- R19, R20: relays from an answer -------------------------------------------------------------

test('R19: relays are filtered before the cut: 16 bad values then a good origin keeps the good one', () => {
    const bad = Array.from({ length: 16 }, (_, i) => `http://bad${i}.example`);
    assert.deepEqual(relayHosts.relayOrigins([...bad, 'https://good.example'], 3), ['https://good.example']);
    assert.deepEqual(relayHosts.relayOrigins(['https://a.example', 'https://a.example/', 'https://b.example', 'https://c.example', 'https://d.example'], 3),
        ['https://a.example', 'https://b.example', 'https://c.example']);
});

test('R20: a relay origin passes the lexical public-host check: no IP, .lan, .local, .internal, .home, .localhost, single label', () => {
    const bad = ['https://cdn.home.lan', 'https://x.local', 'https://x.internal', 'https://box.home', 'https://a.localhost', 'https://1.2.3.4', 'https://[::1]', 'https://single'];
    assert.deepEqual(relayHosts.relayOrigins([...bad, 'https://ok.example'], 4), ['https://ok.example']);
    const listRec = recordOf({ requests: [{ name: 'request', url: '{base}/t/{tmdb}' }], hosts: { relays: { list: ['https://cdn.home.lan'] } }, ...masterPick });
    assert.ok(problems(listRec).includes('source.hosts.relays.list: 1 to 4 https origins with no path'), problems(listRec));
});

// ---- R21: a served servers entry never takes over a built-in host ------------------------------

test('R21: serviceFor matches built-in owners first; a served entry only adds hosts', () => {
    const path = require('path');
    const cfgPath = require.resolve(path.join(__dirname, '../lib/selfheal/config'));
    const linkedPath = require.resolve(path.join(__dirname, '../lib/mmhub/linkedResolver'));
    const pagePath = require.resolve(path.join(__dirname, '../lib/mmhub/page'));
    const keep = { cfg: require.cache[cfgPath], linked: require.cache[linkedPath], page: require.cache[pagePath] };
    let live = null;
    try {
        require.cache[cfgPath] = { id: cfgPath, filename: cfgPath, loaded: true, exports: { cfg: (p, f, fb) => ((p === 'mmhub' && f === 'servers' && live) ? live : fb) } };
        delete require.cache[linkedPath]; delete require.cache[pagePath];
        const { serviceFor } = require('../lib/mmhub/linkedResolver');
        live = [{ name: '^vidrift$', hosts: ['vidbolt.xyz'], extractor: 'vidrift' }];
        assert.equal(serviceFor('https://vidbolt.xyz/e/1', ''), 'multimovies');
        live = [{ name: '^vid', hosts: [], extractor: 'vidout' }];
        assert.equal(serviceFor('https://new.example/x', 'VidBolt'), 'multimovies');
        assert.equal(serviceFor('https://embed.vidrift.net/a', ''), 'vidrift');
        live = [{ name: '^cdn$', hosts: ['new.example'], extractor: 'multimovies' }];
        assert.equal(serviceFor('https://new.example/x', ''), 'multimovies', 'a new host is added');
        live = null;
        assert.equal(serviceFor('https://vidout.pages.dev/x', ''), 'vidout');
        assert.equal(serviceFor('https://new.example/x', 'hubcloud'), null);
    } finally {
        if (keep.cfg) require.cache[cfgPath] = keep.cfg; else delete require.cache[cfgPath];
        if (keep.linked) require.cache[linkedPath] = keep.linked; else delete require.cache[linkedPath];
        if (keep.page) require.cache[pagePath] = keep.page; else delete require.cache[pagePath];
    }
});
