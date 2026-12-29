'use strict';
// Live check 21 (2026-12-29): VidBolt tv 224377 S1E2 logged MaxListenersExceededWarning, 11 abort listeners on
// one AbortSignal. Replay of the 114 VidBolt cases: each source a phased title asks with its own time limit
// (outlived, sources.mode phased) left one listener on the title signal until the title ended. A source that
// has ended takes its listener off, so a title with many sources stays under the limit.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const jsonSource = require('../providers/types/json-source');
const STEPS = require('../providers/types/jsonSourceSteps');
const books = require('../providers/types/jsonSourceBooks');
const J3 = require.resolve('../providers/types/jsonSourceBlocks');

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

// A phased run as the ask part runs it: every source may outlive the phase (outlive), the phase ends when all answered.
const PHASED = { name: 'phasedStub', owns: ['session'], checkKeys() {},
    settingsOf: (src) => (src.session ? {} : null),
    steps: {},
    runMode: { phased: async (s, ctx, runs) => {
        const results = new Array(runs.length);
        const promises = runs.map((run, i) => run(null, { outlive: 3000 }).then((rows) => { results[i] = { rows }; }, (e) => { results[i] = { e }; }));
        Promise.all(promises).then(() => ctx.phase.end('all answered'));
        await ctx.phase.ended;
        await Promise.all(promises);
        return require(J3).joinSources(s, results);
    } } };

test('a phased title with 12 sources leaves no abort listener behind per source (no MaxListenersExceededWarning)', async () => {
    const list = Array.from({ length: 12 }, (_, i) => `s${i}`);
    const srv = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        if (req.headers['x-host'] === 'media.example') { res.end(MASTER); return; }
        const [, , t, which] = u.pathname.split('/');
        setTimeout(() => res.end(JSON.stringify({ data: { id: t, sources: [{ url: `https://media.example/${t}/${which}.m3u8`, language: 'Telugu' }] } })), 30);
    });
    await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = srv.address().port;
    const read = async (url, o = {}) => {
        const u = new URL(url);
        const r = await fetch(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { headers: { ...(o.headers || {}), 'x-host': u.hostname }, signal: AbortSignal.any([AbortSignal.timeout(2500), ...(o.signal ? [o.signal] : [])]) });
        return { status: r.status, text: await r.text(), url };
    };
    const rec = { id: 'fx-listeners', label: 'fx-listeners', type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, playbackHeaders: {}, base: 'https://api.example', session: {},
            requests: [{ name: 'answer', url: { movie: '{base}/m/{tmdb}/{v.src}' } }],
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'sources', url: 'url', language: 'language' },
            sources: { mode: 'phased', askEach: { as: 'src', list, fromStep: 'answer' } } } };
    const deps = { read, imdbOf: async () => null, runtimeMinutes: async () => null, now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {} };

    // Live abort listeners per signal; the peak over the title.
    const live = new WeakMap(); let peak = 0;
    const add = EventTarget.prototype.addEventListener; const rem = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, o) {
        if (type === 'abort' && this instanceof AbortSignal && !this.aborted) {
            let m = live.get(this); if (!m) { m = new Set(); live.set(this, m); }
            m.add(fn); peak = Math.max(peak, m.size);
        }
        return add.call(this, type, fn, o);
    };
    EventTarget.prototype.removeEventListener = function (type, fn, o) {
        if (type === 'abort' && this instanceof AbortSignal) { const m = live.get(this); if (m) m.delete(fn); }
        return rem.call(this, type, fn, o);
    };
    const warnings = [];
    const onWarning = (w) => { if (w && w.name === 'MaxListenersExceededWarning') warnings.push(w.message); };
    process.on('warning', onWarning);
    const undo = STEPS._use([PHASED]);
    let rows;
    try {
        books._reset();
        rows = await quiet(() => jsonSource.create(rec, { deps }).resolveTitle('9300', 'movie'));
        await new Promise((ok) => setImmediate(ok));
    } finally {
        undo();
        EventTarget.prototype.addEventListener = add; EventTarget.prototype.removeEventListener = rem;
        process.off('warning', onWarning);
        await new Promise((ok) => srv.close(ok));
    }
    assert.equal(rows.length, 12, 'every source gave its row');
    assert.deepEqual(warnings, []);
    assert.ok(peak <= 10, `peak live abort listeners on one signal: ${peak}`);
});
