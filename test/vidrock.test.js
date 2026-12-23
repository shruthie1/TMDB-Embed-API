'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { decryptStreamUrl, streamFromMaster, tierOf, HEADERS } = require('../providers/vidrock');
const { normaliseStream } = require('../utils/streamSchema');
// The resolve-time byte check is a seam: these tests never read real segments.
// node --test runs each file in its own process, so this stub stays here.
require('../providers/vidrock')._deps.verifyBytes = async () => null;
// Subtitles are a seam too: the fetch mocks below count every non-api call.
require('../providers/vidrock')._deps.fetchSubs = async () => new Response('[]', { status: 200 });

// Recorded 2026-11-20: vidrock.net/api/movie/27205, server "Nova". The
// expected plaintext is what the original scraper's own AES code returned for
// the same input (14/14 entries matched across 27205 and 784572).
const NOVA = {
    url: '-WbKBfm9CChGjJWuVrVU6T6TEoIVdNOz0eXYNN336-y0s8GqCGI9XN4epuDfzC9RyC4rA2s4wjVpnFuRt4-9pp_8AoBNEnf9gxSTKMKlfTdyF4v1QgmfEf5hut92i15kZcWJTUe8s5t3oj0TFjeBXgOv1pnmkzZT',
    language: 'English', flag: 'us', type: 'hls',
};
const NOVA_URL = 'https://vercetti.org/movie/bTwndMfHcTPIrd1MKnTeMHTOhoPAxg6Ufd7DYNj-mzQ.IOpUPRGB/bigtits.m3u8';
const NOVA_MASTER = [
    '#EXTM3U', '#EXT-X-VERSION:3',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080', 'https://vercetti.org/seg/a',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720', 'https://vercetti.org/seg/b',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360', 'https://vercetti.org/seg/c', '',
].join('\n');

test('decrypts a recorded server url to the same URL the scraper got', () => {
    assert.equal(decryptStreamUrl(NOVA.url), NOVA_URL);
});

test('too-short ciphertext throws', () => {
    assert.throws(() => decryptStreamUrl('AAAA'), /too short/);
});

test('Nova row: 1080p, unconfirmed English not claimed, no switchable audio, vidrock headers', () => {
    const row = streamFromMaster('Nova', NOVA, NOVA_URL, NOVA_MASTER);
    const n = normaliseStream(row);
    assert.equal(n.quality, '1080p');
    assert.deepEqual(n.languages, []);
    assert.equal(n.selectableAudio, false);
    assert.equal(n.container, 'hls');
    assert.equal(row.headers.Referer, 'https://vidrock.net/');
    assert.equal(row.headers.Origin, 'https://vidrock.net');
    assert.deepEqual(row.headers, HEADERS);
});

// VM logs 2026-11-20..24: 6 of 8 servers were dropped as "master has no
// variants". A media playlist (#EXTINF segments) is playable on its own, so it
// is kept as a single-variant row. The stated language stays a hint only.
test('a media playlist (no variants) is kept as one Auto row, language not invented', () => {
    const row = streamFromMaster('Lyra', NOVA, NOVA_URL, '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts\n#EXT-X-ENDLIST\n');
    assert.ok(row, 'a playable media playlist was dropped');
    assert.equal(row.quality, 'Auto');
    assert.equal(row.container, 'hls');
    assert.equal(row.url, NOVA_URL);
    assert.deepEqual(row.languages, []);
    assert.equal(row.statedLanguage, 'English');
    assert.deepEqual(row.levels, []);
    assert.equal(row.selectableAudio, false);
    const n = normaliseStream(row);
    assert.deepEqual(n.languages, []);
    assert.equal(n.quality, 'Auto');
});

test('a body that is not a playlist (HTML error page, empty) still yields no row', () => {
    assert.equal(streamFromMaster('Atlas', NOVA, NOVA_URL, '<!DOCTYPE html><html><head><title>502</title></head></html>'), null);
    assert.equal(streamFromMaster('Atlas', NOVA, NOVA_URL, ''), null);
    assert.equal(streamFromMaster('Atlas', NOVA, NOVA_URL, '#EXTM3U\n#EXT-X-ENDLIST\n'), null);
});

test('master AUDIO renditions are declared when present', () => {
    const text = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="tel",NAME="Telugu",URI="t.m3u8"\n'
        + '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="hin",NAME="Hindi",URI="h.m3u8"\n'
        + '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a",RESOLUTION=1280x720\nv.m3u8\n';
    const n = normaliseStream(streamFromMaster('X', { language: '' }, 'https://x/m.m3u8', text));
    assert.equal(n.selectableAudio, true);
    assert.deepEqual(n.languages, ['Telugu', 'Hindi']);
});

test('quality tiers follow the scraper (width or height)', () => {
    assert.equal(tierOf(1920, 800), '1080p');
    assert.equal(tierOf(1280, 720), '720p');
    assert.equal(tierOf(640, 360), '360p');
    assert.equal(tierOf(0, 0), null);
});

// L1 (2026-11-20). The server's `language` is a hint, not a fact: Radhe Shyam
// 673392's Nova row said English over a Hindi track. It labels the row only
// when the master's own AUDIO renditions confirm it; otherwise the row stays
// unlabelled and the hint is kept on `statedLanguage`.
test('L1: stated language with no EXT-X-MEDIA leaves the row unlabelled, hint kept', () => {
    const row = streamFromMaster('Nova', NOVA, NOVA_URL, NOVA_MASTER);
    assert.deepEqual(row.languages, []);
    assert.equal(row.statedLanguage, 'English');
    const n = normaliseStream(row);
    assert.deepEqual(n.languages, []);
    assert.equal(n.language, undefined);
});

test('L1: stated language confirmed by a master AUDIO rendition labels the row', () => {
    const text = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="eng",NAME="English",URI="e.m3u8"\n'
        + '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a",RESOLUTION=1920x1080\nv.m3u8\n';
    const n = normaliseStream(streamFromMaster('Nova', NOVA, 'https://x/m.m3u8', text));
    assert.deepEqual(n.languages, ['English']);
});

test('L1: stated language contradicted by the master is dropped, renditions kept', () => {
    const text = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="hin",NAME="Hindi",URI="h.m3u8"\n'
        + '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a",RESOLUTION=1920x1080\nv.m3u8\n';
    const row = streamFromMaster('Nova', NOVA, 'https://x/m.m3u8', text);
    assert.deepEqual(normaliseStream(row).languages, ['Hindi']);
    assert.equal(row.statedLanguage, 'English');
});

// P7a (2026-11-20). vercetti.org answers a sporadic 403 on the SAME master URL
// regardless of age (laptop: 1 of 10 fetches at 3s spacing; 403 at t=20s then
// 200 at 40/60/80s). On VM1 that dropped the only row twice in 20 minutes.
test('P7a: one master 403 is retried once and the row survives', async (t) => {
    const { getVidrockStreams } = require('../providers/vidrock');
    const realFetch = global.fetch;
    let masterCalls = 0;
    global.fetch = async (url) => {
        if (String(url).startsWith('https://vidrock.net/api/')) {
            return new Response(JSON.stringify({ Nova: NOVA }), { status: 200 });
        }
        masterCalls += 1;
        return masterCalls === 1 ? new Response('', { status: 403 }) : new Response(NOVA_MASTER, { status: 200 });
    };
    t.after(() => { global.fetch = realFetch; });
    const rows = await getVidrockStreams('27205', 'movie');
    assert.equal(masterCalls, 2);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, NOVA_URL);
});

// Audit 11-24: 80 vidrock answers over 28 titles were cached 30 min after a
// master was dropped on a 502 (Atlas 68x, Orion 27x). A 5xx drop is partial.
async function twoServers(t, secondStatus) {
    const { getVidrockStreams } = require('../providers/vidrock');
    const realFetch = global.fetch;
    let masterCalls = 0;
    global.fetch = async (url) => {
        if (String(url).startsWith('https://vidrock.net/api/')) {
            return new Response(JSON.stringify({ Nova: NOVA, Atlas: NOVA }), { status: 200 });
        }
        masterCalls += 1;
        return masterCalls === 1 ? new Response(NOVA_MASTER, { status: 200 }) : new Response('x', { status: secondStatus });
    };
    t.after(() => { global.fetch = realFetch; });
    return getVidrockStreams('27205', 'movie');
}
test('a master dropped on HTTP 502 marks the answer partial (not cached as complete)', async (t) => {
    const rows = await twoServers(t, 502);
    assert.equal(rows.length, 1);
    assert.match(rows.upstreamError, /dropped: \w+: HTTP 502/);
    assert.deepEqual(rows.drops.drops, { 'master-unreadable': 1 }, 'accounted as slow, not a filter of ours');
});
test('a master dropped on HTTP 404 keeps the answer complete', async (t) => {
    const rows = await twoServers(t, 404);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows.drops.drops, { 'master-http': 1 });
    assert.equal(rows.upstreamError, undefined);
});

// Runtime metadata is a controlled seam; provider unit tests never call TMDB.
const vidrockRuntime = require('../providers/vidrock');
const realRuntimeMinutes = vidrockRuntime._deps.runtimeMinutes;
beforeEach(() => { vidrockRuntime._deps.runtimeMinutes = async () => null; });
afterEach(() => { vidrockRuntime._deps.runtimeMinutes = realRuntimeMinutes; });

function completedMovie(seconds) {
  return '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="te",NAME="Telugu",URI="audio.m3u8"\n'
    + '#EXTINF:' + seconds + ',\nseg.ts\n#EXT-X-ENDLIST\n';
}

test('completed 20-minute movie is excluded before listing and a later full version still resolves', async (t) => {
  const realFetch = global.fetch;
  let seconds = 1200.2;
  let lookups = 0;
  vidrockRuntime._deps.runtimeMinutes = async () => { lookups++; return 150; };
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify({ Nova: NOVA, Atlas: NOVA }))
    : new Response(completedMovie(seconds));
  t.after(() => { global.fetch = realFetch; });
  const rejected = await vidrockRuntime.getVidrockStreams('1709391', 'movie');
  assert.equal(rejected.length, 0, 'the exact phone failure: 20m is not the 150m film');
  assert.equal(rejected.notListed, true, 'invalid title content must not mark the provider host down');
  assert.equal(lookups, 1, 'metadata shared across server entries');
  seconds = 9000;
  const next = await vidrockRuntime.getVidrockStreams('1709391', 'movie');
  assert.equal(next.length, 1, 'deduped full-length row must survive the next request');
  assert.equal(next.notListed, undefined);
  assert.deepEqual(next[0].audio.map((track) => track.language), ['te'], 'original Telugu track metadata is preserved');
});

test('missing runtime metadata keeps the source; a later known runtime can reject it', async (t) => {
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify({ Nova: NOVA })) : new Response(completedMovie(1200));
  t.after(() => { global.fetch = realFetch; });
  vidrockRuntime._deps.runtimeMinutes = async () => { throw new Error('metadata temporarily unavailable'); };
  assert.equal((await vidrockRuntime.getVidrockStreams('1709391', 'movie')).length, 1);
  vidrockRuntime._deps.runtimeMinutes = async () => 150;
  const next = await vidrockRuntime.getVidrockStreams('1709391', 'movie');
  assert.equal(next.length, 0);
  assert.equal(next.notListed, true);
});

test('live windows, master playlists and TV episodes do not use a movie-duration rejection', async (t) => {
  const realFetch = global.fetch;
  let body = completedMovie(1200).replace('#EXT-X-ENDLIST', '');
  let lookups = 0;
  global.fetch = async (url) => String(url).includes('/api/')
    ? new Response(JSON.stringify({ Nova: NOVA })) : new Response(body);
  t.after(() => { global.fetch = realFetch; });
  vidrockRuntime._deps.runtimeMinutes = async () => { lookups++; return 150; };
  assert.equal((await vidrockRuntime.getVidrockStreams('1709391', 'movie')).length, 1);
  body = NOVA_MASTER;
  assert.equal((await vidrockRuntime.getVidrockStreams('1709391', 'movie')).length, 1);
  body = completedMovie(1200);
  assert.equal((await vidrockRuntime.getVidrockStreams('1709391', 'tv', 1, 1)).length, 1);
  assert.equal(lookups, 0);
});

test('a known short file mixed with a network failure remains incomplete, not notListed', async (t) => {
  const realFetch = global.fetch;
  let calls = 0;
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify({ Nova: NOVA, Atlas: NOVA }))
    : ++calls === 1 ? new Response(completedMovie(1200)) : new Response('', { status: 502 });
  t.after(() => { global.fetch = realFetch; });
  vidrockRuntime._deps.runtimeMinutes = async () => 150;
  const rows = await vidrockRuntime.getVidrockStreams('1709391', 'movie');
  assert.equal(rows.length, 0);
  assert.equal(rows.notListed, undefined);
  assert.match(rows.upstreamError, /HTTP 502/);
});

// RRR 579974 (laptop, 2026-12-23): Nova's and Astra's segments are 72 B WebP /
// 70 B PNG placeholders (Nova 30 of 30 sampled, 1080p seg 0 real), Atlas is
// real TS. Before: all three listed, Nova and Astra with no byteCheck on the
// single-provider route and outside the aggregate's top 3.
// GCM under the stream key, as vidrock.net encrypts each server url.
function enc(url) {
  const { createCipheriv, randomBytes } = require('crypto');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', vidrockRuntime._internal.streamKey(), iv);
  const body = Buffer.concat([c.update(url, 'utf8'), c.final()]);
  return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

test('placeholder segments (first or middle) drop the row; real bytes keep it', async (t) => {
  const realFetch = global.fetch;
  const urls = { Atlas: 'https://cdn2.ngcloud.app/a.m3u8', Nova: 'https://planetaryodyssey.xyz/n.m3u8', Astra: 'https://cdn.ngcloud.app/s.m3u8' };
  const verdict = { Atlas: { ok: true, container: 'ts' }, Nova: { ok: false, reason: 'middle segment short 72b' }, Astra: { ok: false, reason: 'segment short 70b' } };
  const body = Object.fromEntries(Object.entries(urls).map(([k, u]) => [k, { ...NOVA, url: enc(u) }]));
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify(body)) : new Response(NOVA_MASTER);
  t.after(() => { global.fetch = realFetch; vidrockRuntime._deps.verifyBytes = async () => null; });
  const checked = [];
  vidrockRuntime._deps.verifyBytes = async (row) => {
    checked.push(row.url);
    assert.equal(row.headers.Referer, 'https://vidrock.net/', 'checked with the headers the row plays with');
    return verdict[Object.keys(urls).find((k) => urls[k] === row.url)];
  };
  const rows = await vidrockRuntime.getVidrockStreams('579974', 'movie');
  assert.deepEqual(checked.sort(), Object.values(urls).sort(), 'every server checked once');
  assert.deepEqual(rows.map((r) => r.url), [urls.Atlas]);
  assert.equal(rows.upstreamError, undefined, 'placeholder bytes are the answer, not a blip');
});

test('a byte-check timeout, network error or variant 403 keeps the row unmarked', async (t) => {
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify({ Nova: NOVA })) : new Response(NOVA_MASTER);
  t.after(() => { global.fetch = realFetch; vidrockRuntime._deps.verifyBytes = async () => null; });
  for (const v of [{ ok: false, reason: 'timeout' }, { ok: false, reason: 'network ECONNRESET' }, { ok: false, reason: 'variant http 403' }, { ok: false, reason: 'http 403' }, null]) {
    vidrockRuntime._deps.verifyBytes = async () => v;
    const rows = await vidrockRuntime.getVidrockStreams('579974', 'movie');
    assert.equal(rows.length, 1, JSON.stringify(v));
    assert.equal(rows[0].byteCheck, undefined, JSON.stringify(v));
  }
  vidrockRuntime._deps.verifyBytes = async () => { throw new Error('boom'); };
  assert.equal((await vidrockRuntime.getVidrockStreams('579974', 'movie')).length, 1, 'a thrown check keeps the row');
});

// HTML or text in place of a segment can be a throttle page (CLAUDE.md #4:
// NetMirror's throttle arrives as HTTP 200), so it marks, never drops.
test('a refused first segment (HTTP 404) or an HTML/text segment keeps the row but marks it, so it sinks', async (t) => {
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify({ Nova: NOVA })) : new Response(NOVA_MASTER);
  t.after(() => { global.fetch = realFetch; vidrockRuntime._deps.verifyBytes = async () => null; });
  for (const reason of ['segment http 404', 'segment html', 'middle segment html', 'middle segment text']) {
    vidrockRuntime._deps.verifyBytes = async () => ({ ok: false, reason });
    const rows = await vidrockRuntime.getVidrockStreams('579974', 'movie');
    assert.equal(rows.length, 1, reason);
    assert.deepEqual(rows[0].byteCheck, { ok: false, reason });
  }
});

test('the byte check runs beside the master read, not after it', async (t) => {
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('/api/movie/')) return new Response(JSON.stringify({ Nova: NOVA }));
    await new Promise((r) => setTimeout(r, 300));
    return new Response(NOVA_MASTER);
  };
  t.after(() => { global.fetch = realFetch; vidrockRuntime._deps.verifyBytes = async () => null; });
  vidrockRuntime._deps.verifyBytes = () => new Promise((r) => setTimeout(() => r({ ok: true }), 300));
  const t0 = Date.now();
  assert.equal((await vidrockRuntime.getVidrockStreams('579974', 'movie')).length, 1);
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0} ms`);
});

test('the resolve waits for a middle verdict that came after the grace', async (t) => {
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify({ Nova: NOVA })) : new Response(NOVA_MASTER);
  t.after(() => { global.fetch = realFetch; vidrockRuntime._deps.verifyBytes = async () => null; });
  vidrockRuntime._deps.verifyBytes = async () => {
    const pass = { ok: true, reason: null, container: 'ts' };
    Object.defineProperty(pass, 'later', { value: Promise.resolve({ ok: false, reason: 'middle segment short 72b' }) });
    return pass;
  };
  assert.equal((await vidrockRuntime.getVidrockStreams('579974', 'movie')).length, 0);
});

// A CDN-wide placeholder fault is not "this title is missing" (notListed):
// the drop account says refused with reason placeholder, so it is not a
// breaker miss, not cached empty, and the self-heal pages can see it.
test('every server a placeholder: refused with reason placeholder, never notListed', async (t) => {
  const realFetch = global.fetch;
  const body = { Nova: { ...NOVA, url: enc('https://planetaryodyssey.xyz/n.m3u8') }, Astra: { ...NOVA, url: enc('https://cdn.ngcloud.app/s.m3u8') } };
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify(body)) : new Response(NOVA_MASTER);
  t.after(() => { global.fetch = realFetch; vidrockRuntime._deps.verifyBytes = async () => null; });
  vidrockRuntime._deps.verifyBytes = async () => ({ ok: false, reason: 'segment short 72b' });
  const rows = await vidrockRuntime.getVidrockStreams('579974', 'movie');
  assert.equal(rows.length, 0);
  assert.equal(rows.notListed, undefined);
  assert.equal(rows.drops.state, 'refused');
  assert.equal(rows.drops.found, 2);
  assert.deepEqual(rows.drops.drops, { placeholder: 2 });
});

test('a usable row next to a placeholder: state ok, the placeholder still accounted', async (t) => {
  const realFetch = global.fetch;
  const urls = { Atlas: 'https://cdn2.ngcloud.app/a.m3u8', Nova: 'https://planetaryodyssey.xyz/n.m3u8' };
  const body = Object.fromEntries(Object.entries(urls).map(([k, u]) => [k, { ...NOVA, url: enc(u) }]));
  global.fetch = async (url) => String(url).includes('/api/movie/')
    ? new Response(JSON.stringify(body)) : new Response(NOVA_MASTER);
  t.after(() => { global.fetch = realFetch; vidrockRuntime._deps.verifyBytes = async () => null; });
  vidrockRuntime._deps.verifyBytes = async (row) => (row.url === urls.Nova ? { ok: false, reason: 'middle segment short 72b' } : { ok: true });
  const rows = await vidrockRuntime.getVidrockStreams('579974', 'movie');
  assert.equal(rows.length, 1);
  assert.equal(rows.drops.state, 'ok');
  assert.deepEqual(rows.drops.drops, { placeholder: 1 });
});

// The api's real "no source" reply (laptop 2026-12-23, ids 999999999 and
// 1384528): every named server present with url "". That is a clean miss.
// Anything else is a shape we do not know, and must not read as one.
test('api reply shape: all-empty servers is a clean miss; error, array, non-JSON or url-less entries are shape drops', async (t) => {
  const realFetch = global.fetch;
  let reply;
  global.fetch = async () => new Response(reply);
  t.after(() => { global.fetch = realFetch; });
  const empty = { url: '', language: '', flag: '', type: '' };
  reply = JSON.stringify({ Atlas: empty, Nova: empty, Astra: empty });
  const miss = await vidrockRuntime.getVidrockStreams('999999999', 'movie');
  assert.equal(miss.length, 0);
  assert.equal(miss.drops, undefined, 'clean miss: no account, the empty cache applies');
  for (const r of [JSON.stringify({ error: 'Not found' }), '[]', '<html>moved</html>', JSON.stringify({ Atlas: { link: 'x' } }), JSON.stringify({ Atlas: { url: 5 } }), '{}']) {
    reply = r;
    const rows = await vidrockRuntime.getVidrockStreams('579974', 'movie');
    assert.equal(rows.length, 0, r);
    assert.equal(rows.drops && rows.drops.state, 'dropped-all', r);
    assert.deepEqual(rows.drops.drops, { shape: 1 }, r);
  }
});
