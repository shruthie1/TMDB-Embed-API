'use strict';
// A VidBolt server that answers after the per-server step cap (Nov measured
// vega 9.2 s, quantum 10.8-14.1 s against a 5 s cap) must heal the next
// request: its ask keeps running in the background up to lateAskMs, and the
// rows it brings are kept for the title. The next run carries them, and a
// provider-cache hit (apiServer partial cache, 5 min) gets them through
// languagesLater.apply().
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const languagesLater = require('../lib/media/languagesLater');
const { normaliseStream } = require('../utils/streamSchema');

const RRR_BRIDGE = fs.readFileSync(path.join(__dirname, 'fixtures', 'multimovies', 'rrr-bridge-telugu.m3u8'), 'utf8');
const RRR_URL = 'https://dash-hls-bridge.johndoesdmc.workers.dev/?url=https%3A%2F%2Fsacdn.hakunaymatata.com%2Fdash%2F5820588283537016992_0_0_1080_h265_795%2Fmaster.m3u8';
const LUNA_URL = 'https://stream.vidbolt.xyz/v/luna-late.m3u8';
const LUNA_MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\n/v/l720.m3u8\n';
const resolveBody = (server, sources) => JSON.stringify({ stream: sources ? { server, sources } : null });
const serverOf = (u) => (/[?&]only=([^&]+)/.exec(u) || [])[1] || null;

// quantum: answers the Telugu master after `quantumMs`, or never ('hang').
function stub(t, { quantumMs }) {
    const realFetch = global.fetch;
    global.fetch = (url, opts = {}) => {
        const u = String(url);
        const hang = () => new Promise((_, reject) => {
            const s = opts.signal;
            if (s) s.addEventListener('abort', () => reject(s.reason || new Error('aborted')));
        });
        if (/\/api\/resolve/.test(u)) {
            const s = serverOf(u);
            if (s === 'quantum') {
                if (quantumMs === 'hang') return hang();
                return new Promise((r, reject) => {
                    const timer = setTimeout(() => r(new Response(resolveBody('quantum', [
                        { url: RRR_URL, kind: 'hls', quality: '1080p', language: 'Telugu' }]), { status: 200 })), quantumMs);
                    if (opts.signal) opts.signal.addEventListener('abort', () => { clearTimeout(timer); reject(opts.signal.reason); });
                });
            }
            if (s === null || s === 'luna') {
                return Promise.resolve(new Response(resolveBody('luna', [{ url: LUNA_URL, kind: 'hls', quality: '720p', language: null }]), { status: 200 }));
            }
            return Promise.resolve(new Response(resolveBody(s, null), { status: 200 }));
        }
        if (/luna-late\.m3u8/.test(u)) return Promise.resolve(new Response(LUNA_MASTER, { status: 200 }));
        if (/dash-hls-bridge/.test(u)) return Promise.resolve(new Response(RRR_BRIDGE, { status: 200 }));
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
    languagesLater._extras.clear(); // tests share one luna url across titles
    t.after(async () => { await mm._lateSettled(); Object.assign(mm._config, saved); mm._clearServerList(); await mm._disguiseSettled(); });
    return mm;
}

const telugu = (rows) => rows.map(normaliseStream).filter((r) => r && r.languages.includes('Telugu'));

test('late server: an answer after the step cap is carried by the next run of the title', async (t) => {
    const mm = freshMM(t);
    stub(t, { quantumMs: 400 });
    const first = await mm.getMultimoviesStreams('579974', 'movie');
    assert.equal(first.length, 1, 'only luna in time');
    assert.match(first.upstreamError, /quantum/);
    await mm._lateSettled();
    assert.equal(mm._serverHealth('quantum').streak, 0, 'a late 2xx is not a failure');
    // quantum is slow again: the next run still carries its Telugu row.
    const second = await mm.getMultimoviesStreams('579974', 'movie');
    assert.equal(second.length, 2);
    assert.equal(telugu(second).length, 1, 'the late Telugu master is in the answer');
    assert.match(second.upstreamError, /quantum/, 'still partial: quantum missed this run too');
});

test('late server: a cached partial answer gains the late row through languagesLater.apply', async (t) => {
    const mm = freshMM(t);
    stub(t, { quantumMs: 400 });
    const first = await mm.getMultimoviesStreams('579975', 'movie');
    assert.equal(first.length, 1);
    // apiServer caches the partial answer as a copy of the rows.
    const cached = Object.assign([...first], { partialError: first.upstreamError });
    await mm._lateSettled();
    const served = languagesLater.apply([...cached]);
    assert.equal(served.length, 2);
    assert.equal(telugu(served).length, 1);
    assert.equal(cached.length, 1, 'the cached entry itself is not mutated');
});

test('late server: an ask that never answers within lateAskMs brings nothing and counts as unheard', async (t) => {
    const mm = freshMM(t, { lateAskMs: 300 });
    stub(t, { quantumMs: 'hang' });
    const first = await mm.getMultimoviesStreams('579976', 'movie');
    assert.equal(first.length, 1);
    await mm._lateSettled();
    assert.equal(mm._serverHealth('quantum').streak, 1);
    assert.equal(languagesLater.apply([...first]).length, 1);
    const second = await mm.getMultimoviesStreams('579976', 'movie');
    assert.equal(second.length, 1);
});
