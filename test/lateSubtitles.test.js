'use strict';
// A side subtitle answer that comes after the wait (sub.vdrk.site answered in
// 5.73 s from the VM, 2026-12-27; our wait is 500 ms) was thrown away, and the
// rows were cached 30 min with no subtitles (RRR VidRock 96 -> 0). Now the late
// answer joins the cached rows on the next read (languagesLater.apply), the
// title's memo answer is dropped, and the next run with the same key has it at
// once. Rows are never held longer than the wait and never marked partial.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const later = require('../lib/media/languagesLater');
const { normaliseStream } = require('../utils/streamSchema');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIST = [{ url: 'https://s/te.vtt', lang: 'Telugu', label: 'Telugu' }, { url: 'https://s/en.vtt', lang: 'English', label: 'English2' }];
const T77 = { type: 'movie', tmdbId: '77' };
const T5 = { type: 'movie', tmdbId: '5' };
const rowsOf = (...urls) => urls.map((url) => ({ url, provider: 'p', subtitles: [] }));
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

beforeEach(() => { later._lateSubs.clear(); delete process.env.LANG_LATER_SUBS_ITEMS_MAX; });
afterEach(() => { later._lateSubs.clear(); delete process.env.LANG_LATER_SUBS_ITEMS_MAX; });

test('an answer within the wait is returned as is', async () => {
    const got = await later.subtitlesWithin({ provider: 'p', tmdbId: '1', key: '/a', answer: Promise.resolve(LIST), waitMs: 200, rows: rowsOf('https://x/1.m3u8') });
    assert.deepEqual(got, LIST);
});

test('a late answer: rows go at the wait, then the answer joins them on the next read and drops the memo', async () => {
    const d = deferred();
    const rows = rowsOf('https://x/1.m3u8', 'https://x/2.m3u8');
    const changed = [];
    later.onChanged((e) => changed.push(e));
    const t0 = Date.now();
    const got = await later.subtitlesWithin({ provider: 'p', tmdbId: '77', title: T77, key: '/late', answer: d.p, waitMs: 60, rows });
    const took = Date.now() - t0;
    assert.equal(got, null, 'not answered within the wait');
    assert.ok(took < 300, `rows held ${took} ms`);
    assert.equal(rows.upstreamError, undefined, 'never marked partial');
    // The cached rows (normalised, as the provider cache holds them) read before the answer: unchanged.
    const cached = rows.map((r) => normaliseStream(r));
    assert.equal(later.apply(cached, T77), cached);
    d.resolve(LIST);
    await sleep(10);
    const read = later.apply(cached, T77);
    assert.equal(read.length, 2);
    for (const r of read) assert.deepEqual(r.subtitles.map((s) => s.lang), ['Telugu', 'English']);
    assert.equal(cached[0].subtitles.length, 0, 'cached rows are not mutated');
    assert.ok(changed.some((e) => e.provider === 'p' && e.tmdbId === '77'), 'memo drop event');
    assert.ok(later.landedSince('77', t0));
    // The next run with the same key has them at once, even if the service hangs.
    const t1 = Date.now();
    const again = await later.subtitlesWithin({ provider: 'p', tmdbId: '77', key: '/late', answer: new Promise(() => {}), waitMs: 500, rows: rowsOf('https://x/3.m3u8') });
    assert.ok(Date.now() - t1 < 100);
    assert.deepEqual(again.map((s) => s.lang), ['Telugu', 'English']);
});

test('a late answer never replaces subtitles a row already has: it joins after them, no file twice; an empty or failed late answer adds nothing', async () => {
    const d = deferred();
    const own = { url: 'https://x/own.m3u8', provider: 'p', subtitles: [{ url: 'https://s/own.vtt', lang: 'Hindi' }, { url: 'https://s/te.vtt', lang: 'Telugu' }] };
    const rows = [own, ...rowsOf('https://x/none.m3u8')];
    await later.subtitlesWithin({ provider: 'p', tmdbId: '5', title: T5, key: '/k5', answer: d.p, waitMs: 20, rows });
    d.resolve(LIST);
    await sleep(10);
    const read = later.apply(rows.map((r) => normaliseStream(r)), T5);
    // Own Hindi and Telugu stay, the late English joins, the late Telugu (same file) does not repeat; Telugu, English first.
    assert.deepEqual(read[0].subtitles.map((s) => [s.lang, s.url]), [['Telugu', 'https://s/te.vtt'], ['English', 'https://s/en.vtt'], ['Hindi', 'https://s/own.vtt']]);
    assert.equal(read[1].subtitles.length, 2);

    for (const answer of [() => [], () => { throw new Error('x'); }]) {
        const r2 = rowsOf('https://x/empty.m3u8');
        const got = await later.subtitlesWithin({ provider: 'p', tmdbId: '6', title: { type: 'movie', tmdbId: '6' }, key: '/k6', answer: sleep(30).then(answer), waitMs: 5, rows: r2 });
        assert.equal(got, null);
        await sleep(50);
        const n = r2.map((r) => normaliseStream(r));
        assert.equal(later.apply(n, { type: 'movie', tmdbId: '6' }), n);
    }
});

test('a late answer joins only rows of the same provider and title: another title or provider with the same url gets nothing', async () => {
    const d = deferred();
    const url = 'https://shared.example/master.m3u8';
    const title = { type: 'movie', tmdbId: '579974' };
    await later.subtitlesWithin({ provider: 'p', tmdbId: '579974', title, key: '/movie/579974', answer: d.p, waitMs: 20, rows: rowsOf(url) });
    d.resolve(LIST);
    await sleep(10);
    const row = (provider) => [normaliseStream({ url, provider, subtitles: [] })];
    assert.equal(later.apply(row('p'), title)[0].subtitles.length, 2, 'same provider and title');
    for (const [prov, t, why] of [
        ['p', { type: 'movie', tmdbId: '1000' }, 'other title'],
        ['p', { type: 'tv', tmdbId: '579974', season: 1, episode: 1 }, 'tv with the same id'],
        ['q', title, 'other provider'],
        ['p', undefined, 'no title given'],
    ]) {
        const rows = row(prov);
        assert.equal((later.apply(rows, t)[0].subtitles || []).length, 0, why);
    }
    // Same series, other episode: nothing.
    const d2 = deferred();
    const ep = { type: 'tv', tmdbId: '1399', season: 1, episode: 1 };
    await later.subtitlesWithin({ provider: 'p', tmdbId: '1399', title: ep, key: '/tv/1399/1/1', answer: d2.p, waitMs: 20, rows: rowsOf(url) });
    d2.resolve(LIST);
    await sleep(10);
    assert.equal(later.apply(row('p'), { type: 'series', tmdbId: '1399', season: '1', episode: '1' })[0].subtitles.length, 2, 'series = tv, string numbers');
    assert.equal((later.apply(row('p'), { type: 'tv', tmdbId: '1399', season: 1, episode: 2 })[0].subtitles || []).length, 0, 'other episode');
});

test('a caller that gives no title: the late answer is not joined to any row (logged), kept for the next run only', async () => {
    const d = deferred();
    const url = 'https://notitle.example/master.m3u8';
    const lines = []; const orig = console.log; console.log = (...a) => lines.push(a.join(' '));
    try {
        await later.subtitlesWithin({ provider: 'p', tmdbId: '9', key: '/k9', answer: d.p, waitMs: 20, rows: rowsOf(url) });
        d.resolve(LIST);
        await sleep(10);
    } finally { console.log = orig; }
    assert.equal((later.apply([normaliseStream({ url, provider: 'p', subtitles: [] })], { type: 'movie', tmdbId: '9' })[0].subtitles || []).length, 0);
    assert.ok(lines.some((l) => /no title/.test(l)), lines.join('\n'));
    const again = await later.subtitlesWithin({ provider: 'p', tmdbId: '9', key: '/k9', answer: new Promise(() => {}), waitMs: 20, rows: rowsOf(url) });
    assert.equal(again.length, 2);
});

test('memory is bounded by the number of kept subtitle entries; the oldest answer goes first', async () => {
    process.env.LANG_LATER_SUBS_ITEMS_MAX = '5';
    for (const k of ['a', 'b', 'c']) {
        await later.subtitlesWithin({ provider: 'p', tmdbId: k, key: `/${k}`, answer: Promise.resolve(LIST), waitMs: 50, rows: rowsOf(`https://x/${k}.m3u8`) });
    }
    assert.ok(later._lateSubs.items() <= 5, `kept ${later._lateSubs.items()} items`);
    const hang = () => new Promise(() => {});
    const fresh = (k) => later.subtitlesWithin({ provider: 'p', tmdbId: k, key: `/${k}`, answer: hang(), waitMs: 20, rows: rowsOf(`https://x/${k}.m3u8`) });
    assert.equal(await fresh('a'), null, 'oldest answer evicted');
    assert.equal((await fresh('c')).length, 2, 'newest kept');
});

// ---- VidRock, end to end through the provider ----
