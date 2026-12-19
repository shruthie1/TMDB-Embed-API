'use strict';
// MultiMovies answers full where that is honest (diagnosis
// docs/diagnostics/2026-12-19-multimovies-partial-why.md):
// - the per-server wait is measured from when the asks go out, not from the
//   call start, and the phase still ends inside budgetMs minus a reserve for
//   the masters;
// - when every server that was unheard at return answers 2xx in the
//   background and its masters build, the run reports itself healed
//   (lib/mmhub/partialHeal.js), so apiServer can drop the partial label;
// - a 429, a timeout or a master blip keeps the answer partial.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const languagesLater = require('../lib/media/languagesLater');
const partialHeal = require('../lib/mmhub/partialHeal');

const RRR_BRIDGE = fs.readFileSync(path.join(__dirname, 'fixtures', 'multimovies', 'rrr-bridge-telugu.m3u8'), 'utf8');
const RRR_URL = 'https://dash-hls-bridge.johndoesdmc.workers.dev/?url=https%3A%2F%2Fsacdn.hakunaymatata.com%2Fdash%2F5820588283537016992_0_0_1080_h265_795%2Fmaster.m3u8';
const LUNA_URL = 'https://stream.vidbolt.xyz/v/luna-heal.m3u8';
const LUNA_MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\n/v/l720.m3u8\n';
const resolveBody = (server, sources) => JSON.stringify({ stream: sources ? { server, sources } : null });
const serverOf = (u) => (/[?&]only=([^&]+)/.exec(u) || [])[1] || null;

// quantum: the Telugu master after `quantumMs`, 'hang', or an HTTP status.
// luna: one 720p master, or none when lunaEmpty. embedMs delays the embed page.
// bridgeStatus: status of the quantum master GET.
function stub(t, { quantumMs, lunaEmpty = false, embedMs = 0, bridgeStatus = 200, quasar = null }) {
    const realFetch = global.fetch;
    global.fetch = (url, opts = {}) => {
        const u = String(url);
        const hang = () => new Promise((_, reject) => {
            const s = opts.signal;
            if (s) s.addEventListener('abort', () => reject(s.reason || new Error('aborted')));
        });
        const later = (ms, make) => new Promise((r, reject) => {
            const timer = setTimeout(() => r(make()), ms);
            if (opts.signal) opts.signal.addEventListener('abort', () => { clearTimeout(timer); reject(opts.signal.reason); });
        });
        if (/\/api\/resolve/.test(u)) {
            const s = serverOf(u);
            if (s === 'quantum') {
                if (quantumMs === 'hang') return hang();
                if (typeof quantumMs === 'object') return Promise.resolve(new Response('', { status: quantumMs.status }));
                return later(quantumMs, () => new Response(resolveBody('quantum', [
                    { url: RRR_URL, kind: 'hls', quality: '1080p', language: 'Telugu' }]), { status: 200 }));
            }
            if (s === 'quasar' && quasar) {
                if (quasar === 'hang') return hang();
                return Promise.resolve(new Response('', { status: quasar.status }));
            }
            if (s === null || s === 'luna') {
                return Promise.resolve(new Response(resolveBody('luna', lunaEmpty ? null
                    : [{ url: LUNA_URL, kind: 'hls', quality: '720p', language: null }]), { status: 200 }));
            }
            return Promise.resolve(new Response(resolveBody(s, null), { status: 200 }));
        }
        if (/\/(movie|tv)\/\d+/.test(u) && /vidbolt/.test(u) && !/\/v\//.test(u)) {
            return later(embedMs, () => new Response('', { status: 404 }));
        }
        if (/luna-heal\.m3u8/.test(u)) return Promise.resolve(new Response(LUNA_MASTER, { status: 200 }));
        if (/dash-hls-bridge/.test(u)) return Promise.resolve(new Response(bridgeStatus === 200 ? RRR_BRIDGE : '', { status: bridgeStatus }));
        return Promise.resolve(new Response('', { status: 404 }));
    };
    t.after(() => { global.fetch = realFetch; });
}

function freshMM(t, cfg = {}) {
    const mm = require('../providers/multimovies');
    const saved = { ...mm._config };
    Object.assign(mm._config, { audioTimeoutMs: 200, settleMs: null, resolveStepMs: 150, lateAskMs: 1500 }, cfg);
    mm._clearServerList();
    mm._clearDisguiseCache();
    languagesLater._extras.clear();
    const heals = [];
    const off = partialHeal.onHealed((h) => heals.push(h));
    t.after(async () => { await mm._lateSettled(); off(); Object.assign(mm._config, saved); mm._clearServerList(); await mm._disguiseSettled(); });
    return { mm, heals };
}

test('defaults: per-server wait about 12 s from the asks, inside the 15 s budget with a master reserve', () => {
    const mm = require('../providers/multimovies');
    assert.equal(mm._config.budgetMs, 15000, 'overall budget unchanged');
    assert.equal(mm._config.resolveStepMs, 12000);
    assert.equal(mm._config.bootstrapStepMs, 5000, 'the embed page keeps its own 5 s step');
    assert.ok(mm._config.resolveStepMs + mm._config.masterReserveMs <= mm._config.budgetMs + 500);
    assert.ok(mm._config.masterReserveMs >= 2000);
});

test('wait cap runs from the ask start: a slow embed page does not eat a server\'s wait', async (t) => {
    // Asks go out at ~250 ms; quantum answers 300 ms later (~550 ms from the
    // call start). Measured from the call start a 400 ms cap would cut it.
    const { mm } = freshMM(t, { resolveStepMs: 400 });
    stub(t, { quantumMs: 300, embedMs: 250 });
    const rows = await mm.getMultimoviesStreams('900001', 'movie');
    assert.equal(rows.upstreamError, undefined, `full answer, got: ${rows.upstreamError}`);
    assert.equal(rows.length, 2);
});

test('the phase still ends inside budgetMs minus the master reserve', async (t) => {
    const { mm } = freshMM(t, { resolveStepMs: 1500, budgetMs: 900, masterReserveMs: 400, lateAskMs: 300 });
    stub(t, { quantumMs: 'hang' });
    const t0 = Date.now();
    const rows = await mm.getMultimoviesStreams('900002', 'movie');
    const ms = Date.now() - t0;
    assert.ok(ms < 900, `returned inside the budget (${ms} ms)`);
    assert.ok(ms >= 450, `phase ran to budget - reserve (${ms} ms)`);
    assert.match(rows.upstreamError, /quantum\(cut\)/);
});

test('heal: every unheard server answered later -> healed, with the answer\'s anchors and the late rows', async (t) => {
    const { mm, heals } = freshMM(t);
    stub(t, { quantumMs: 400 });
    const first = await mm.getMultimoviesStreams('900003', 'movie');
    assert.match(first.upstreamError, /quantum\(cut\)/);
    await mm._lateSettled();
    assert.equal(heals.length, 1);
    const h = heals[0];
    assert.equal(h.provider, 'multimovies');
    assert.equal(h.tmdbId, '900003');
    assert.equal(h.type, 'movie');
    assert.deepEqual(h.anchors, first.map((r) => r.url));
    assert.equal(h.rows.length, 1);
    assert.ok(h.rows[0].languages.includes('Telugu'), 'the late Telugu row travels with the heal');
});

test('heal: a 0-row partial run also heals, with no anchors and the late rows', async (t) => {
    const { mm, heals } = freshMM(t);
    stub(t, { quantumMs: 400, lunaEmpty: true });
    const first = await mm.getMultimoviesStreams('900004', 'movie');
    assert.equal(first.length, 0);
    assert.ok(first.upstreamError && first.titleEmpty, '0-row partial');
    await mm._lateSettled();
    assert.equal(heals.length, 1);
    assert.deepEqual(heals[0].anchors, []);
    assert.equal(heals[0].rows.length, 1);
    assert.ok(heals[0].rows[0].languages.includes('Telugu'));
});

test('no heal: the late ask never answers (timeout stays partial)', async (t) => {
    const { mm, heals } = freshMM(t, { lateAskMs: 300 });
    stub(t, { quantumMs: 'hang' });
    await mm.getMultimoviesStreams('900005', 'movie');
    await mm._lateSettled();
    assert.equal(heals.length, 0);
});

test('no heal: another server answered 429 (rate limit stays partial)', async (t) => {
    const { mm, heals } = freshMM(t);
    stub(t, { quantumMs: 400, quasar: { status: 429 } });
    const first = await mm.getMultimoviesStreams('900006', 'movie');
    assert.match(first.upstreamError, /quasar\(HTTP 429\)/);
    await mm._lateSettled();
    assert.equal(heals.length, 0);
});

test('no heal: another server answered 5xx (dead server stays partial)', async (t) => {
    const { mm, heals } = freshMM(t);
    stub(t, { quantumMs: 400, quasar: { status: 503 } });
    await mm.getMultimoviesStreams('900007', 'movie');
    await mm._lateSettled();
    assert.equal(heals.length, 0);
});

test('no heal: the late server answered but its master dropped on a 5xx', async (t) => {
    const { mm, heals } = freshMM(t);
    stub(t, { quantumMs: 400, bridgeStatus: 502 });
    await mm.getMultimoviesStreams('900008', 'movie');
    await mm._lateSettled();
    assert.equal(heals.length, 0);
});

test('no heal: a full answer has nothing to heal', async (t) => {
    const { mm, heals } = freshMM(t, { resolveStepMs: 1000 });
    stub(t, { quantumMs: 50 });
    const rows = await mm.getMultimoviesStreams('900009', 'movie');
    assert.equal(rows.upstreamError, undefined);
    await mm._lateSettled();
    assert.equal(heals.length, 0);
});
