'use strict';
// The canary drives the heal ledger (2026-12-19 audit items 1-8). Prod VM1
// 2026-12-12..19: 537 canary fails, 0 heal calls; Nexus re-probed every
// 30 min while throttled; castletv failed every run since 2026-11-24 on one
// wrong-cut Krack row (99m vs 154m, row 2) while it served 490 of 492
// requests. Fake clock, fake providers, in-memory store. No network.
const { test } = require('node:test');
const assert = require('node:assert');

const { createCanary, HEALTHY_MS } = require('../lib/selfheal/canary');
const { createLedger, QUARANTINE_AFTER } = require('../lib/selfheal/ledger');
const { openStore } = require('../utils/store');
const { classify, explain } = require('../lib/selfheal/classify');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const TE = [{ url: 'https://x/te.m3u8', languages: ['Telugu'] }];
const EN = [{ url: 'https://x/en.m3u8', languages: ['English'] }];

function setup(providers, extra = {}) {
    let t = Date.UTC(2026, 11, 19, 12);
    const store = openStore(':memory:');
    const lines = [];
    const heals = [];
    const log = (l) => lines.push(l);
    const ledger = createLedger({ store, now: () => t, log });
    const throttle = new Map();
    const canary = createCanary({
        providers: () => providers,
        store,
        classify: (input) => classify(input),
        explain,
        heal: async (name, kind) => { heals.push([name, kind]); return extra.heal ? extra.heal(name, kind, ledger) : { applied: false }; },
        recordOutcome: () => {},
        now: () => t,
        log,
        ledger,
        throttledUntil: (name) => { const u = throttle.get(name); return u && u > t ? u : null; },
        rowSeconds: extra.rowSeconds || null,
        runtimeMinutes: extra.runtimeMinutes || null,
    });
    return { canary, store, ledger, lines, heals, throttle, advance: (ms) => { t += ms; }, now: () => t };
}

function provider(name, answer, opts = {}) {
    const calls = [];
    return {
        name, enabled: true, calls, verifyTitle: opts.verifyTitle,
        resolve: async (id) => {
            calls.push(String(id));
            const a = typeof answer === 'function' ? answer(String(id), calls.length) : answer;
            if (a instanceof Error) throw a;
            return a;
        },
    };
}

test('castletv: one wrong-cut row beside right-length rows passes (logged); every row wrong fails', async () => {
    const RUNTIME = { 27205: 148, 784572: 154 };
    const secs = { 'https://c/inc.m3u8': 148 * 60, 'https://c/k0.m3u8': 151 * 60, 'https://c/k1.m3u8': 151 * 60, 'https://c/k2.m3u8': 99 * 60, 'https://c/w0.m3u8': 99 * 60, 'https://c/w1.m3u8': 100 * 60 };
    const runtime = { rowSeconds: async (row) => secs[row.url], runtimeMinutes: async (id) => RUNTIME[id] };
    const ok = setup([provider('castletv', (id) => (id === '27205' ? [{ url: 'https://c/inc.m3u8' }]
        : [{ url: 'https://c/k0.m3u8', languages: ['Telugu'] }, { url: 'https://c/k1.m3u8' }, { url: 'https://c/k2.m3u8' }]))], runtime);
    await ok.canary.tick();
    assert.equal(ok.store.canaryGet('castletv').state, 'ok', ok.lines.join('\n'));
    assert.ok(ok.lines.some((l) => l === '[canary] runtime castletv 784572 row2 mismatch 99m vs 154m'));
    assert.ok(ok.lines.some((l) => /^\[canary\] wrong-cut castletv 784572 1 of 3 rows/.test(l)), ok.lines.join('\n'));
    const bad = setup([provider('castletv', (id) => (id === '27205' ? [{ url: 'https://c/inc.m3u8' }]
        : [{ url: 'https://c/w0.m3u8', languages: ['Telugu'] }, { url: 'https://c/w1.m3u8' }]))], runtime);
    await bad.canary.tick();
    const row = bad.store.canaryGet('castletv');
    assert.equal(row.state, 'drift');
    assert.match(row.last_error, /runtime mismatch: 2 of 2 rows \(99m vs 154m\) title=784572/);
});

test('drift: no heal; re-verified on the ledger back-off (30 min, then 1 h), not every 6 h', async () => {
    const s = setup([provider('cineverse', new Error('Cineverse: no supported playable sources in published embed'))]);
    await s.canary.tick();
    assert.deepEqual(s.heals, []);
    // Review 2026-12-19 finding 5: drift is not a failed heal.
    assert.equal(s.ledger.get('cineverse').failed, 0);
    assert.equal(s.ledger.get('cineverse').state, 'drift');
    assert.equal(s.store.canaryGet('cineverse').next_due_at, s.now() + 30 * MIN);
    s.advance(30 * MIN);
    await s.canary.tick();
    assert.equal(s.store.canaryGet('cineverse').next_due_at, s.now() + HOUR);
});

test('a timeout heals by host rediscovery, as on the request path', async () => {
    const s = setup([provider('showsst', new Error('timeout after 20000ms'))]);
    await s.canary.tick();
    assert.deepEqual(s.heals, [['showsst', 'host']]);
    assert.equal(s.ledger.get('showsst').failed, 1);
});

test('a heal the rediscover already recorded is not counted twice', async () => {
    const s = setup([provider('showsst', new Error('getaddrinfo ENOTFOUND api.shows.st'))], {
        heal: (name, kind, ledger) => { ledger.recordFail(name, { kind: 'host', result: 'none' }); return { applied: false }; },
    });
    await s.canary.tick();
    assert.equal(s.ledger.get('showsst').failed, 1);
    assert.equal(s.ledger.get('showsst').attempts, 1);
});

test('an applied heal whose rerun fails is not ok: ledger fail rerun-failed', async () => {
    const s = setup([provider('showsst', new Error('getaddrinfo ENOTFOUND api.shows.st'))], {
        heal: (name, kind, ledger) => { ledger.recordApplied(name, { how: 'host:redirect' }); return { applied: true, how: 'host:redirect' }; },
    });
    await s.canary.tick();
    const r = s.ledger.get('showsst');
    assert.equal(r.state, 'failing');
    assert.equal(r.last_result, 'rerun-failed');
    assert.equal(r.attempts, 1);
    assert.notEqual(s.store.canaryGet('showsst').state, 'ok');
});

test('an applied heal whose rerun passes is verified ok', async () => {
    const s = setup([provider('showsst', (id, n) => (n === 1 ? new Error('getaddrinfo ENOTFOUND api.shows.st') : EN))], {
        heal: (name, kind, ledger) => { ledger.recordApplied(name, { how: 'host:redirect' }); return { applied: true, how: 'host:redirect' }; },
    });
    await s.canary.tick();
    assert.equal(s.ledger.get('showsst').state, 'ok');
    assert.equal(s.ledger.get('showsst').last_result, 'verified:canary-heal');
});

test('a ledger "healing" provider is due now, ahead of its canary schedule', async () => {
    const a = provider('showsst', EN);
    const b = provider('castletv', EN);
    const s = setup([a, b]);
    s.store.canaryPut('showsst', { state: 'ok', next_due_at: s.now() + 5 * HOUR });
    s.store.canaryPut('castletv', { state: 'ok', next_due_at: s.now() + 5 * HOUR });
    s.ledger.recordApplied('showsst', { how: 'host:redirect' });
    assert.equal(await s.canary.tick(), 'showsst');
    assert.equal(s.ledger.get('showsst').state, 'ok');
});

test('throttle: never probed inside the Retry-After window; a 429 waits for the window and is not a failed heal', async () => {
    let s = null;
    // The run's own 429 opens a new window (metrics recordProviderThrottle).
    s = setup([provider('nexus', () => { s.throttle.set('nexus', s.now() + 3 * HOUR); return new Error('nexus: HTTP 429'); })]);
    s.throttle.set('nexus', s.now() + 2 * HOUR);
    assert.equal(await s.canary.tick(), null);
    s.advance(2 * HOUR);
    assert.equal(await s.canary.tick(), 'nexus');
    assert.deepEqual(s.heals, []);
    assert.equal(s.ledger.get('nexus').failed, 0);
    assert.equal(s.ledger.get('nexus').state, 'throttled');
    assert.equal(s.store.canaryGet('nexus').next_due_at, s.now() + 3 * HOUR);
});

test('quarantine after 6 failed re-verifies; the canary keeps probing on back-off; one pass brings it back', async () => {
    let broken = true;
    // A host-class failure: drift no longer counts (review 2026-12-19 finding 5).
    const s = setup([provider('hubcloud', () => (broken ? new Error('hubcloud: timeout after 20000ms') : EN))]);
    for (let i = 0; i < QUARANTINE_AFTER; i++) {
        const due = s.store.canaryGet('hubcloud')?.next_due_at;
        if (due) s.advance(due - s.now());
        assert.equal(await s.canary.tick(), 'hubcloud');
    }
    assert.equal(s.ledger.isQuarantined('hubcloud'), true);
    const due = s.store.canaryGet('hubcloud').next_due_at;
    assert.equal(due, s.now() + 16 * HOUR);
    s.advance(due - s.now());
    broken = false;
    assert.equal(await s.canary.tick(), 'hubcloud');
    assert.equal(s.ledger.isQuarantined('hubcloud'), false);
    assert.equal(s.store.canaryGet('hubcloud').next_due_at, s.now() + HEALTHY_MS);
});

test('a partial answer (rows, some upstream failed) is served rows: no failed heal', async () => {
    const s = setup([provider('gdmirror', Object.assign([...EN], { upstreamError: 'one server timed out' }))]);
    await s.canary.tick();
    assert.equal(s.ledger.get('gdmirror').failed, 0);
    // Review 2026-12-20: 'partial', not 'down', and not counted in fails.
    assert.equal(s.store.canaryGet('gdmirror').state, 'partial');
    assert.equal(s.store.canaryGet('gdmirror').fails, 0);
});

test('Telugu still checked: TE rows keep telugu_ok', async () => {
    const s = setup([provider('vidrift', TE, { verifyTitle: { tmdbId: '579974' } })]);
    await s.canary.tick();
    assert.equal(s.store.canaryGet('vidrift').telugu_ok, 1);
});

// Review 2026-12-24 finding 6: a provider with no heal path (hubcloud,
// gdmirror, cineverse read the mmhub site) whose upstream moved is never
// quarantined for it; the admin page still says "moved".
test('a moved upstream with no heal path is not quarantined', async () => {
    const s = setup([provider('gdmirror', new Error('GD mirror: catalog lookup unavailable: HTTP 301 moved to m1.multimovies.living'))]);
    for (let i = 0; i < QUARANTINE_AFTER + 2; i++) {
        const due = s.store.canaryGet('gdmirror')?.next_due_at;
        if (due) s.advance(due - s.now());
        assert.equal(await s.canary.tick(), 'gdmirror');
    }
    assert.equal(s.ledger.isQuarantined('gdmirror'), false);
    const { humanAction } = require('../lib/selfheal/needs');
    const row = { name: 'gdmirror', enabled: true, ledger: s.ledger.get('gdmirror'), canary: s.store.canaryGet('gdmirror') };
    assert.match(humanAction(row).action, /moved to m1\.multimovies\.living/);
});
