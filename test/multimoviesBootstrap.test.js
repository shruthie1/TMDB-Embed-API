'use strict';
const { test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-bootstrap-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'hosts.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'config.json');
delete process.env.RESOLVE_CONFIG_URL;
const protocol = require('../lib/media/vidboltProtocol');
const mm = require('../providers/multimovies');
let originalFetch, config;
beforeEach(() => {
    originalFetch = global.fetch; config = { ...mm._config };
    Object.assign(mm._config, { resolveStepMs: 1000, settleMs: 300, budgetMs: 2500, audioTimeoutMs: 100 });
    mm._clearServerList(); mm._clearDisguiseCache();
});
afterEach(async () => {
    await mm._disguiseSettled();
    global.fetch = originalFetch; Object.assign(mm._config, config); mm._clearServerList();
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

function fixture({ blocked = () => false, beforeEmbed = async () => {} } = {}) {
    const calls = [], issued = new Map(); let sequence = 0;
    global.fetch = async (value, opts = {}) => {
        const url = new URL(String(value));
        const headers = new Headers(opts.headers); calls.push({ url, headers });
        if (/^\/(movie|tv)\//.test(url.pathname)) {
            await beforeEmbed(opts.signal);
            if (blocked()) return new Response('blocked', { status: 403 });
            assert.equal(headers.get('sec-fetch-dest'), 'iframe');
            const id = url.pathname.split('/')[2], token = `ISSUED-${id}-${++sequence}`;
            issued.set(id, token);
            return new Response(`<script>window.__vbTok=${JSON.stringify(token)};window.__VB__={"servers":[{"id":"orion"}]};</script>`);
        }
        if (url.pathname === '/api/resolve') {
            const id = url.searchParams.get('id');
            assert.equal(headers.get('x-vb-token'), issued.get(id), 'title-scoped issued token');
            assert.equal(headers.get('sec-fetch-site'), 'same-origin');
            assert.equal(opts.redirect, 'manual');
            return Response.json({ stream: { server: 'orion', sources: [{ kind: 'hls', language: 'Telugu', url: `https://media.example/${id}/master.m3u8` }] } });
        }
        if (url.hostname === 'media.example') {
            assert.equal(headers.get('x-vb-token'), null, 'bootstrap token must never reach the CDN');
            if (url.pathname.endsWith('master.m3u8')) return new Response('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,AUDIO="a"\nvideo.m3u8\n');
            if (url.pathname.endsWith('.ts')) return new Response(Buffer.from([0x47, 0x40, 0x11, 0x10]));
            return new Response('#EXTM3U\n#EXTINF:4,\ns.ts\n#EXT-X-ENDLIST\n');
        }
        throw new Error('Unmocked host');
    };
    return { calls, issued };
}

test('parse only an issued JSON string; reject empty, malformed and header-injection values', () => {
    assert.equal(protocol.tokenFromHtml('window.__vbTok="fresh.token";'), 'fresh.token');
    for (const text of ['window.__vbTok="";', 'window.__vbTok=makeToken();', 'window.__vbTok="bad\\r\\nheader";', 'window.__vbTok="unterminated', '<html>legacy</html>'])
        assert.equal(protocol.tokenFromHtml(text), null);
});

test('bootstrap precedes every API ask; next resolve gets a fresh token even with cached server IDs', async () => {
    const { calls, issued } = fixture();
    const first = await mm.getMultimoviesStreams('1709391', 'movie');
    assert.equal(first.length, 1);
    assert.equal(first[0].selectableAudio, true);
    assert.ok(first[0].audio.some(a => a.language === 'te'));
    assert.equal(JSON.stringify(first).includes(issued.get('1709391')), false);
    const old = issued.get('1709391');
    await mm.getMultimoviesStreams('1709391', 'movie');
    assert.notEqual(issued.get('1709391'), old);
    assert.equal(calls.filter(c => c.url.pathname === '/movie/1709391').length, 2);
    await mm.getMultimoviesStreams('579974', 'movie');
    assert.notEqual(issued.get('579974'), issued.get('1709391'));
});

test('blocked bootstrap sends no API asks and a subsequent successful resolve recovers', async () => {
    let blocked = true;
    const { calls } = fixture({ blocked: () => blocked });
    await assert.rejects(mm.getMultimoviesStreams('1709391', 'movie'), /403/);
    assert.equal(calls.filter(c => c.url.pathname === '/api/resolve').length, 0);
    blocked = false;
    assert.equal((await mm.getMultimoviesStreams('1709391', 'movie')).length, 1);
});

test('invalidation during bootstrap cannot launch obsolete API asks; the next resolve proceeds', async () => {
    let started, release;
    const began = new Promise(r => { started = r; });
    const gate = new Promise(r => { release = r; });
    let first = true;
    const { calls } = fixture({ beforeEmbed: async () => { if (first) { first = false; started(); await gate; } } });
    const pending = mm.getMultimoviesStreams('1709391', 'movie').catch(() => []);
    await began; mm._clearServerList(); release(); await pending;
    assert.equal(calls.filter(c => c.url.pathname === '/api/resolve').length, 0);
    assert.equal((await mm.getMultimoviesStreams('1709391', 'movie')).length, 1);
});
