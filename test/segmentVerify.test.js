'use strict';
require('./helpers/netmirrorOnServer'); // NetMirror as a server fan-out member (app only since 2026-12-26)
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const sv = require('../lib/media/segmentVerify');

// Fake fetch: url -> { status, body (Buffer|string), ct, delayMs, throw }.
function fakeFetch(routes, log) {
    return async (url, init) => {
        if (log) log.push({ url, headers: init.headers });
        const r = routes[url];
        if (!r) return resp(404, '');
        if (r.throw) throw new Error(r.throw);
        if (r.delayMs) {
            await new Promise((res, rej) => {
                const t = setTimeout(res, r.delayMs);
                init.signal.addEventListener('abort', () => {
                    clearTimeout(t);
                    const e = new Error('aborted'); e.name = 'AbortError'; rej(e);
                });
            });
        }
        return resp(r.status || 200, r.body, r.ct);
    };
}
function resp(status, body, ct) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''));
    return {
        status, ok: status >= 200 && status < 300,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? ct || '' : null) },
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
    };
}
// 4KB of MPEG-TS: sync byte every 188 bytes.
function tsBytes() {
    const b = Buffer.alloc(4096, 0xff);
    for (let i = 0; i < b.length; i += 188) b[i] = 0x47;
    return b;
}
function mp4Bytes() {
    const b = Buffer.alloc(4096, 0);
    b.writeUInt32BE(32, 0); b.write('ftyp', 4, 'latin1'); b.write('isom', 8, 'latin1');
    return b;
}
const HTML = '<!DOCTYPE html><html><body>Too Many Requests in Short Period of Time</body></html>' + ' '.repeat(2000);
const master = (variant) => `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720\n${variant}\n`;
const media = (seg) => `#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n${seg}\n#EXT-X-ENDLIST\n`;
const s = (name, url, extra) => ({ name, provider: name, url, languages: ['Telugu'], quality: '1080p', ...extra });

beforeEach(() => sv.clearVerifyCache());

test('a real HLS segment passes: master -> variant -> ranged TS read', async () => {
    const log = [];
    const f = fakeFetch({
        'https://a/m.m3u8': { body: master('v.m3u8') },
        'https://a/v.m3u8': { body: media('seg0.ts') },
        'https://a/seg0.ts': { body: tsBytes() },
    }, log);
    const v = await sv.verifyOne({ url: 'https://a/m.m3u8', headers: { Referer: 'https://a/' } }, { fetchImpl: f });
    assert.equal(v.ok, true, JSON.stringify(v));
    const segReq = log.find((l) => l.url === 'https://a/seg0.ts');
    assert.equal(segReq.headers.Range, 'bytes=0-4095');
    assert.equal(segReq.headers.Referer, 'https://a/', 'stream headers ride on every hop');
});

test('HTML posing as a segment fails; an empty playlist fails', async () => {
    const f = fakeFetch({
        'https://b/m.m3u8': { body: media('seg0.ts') },
        'https://b/seg0.ts': { body: HTML, ct: 'video/mp2t' },
        'https://c/m.m3u8': { body: '#EXTM3U\n#EXT-X-ENDLIST\n' },
    });
    const html = await sv.verifyOne({ url: 'https://b/m.m3u8' }, { fetchImpl: f });
    assert.equal(html.ok, false);
    assert.match(html.reason, /html/);
    const empty = await sv.verifyOne({ url: 'https://c/m.m3u8' }, { fetchImpl: f });
    assert.deepEqual(empty, { ok: false, reason: 'empty-playlist' });
});

test('mp4 needs ftyp; short and HTML bodies fail', async () => {
    const f = fakeFetch({
        'https://d/ok.mp4': { body: mp4Bytes() },
        'https://d/noftyp.mp4': { body: Buffer.alloc(4096, 7) },
        'https://d/short.mp4': { body: Buffer.alloc(200, 7) },
        'https://d/html.mp4': { body: HTML },
    });
    assert.equal((await sv.verifyOne({ url: 'https://d/ok.mp4' }, { fetchImpl: f })).ok, true);
    assert.equal((await sv.verifyOne({ url: 'https://d/noftyp.mp4' }, { fetchImpl: f })).reason, 'no ftyp');
    assert.match((await sv.verifyOne({ url: 'https://d/short.mp4' }, { fetchImpl: f })).reason, /^short/);
    assert.equal((await sv.verifyOne({ url: 'https://d/html.mp4' }, { fetchImpl: f })).reason, 'html');
});

test('one retry on a network error, then a verdict', async () => {
    let n = 0;
    const f = async (url, init) => {
        n++;
        if (n === 1) throw new Error('ECONNRESET');
        return fakeFetch({ 'https://e/x.mp4': { body: mp4Bytes() } })(url, init);
    };
    const v = await sv.verifyOne({ url: 'https://e/x.mp4' }, { fetchImpl: f });
    assert.equal(v.ok, true);
    assert.equal(n, 2);
});

test('HTML stream ranked first is demoted, never dropped, and keeps its language group', async () => {
    const f = fakeFetch({
        'https://bad/m.m3u8': { body: media('s.ts') },
        'https://bad/s.ts': { body: HTML },
        'https://good/m.m3u8': { body: media('s.ts') },
        'https://good/s.ts': { body: tsBytes() },
    });
    const list = [
        s('Bad', 'https://bad/m.m3u8'),
        s('Good', 'https://good/m.m3u8'),
        s('Hindi', 'https://hin/x.mp4', { languages: ['Hindi'] }),
    ];
    const out = await sv.verifyTopStreams(list, { fetchImpl: f });
    assert.equal(out.length, list.length, 'nothing removed');
    assert.deepEqual(out.map((x) => x.name), ['Bad', 'Good', 'Hindi'], 'verify does not reorder by itself');
    assert.equal(out[0].byteCheck.ok, false);
    assert.equal(out[1].byteCheck.ok, true);
    // Canonical comparator rule (mirrors apiServer.js): language, then dead.
    const rank = (x) => [x.languages.includes('Telugu') ? 0 : 1, x.byteCheck && x.byteCheck.ok === false ? 1 : 0];
    const sorted = out.map((x, i) => ({ x, i })).sort((a, b) => {
        const ra = rank(a.x); const rb = rank(b.x);
        return ra[0] - rb[0] || ra[1] - rb[1] || a.i - b.i;
    }).map(({ x }) => x.name);
    assert.deepEqual(sorted, ['Good', 'Bad', 'Hindi'], 'dead Telugu still above live Hindi');
});

test('a timeout demotes, does not drop, and stays inside the attempt cap', async () => {
    const f = fakeFetch({ 'https://slow/x.mp4': { body: mp4Bytes(), delayMs: 5000 } });
    const list = [s('Slow', 'https://slow/x.mp4')];
    const t0 = Date.now();
    const out = await sv.verifyTopStreams(list, { fetchImpl: f, attemptMs: 150, budgetMs: 1000 });
    assert.ok(Date.now() - t0 < 900, `took ${Date.now() - t0}ms`);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].byteCheck, { ok: false, reason: 'timeout' });
});

test('a passing top candidate does not wait for slower runners-up', async () => {
    const f = fakeFetch({
        'https://fast/x.mp4': { body: mp4Bytes() },
        'https://slow2/x.mp4': { body: mp4Bytes(), delayMs: 800 },
    });
    const list = [s('Fast', 'https://fast/x.mp4'), s('Slow', 'https://slow2/x.mp4')];
    const t0 = Date.now();
    const out = await sv.verifyTopStreams(list, { fetchImpl: f, attemptMs: 2000, budgetMs: 3000 });
    const took = Date.now() - t0;
    assert.ok(took < 300, `took ${took}ms`);
    assert.equal(out.length, 2);
    assert.equal(out[0].byteCheck.ok, true);
    assert.equal(out[1].byteCheck, undefined, 'still running, so no verdict yet');
});

test('verdicts are cached by URL: a second resolve does not refetch', async () => {
    const log = [];
    const f = fakeFetch({ 'https://c1/x.mp4': { body: mp4Bytes() } }, log);
    await sv.verifyTopStreams([s('A', 'https://c1/x.mp4')], { fetchImpl: f });
    await sv.verifyTopStreams([s('A', 'https://c1/x.mp4')], { fetchImpl: f });
    assert.equal(log.length, 1);
    assert.equal(sv.CACHE_MS, 120000);
});

test('only the top 3 are fetched, own-server urls are skipped, count never changes', async () => {
    const log = [];
    const routes = {};
    for (let i = 0; i < 6; i++) routes[`https://n${i}/x.mp4`] = { body: HTML };
    const f = fakeFetch(routes, log);
    const list = [s('Own', 'http://me:8787/castle-demux/1/master.m3u8'),
        ...[0, 1, 2, 3, 4, 5].map((i) => s(`N${i}`, `https://n${i}/x.mp4`))];
    const out = await sv.verifyTopStreams(list, { fetchImpl: f, skipPrefix: 'http://me:8787' });
    assert.equal(out.length, list.length);
    assert.deepEqual([...new Set(log.map((l) => l.url))], ['https://n0/x.mp4', 'https://n1/x.mp4', 'https://n2/x.mp4']);
    assert.equal(out[0].byteCheck, undefined);
});

test('prewarmTopStreams starts the top 3 checks at once and does not wait for them', async () => {
    const log = [];
    const routes = {};
    for (let i = 0; i < 5; i++) routes[`https://p${i}/x.mp4`] = { body: mp4Bytes(), delayMs: 300 };
    const f = fakeFetch(routes, log);
    const list = [s('Own', 'http://me:8787/castle-demux/1/master.m3u8'),
        ...[0, 1, 2, 3, 4].map((i) => s(`P${i}`, `https://p${i}/x.mp4`))];
    const t0 = Date.now();
    const started = sv.prewarmTopStreams(list, { fetchImpl: f, skipPrefix: 'http://me:8787' });
    assert.ok(Date.now() - t0 < 50, 'prewarm returns at once');
    assert.deepEqual(started, ['https://p0/x.mp4', 'https://p1/x.mp4', 'https://p2/x.mp4']);
    assert.deepEqual([...new Set(log.map((l) => l.url))], started);
});

test('verifyTopStreams after a prewarm joins the running checks: same verdicts, no refetch, no full wait', async () => {
    const log = [];
    const f = fakeFetch({
        'https://w0/x.mp4': { body: mp4Bytes(), delayMs: 600 },
        'https://w1/x.mp4': { body: HTML, delayMs: 600 },
    }, log);
    const list = [s('W0', 'https://w0/x.mp4'), s('W1', 'https://w1/x.mp4')];
    sv.prewarmTopStreams(list, { fetchImpl: f, attemptMs: 2000 });
    await new Promise((r) => setTimeout(r, 450));
    const t0 = Date.now();
    const out = await sv.verifyTopStreams(list, { fetchImpl: f, attemptMs: 2000, budgetMs: 3000 });
    const took = Date.now() - t0;
    assert.ok(took < 400, `final verify took ${took}ms after a 450 ms head start`);
    assert.equal(log.length, 2, 'each url fetched once');
    assert.equal(out[0].byteCheck.ok, true);
});

test('prewarmTopStreams with an empty or unverifiable list starts nothing', () => {
    assert.deepEqual(sv.prewarmTopStreams([], {}), []);
    assert.deepEqual(sv.prewarmTopStreams([s('Own', 'http://me:8787/a.m3u8')], { skipPrefix: 'http://me:8787', fetchImpl: async () => { throw new Error('no'); } }), []);
});

// Route level: the real sortStreamsCanonically in apiServer.js, real wiring.
test('/api/streams demotes an HTML-serving Telugu stream below a live one and drops nothing', async () => {
    const path = require('path');
    const stub = (rel, exports) => {
        const id = require.resolve(path.join(__dirname, '..', rel));
        require.cache[id] = { id, filename: id, loaded: true, exports };
    };
    const mk = (provider, lang, url) => ({ provider, name: provider, title: `${provider} ${lang}`, quality: '1080p',
        url, container: 'mp4', languages: [lang] });
    const fake = {
        castletv: { name: 'castletv', enabled: true,
            fetch: async () => [mk('CastleTV', 'Telugu', 'https://dead.example/a.mp4'),
                mk('Other', 'Telugu', 'https://live.example/b.mp4')] },
        netmirror: { name: 'netmirror', enabled: true,
            fetch: async () => [mk('NetMirror', 'Hindi', 'https://hindi.example/c.mp4')] },
    };
    stub('providers/registry.js', {
        listProviders: () => Object.keys(fake).map((name) => ({ name, enabled: true })),
        getProvider: (n) => fake[String(n).toLowerCase()] || null,
        PROVIDER_DEADLINE_MS: 20000,
    });
    process.env.PRIMARY_PROVIDERS = 'castletv,netmirror';
    process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
    const realTmdb = require('../utils/tmdb');
    stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });

    const realFetch = globalThis.fetch;
    const upstream = fakeFetch({
        'https://dead.example/a.mp4': { body: HTML, ct: 'text/html' },
        'https://live.example/b.mp4': { body: mp4Bytes() },
        'https://hindi.example/c.mp4': { body: mp4Bytes() },
    });
    globalThis.fetch = (url, init) => (String(url).startsWith('http://127.0.0.1') ? realFetch(url, init) : upstream(url, init));
    const app = require('../apiServer');
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise((r) => server.once('listening', r));
        const r = await realFetch(`http://127.0.0.1:${server.address().port}/api/streams/movie/4242`);
        const d = await r.json();
        assert.equal(d.count, 3, 'nothing removed');
        assert.deepEqual(d.streams.map((x) => x.provider), ['Other', 'CastleTV', 'NetMirror']);
        assert.deepEqual(d.streams[1].byteCheck, { ok: false, reason: 'html' });
        assert.equal(d.streams[0].byteCheck.ok, true);
    } finally {
        server.close();
        globalThis.fetch = realFetch;
    }
});

// 2026-11-24 ShowsSt movie/1359490: every HLS segment on p16-sg.tiktokcdn.com
// is a 70 B 1x1 PNG served 200 image/png. That first segment fails the check.
test('a 70 B PNG placeholder segment fails as short', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415408d76360606060000000050001'
        + '5ef32a3a0000000049454e44ae426082', 'hex');
    const f = fakeFetch({
        'https://cdn.ngcloud.app/movie/x': { body: '#EXTM3U\n#EXTINF:6.44,\nhttps://p16-sg.tiktokcdn.com/obj/s0\n', ct: 'application/vnd.apple.mpegurl' },
        'https://p16-sg.tiktokcdn.com/obj/s0': { body: png, ct: 'image/png' },
    });
    const v = await sv.verifyOne({ url: 'https://cdn.ngcloud.app/movie/x', container: 'hls' }, { fetchImpl: f });
    assert.equal(png.length, 70);
    assert.equal(v.ok, false);
    assert.match(v.reason, /^segment short 70b/);
});

// Cold RRR 2026-11-24: the last-known-good check and verify-top read the same
// master + segment back to back (+1751 ms on the first answer). The LKG check
// now goes through cachedVerify, so verify-top reuses its verdict.
test('a cachedVerify verdict (LKG check) is reused by verifyTopStreams: no refetch', async () => {
    const log = [];
    const f = fakeFetch({
        'https://a/m.m3u8': { body: master('v.m3u8') },
        'https://a/v.m3u8': { body: media('seg0.ts') },
        'https://a/seg0.ts': { body: tsBytes() },
    }, log);
    const row = s('insertunit', 'https://a/m.m3u8');
    const v = await sv.cachedVerify(row, { fetchImpl: f });
    assert.equal(v.ok, true);
    const n = log.length;
    const out = await sv.verifyTopStreams([row], { fetchImpl: f });
    assert.equal(log.length, n, 'no second read');
    assert.equal(out[0].byteCheck.ok, true);
});

test('lastKnownGood checks through the shared verdict cache', () => {
    const src = require('fs').readFileSync(require.resolve('../lib/mmhub/lastKnownGood'), 'utf8');
    assert.match(src, /cachedVerify\(row/);
});


test('finite HLS duration survives verification without extra fetches; live windows omit it', async () => {
  const calls = [];
  let vod = true;
  const fetchImpl = async (url, init) => {
    calls.push(url);
    return resp(200, url.endsWith('.m3u8') ? media('seg.ts').replace(vod ? 'NO_MATCH' : '#EXT-X-ENDLIST', '') : tsBytes());
  };
  const first = await sv.verifyOne({ url: 'https://finite/movie.m3u8' }, { fetchImpl });
  assert.equal(first.ok, true);
  assert.equal(first.finiteDurationSeconds, 6);
  assert.equal(calls.length, 2, 'existing playlist and first-segment requests only');
  vod = false;
  const live = await sv.verifyOne({ url: 'https://finite/movie.m3u8' }, { fetchImpl });
  assert.equal(live.ok, true);
  assert.equal(live.finiteDurationSeconds, undefined);
});


test('forgetting a verdict during verification prevents stale refill and allows the next check', async () => {
  const row = { url: 'https://refresh/movie.m3u8' };
  let release;
  const old = sv.cachedVerify(row, { fetchImpl: () => new Promise(resolve => { release = resolve; }) });
  while (!release) await Promise.resolve();
  assert.equal(sv.forgetVerify(row.url), true);
  const next = await sv.cachedVerify(row, { fetchImpl: fakeFetch({
    'https://refresh/movie.m3u8': { body: media('seg.ts') },
    'https://refresh/seg.ts': { body: tsBytes() },
  }) });
  assert.equal(next.ok, true);
  release(resp(502, 'bad gateway'));
  assert.equal((await old).ok, false);
  let called = false;
  const kept = await sv.cachedVerify(row, { fetchImpl: async () => { called = true; throw new Error('should use latest verdict'); } });
  assert.equal(kept.ok, true);
  assert.equal(called, false);
  assert.equal(sv.forgetVerify(row.url), true);
  assert.equal(sv.forgetVerify(row.url), false);
});

// VM 2026-12-19 request adcaa960 (1384528): multimovies logged "first segment
// refused ... http 403 (proxy.vidbolt.xyz)", yet the answer carried
// byteCheck {ok:false, reason:"timeout"}. The generic check ran out of its
// attempt time on the VidBolt relay (master + a 0.76 MB variant) and its
// verdict replaced the provider's measured 403. The APK reads "http 403" as
// refused (Ranking.refusedBy); "timeout" cost one useless proxy try.
test('a provider-measured refusal is not replaced by an inconclusive verdict', async () => {
    const f = fakeFetch({ 'https://relay/m.m3u8': { body: master('v.m3u8'), delayMs: 5000 } });
    const refused = { ok: false, reason: 'segment http 403' };
    const list = [s('MM', 'https://relay/m.m3u8', { byteCheck: refused })];
    const out = await sv.verifyTopStreams(list, { fetchImpl: f, attemptMs: 100, budgetMs: 500 });
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].byteCheck, refused);
    // A cached inconclusive verdict must not replace it either.
    const again = await sv.verifyTopStreams(list, { fetchImpl: f, attemptMs: 100, budgetMs: 500 });
    assert.deepEqual(again[0].byteCheck, refused);
});

test('bytes proven playable still replace a provider refusal', async () => {
    const f = fakeFetch({
        'https://relay2/m.m3u8': { body: master('v.m3u8') },
        'https://relay2/v.m3u8': { body: media('s0.ts') },
        'https://relay2/s0.ts': { body: tsBytes() },
    });
    const list = [s('MM', 'https://relay2/m.m3u8', { byteCheck: { ok: false, reason: 'segment http 403' } })];
    const out = await sv.verifyTopStreams(list, { fetchImpl: f, attemptMs: 1000, budgetMs: 2000 });
    assert.equal(out[0].byteCheck.ok, true);
});

// Vidrock Nova, RRR 579974 (laptop, 2026-12-23): every rung's playlist has
// 2223 segments. A few are real TS behind a PNG header (1080p seg 0, 360p seg 1);
// 30 of 30 sampled every 75 segments were this 72 B 1x1 WebP, the same bytes on
// 6 reads 3 s apart. A check of the first segment alone passes the 1080p rung.
const NOVA_WEBP = require('fs').readFileSync(require('path').join(__dirname, 'fixtures/vidrock/nova-placeholder-72b.webp'));
const pngWrappedTs = () => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(56, 0), tsBytes()]);
const playlist = (n, name = (i) => `s${i}.ts`) => `#EXTM3U\n#EXT-X-TARGETDURATION:6\n${Array.from({ length: n }, (_, i) => `#EXTINF:5,\n${name(i)}\n`).join('')}#EXT-X-ENDLIST\n`;

test('Nova: real first segment, 72 B WebP in the middle -> proven dead', async () => {
    const f = fakeFetch({
        'https://nova/v.m3u8': { body: playlist(9) },
        'https://nova/s0.ts': { body: pngWrappedTs(), ct: 'image/png' },
        'https://nova/s4.ts': { body: NOVA_WEBP, ct: 'image/webp' },
    });
    const v = await sv.verifyOne({ url: 'https://nova/v.m3u8', container: 'hls' }, { fetchImpl: f });
    assert.equal(v.ok, false, JSON.stringify(v));
    assert.equal(v.reason, 'middle segment short 72b');
    assert.equal(sv.provenDead(v), true, 'sinks in rank like a dead first segment');
});

// VidRock Nova, RRR 579974 (VM, 2026-12-26 14:33Z): master 0.46 s, 360p
// playlist (515 KB, 2223 segments) 1.23 s, first segment 1.07 s, middle 0.87 s.
// The middle 72 B WebP is back before the 2.5 s cap; the first segment is not.
// A timeout there must not throw away the placeholder the middle read proved.
test('Nova: the first segment runs out of time after the middle read proved a 72 B WebP -> proven dead', async () => {
    const f = fakeFetch({
        'https://nova.example/m.m3u8': { body: master('v.m3u8') },
        'https://nova.example/v.m3u8': { body: playlist(9) },
        'https://nova.example/s0.ts': { body: pngWrappedTs(), ct: 'image/png', delayMs: 5000 },
        'https://nova.example/s4.ts': { body: NOVA_WEBP, ct: 'image/webp', delayMs: 50 },
    });
    const v = await sv.verifyOne({ url: 'https://nova.example/m.m3u8', container: 'hls' }, { fetchImpl: f, attemptMs: 400 });
    assert.deepEqual(v, { ok: false, reason: 'middle segment short 72b' });
    assert.equal(sv.provenDead(v), true);
});

test('the first segment runs out of time and the middle read is real or not back: still a timeout', async () => {
    for (const mid of [{ body: tsBytes(), delayMs: 50 }, { body: NOVA_WEBP, delayMs: 5000 }, { throw: 'ECONNRESET' }]) {
        sv.clearVerifyCache();
        const f = fakeFetch({
            'https://t.example/v.m3u8': { body: playlist(9) },
            'https://t.example/s0.ts': { body: tsBytes(), delayMs: 5000 },
            'https://t.example/s4.ts': mid,
        });
        const v = await sv.verifyOne({ url: 'https://t.example/v.m3u8' }, { fetchImpl: f, attemptMs: 300 });
        assert.deepEqual(v, { ok: false, reason: 'timeout' }, JSON.stringify(mid.delayMs));
        assert.equal(sv.provenDead(v), false, 'a timeout alone never sinks or drops a row');
    }
});

test('a first-segment network error while the middle read hangs: retried at once, not after the deadline', async () => {
    let firstCalls = 0;
    const base = fakeFetch({
        'https://r.example/v.m3u8': { body: playlist(9) },
        'https://r.example/s4.ts': { body: tsBytes(), delayMs: 5000 },
    });
    const f = async (url, init) => {
        if (url === 'https://r.example/s0.ts') {
            firstCalls++;
            if (firstCalls === 1) throw new Error('ECONNRESET');
            return resp(200, tsBytes());
        }
        return base(url, init);
    };
    const t = Date.now();
    const v = await sv.verifyOne({ url: 'https://r.example/v.m3u8' }, { fetchImpl: f, attemptMs: 600, middleGraceMs: 50 });
    assert.equal(firstCalls, 2, 'the one retry ran');
    assert.equal(v.ok, true, JSON.stringify(v));
    assert.ok(Date.now() - t < 400, `retried at once, took ${Date.now() - t} ms`);
});

test('a first-segment network error after the middle read proved a 72 B WebP: proven dead', async () => {
    const base = fakeFetch({
        'https://w.example/v.m3u8': { body: playlist(9) },
        'https://w.example/s4.ts': { body: NOVA_WEBP, ct: 'image/webp' },
    });
    const f = async (url, init) => {
        if (url === 'https://w.example/s0.ts') { await new Promise((r) => setTimeout(r, 50)); throw new Error('ECONNRESET'); }
        return base(url, init);
    };
    const v = await sv.verifyOne({ url: 'https://w.example/v.m3u8' }, { fetchImpl: f, attemptMs: 600 });
    assert.deepEqual(v, { ok: false, reason: 'middle segment short 72b' });
});

test('a good stream: middle segment real too -> ok, read in parallel with the first', async () => {
    const log = [];
    const f = fakeFetch({
        'https://good/v.m3u8': { body: playlist(9) },
        'https://good/s0.ts': { body: tsBytes(), delayMs: 300 },
        'https://good/s4.ts': { body: tsBytes(), delayMs: 300 },
    }, log);
    const t = Date.now();
    const v = await sv.verifyOne({ url: 'https://good/v.m3u8' }, { fetchImpl: f });
    const ms = Date.now() - t;
    assert.equal(v.ok, true, JSON.stringify(v));
    assert.ok(ms < 500, `first and middle overlap, took ${ms} ms`);
    assert.equal(log.find((l) => l.url === 'https://good/s4.ts').headers.Range, 'bytes=0-4095');
});

test('middle segment timeout, network error, 403/404/5xx: inconclusive, first verdict stands', async () => {
    const cases = {
        timeout: { delayMs: 5000 },
        network: { throw: 'ECONNRESET' },
        403: { status: 403 }, 404: { status: 404 }, 502: { status: 502 },
    };
    for (const [k, mid] of Object.entries(cases)) {
        sv.clearVerifyCache();
        const f = fakeFetch({
            'https://m/v.m3u8': { body: playlist(9) },
            'https://m/s0.ts': { body: tsBytes() },
            'https://m/s4.ts': mid,
        });
        const t = Date.now();
        const v = await sv.verifyOne({ url: 'https://m/v.m3u8' }, { fetchImpl: f, attemptMs: 400 });
        assert.equal(v.ok, true, `${k}: ${JSON.stringify(v)}`);
        assert.ok(Date.now() - t < 1000, `${k}: within the attempt cap`);
    }
});

test('a dead first segment still fails as before; a short playlist reads no middle', async () => {
    const log = [];
    const f = fakeFetch({
        'https://d1/v.m3u8': { body: playlist(9) },
        'https://d1/s0.ts': { body: NOVA_WEBP },
        'https://d1/s4.ts': { body: tsBytes() },
        'https://d2/v.m3u8': { body: playlist(2) },
        'https://d2/s0.ts': { body: tsBytes() },
    }, log);
    const dead = await sv.verifyOne({ url: 'https://d1/v.m3u8' }, { fetchImpl: f });
    assert.deepEqual(dead, { ok: false, reason: 'segment short 72b' });
    const two = await sv.verifyOne({ url: 'https://d2/v.m3u8' }, { fetchImpl: f });
    assert.equal(two.ok, true);
    assert.equal(log.filter((l) => l.url.startsWith('https://d2/')).length, 2, 'playlist + first segment only');
});

test('fMP4: init + middle moof fragment pass', async () => {
    const moof = Buffer.alloc(4096, 0); moof.writeUInt32BE(4096, 0); moof.write('moof', 4, 'latin1');
    const f = fakeFetch({
        'https://f/v.m3u8': { body: playlist(9, (i) => `s${i}.m4s`).replace('#EXT-X-TARGETDURATION:6\n', '#EXT-X-TARGETDURATION:6\n#EXT-X-MAP:URI="init.mp4"\n') },
        'https://f/init.mp4': { body: mp4Bytes() },
        'https://f/s4.m4s': { body: moof },
    });
    const v = await sv.verifyOne({ url: 'https://f/v.m3u8' }, { fetchImpl: f });
    assert.equal(v.ok, true, JSON.stringify(v));
});

test('a slow middle read waits at most the grace; a late placeholder verdict reaches the cache', async () => {
    const f = fakeFetch({
        'https://slow/v.m3u8': { body: playlist(9) },
        'https://slow/s0.ts': { body: tsBytes() },
        'https://slow/s4.ts': { body: NOVA_WEBP, delayMs: 600 },
    });
    const row = { url: 'https://slow/v.m3u8' };
    const t = Date.now();
    const first = await sv.cachedVerify(row, { fetchImpl: f, middleGraceMs: 100 });
    assert.ok(Date.now() - t < 400, `answer did not wait for the middle: ${Date.now() - t} ms`);
    assert.equal(first.ok, true);
    assert.equal(JSON.stringify(first), JSON.stringify({ ok: true, reason: null, container: 'ts', finiteDurationSeconds: 45 }), 'later is not serialised');
    const full = await first.later;
    assert.deepEqual({ ...full }, { ok: false, reason: 'middle segment short 72b' });
    const again = await sv.cachedVerify(row, { fetchImpl: () => { throw new Error('no refetch'); } });
    assert.equal(again.reason, 'middle segment short 72b', 'the next read sees the middle verdict');
});

// Our own routes are skipped (castle demux, hybrid start work), except the
// text playlists over upstream segments: /mm/hls/ and /showsst/m/
// (lib/media/showsstManifest.js). Without the exception a dead ShowsSt
// playlist was never byte-checked.
test('verifiable: own routes skipped except /mm/hls/ and /showsst/m/', () => {
    const base = 'http://127.0.0.1:8787';
    assert.equal(sv.verifiable({ url: `${base}/showsst/m/movie-1737773-s1.m3u8` }, base), true);
    assert.equal(sv.verifiable({ url: `${base}/showsst/m/tv-1737773-1-2-default.m3u8` }, `${base}/`), true);
    assert.equal(sv.verifiable({ url: `${base}/mm/hls/x.m3u8` }, base), true);
    assert.equal(sv.verifiable({ url: `${base}/castle/demux/x.m3u8` }, base), false);
    assert.equal(sv.verifiable({ url: `${base}/showsst/other/x.m3u8` }, base), false);
    assert.equal(sv.verifiable({ url: 'https://cdn.example/x.m3u8' }, base), true);
});

// The engine's inline playlists (lib/media/routes/inlineRoute.js) are text over upstream segments too:
// ShowsSt rows moved there from /showsst/m/ and must keep their byte check.
test('verifiable: the inline playlist route is checked; look-alikes stay skipped', () => {
    const base = 'http://127.0.0.1:8787';
    assert.equal(sv.verifiable({ url: `${base}/media/inline/showsst~movie-1737773-s1.m3u8` }, base), true);
    assert.equal(sv.verifiable({ url: `${base}/media/inline/showsst~tv-1737773-1-2-default.m3u8` }, `${base}/`), true);
    assert.equal(sv.verifiable({ url: `${base}/media/inlineX/x.m3u8` }, base), false);
    assert.equal(sv.verifiable({ url: `${base}/media/x.m3u8` }, base), false);
    assert.equal(sv.verifiable({ url: `${base}/media/mpd/x.mpd` }, base), false);
});
