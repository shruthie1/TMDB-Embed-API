'use strict';
// MultiMovies linked servers (VidBolt, GD mirror, Cineverse) lost their
// Telugu rows on VM1 from 2026-12-17. Two causes are pinned here.
const { test } = require('node:test');
const assert = require('node:assert');

// ---- 1. VidBolt settle cut (VM1 out log 2026-12-19T04:39:18, Pushpa 2 857598):
//   servers for 857598 after 2000ms (settled): default=0(atlas) ... quantum=cut vega=cut dracula=cut
//   server-late quantum/vega/dracula for 857598: answered after the settle   (same second)
// The 05:59 run of the same title heard quantum and dracula and listed
// "hi/en/te/kn/bn/ml/...": the Telugu master sits on the servers the 2 s
// settle cut. Day counts of late answers vs late timeouts (out logs
// __2026-12-18 / __2026-12-19): 69 vs 5 and 60 vs 5. A server that answers
// inside its own step cap must not be dropped to save latency.
const TE_MASTER_URL = 'https://stream.vidbolt.xyz/v/pushpa2-te.m3u8';
const TE_MASTER = '#EXTM3U\n'
    + '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",DEFAULT=YES,URI="te/a.m3u8"\n'
    + '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="a"\n720/v.m3u8\n';
const body = (server, sources) => JSON.stringify({ stream: sources ? { server, sources } : null });
const only = (u) => (/[?&]only=([^&]+)/.exec(u) || [])[1] || null;

function stubFetch(t, route) {
    const real = global.fetch;
    global.fetch = (url, opts = {}) => {
        const u = String(url);
        const r = route(u);
        if (r === 'hang') {
            return new Promise((_, reject) => opts.signal && opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
        }
        return Promise.resolve(r).then((b) => (b instanceof Response ? b : new Response(b == null ? '' : b, { status: b == null ? 404 : 200 })));
    };
    t.after(() => { global.fetch = real; });
}

test('vidbolt: a server answering after 2 s but inside its step cap is heard (default settle)', async (t) => {
    // The live engine on the multimovies record, as providers/registry.js builds it.
    const rec = require('../lib/providers/records').get('multimovies');
    require('../providers/types/jsonSourceBlocks')._reset();
    const engine = require('../providers/types/json-source').create(rec, { deps: { imdbOf: async () => 'tt16539454', runtimeMinutes: async () => null }, current: () => rec });
    stubFetch(t, (u) => {
        if (/\/api\/resolve/.test(u)) {
            if (only(u) === 'vega') {
                return new Promise((r) => setTimeout(() => r(new Response(body('vega',
                    [{ url: TE_MASTER_URL, kind: 'hls', quality: '720p', language: 'Telugu' }]), { status: 200 })), 2300));
            }
            return new Response(body(only(u) || 'atlas', []), { status: 200 });
        }
        if (/vidbolt\.xyz\/movie\//.test(u)) return '<html></html>';
        if (u === TE_MASTER_URL) return TE_MASTER;
        if (/te\/a\.m3u8/.test(u)) return '#EXTM3U\n#EXTINF:6,\na0.ts\n#EXT-X-ENDLIST\n';
        return null;
    });
    const rows = await engine.resolveTitle('857598', 'movie', null, null);
    assert.equal(rows.upstreamError, undefined, `partial: ${rows.upstreamError}`);
    const te = rows.filter((r) => /pushpa2-te/.test(r.url || ''));
    assert.equal(te.length, 1, JSON.stringify(rows.map((r) => r.url)));
    assert.deepEqual(te[0].languages, ['Telugu']);
});

// ---- 2. "segment short 721b" (Cineverse canary, Pushpa 2, every run since
// 2026-12-17). Cineverse publishes vsembed for 857598; its master
// s71.westfieldcreative.online/.../master.txt is fMP4 with EXT-X-MAP. The
// verifier reads the init segment, which is a whole file of ~721 bytes:
// live 2026-12-19 init-s1080p-v1.woff -> 206, content-range bytes 0-722/723,
// ftyp isom + moov. The 1 KiB floor is for media segments, not init boxes.
function resp(status, buf, ct) {
    return {
        status, ok: status >= 200 && status < 300,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? ct : null) },
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
    };
}
function box(type, payload) {
    const b = Buffer.alloc(8 + payload.length);
    b.writeUInt32BE(b.length, 0);
    b.write(type, 4, 'latin1');
    payload.copy(b, 8);
    return b;
}
const FTYP = box('ftyp', Buffer.from('isom\0\0\0\x01isomavc1', 'latin1'));

function fmp4Fetch(init) {
    const routes = {
        'https://cdn.example/play/master.txt': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=856743,RESOLUTION=852x480\nindex-s540p-v1.txt\n',
        'https://cdn.example/play/index-s540p-v1.txt': '#EXTM3U\n#EXT-X-TARGETDURATION:8\n#EXT-X-MAP:URI="init-s540p-v1.woff"\n#EXTINF:8.008,\nseg-1-s540p-v1.woff2\n#EXT-X-ENDLIST\n',
    };
    return async (url) => {
        if (url === 'https://cdn.example/play/init-s540p-v1.woff') return resp(206, init, 'video/mp4');
        if (routes[url]) return resp(200, Buffer.from(routes[url]), 'text/plain');
        return resp(404, Buffer.alloc(0), '');
    };
}

test('segmentVerify: a whole 721 B fMP4 init segment (ftyp + moov) passes', async () => {
    const sv = require('../lib/media/segmentVerify');
    const init = Buffer.concat([FTYP, box('moov', Buffer.alloc(721 - FTYP.length - 8, 0))]);
    assert.equal(init.length, 721);
    const v = await sv.verifyOne({ url: 'https://cdn.example/play/master.txt', container: 'hls' }, { fetchImpl: fmp4Fetch(init) });
    assert.equal(v.ok, true, v.reason);
    assert.equal(v.container, 'mp4');
});

test('segmentVerify: a short init that is not ftyp + moov still fails', async () => {
    const sv = require('../lib/media/segmentVerify');
    const v = await sv.verifyOne({ url: 'https://cdn.example/play/master.txt', container: 'hls' },
        { fetchImpl: fmp4Fetch(Buffer.concat([FTYP, Buffer.alloc(500, 0x11)])) });
    assert.equal(v.ok, false);
    assert.match(v.reason, /^segment short/);
});

// ---- 3. Cineverse RRR (579974): the embed now publishes one server, Vidrift
// (proxy.php?p=vidrift -> embed.vidrift.net/embed/movie/579974; live
// 2026-12-19), and Vidrift answers not-listed (VM1 04:39:30 "orionStreams
// null on 2 host(s)"). The error said only "no supported playable sources",
// hiding which child said what. The child outcome must be in the message,
// and in the partial reason when rows exist.
// Review 2026-12-20: when the only child said not-listed and nothing errored,
// the answer is an empty notListed list (the child outcome kept in
// emptyReason); a child that errored still throws with its outcome.
test('linked: the no-rows answer names each child service and its outcome', async () => {
    const { resolveLinked } = require('../lib/mmhub/linkedResolver');
    const seed = '<iframe id="playerFrame" src="https://embed.vidrift.net/embed/movie/579974" data-platform="vidrift"></iframe>';
    const opts = (resolveService) => ({ provider: 'cineverse', display: 'Cineverse', seedText: seed, read: async () => ({ status: 404, text: '' }),
        resolveService, runtimeMinutes: async () => 0 });
    const rows = await resolveLinked('https://rozgarlelo.modiplay.xyz/embed/tmdb/movie?id=579974', { tmdbId: '579974', type: 'movie' },
        opts(async () => Object.assign([], { notListed: true })));
    assert.equal(rows.length, 0);
    assert.equal(rows.notListed, true);
    assert.equal(rows.emptyReason, 'vidrift: not listed');
    await assert.rejects(resolveLinked('https://rozgarlelo.modiplay.xyz/embed/tmdb/movie?id=579974', { tmdbId: '579974', type: 'movie' },
        opts(async () => { throw new Error('Vidrift: boom'); })),
    /^Error: Cineverse: no supported playable sources in published embed \(vidrift: Vidrift: boom\)$/);
});

test('linked: a partial answer names the failed child in upstreamError', async () => {
    const { resolveLinked } = require('../lib/mmhub/linkedResolver');
    const seed = '<a data-url="https://vidbolt.xyz/movie/579974" data-platform="vidbolt"></a>'
        + '<a data-url="https://embed.vidrift.net/embed/movie/579974" data-platform="vidrift"></a>';
    const rows = await resolveLinked('https://streams.example/embed/movie/tt8178634', { tmdbId: '579974', type: 'movie' },
        { provider: 'gdmirror', display: 'GD mirror', seedText: seed, read: async () => ({ status: 404, text: '' }), runtimeMinutes: async () => 0,
            resolveService: async (name) => (name === 'multimovies'
                ? Object.assign([{ url: 'https://stream.vidbolt.xyz/v/a.m3u8', audio: [] }], { upstreamError: 'multimovies vidbolt server(s) not heard: vega(cut)' })
                : Promise.reject(new Error('Vidrift: boom'))) });
    assert.equal(rows.length, 1);
    assert.match(rows.upstreamError, /^Some linked services failed: /);
    assert.match(rows.upstreamError, /multimovies-partial/);
    assert.match(rows.upstreamError, /vidrift: Vidrift: boom/);
});
