'use strict';
// Wave 1 gate 2 (2026-12-27): the hubcloud record asks master hosts and retries the
// player page as live 085ebe6 providers/hubcloud.js did.
//   find.retry.per 'hop': a reset retries only the redirect hop that reset (old read() loop).
//   hosts.timeoutMarksBad: a host that hit the step time limit is skipped for badHostMs
//     (old fetchPublic aborted one read at 10 s and readMaster marked the host bad).
//   sources.failedError 'generic': no row and every master failed gives
//     "<label> has no verified playable source" with no status (old source loop).
// The same scenarios ran against the true 085ebe6 file: S/moves/wave1/relay/relaycmp.js.
const test = require('node:test');
const assert = require('node:assert/strict');

const jsonSource = require('../providers/types/json-source');
const records = require('../lib/providers/records');
const v2 = require('../lib/mmhub/hubcloudV2');

const quiet = async (fn) => { const l = console.log; const w = console.warn; console.log = () => {}; console.warn = () => {}; try { return await fn(); } finally { console.log = l; console.warn = w; } };
const reset = () => require('../providers/types/jsonSourceBlocks')._reset();

const PRIMARY = 'https://primary.example.com';
const R1 = 'https://relay-one.example.com';
const R2 = 'https://relay-two.example.com';
const R3 = 'https://relay-three.example.com';
const MPATH = '/range/tok.js?e=1';
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="te",URI="audio-te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x536,AUDIO="a"\n720.m3u8\n';
const MEDIA = '#EXTM3U\n#EXTINF:9000,\ns.ts\n#EXT-X-ENDLIST\n';
const HANG = 'hang';

function page() {
    const secret = records.get('hubcloud').config.sealSecrets[0];
    const k = v2._encrypt([[['p', 'streams', 0, 'm3u8_url'], PRIMARY + MPATH], [['p', 'item', 'video_url'], PRIMARY + MPATH],
        [['p', 'rv'], [R1, R2, R3, 'https://relay-four.example.com']]], secret, { n: 4321 });
    const item = { tmdb_id: 1709391, imdb_id: 'tt39390582', runtime_minutes: 150, video_url: '' };
    return `<script>window.__PA_SEAL_KEY__="public-page-key";window.__PA_PLAY__=${JSON.stringify({ ok: true, item, streams: [{ m3u8_url: '', label: 'Hindi' }], k })};</script>`;
}

/** One engine for the hubcloud record; each call gives master answers by origin (absent: a playlist). */
function hubcloud(limits) {
    const log = [];
    let answers = {};
    const read = async (url, o = {}) => {
        const u = new URL(url);
        const master = u.pathname === '/range/tok.js';
        if (master) log.push({ host: u.origin, timeoutMs: o.timeoutMs });
        if (u.origin === 'https://hdplay4u.net') return { url, status: 200, text: page(), retryAfter: null };
        const a = master ? answers[u.origin] : null;
        if (a === HANG) {
            await new Promise((resolve, reject) => {
                const t = setTimeout(() => reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'AbortError', stepTimeout: true })), o.timeoutMs);
                if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(t); reject(o.signal.reason); }, { once: true });
            });
        }
        if (a) return { url, retryAfter: null, ...a };
        return { url, status: 200, text: master ? MASTER : MEDIA, retryAfter: null };
    };
    const deps = { read, imdbOf: async () => 'tt39390582', runtimeMinutes: async () => null, now: () => Date.now(),
        cachedTags: () => undefined, probeLater: () => {}, healValue: (id, field, fallback) => fallback };
    const engine = jsonSource.create(records.get('hubcloud'), { deps, trial: true, ...(limits ? { limits } : {}) });
    return async (given) => {
        answers = given; log.length = 0;
        const out = await quiet(() => engine.resolveTitle('1709391', 'movie', null, null).then((rows) => ({ rows }), (e) => ({ e })));
        return { ...out, order: log.map((x) => x.host), timeouts: log.map((x) => x.timeoutMs) };
    };
}

test('hubcloud masters: primary then each relay in page order, 10 s each, the first playlist wins (085ebe6 readMaster)', async () => {
    reset();
    const call = hubcloud();
    const a = await call({ [PRIMARY]: { status: 200, text: '<html>x</html>' }, [R1]: { status: 404, text: '' } });
    assert.equal(a.e, undefined, a.e && a.e.message);
    assert.deepEqual(a.order, [PRIMARY, R1, R2]);
    assert.deepEqual(a.timeouts, [10000, 10000, 10000]);
    assert.equal(a.rows[0].url, R2 + MPATH);
});

test('hubcloud masters: every host fails gives "no verified playable source" with no status, after 4 hosts (085ebe6)', async () => {
    reset();
    const call = hubcloud();
    const a = await call({ [PRIMARY]: { status: 403, text: '' }, [R1]: { status: 500, text: '' }, [R2]: { status: 404, text: '' }, [R3]: { status: 200, text: '' } });
    assert.deepEqual(a.order, [PRIMARY, R1, R2, R3]);
    assert.ok(a.e, 'throws');
    assert.equal(a.e.message, 'HubCloud has no verified playable source');
    assert.equal(a.e.status, undefined);
    reset();
    const b = await call({ [PRIMARY]: { status: 404, text: '' }, [R1]: { status: 404, text: '' }, [R2]: { status: 404, text: '' }, [R3]: { status: 404, text: '' } });
    assert.equal(b.e.message, 'HubCloud has no verified playable source');
    assert.equal(b.e.status, undefined, 'the last host 404 is not the title answer');
});

test('hubcloud masters: a relay 429 stops the relays and is the answer (085ebe6 quotaError, host scope)', async () => {
    reset();
    const call = hubcloud();
    const a = await call({ [PRIMARY]: { status: 500, text: '' }, [R1]: { status: 429, text: '', retryAfter: '30' } });
    assert.deepEqual(a.order, [PRIMARY, R1]);
    assert.equal(a.e.status, 429);
    assert.equal(a.e.host, R1);
    assert.equal(a.e.retryAfter, 30);
    assert.equal(a.e.throttleScope, undefined);
});

test('hubcloud masters: a host that hit the step time limit is skipped on the next title (085ebe6 marked it bad)', async () => {
    reset();
    const call = hubcloud({ budgetMs: 3000, stepTimeoutMs: 200 });
    const a = await call({ [PRIMARY]: HANG });
    assert.equal(a.e, undefined, a.e && a.e.message);
    assert.deepEqual(a.order, [PRIMARY, R1]);
    assert.equal(a.rows[0].url, R1 + MPATH);
    // Next title: relay-one worked last and goes first; the timed-out primary is skipped.
    const b = await call({ [R1]: { status: 500, text: '' } });
    assert.deepEqual(b.order, [R1, R2]);
    assert.equal(b.rows[0].url, R2 + MPATH);
});

test('hubcloud masters: the title budget ending marks no host', async () => {
    reset();
    const call = hubcloud({ budgetMs: 1000, stepTimeoutMs: 5000 });
    const a = await call({ [PRIMARY]: HANG });
    assert.ok(a.e, 'throws');
    assert.deepEqual(a.order, [PRIMARY]);
    const b = await call({});
    assert.deepEqual(b.order, [PRIMARY], 'the primary is asked first again');
});

test('hubcloud record: the reset retry is per hop, timeouts mark hosts, a failed title is the generic error', () => {
    const src = records.get('hubcloud').source;
    assert.deepEqual(src.find.retry, { on: 'reset', times: 3, delayMs: 100, per: 'hop' });
    assert.equal(src.hosts.timeoutMarksBad, true);
    assert.equal(src.sources.failedError, 'generic');
});

// breakingbad-s1e1~reset@5 (gate 2 run 3): the series page redirects once; the second
// page resets. 085ebe6 retried only that page (3 more tries): 5 page requests, not 8.
test('hubcloud series page: a reset on the redirected page retries that page only (085ebe6 read loop)', async () => {
    reset();
    const pages = [];
    const FIRST = 'https://hdplay4u.net/series/tmdb-tv-1396/s-1/ep-1?embed=1';
    const SECOND = 'https://hdplay4u.net/series/tt0903747/s-01/ep-01';
    const read = async (url, o = {}) => {
        pages.push(url);
        if (url === FIRST) return { url, status: 302, location: SECOND, text: '', retryAfter: null };
        if (url === SECOND) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
        throw new Error(`unexpected ${url} ${o.followRedirects}`);
    };
    const deps = { read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(),
        cachedTags: () => undefined, probeLater: () => {}, healValue: (id, field, fallback) => fallback };
    const engine = jsonSource.create(records.get('hubcloud'), { deps, trial: true });
    const out = await quiet(() => engine.resolveTitle('1396', 'tv', 1, 1).then((rows) => ({ rows }), (e) => ({ e })));
    assert.ok(out.e, 'throws');
    assert.equal(out.e.code || (out.e.cause && out.e.cause.code), 'ECONNRESET');
    assert.deepEqual(pages, [FIRST, SECOND, SECOND, SECOND, SECOND]);
});
