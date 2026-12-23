'use strict';
// Daily copy of selfheal_variant / selfheal_header to Supabase, restored only
// into an empty local table (lib/selfheal/learningShare.js).
const { test } = require('node:test');
const a = require('node:assert/strict');
const { openStore } = require('../utils/store');
const { createLearningShare } = require('../lib/selfheal/learningShare');

const creds = () => ({ url: 'https://project.supabase.co', key: 'test-service-secret' });
function supabase({ missing = false } = {}) {
    const rows = new Map();
    const calls = [];
    const fetch = async (url, opts = {}) => {
        const u = new URL(url);
        calls.push({ method: opts.method || 'GET', path: u.pathname, search: u.search, prefer: opts.headers?.Prefer });
        a.equal(opts.redirect, 'error');
        if (missing) return new Response('{}', { status: 404 });
        if (opts.method === 'POST') {
            for (const r of JSON.parse(opts.body)) rows.set(`${r.kind}|${r.key}`, r);
            return new Response(null, { status: 201 });
        }
        if (opts.method === 'DELETE') return new Response(null, { status: 204 });
        const kind = /kind=eq\.(\w+)/.exec(u.search)?.[1];
        return Response.json([...rows.values()].filter((r) => !kind || r.kind === kind));
    };
    return { rows, calls, fetch };
}

function seed(store, t) {
    store.selfhealVariantPut({ provider: 'multimovies', variant: 'vega', ok: 4, fail: 0, streak_fail: 0, last_ok_at: t, promoted_at: t });
    store.selfhealVariantPut({ provider: 'showsst', variant: 's4', ok: 1, fail: 3, streak_fail: 3, last_fail_at: t, demoted_until: t + 1000 });
    store.selfhealHeaderPut({ host: 'cdn.example', profile: 'no-referer', why: 'canary bytes', learned_at: t });
}

test('pushes both tables about once a day and restores them on a new VM', async () => {
    const sb = supabase();
    let t = 1_000_000;
    const vm1 = openStore(':memory:');
    seed(vm1, t);
    const s1 = createLearningShare({ store: vm1, fetch: sb.fetch, credentials: creds, now: () => t, log: () => {} });
    const r = await s1.runOnce();
    a.equal(r.pushed, 3);
    a.equal(sb.rows.size, 3);
    a.ok(sb.calls.some((c) => c.prefer === 'resolution=merge-duplicates,return=minimal'));
    const posts = () => sb.calls.filter((c) => c.method === 'POST').length;
    const before = posts();
    t += 3600000;
    await s1.runOnce();
    a.equal(posts(), before, 'no second push within the day');
    t += 86400000;
    await s1.runOnce();
    a.ok(posts() > before, 'pushes again a day later');

    const vm2 = openStore(':memory:');
    const s2 = createLearningShare({ store: vm2, fetch: sb.fetch, credentials: creds, now: () => t, log: () => {} });
    const r2 = await s2.restore();
    a.deepEqual(r2, { variant: 2, header: 1 });
    a.equal(vm2.selfhealVariantList('multimovies')[0].variant, 'vega');
    a.equal(vm2.selfhealVariantList('multimovies')[0].promoted_at, 1_000_000);
    a.equal(vm2.selfhealHeaderGet('cdn.example').profile, 'no-referer');
    vm1.close(); vm2.close();
});

test('restores only into an empty local table; local traffic wins', async () => {
    const sb = supabase();
    const t = 5_000_000;
    const vm1 = openStore(':memory:');
    seed(vm1, t);
    await createLearningShare({ store: vm1, fetch: sb.fetch, credentials: creds, now: () => t, log: () => {} }).runOnce();
    const vm2 = openStore(':memory:');
    // vm2 already learned its own header profile: the header table is not empty.
    vm2.selfhealHeaderPut({ host: 'cdn.example', profile: 'referer', why: 'local traffic', learned_at: t + 10 });
    const r = await createLearningShare({ store: vm2, fetch: sb.fetch, credentials: creds, now: () => t, log: () => {} }).restore();
    a.equal(r.header, 0);
    a.equal(r.variant, 2);
    a.equal(vm2.selfhealHeaderGet('cdn.example').profile, 'referer');
    vm1.close(); vm2.close();
});

test('a row written locally while the restore was fetching is not overwritten', async () => {
    const sb = supabase();
    const vm1 = openStore(':memory:');
    seed(vm1, 10);
    await createLearningShare({ store: vm1, fetch: sb.fetch, credentials: creds, now: () => 10, log: () => {} }).runOnce();
    const vm2 = openStore(':memory:');
    const slow = async (url, opts) => {
        const res = await sb.fetch(url, opts);
        if (!opts.method && /kind=eq\.variant/.test(url)) vm2.selfhealVariantPut({ provider: 'multimovies', variant: 'vega', ok: 0, fail: 9, streak_fail: 9, last_fail_at: 99 });
        return res;
    };
    await createLearningShare({ store: vm2, fetch: slow, credentials: creds, now: () => 10, log: () => {} }).restore();
    a.equal(vm2.selfhealVariantList('multimovies')[0].fail, 9);
    vm1.close(); vm2.close();
});

test('missing table or no credentials: one log line, nothing thrown, local tables untouched', async () => {
    const sb = supabase({ missing: true });
    const logs = [];
    let t = 1;
    const store = openStore(':memory:');
    seed(store, 1);
    const s = createLearningShare({ store, fetch: sb.fetch, credentials: creds, now: () => t, log: (l) => logs.push(l) });
    a.deepEqual(await s.runOnce(), { skipped: 'no_table' });
    t += 1000;
    a.deepEqual(await s.runOnce(), { skipped: 'no_table' });
    a.equal(logs.filter((l) => /chitram_selfheal_learning missing/.test(l)).length, 1);
    a.equal(store.selfhealVariantList('showsst').length, 1);
    const none = createLearningShare({ store, credentials: () => ({}), log: () => {} });
    a.deepEqual(await none.runOnce(), { skipped: 'no_credentials' });
    store.close();
});
