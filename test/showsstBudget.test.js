'use strict';
// Measured 2026-12-23 05:37Z from VM1, title 1619638 (not in the catalogue):
// asked one after another, s4 883 ms, s1 217 ms, s3 10154 ms, s2 8963 ms,
// default 10135 ms, all {"source":null}: 30.4 s, past the 20 s provider
// deadline. Asked together the same five took 10.4 s. A miss must resolve
// inside the deadline, in the learned order, and "not listed" only when every
// source answered an explicit null.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const realFetch = global.fetch;
const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom')]);
const ENV = ['SHOWSST_BUDGET_MS', 'SHOWSST_HEDGE_MS', 'SHOWSST_API_BASE', 'SHOWSST_ORIGIN'];
let saved;

function load() {
    delete require.cache[require.resolve('../providers/showsst')];
    return require('../providers/showsst');
}
function book(order) {
    const log = { ok: [], fail: [] };
    return { log, order: () => order.map((x) => (x === 'default' ? null : x)), ok: (_p, v) => log.ok.push(v), fail: (_p, v, why) => log.fail.push(`${v}:${why}`) };
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const answer = (label) => ({ source: { label, url: `https://frame.example/api?d=${label}`, qualities: [{ quality: '1080p', codec: 'h264', url: `https://frame.example/api?d=${label}1080` }] } });
const srcOf = (url) => new URL(url).searchParams.get('sources') || 'default';
const wait = (ms, signal) => new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason || new Error('aborted')); }, { once: true });
});
// plan: source -> { ms, body | status | hang }
function stub(plan) {
    const asked = [];
    global.fetch = async (url, opts = {}) => {
        const u = new URL(url);
        if (u.hostname === 'frame.example') return new Response(MP4_HEAD, { status: 206, headers: { 'content-type': 'video/mp4' } });
        // An answer without subtitles also asks the subtitle service (2026-12-23): not a source.
        if (u.pathname.startsWith('/subtitles/')) return json({ error: 'no subtitles found' }, 404);
        const src = srcOf(url);asked.push(src);
        const p = plan[src];
        if (p.hang) { await wait(60_000, opts.signal); }
        await wait(p.ms || 0, opts.signal);
        if (p.status) return json({ error: 'x' }, p.status);
        return json(p.body);
    };
    return asked;
}

beforeEach(() => { saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]])); for (const k of ENV) delete process.env[k]; });
afterEach(() => { global.fetch = realFetch; for (const k of ENV) { if (saved[k] == null) delete process.env[k]; else process.env[k] = saved[k]; } });

test('a title no source carries resolves at the slowest source, not the sum', async () => {
    const s = load();const b = book(['s4', 's1', 's3', 's2', 'default']);s._setVariants(b);
    const asked = stub({ s4: { ms: 50, body: { source: null } }, s1: { ms: 20, body: { source: null } },
        s3: { ms: 400, body: { source: null } }, s2: { ms: 400, body: { source: null } }, default: { ms: 400, body: { source: null } } });
    const t0 = Date.now();
    const rows = await s.getShowsstStreams('1619638', 'movie');
    const took = Date.now() - t0;
    assert.equal(rows.length, 0);
    assert.equal(rows.notListed, true);
    assert.deepEqual([...asked].sort(), ['default', 's1', 's2', 's3', 's4']);
    assert.ok(took < 900, `took ${took} ms (sequential would be >= 1270)`);
    assert.deepEqual(b.log.fail, []);
});

test('the total budget ends a hung source; the result is not "not listed"', async () => {
    process.env.SHOWSST_BUDGET_MS = '400';
    const s = load();const b = book(['s4', 's1', 's3', 's2', 'default']);s._setVariants(b);
    stub({ s4: { body: { source: null } }, s1: { body: { source: null } }, s3: { hang: true },
        s2: { body: { source: null } }, default: { body: { source: null } } });
    const t0 = Date.now();
    const rows = await s.getShowsstStreams('1619638', 'movie');
    const took = Date.now() - t0;
    assert.equal(rows.length, 0);
    assert.notEqual(rows.notListed, true);
    assert.ok(took < 1500, `took ${took} ms`);
    // Our own budget cut is not the source's failure.
    assert.ok(!b.log.fail.some((f) => f.startsWith('s3:')), b.log.fail.join('; '));
});

test('a source that errors keeps the miss from being "not listed"', async () => {
    const s = load();s._setVariants(book(['s4', 's1', 's3', 's2', 'default']));
    stub({ s4: { body: { source: null } }, s1: { status: 500 }, s3: { body: { source: null } },
        s2: { body: { source: null } }, default: { body: { source: null } } });
    const rows = await s.getShowsstStreams('1619638', 'movie');
    assert.equal(rows.length, 0);
    assert.notEqual(rows.notListed, true);
});

test('the learned order still wins when a later source answers first', async () => {
    process.env.SHOWSST_HEDGE_MS = '50';
    const s = load();const b = book(['s4', 's1', 's3', 's2', 'default']);s._setVariants(b);
    stub({ s4: { ms: 300, body: answer('Obsidian') }, s1: { ms: 10, body: answer('Bloodstone') },
        s3: { body: { source: null } }, s2: { body: { source: null } }, default: { body: { source: null } } });
    const rows = await s.getShowsstStreams('27205', 'movie');
    assert.ok(rows.length >= 1);
    assert.match(rows[0].title, /Obsidian/);
    assert.equal(rows[0].variant, 's4');
    assert.deepEqual(b.log.ok, ['s4']);
});

test('a learned order with s1 first takes s1', async () => {
    const s = load();s._setVariants(book(['s1', 's4', 's3', 's2', 'default']));
    stub({ s4: { body: answer('Obsidian') }, s1: { body: answer('Bloodstone') },
        s3: { body: { source: null } }, s2: { body: { source: null } }, default: { body: { source: null } } });
    const rows = await s.getShowsstStreams('27205', 'movie');
    assert.match(rows[0].title, /Bloodstone/);
});

test('a fast answer from the first source asks no other source', async () => {
    const s = load();s._setVariants(book(['s4', 's1', 's3', 's2', 'default']));
    const asked = stub({ s4: { ms: 5, body: answer('Obsidian') }, s1: { body: answer('Bloodstone') },
        s3: { body: { source: null } }, s2: { body: { source: null } }, default: { body: { source: null } } });
    const rows = await s.getShowsstStreams('27205', 'movie');
    assert.match(rows[0].title, /Obsidian/);
    assert.deepEqual(asked, ['s4']);
});

test('an earlier null is still demoted when a later source answers', async () => {
    const s = load();const b = book(['s4', 's1', 's3', 's2', 'default']);s._setVariants(b);
    stub({ s4: { body: { source: null } }, s1: { ms: 30, body: answer('Bloodstone') },
        s3: { body: answer('Bloodstone') }, s2: { body: { source: null } }, default: { body: { source: null } } });
    const rows = await s.getShowsstStreams('27205', 'movie');
    assert.equal(rows[0].variant, 's1');
    assert.deepEqual(b.log.ok, ['s1']);
    assert.ok(b.log.fail.some((f) => f.startsWith('s4:null')), b.log.fail.join('; '));
});
