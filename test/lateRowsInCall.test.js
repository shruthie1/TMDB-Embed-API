'use strict';
// late.lateRows on a host that finishes in the call (lib/media/tagHost finishInCall: the web's own host).
// A cut source's late rows join this answer while the call still has time; one still running at the time
// limit leaves the answer partial (marked), never a silent loss. Nothing is kept for a later call. On the VM
// profile the book and carry run as before.
const test = require('node:test');
const assert = require('node:assert');
const tagHost = require('../lib/media/tagHost');
const late = require('../providers/types/steps/lateSteps');

const SERVERLESS = { persistentMemory: false, backgroundTimers: false, persistentFilesystem: false, childProcesses: false, longRunningRequests: false };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function books() {
    const m = new Map();
    const book = () => ({ get: (k) => m.get(k), set: (k, v) => m.set(k, v), delete: (k) => m.delete(k) });
    return { book, m };
}

function title(budgetMs = 900) {
    const s = { tag: '[t]', desc: 'movie 1', label: 'T', rec: { id: 'rec1' }, title: { type: 'movie', tmdbId: 1 }, startedAt: Date.now(), budgetMs };
    const b = books();
    const ctx = { trial: false, settings: { late: { keepMs: 60000, titlesMax: 10 } }, title: {}, books: b, sameConfig: () => true,
        masterDrops: () => [], returnedUrls: () => Promise.resolve([]) };
    return { s, ctx, b };
}
const row = (u, lang) => ({ url: `https://media.example/${u}.m3u8`, languages: [lang] });
const link = (u) => ({ url: `https://media.example/${u}.m3u8` });
const partial = (rows, why = 'T: 1 server(s) not heard: b') => Object.assign(rows, { upstreamError: why });

test('in the call: a cut source that answers in time adds its rows and heals the partial mark', async () => {
    const before = tagHost.useCapabilities(SERVERLESS);
    try {
        const { s, ctx, b } = title();
        await late.sourceDone(s, ctx, { value: 'a', ok: true, links: [link('a')] });
        await late.sourceDone(s, ctx, { value: 'b', ok: false, cut: true, error: new Error('cut'), links: [] });
        const done = wait(80).then(() => late.sourceDone(s, ctx, { value: 'b', ok: true, links: [link('b')], rows: [row('b', 'Telugu')], drops: [], late: true }));
        const out = await late.finishRows(s, ctx, partial([row('a', 'Hindi')]));
        await done;
        assert.deepEqual(out.map((r) => r.url), [row('a').url, row('b').url]);
        assert.deepEqual(out[1].languages, ['Telugu']);
        assert.ok(Object.prototype.hasOwnProperty.call(out, 'upstreamError') && out.upstreamError === undefined, 'partial mark not healed');
        assert.equal(b.m.size, 0, 'a row was kept for a later call');
    } finally { tagHost.useCapabilities(before); }
});

test('in the call: a cut source still running at the time limit leaves the answer partial; its late rows are not kept', async () => {
    const before = tagHost.useCapabilities(SERVERLESS);
    try {
        const { s, ctx, b } = title(800);
        await late.sourceDone(s, ctx, { value: 'b', ok: false, cut: true, error: new Error('cut'), links: [] });
        const t0 = Date.now();
        const out = await late.finishRows(s, ctx, partial([row('a', 'Hindi')]));
        assert.ok(Date.now() - t0 < 700, 'waited past the title budget');
        assert.equal(out.length, 1);
        assert.match(out.upstreamError, /not heard/);
        await late.sourceDone(s, ctx, { value: 'b', ok: true, links: [link('b')], rows: [row('b', 'Telugu')], drops: [], late: true });
        assert.equal(b.m.size, 0, 'a row was kept for a later call');
        // A later call of the same title carries nothing.
        const next = title(800);
        next.ctx.books = ctx.books;
        await late.sourceDone(next.s, next.ctx, { value: 'a', ok: true, links: [link('a')] });
        const again = await late.finishRows(next.s, next.ctx, [row('a', 'Hindi')]);
        assert.deepEqual(again.map((r) => r.url), [row('a').url]);
    } finally { tagHost.useCapabilities(before); }
});

test('in the call: an answer not marked partial is marked when a cut source did not finish', async () => {
    const before = tagHost.useCapabilities(SERVERLESS);
    try {
        const { s, ctx } = title(700);
        await late.sourceDone(s, ctx, { value: 'b', ok: false, cut: true, error: new Error('cut'), links: [] });
        const out = await late.finishRows(s, ctx, [row('a', 'Hindi')]);
        assert.equal(out.upstreamError, 'T: some sources were unavailable');
    } finally { tagHost.useCapabilities(before); }
});

test('in the call: a late answer that is an error adds nothing and the answer stays partial', async () => {
    const before = tagHost.useCapabilities(SERVERLESS);
    try {
        const { s, ctx } = title();
        await late.sourceDone(s, ctx, { value: 'b', ok: false, cut: true, error: new Error('cut'), links: [] });
        const done = wait(30).then(() => late.sourceDone(s, ctx, { value: 'b', ok: false, error: new Error('HTTP 503'), links: [], rows: [], drops: [], late: true }));
        const out = await late.finishRows(s, ctx, partial([row('a', 'Hindi')]));
        await done;
        assert.equal(out.length, 1);
        assert.match(out.upstreamError, /not heard/);
    } finally { tagHost.useCapabilities(before); }
});

test('the VM profile is unchanged: late rows are kept in the book and carried by the next call', async () => {
    assert.equal(tagHost.finishInCall(), false);
    const { s, ctx, b } = title();
    await late.sourceDone(s, ctx, { value: 'a', ok: true, links: [link('a')] });
    await late.sourceDone(s, ctx, { value: 'b', ok: false, cut: true, error: new Error('cut'), links: [] });
    const out = late.finishRows(s, ctx, partial([row('a', 'Hindi')]));
    assert.ok(Array.isArray(out), 'the VM path became async');
    assert.equal(out.length, 1);
    await late.sourceDone(s, ctx, { value: 'b', ok: true, links: [link('b')], rows: [row('b', 'Telugu')], drops: [], late: true });
    assert.equal(b.m.size, 1, 'the late row was not kept');
    const next = title();
    next.ctx.books = ctx.books;
    await late.sourceDone(next.s, next.ctx, { value: 'a', ok: true, links: [link('a')] });
    const carried = late.finishRows(next.s, next.ctx, [row('a', 'Hindi')]);
    assert.deepEqual(carried.map((r) => r.url), [row('a').url, row('b').url]);
});

test('in the call: an empty late answer does not heal (the fallback may hold rows this host cannot know)', async () => {
    const before = tagHost.useCapabilities(SERVERLESS);
    try {
        const { s, ctx } = title();
        await late.sourceDone(s, ctx, { value: 'a', ok: true, links: [link('a')] });
        await late.sourceDone(s, ctx, { value: 'b', ok: false, cut: true, error: new Error('cut'), links: [] });
        const done = wait(30).then(() => late.sourceDone(s, ctx, { value: 'b', ok: true, links: [], rows: [], drops: [], late: true }));
        const out = await late.finishRows(s, ctx, partial([row('a', 'Hindi')]));
        await done;
        assert.equal(out.length, 1);
        assert.match(out.upstreamError, /not heard/);
        // Links the answer already has heal: nothing is missing.
        const t2 = title();
        await late.sourceDone(t2.s, t2.ctx, { value: 'a', ok: true, links: [link('a')] });
        await late.sourceDone(t2.s, t2.ctx, { value: 'b', ok: false, cut: true, error: new Error('cut'), links: [] });
        const done2 = wait(30).then(() => late.sourceDone(t2.s, t2.ctx, { value: 'b', ok: true, links: [link('a')], rows: [], drops: [], late: true }));
        const out2 = await late.finishRows(t2.s, t2.ctx, partial([row('a', 'Hindi')]));
        await done2;
        assert.equal(out2.upstreamError, undefined);
    } finally { tagHost.useCapabilities(before); }
});
