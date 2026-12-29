'use strict';
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vo = require('./fixtures/type-harness/vidout');

// Measured live 2026-12-23 (laptop). The VIDOUT catalogue repo has four stream
// folders: hls/ (the one we read), orion/, bigbang/, kisskh/. vidout.pages.dev
// plays orion, then bigbang, then kisskh when hls/ has no entry.
//   - Game of Thrones (tv 1399) S1E2 is "" in hls/tv/1399/S1.json, but
//     orion/tv/1399/S1.json["2"] is a gzip.rousav.tech master with audio
//     eng/hin/kan/tam/tel, ACAO *. Its playlists answer 403 to ANY Referer and
//     to a foreign Origin (vidout.pages.dev, localhost allowed; chtrm2 403),
//     200 with none. So the row carries only a User-Agent.
//   - bigbang (maple6.darkbright6.top): master 404 with a foreign Origin, 200
//     with none. 5 of 6 sampled links were 404 (dead) with any headers.
//   - orion movies (img.rousav.tech) carry ?api_key=...; every child playlist
//     is 403 without it, and neither the proxy nor the APK re-appends it.
//   - kisskh: tv links are rumble .mp4 files, not HLS masters: not used.
const FX = path.join(__dirname, 'fixtures', 'vidout');
const ORION_MASTER = fs.readFileSync(path.join(FX, 'orion-got-s1e2-master.m3u8'), 'utf8');
const P2_MASTER = fs.readFileSync(path.join(FX, 'pushpa2-master.txt'), 'utf8');
const ORION_URL = 'https://gzip.rousav.tech/tvshows/1561174f2fa09d3b540c/index.m3u8';
const BIGBANG_URL = 'https://maple6.darkbright6.top/p/4a140dada2da6e0f/index.m3u8?cdn=s4';
const HLS_URL = 'https://1hyahuwewhyvwmq.mortgagerefinance.cfd/ihrtneyo46au6bsv/hls3/01/03731/owi58j9atsun_,l,n,h,.urlset/master.txt';
const GH = 'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/';

const realDeps = { ...vo._deps };
afterEach(() => { Object.assign(vo._deps, realDeps); });

function variant(minutes) {
    const n = Math.round((minutes * 60) / 10);
    return `#EXTM3U\n#EXT-X-TARGETDURATION:10\n${Array.from({ length: n }, (_, i) => `#EXTINF:10.000,\nseg-${i}.ts`).join('\n')}\n#EXT-X-ENDLIST\n`;
}

// cat: { '<folder>': { status, body } }, masters: { '<url>': { status, text } }
function stub({ cat, masters = {}, runtime = 200 }) {
    const calls = [];
    vo._deps.runtimeMinutes = async () => runtime;
    vo._deps.fetchText = async (url, headers) => {
        calls.push({ url, headers });
        if (url.startsWith(GH)) {
            const folder = url.slice(GH.length).split('/')[0];
            const c = cat[folder] || { status: 404, body: '404: Not Found' };
            if (c.throws) throw new Error(c.throws);
            return { status: c.status, text: c.body };
        }
        if (masters[url]) return masters[url];
        if (/\.m3u8|\.txt/.test(url)) return { status: 200, text: variant(runtime) };
        return { status: 404, text: '' };
    };
    return calls;
}
const ep = (n, url) => JSON.stringify({ [n]: url });
const ghReads = (calls) => calls.filter((c) => c.url.startsWith(GH)).map((c) => c.url.slice(GH.length).split('/')[0]);

test('vidout extra: hls/ has the title -> extras are never read (no added delay)', async () => {
    const calls = stub({ cat: { hls: { status: 200, body: `${HLS_URL}\n` } }, masters: { [HLS_URL]: { status: 200, text: P2_MASTER } } });
    const rows = await vo.getVidoutStreams('857598', 'movie');
    assert.equal(rows.length, 1);
    assert.deepStrictEqual(ghReads(calls), ['hls']);
});

test('vidout extra: GoT S1E2 empty in hls/ -> orion master, Telugu listed, no Referer/Origin', async () => {
    const calls = stub({
        cat: { hls: { status: 200, body: JSON.stringify({ 1: 'x', 2: '' }) }, orion: { status: 200, body: ep(2, ORION_URL) } },
        masters: { [ORION_URL]: { status: 200, text: ORION_MASTER } },
    });
    const rows = await vo.getVidoutStreams('1399', 'tv', 1, 2);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.provider, 'vidout');
    assert.equal(row.url, ORION_URL);
    assert.ok(row.languages.includes('Telugu'), `languages ${row.languages}`);
    assert.deepStrictEqual([...row.languages].sort(), ['English', 'Hindi', 'Kannada', 'Tamil', 'Telugu']);
    assert.equal(row.headers.Referer, undefined);
    assert.equal(row.headers.Origin, undefined);
    assert.ok(row.headers['User-Agent']);
    const masterCall = calls.find((c) => c.url === ORION_URL);
    assert.equal(masterCall.headers.Referer, undefined);
    assert.equal(masterCall.headers.Origin, undefined);
    assert.ok(calls.some((c) => c.url === `${GH}orion/tv/1399/S1.json`));
});

test('vidout extra: hls 404, orion 404 -> bigbang master is used', async () => {
    stub({ cat: { bigbang: { status: 200, body: `${BIGBANG_URL}\n` } }, masters: { [BIGBANG_URL]: { status: 200, text: ORION_MASTER } } });
    const rows = await vo.getVidoutStreams('1523145', 'movie');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, BIGBANG_URL);
});

test('vidout extra: orion first even when bigbang also lists it', async () => {
    stub({
        cat: { orion: { status: 200, body: ep(2, ORION_URL) }, bigbang: { status: 200, body: ep(2, BIGBANG_URL) } },
        masters: { [ORION_URL]: { status: 200, text: ORION_MASTER }, [BIGBANG_URL]: { status: 200, text: ORION_MASTER } },
    });
    const rows = await vo.getVidoutStreams('1399', 'tv', 1, 2);
    assert.equal(rows[0].url, ORION_URL);
});

test('vidout extra: a dead orion master falls through to bigbang', async () => {
    stub({
        cat: { orion: { status: 200, body: ep(2, ORION_URL) }, bigbang: { status: 200, body: ep(2, BIGBANG_URL) } },
        masters: { [ORION_URL]: { status: 403, text: 'Forbidden' }, [BIGBANG_URL]: { status: 200, text: ORION_MASTER } },
    });
    const rows = await vo.getVidoutStreams('1399', 'tv', 1, 2);
    assert.equal(rows[0].url, BIGBANG_URL);
});

test('vidout extra: nothing in any folder -> notListed (out of the breaker)', async () => {
    stub({ cat: {} });
    const rows = await vo.getVidoutStreams('1', 'movie');
    assert.equal(rows.length, 0);
    assert.equal(rows.notListed, true);
});

test('vidout extra: a failed extra read with no row is an outage, not "not listed"', async () => {
    stub({ cat: { orion: { status: 503, body: '' } } });
    await assert.rejects(vo.getVidoutStreams('1', 'movie'), /orion/);
    stub({ cat: { bigbang: { throws: 'socket hang up' } } });
    await assert.rejects(vo.getVidoutStreams('1', 'movie'), /bigbang|socket/);
});

test('vidout extra: every listed extra master failing is an outage', async () => {
    stub({ cat: { orion: { status: 200, body: ep(2, ORION_URL) } }, masters: { [ORION_URL]: { status: 403, text: '' } } });
    await assert.rejects(vo.getVidoutStreams('1399', 'tv', 1, 2), /403/);
});

test('vidout extra: an api_key master (img.rousav.tech) and an mp4 link are skipped', async () => {
    const keyed = 'https://img.rousav.tech/media/abc/index.m3u8?api_key=x';
    const mp4 = 'https://hugh.cdn.rumble.cloud/video/fww1/65/s8/2/i/E/B/-/iEB-A.aaa.mp4';
    const calls = stub({ cat: { orion: { status: 200, body: `${keyed}\n` }, kisskh: { status: 200, body: `${mp4}\n` } } });
    const rows = await vo.getVidoutStreams('1007757', 'movie');
    assert.equal(rows.length, 0);
    assert.notEqual(rows.notListed, true, 'a listed link we cannot play is not "not listed"');
    assert.equal(rows.drops.state, 'dropped-all');
    assert.equal(rows.drops.found, 2);
    assert.deepStrictEqual(rows.drops.drops, { policy: 1, 'unsupported-kind': 1 });
    assert.ok(!calls.some((c) => c.url === keyed || c.url === mp4), 'skipped links are never fetched');
});

test('vidout extra: every extra link unplayable (embed, api_key, mp4) -> dropped-all, no notListed', async () => {
    stub({ cat: {
        orion: { status: 200, body: ep(2, 'https://img.rousav.tech/media/a/index.m3u8?api_key=x') },
        bigbang: { status: 200, body: ep(2, 'https://x.example/e/abc123') },
        kisskh: { status: 200, body: ep(2, 'https://hugh.cdn.rumble.cloud/video/a.mp4') },
    } });
    const rows = await vo.getVidoutStreams('1399', 'tv', 1, 2);
    assert.equal(rows.length, 0);
    assert.notEqual(rows.notListed, true);
    assert.equal(rows.drops.state, 'dropped-all');
    assert.deepStrictEqual(rows.drops.drops, { policy: 1, shape: 1, 'unsupported-kind': 1 });
});

test('vidout extra: a found row carries an ok drop account', async () => {
    stub({ cat: { orion: { status: 200, body: ep(2, ORION_URL) } }, masters: { [ORION_URL]: { status: 200, text: ORION_MASTER } } });
    const rows = await vo.getVidoutStreams('1399', 'tv', 1, 2);
    assert.equal(rows.drops.state, 'ok');
});

test('vidout extra: hls catalogue 5xx still throws without reading extras', async () => {
    const calls = stub({ cat: { hls: { status: 502, body: '' }, orion: { status: 200, body: ep(2, ORION_URL) } } });
    await assert.rejects(vo.getVidoutStreams('1399', 'tv', 1, 2), /catalogue HTTP 502/);
    assert.deepStrictEqual(ghReads(calls), ['hls']);
});

test('vidout extra: wrong-cut runtime on an extra source drops it', async () => {
    // A 20-minute stream for a 200-minute film: a clip or wrong cut.
    stub({ cat: { bigbang: { status: 200, body: `${BIGBANG_URL}\n` } }, masters: { [BIGBANG_URL]: { status: 200, text: ORION_MASTER } }, runtime: 20 });
    vo._deps.runtimeMinutes = async () => 200;
    const rows = await vo.getVidoutStreams('1523145', 'movie');
    assert.equal(rows.length, 0);
});

test('vidout extra: extraLink accepts HLS masters only', () => {
    assert.equal(vo.extraLink(ORION_URL), ORION_URL);
    assert.equal(vo.extraLink(BIGBANG_URL), BIGBANG_URL);
    assert.equal(vo.extraLink('https://img.rousav.tech/media/abc/index.m3u8?api_key=x'), null);
    assert.equal(vo.extraLink('https://hugh.cdn.rumble.cloud/video/a.mp4'), null);
    assert.equal(vo.extraLink(''), null);
    assert.equal(vo.extraLink('https://x.example/e/abc123'), null);
});
