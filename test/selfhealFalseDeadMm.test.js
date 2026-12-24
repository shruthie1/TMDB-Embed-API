'use strict';
// False-dead self-heal, MultiMovies / GD mirror (VidBolt) end to end
// (docs/diagnostics/2026-12-19-selfheal-false-dead.md). Same harness as
// test/vidboltRevive.test.js.
const { test } = require('node:test');
const assert = require('node:assert');

const body = (stream) => JSON.stringify({ stream });
const FTYP = Buffer.from('000000206674797069736f6d00000200', 'hex');

function stubFetch(t, route) {
    const real = global.fetch;
    const calls = [];
    global.fetch = (url, opts = {}) => {
        const u = String(url);
        calls.push({ url: u, headers: { ...(opts.headers || {}) } });
        const r = route(u, opts);
        return Promise.resolve(r).then((b) => (b instanceof Response ? b : new Response(b == null ? '' : b, { status: b == null ? 404 : 200 })));
    };
    t.after(() => { global.fetch = real; });
    return calls;
}

function setup(t, servers) {
    const mm = require('../providers/multimovies');
    const saved = { ...mm._config };
    Object.assign(mm._config, { audioTimeoutMs: 300, segmentCheckMs: 2000 });
    mm._clearServerList();
    mm._setServerList(servers);
    t.after(async () => { Object.assign(mm._config, saved); mm._clearServerList(); await mm._disguiseSettled(); });
    return mm;
}

test('MM-A every listed source dropped by our parser = dropped-all on the answer, never upstream-empty', async (t) => {
    const mm = setup(t, ['atlas']);
    const lines = [];
    const log = console.log;
    console.log = (...a) => { lines.push(a.join(' ')); };
    t.after(() => { console.log = log; });
    stubFetch(t, (u) => {
        if (/\/api\/resolve/.test(u)) {
            return new Response(body({ server: 'atlas', sources: [
                { url: 'https://cdn.example/a.mpd', kind: 'dash', language: 'Telugu' },
                { url: 'https://cdn.example/b.mkv', kind: 'mkv', language: 'Hindi' },
                { url: 'https://cdn.example/c.m3u8', kind: 'hls', language: 'Tamil' }] }), { status: 200 });
        }
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        // A playlist that is neither a master with variants nor a media playlist.
        if (/c\.m3u8/.test(u)) return '#EXTM3U\n#EXT-X-VERSION:3\n';
        return null;
    });
    const rows = await mm.getMultimoviesStreams('1384529', 'movie');
    assert.equal(rows.length, 0);
    assert.ok(rows.drops, 'the answer carries its drop account');
    assert.equal(rows.drops.state, 'dropped-all');
    assert.equal(rows.drops.found, 3);
    assert.deepEqual(rows.drops.drops, { 'unsupported-kind': 2, 'no-variants': 1 });
    assert.notEqual(rows.notListed, true);
    assert.ok(lines.some((l) => /\[selfheal\] dropped-all multimovies 1384529/.test(l)), lines.join('\n'));
});

test('MM-C a file host that answers 429 with Referer and 206 without heals the row headers, row not sunk', async (t) => {
    const mm = setup(t, ['atlas']);
    const FILE = 'https://bcdnt2.example/cms/te.mp4?sign=a';
    stubFetch(t, (u, o) => {
        // No noReferrer flag on the stream: the row starts with the Referer.
        if (/\/api\/resolve/.test(u)) return new Response(body({ server: 'atlas', sources: [{ url: FILE, kind: 'mp4', quality: '1080p', language: 'Telugu' }] }), { status: 200 });
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        if (/bcdnt2\.example/.test(u)) {
            const h = o.headers || {};
            return h.Referer ? new Response('<html>429</html>', { status: 429 }) : new Response(FTYP, { status: 206 });
        }
        return null;
    });
    const rows = await mm.getMultimoviesStreams('1384530', 'movie');
    const te = rows.find((r) => r.url === FILE);
    assert.ok(te);
    assert.deepEqual(te.languages, ['Telugu'], 'the label stays');
    assert.deepEqual(te.byteCheck, { ok: true }, 'healed headers passed: not sunk');
    assert.equal(te.headers.Referer, undefined);
    assert.ok(te.headers['User-Agent']);
    assert.equal(rows.drops.state, 'ok');
});
