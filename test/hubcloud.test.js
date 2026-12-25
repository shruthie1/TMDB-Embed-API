'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const page = require('../lib/mmhub/hubcloudPage');
const hub = require('../providers/hubcloud');
const KEY = 'public-page-key';
const URL = 'https://cdn.example/master.m3u8?token=fixture';
const ctx = { tmdbId: '1709391', type: 'movie' };
const original = { ...hub._deps };
const seal = value => 'pa!~' + Buffer.from(value).map((b, i) => b ^ KEY.charCodeAt(i % KEY.length)).toString('base64url');
function html({ id = 1709391, type = 'movie', season = 1, episode = 1, urls = [URL] } = {}) {
    const item = { tmdb_id: id, imdb_id: type === 'movie' ? 'tt39390582' : 'tt1190634', runtime_minutes: type === 'movie' ? 150 : 62,
        ...(type === 'movie' ? {} : { season, episode }) };
    return `<script>window.__PA_SEAL_KEY__=${JSON.stringify(KEY)};window.__PA_PLAY__=${JSON.stringify({ ok: true, item, streams: urls.map(m3u8_url => ({ m3u8_url: seal(m3u8_url) })) })};</script>`;
}
const languages = ['hi', 'ta', 'te', 'kn', 'gu', 'ml'];
const master = '#EXTM3U\n' + [6, 2].flatMap(ch => languages.map(lang =>
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="${lang}",NAME="${lang}-${ch}",CHANNELS="${ch}",URI="audio-${lang}-${ch}.m3u8"`)).join('\n') +
    '\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x804,AUDIO="a",CODECS="hvc1.1.6.L120.B0"\n1080.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x536,AUDIO="a",CODECS="avc1.640028"\n720.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=720x302,AUDIO="a",CODECS="avc1.4d001f"\n480.m3u8\n';
const media = seconds => `#EXTM3U\n#EXTINF:${seconds},\ns.ts\n#EXT-X-ENDLIST\n`;
let calls, settings;
beforeEach(() => {
    calls = [];
    settings = { ...hub.CONFIG_DEFAULTS, base: 'https://hdplay4u.tv' }; // fixtures use the old host; the move has its own tests (redirectMoveProviders)
    hub._reset();
    hub._deps.config = () => ({ ...settings });
    hub._deps.imdbId = async () => 'tt39390582';
    hub._deps.runtimeMinutes = async () => 150;
    hub._deps.now = Date.now;
    hub._deps.read = async (url, options) => {
        calls.push({ url, options });
        if (url.startsWith('https://hdplay4u.tv/')) return { status: 200, text: html() };
        return { status: 200, text: url.includes('master.m3u8') ? master : media(9000) };
    };
});
afterEach(() => { Object.assign(hub._deps, original); hub._reset(); });

test('parse the published JSON/prefix/XOR format without executing expressions', () => {
    assert.equal(page.unseal(seal(URL), KEY), URL);
    assert.equal(page.unseal(URL), URL);
    assert.equal(page.unseal(seal(URL), 'wrong-key'), null);
    for (const value of ['javascript:alert(1)', 'https://user:pass@cdn.example/m.m3u8', 'https://127.0.0.1/m.m3u8', 'https://localhost/m.m3u8', 'pa!~###'])
        assert.equal(page.unseal(value, KEY), null);
    assert.equal(page.assignment('window.__PA_PLAY__={"a":"}\\\""};', '__PA_PLAY__', true).a, '}"');
    assert.equal(page.assignment('window.__PA_PLAY__=function(){danger()};', '__PA_PLAY__', true), null);
    assert.throws(() => page.parse(html({ id: 1 }), ctx), /identity/);
    assert.throws(() => page.parse(html().replace('"ok":true', '"ok":true,"movie":{"tmdb_id":1}'), ctx), /contradictory/);
    assert.throws(() => page.parse('window.__PA_PLAY__={', ctx), /unavailable/);
});

test('keep all twelve tagged audio choices and three real quality levels', async () => {
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].provider, 'hubcloud');
    assert.equal(rows[0].providerGroup, 'HubCloud');
    assert.equal(rows[0].audio.length, 12);
    assert.deepEqual(rows[0].audio.filter(a => a.language === 'Telugu').map(a => a.channels), [6, 2]);
    assert.ok(rows[0].audio.every(a => a.uri?.startsWith('https://')));
    assert.deepEqual(rows[0].levels.map(l => l.quality), ['1080p', '720p', '360p']);
    assert.deepEqual(rows[0].levels.map(l => [l.width, l.height]), [[1920, 804], [1280, 536], [720, 302]]);
    assert.equal(rows[0].languages.length, 6);
    assert.equal(rows[0].selectableAudio, true);
    assert.ok(calls.every(c => c.options.signal && c.options.maxBytes === 1048576));
    assert.ok(calls.every(c => c.options.headers.Referer === 'https://hdplay4u.tv/'));
});

test('series payload must prove the exact series, season and episode', async () => {
    const c = { tmdbId: '76479', type: 'tv', season: 1, episode: 1 };
    assert.equal(page.parse(html({ id: 76479, type: 'tv' }), c).sources.length, 1);
    assert.throws(() => page.parse(html({ id: 76479, type: 'tv', episode: 2 }), c), /episode identity/);
    assert.throws(() => page.parse(html({ id: 76479, type: 'tv' }), { ...c, tmdbId: '76480' }), /identity/);
    hub._deps.read = async url => ({ status: 200, text: url.startsWith('https://hdplay4u.tv/') ? html({ id: 76479, type: 'tv' }) : url.includes('master') ? master : media(3720) });
    assert.equal((await hub.getHubcloudStreams('76479', 'tv', 1, 1)).length, 1);
});

const pagesRead = () => calls.filter(c => c.url.startsWith('https://hdplay4u.tv/')).map(c => c.url.slice('https://hdplay4u.tv'.length));
const pageAnswers = answer => {
    const normal = hub._deps.read;
    hub._deps.read = async (url, options) => {
        const given = url.startsWith('https://hdplay4u.tv/') ? answer(url) : null;
        if (!given) return normal(url, options);
        calls.push({ url, options });
        return given;
    };
};

test('a film is read at its own HDPlay4u address; MultiMovies is never asked', async () => {
    assert.equal(hub._deps.catalog, undefined);
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
    assert.deepEqual(pagesRead(), ['/watch/tt39390582?embed=1']);
});

test('no IMDb id, a TMDB failure or a slow TMDB: the film is read at its TMDB address, never reported missing', { timeout: 6000 }, async () => {
    for (const imdbId of [async () => null, async () => 'nonsense', async () => { throw new Error('TMDB down'); }, () => new Promise(() => {})]) {
        calls.length = 0;
        hub._deps.imdbId = imdbId;
        assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
        assert.deepEqual(pagesRead(), ['/watch/tmdb-1709391?embed=1']);
    }
});

test('an episode is read at its TMDB address, through the same-host redirect', async () => {
    hub._deps.imdbId = async () => { throw new Error('not needed for a series'); };
    pageAnswers(url => url.includes('tmdb-tv-') ? { status: 302, location: '/series/tt1190634/s-01/ep-02', text: '' }
        : { status: 200, text: html({ id: 76479, type: 'tv', episode: 2 }) });
    assert.equal((await hub.getHubcloudStreams('76479', 'tv', 1, 2)).length, 1);
    assert.deepEqual(pagesRead(), ['/series/tmdb-tv-76479/s-1/ep-2?embed=1', '/series/tt1190634/s-01/ep-02']);
});

test('a player page 404 is notListed; the next lookup is not poisoned', async () => {
    const normal = hub._deps.read;
    pageAnswers(() => ({ status: 404, text: '' }));
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows.length, 0); assert.equal(rows.notListed, true);
    hub._deps.read = normal;
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
});

test('a site fault is an error, never notListed', async () => {
    for (const status of [403, 500, 502, 503]) {
        const normal = hub._deps.read;
        pageAnswers(() => ({ status, text: '' }));
        await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.status === status && e.titleEmpty !== true);
        hub._deps.read = normal;
    }
    pageAnswers(() => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); });
    await assert.rejects(hub.getHubcloudStreams('1709391'), /ENOTFOUND/);
});

// Live 2026-12-25: /series/tmdb-tv-90669/s-1/ep-99 answers 302 to S1E1 of the same series.
test('a missing episode that redirects to another episode is notListed and plays nothing', async () => {
    pageAnswers(url => url.includes('tmdb-tv-') ? { status: 302, location: '/series/tt1190634/s-01/ep-01', text: '' }
        : { status: 200, text: html({ id: 76479, type: 'tv' }) });
    const rows = await hub.getHubcloudStreams('76479', 'tv', 1, 99);
    assert.equal(rows.length, 0); assert.equal(rows.notListed, true);
    assert.equal(calls.length, 2, 'no media request');
});

test('another series, or the wrong episode at the right address, stays an identity error', async () => {
    const normal = hub._deps.read;
    pageAnswers(url => url.includes('tmdb-tv-') ? { status: 302, location: '/series/tt1/s-01/ep-01', text: '' }
        : { status: 200, text: html({ id: 5, type: 'tv' }) });
    await assert.rejects(hub.getHubcloudStreams('76479', 'tv', 1, 99), /title identity/);
    hub._deps.read = normal;
    pageAnswers(url => url.includes('tmdb-tv-') ? { status: 302, location: '/series/tt1190634/s-01/ep-02', text: '' }
        : { status: 200, text: html({ id: 76479, type: 'tv', episode: 1 }) });
    await assert.rejects(hub.getHubcloudStreams('76479', 'tv', 1, 2), /episode identity/);
});

test('wrong title never starts a media request', async () => {
    hub._deps.read = async (url, options) => { calls.push({ url, options }); return { status: 200, text: html({ id: 1 }) }; };
    await assert.rejects(hub.getHubcloudStreams('1709391'), /identity/);
    assert.equal(calls.length, 1);
});

test('short completed media is not listed and the next normal request is not poisoned', async () => {
    const normal = hub._deps.read;
    hub._deps.read = async (url, opts) => url.includes('480.m3u8') ? { status: 200, text: media(1200) } : normal(url, opts);
    assert.equal((await hub.getHubcloudStreams('1709391')).notListed, true);
    hub._deps.read = normal;
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
});

test('a later media failure preserves verified rows with an incomplete marker; a subsequent call retries', async () => {
    const second = 'https://cdn.example/second/master.m3u8';
    let failed = true;
    const normal = hub._deps.read;
    hub._deps.read = async (url, opts) => {
        if (url.startsWith('https://hdplay4u.tv/')) return { status: 200, text: html({ urls: [URL, second] }) };
        if (url === second && failed) throw new Error('ETIMEDOUT');
        return normal(url, opts);
    };
    const partial = await hub.getHubcloudStreams('1709391');
    assert.equal(partial.length, 1); assert.ok(partial.upstreamError);
    failed = false;
    const next = await hub.getHubcloudStreams('1709391');
    assert.equal(next.length, 2); assert.equal(next.upstreamError, undefined);
});

test('quota stops later sources and honors cooldown, then permits the next request after expiry', async () => {
    let clock = 1000, reads = 0;
    hub._deps.now = () => clock;
    hub._deps.read = async () => { reads++; return { status: 429, text: 'rate limited', retryAfter: '60' }; };
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.status === 429 && e.retryAfter === 60);
    await assert.rejects(hub.getHubcloudStreams('1709391'), /cooldown/);
    assert.equal(reads, 1);
    clock += 60001;
    hub._deps.read = async url => ({ status: 200, text: url.startsWith('https://hdplay4u.tv/') ? html() : url.includes('master') ? master : media(9000) });
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
});

test('caller cancellation during media verification stops the next source, then a new request succeeds', async () => {
    const controller = new AbortController();
    let mediaGets = 0;
    hub._deps.read = async url => {
        if (url.startsWith('https://hdplay4u.tv/')) return { status: 200, text: html({ urls: [URL, 'https://cdn.example/next/master.m3u8'] }) };
        mediaGets++;
        if (url.includes('480.m3u8')) controller.abort(new Error('owner cancelled'));
        return { status: 200, text: url.includes('master') ? master : media(9000) };
    };
    await assert.rejects(hub.getHubcloudStreams('1709391', 'movie', null, null, { signal: controller.signal }), /owner cancelled/);
    assert.equal(mediaGets, 2, 'no next source request after cancellation');
    const count = mediaGets;
    await assert.rejects(hub.getHubcloudStreams('1709391', 'movie', null, null, { signal: controller.signal }), /owner cancelled/);
    assert.equal(mediaGets, count);
    hub._deps.read = async url => ({ status: 200, text: url.startsWith('https://hdplay4u.tv/') ? html() : url.includes('master') ? master : media(9000) });
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
});

test('caller cancellation after a verified row still propagates instead of returning a partial answer', async () => {
    const controller = new AbortController(); const visited = [];
    const second = 'https://cdn.example/second/master.m3u8', third = 'https://cdn.example/third/master.m3u8';
    hub._deps.read = async url => {
        visited.push(url);
        if (url.startsWith('https://hdplay4u.tv/')) return { status: 200, text: html({ urls: [URL, second, third] }) };
        if (url === second) controller.abort(new Error('cancel after result'));
        return { status: 200, text: url.includes('master') ? master : media(9000) };
    };
    await assert.rejects(hub.getHubcloudStreams('1709391', 'movie', null, null, { signal: controller.signal }), /cancel after result/);
    assert.ok(visited.includes('https://cdn.example/480.m3u8'));
    assert.equal(visited.includes(third), false);
});

test('a later CDN quota preserves the verified row, stops subsequent sources; the next call still runs (review 2026-12-19 finding 3)', async () => {
    const second = 'https://cdn.example/second/master.m3u8', third = 'https://cdn.example/third/master.m3u8';
    const visited = [];
    hub._deps.read = async url => {
        visited.push(url);
        if (url.startsWith('https://hdplay4u.tv/')) return { status: 200, text: html({ urls: [URL, second, third] }) };
        if (url === second) return { status: 429, text: 'quota', retryAfter: '60' };
        return { status: 200, text: url.includes('master') ? master : media(9000) };
    };
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows.length, 1); assert.ok(rows.upstreamError);
    assert.equal(visited.includes(third), false);
    const count = visited.length;
    const again = await hub.getHubcloudStreams('1709391');
    assert.equal(again.length, 1);
    assert.ok(visited.length > count, 'a CDN 429 does not pause the provider');
});

test('the source cap is explicit and unsupported formats cannot become a complete cached answer', async () => {
    const parsed = page.parse(html({ urls: Array.from({ length: 9 }, (_, i) => `https://cdn.example/${i}/master.m3u8`) }), ctx);
    assert.equal(parsed.sources.length, 8); assert.equal(parsed.incomplete, true);
    const malformed = html().replace('"streams":[', '"streams":[{"m3u8_url":"javascript:untrusted()"},');
    hub._deps.read = async url => ({ status: 200, text: url.startsWith('https://hdplay4u.tv/') ? malformed : url.includes('master') ? master : media(9000) });
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows.length, 1); assert.ok(rows.upstreamError);
});

test('canonical page/media redirects are bounded and relative playlists use the final media origin/path', async () => {
    const urls = [];
    hub._deps.read = async url => {
        urls.push(url);
        if (url === 'https://hdplay4u.tv/watch/tt39390582?embed=1') return { status: 302, location: '/watch/canonical?embed=1', text: '' };
        if (url.includes('/watch/canonical')) return { status: 200, text: html() };
        if (url === URL) return { status: 302, location: '/canonical/master.m3u8', text: '' };
        return { status: 200, text: url.includes('master') ? master : media(9000) };
    };
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows[0].url, 'https://cdn.example/canonical/master.m3u8');
    assert.ok(urls.includes('https://cdn.example/canonical/480.m3u8'));
    assert.equal(urls.length, 5);
});

test('page redirects cannot escape the supported origin; cycles/limits do not poison a later lookup', async () => {
    let count = 0;
    hub._deps.read = async () => { count++; return { status: 302, location: 'https://other.example/player', text: '' }; };
    await assert.rejects(hub.getHubcloudStreams('1709391'), /untrusted redirect/);
    assert.equal(count, 1);
    hub._deps.read = async () => { count++; return { status: 302, location: '/watch/tt39390582?embed=1', text: '' }; };
    await assert.rejects(hub.getHubcloudStreams('1709391'), /cycle/);
    assert.equal(count, 2);
    count = 0;
    hub._deps.read = async () => ({ status: 302, location: `/hop/${++count}`, text: '' });
    await assert.rejects(hub.getHubcloudStreams('1709391'), /limit/);
    assert.equal(count, 3);
    hub._deps.read = async url => ({ status: 200, text: url.startsWith('https://hdplay4u.tv/') ? html() : url.includes('master') ? master : media(9000) });
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
});

test('cancellation during a redirect starts no redirected request', async () => {
    const controller = new AbortController(); let count = 0;
    hub._deps.read = async () => { count++; controller.abort(new Error('cancel redirect')); return { status: 302, location: '/watch/canonical', text: '' }; };
    await assert.rejects(hub.getHubcloudStreams('1709391', 'movie', null, null, { signal: controller.signal }), /cancel redirect/);
    assert.equal(count, 1);
});

test('an approved base change is read on the new origin only', async () => {
    settings.base = 'https://approved.example';
    const normal = hub._deps.read;
    hub._deps.read = async (url, options) => {
        if (url.startsWith('https://approved.example/')) { calls.push({ url, options }); return { status: 200, text: html() }; }
        return normal(url, options);
    };
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].headers.Origin, 'https://approved.example');
    assert.equal(rows[0].headers.Referer, 'https://approved.example/');
    assert.ok(calls.every(c => c.options.headers.Origin === 'https://approved.example'));
});

test('disabling HubCloud starts no id, metadata or media calls; re-enable starts a fresh lookup', async () => {
    let ids = 0, metadata = 0;
    hub._deps.imdbId = async () => { ids++; return 'tt39390582'; };
    hub._deps.runtimeMinutes = async () => { metadata++; return 150; };
    settings.enabled = false;
    assert.equal((await hub.getHubcloudStreams('1709391')).notListed, true);
    assert.equal(ids, 0); assert.equal(metadata, 0); assert.equal(calls.length, 0);
    settings.enabled = true;
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
    assert.equal(ids, 1); assert.equal(metadata, 1);
});

test('quota cooldown belongs to its approved origin, not a later configured base', async () => {
    let clock = 1000, reads = 0;
    hub._deps.now = () => clock;
    hub._deps.read = async () => { reads++; return { status: 429, text: 'quota', retryAfter: '60' }; };
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.status === 429);
    settings.base = 'https://approved.example';
    hub._deps.read = async url => { reads++; return { status: 200, text: url.startsWith('https://approved.example/') ? html() : url.includes('master') ? master : media(9000) }; };
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
    const afterNewBase = reads;
    settings.base = 'https://hdplay4u.tv';
    await assert.rejects(hub.getHubcloudStreams('1709391'), /cooldown/);
    assert.equal(reads, afterNewBase);
    clock += 60001;
    hub._deps.read = async url => { reads++; return { status: 200, text: url.startsWith('https://hdplay4u.tv/') ? html() : url.includes('master') ? master : media(9000) }; };
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
});

test('an invalid configured origin is rejected before any network or metadata work', async () => {
    let ids = 0;
    hub._deps.imdbId = async () => { ids++; return 'tt39390582'; };
    for (const base of ['http://hdplay4u.tv', 'https://127.0.0.1', 'https://user:pass@hdplay4u.tv', 'https://hdplay4u.tv/path']) {
        settings.base = base;
        await assert.rejects(hub.getHubcloudStreams('1709391'), /configured base/);
    }
    assert.equal(ids, 0); assert.equal(calls.length, 0);
});

test('configured budget aborts stalled metadata before media work and the next lookup succeeds', { timeout: 3000 }, async () => {
    settings.budgetMs = 1000;
    hub._deps.runtimeMinutes = () => new Promise(() => {});
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.name === 'TimeoutError');
    assert.equal(calls.length, 1, 'only the player page was read before the budget expired');
    settings.budgetMs = 12000;
    hub._deps.runtimeMinutes = async () => 150;
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
});

// The cooldown is HubCloud's own whole-upstream back-off: it must reach the
// fan-out as a provider throttle (throttleSeconds), not as a breaker miss.
test('the origin quota and the cooldown it starts are provider-scope throttles', async () => {
    const { throttleSeconds } = require('../lib/mmhub/upstreamFailure');
    let clock = 1000;
    hub._deps.now = () => clock;
    hub._deps.read = async () => ({ status: 429, text: 'rate limited', retryAfter: '60' });
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.throttleScope === 'provider' && throttleSeconds(e) === 60);
    clock += 10000;
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => /cooldown/.test(e.message)
        && e.throttleScope === 'provider' && throttleSeconds(e) === 50);
});

// A 429 from another host in the chain (not the configured origin) is one
// third-party page: it keeps HubCloud's own cooldown but does not park the
// provider in the fan-out.
test('a quota from a host other than the configured origin is not a provider-scope throttle', async () => {
    hub._deps.read = async url => (url.startsWith('https://hdplay4u.tv/') ? { status: 200, text: html() }
        : { status: 429, text: 'rate limited', retryAfter: '60' });
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.status === 429 && e.throttleScope === undefined);
});

// Review 2026-12-19 finding 3: a relay/CDN 429 must not start the provider
// cooldown either: the NEXT call for any title still runs.
test('finding 3: a 429 from another host does not pause HubCloud on the next call', async () => {
    let clock = 1000;
    hub._deps.now = () => clock;
    hub._deps.read = async url => (url.startsWith('https://hdplay4u.tv/') ? { status: 200, text: html() }
        : { status: 429, text: 'rate limited', retryAfter: '600' });
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.status === 429);
    clock += 1000;
    let origin = 0;
    hub._deps.read = async url => { if (url.startsWith('https://hdplay4u.tv/')) origin++; return { status: 404, text: '' }; };
    assert.equal((await hub.getHubcloudStreams('1709391')).notListed, true, 'not a cooldown error');
    assert.ok(origin > 0, 'the configured origin was asked again');
});

// v2 seal: __PA_PLAY__.k (docs/diagnostics/2026-12-19-hubcloud-v2-payload.md).
const v2 = require('../lib/mmhub/hubcloudV2');
const SECRET = 'a'.repeat(64);
const WRONG = 'b'.repeat(64);
const V2_MASTER = 'https://primary.example/range/tok.js?e=1';
const RELAYS = ['https://relay-one.example', 'https://relay-two.example'];
const patches = (url = V2_MASTER, relays = RELAYS) => [
    [['p', 'streams', 0, 'm3u8_url'], url],
    [['p', 'streams', 0, 'thumbs_vtt_url'], 'https://primary.example/range/thumb.css'],
    [['p', 'streams', 0, 'thumbs_sprite_url'], 'https://primary.example/range/sprite.html'],
    [['p', 'item', 'thumbs_url'], 'https://primary.example/range/item-thumb.css'],
    [['p', 'item', 'video_url'], url],
    [['window', 'evil'], 'ignored'],
    [['p', 'rv'], [...relays, 'https://relay.example/with/path', 'http://plain.example', 'https://127.0.0.1']],
];
function htmlV2({ k = v2._encrypt(patches(), SECRET, { n: 4321 }), streams = [{ m3u8_url: '', label: 'Hindi' }] } = {}) {
    const item = { tmdb_id: 1709391, imdb_id: 'tt39390582', runtime_minutes: 150, video_url: '' };
    return `<script>window.__PA_SEAL_KEY__=${JSON.stringify(KEY)};window.__PA_PLAY__=${JSON.stringify({ ok: true, item, streams, k })};</script>`;
}
function useV2(read) {
    settings.sealSecrets = [SECRET];
    hub._deps.read = async (url, options) => {
        calls.push({ url, options });
        if (url.startsWith('https://hdplay4u.tv/')) return { status: 200, text: htmlV2() };
        const custom = read && await read(url);
        if (custom) return custom;
        return { status: 200, text: url.includes('/range/tok.js') ? master : media(9000) };
    };
}
beforeEach(() => v2._resetMemo());

test('v2 round trip: decode applies only stream URL, label, thumbnails, video_url and rv patches', () => {
    const parsed = page.parse(htmlV2(), ctx, { secrets: [SECRET] });
    assert.deepEqual(parsed.sources, [{ url: V2_MASTER, label: 'Hindi',
        thumbs: { vtt: 'https://primary.example/range/thumb.css', sprite: 'https://primary.example/range/sprite.html' } }]);
    assert.deepEqual(parsed.relays, RELAYS);
    assert.equal(parsed.incomplete, false);
    assert.equal(v2._counters.pow, 1);
});

test('v2 secret fallback: a wrong first secret falls to the right second one', () => {
    const decoded = v2.decode(v2._encrypt(patches(), SECRET), [WRONG, 'not-hex', SECRET], { publicUrl: page.publicUrl });
    assert.equal(decoded.secretIndex, 1);
    assert.equal(decoded.streams[0].m3u8_url, V2_MASTER);
});

test('v2 all secrets fail is the distinct canary error; bad config secrets are rejected too', async () => {
    assert.throws(() => page.parse(htmlV2(), ctx, { secrets: [WRONG] }), /^Error: HubCloud seal secret rejected$/);
    assert.throws(() => page.parse(htmlV2(), ctx, { secrets: ['F'.repeat(64), 'short'] }), /HubCloud seal secret rejected/);
    useV2();
    settings.sealSecrets = [WRONG];
    await assert.rejects(hub.getHubcloudStreams('1709391'), /HubCloud seal secret rejected/);
});

test('v2 unknown version, bounded work and ciphertext are clear errors', () => {
    const k = v2._encrypt(patches(), SECRET);
    assert.throws(() => page.parse(htmlV2({ k: { ...k, v: 3 } }), ctx, { secrets: [SECRET] }), /HubCloud payload version 3 unsupported/);
    assert.throws(() => v2.decode({ ...k, m: 10 }, [SECRET], { publicUrl: page.publicUrl }), /proof of work not found/);
    assert.throws(() => v2.decode({ ...k, b: 'A'.repeat(200000) }, [SECRET], { publicUrl: page.publicUrl }), /ciphertext invalid/);
    const far = v2._encrypt(patches(), SECRET, { n: v2.POW_CAP + 5, m: v2.POW_CAP + 10 });
    assert.throws(() => v2.decode(far, [SECRET], { publicUrl: page.publicUrl, deadline: Date.now() - 1 }), /over budget/);
    const controller = new AbortController(); controller.abort(new Error('owner cancel'));
    assert.throws(() => v2.decode(k, [SECRET], { publicUrl: page.publicUrl, signal: controller.signal }), /owner cancel/);
});

test('v2 memo: a repeat decode skips the proof of work', () => {
    const k = v2._encrypt(patches(), SECRET, { n: 9000 });
    v2.decode(k, [SECRET], { publicUrl: page.publicUrl });
    v2.decode(k, [WRONG, SECRET], { publicUrl: page.publicUrl });
    assert.equal(v2._counters.pow, 1);
});

test('v1 page URL still wins when present; a k blob is not decoded for it', () => {
    const html1 = html().replace('"ok":true', `"ok":true,"k":${JSON.stringify({ v: 9 })}`);
    assert.deepEqual(page.parse(html1, ctx, { secrets: [SECRET] }).sources.map(s => s.url), [URL]);
    assert.equal(v2._counters.pow, 0);
});

test('real vector: HDPlay4u k for tt39390582 decodes with the configured secret', () => {
    const { k } = require('./fixtures/hubcloud-v2-k-tt39390582.json');
    const decoded = v2.decode(k, hub.CONFIG_DEFAULTS.sealSecrets, { publicUrl: page.publicUrl });
    assert.equal(decoded.streams[0].m3u8_url, 'https://neopulse.vip/range/Rqg7F_uwvchksm8Xo35POvjtfGEzQCynSumrNlniYto-PsmITbobOQq2-bcpA3K4ItIPqogW1ViLmiNpt0eiDIy2iTGEemtZeWS5QAbggI50qxP1ic3PJA.js');
    assert.deepEqual(decoded.relays, ['https://furiosamedia.vip', 'https://zephyrin.fyi', 'https://motoko.vip']);
    assert.ok(hub.CONFIG_DEFAULTS.sealSecrets.every(s => v2.SECRET_RE.test(s)));
    for (const f of ['../routes/resolve-config.json', '../web/public/resolve-config.json'])
        assert.deepEqual(require(f).hubcloud.sealSecrets, [...hub.CONFIG_DEFAULTS.sealSecrets]);
});

test('real vector: the fixture k also carries the seek thumbnail VTT and sprite on the master host', () => {
    const { k } = require('./fixtures/hubcloud-v2-k-tt39390582.json');
    const decoded = v2.decode(k, hub.CONFIG_DEFAULTS.sealSecrets, { publicUrl: page.publicUrl });
    assert.match(decoded.streams[0].thumbsVtt, /^https:\/\/neopulse\.vip\/range\/[A-Za-z0-9_-]+\.css$/);
    assert.match(decoded.streams[0].thumbsSprite, /^https:\/\/neopulse\.vip\/range\/[A-Za-z0-9_-]+\.html$/);
    assert.deepEqual(decoded.thumbs, { vtt: decoded.streams[0].thumbsVtt, sprite: decoded.streams[0].thumbsSprite });
});

test('thumbnail URLs never count as a playable master', () => {
    const only = [[['p', 'streams', 0, 'thumbs_vtt_url'], 'https://primary.example/range/thumb.css']];
    assert.throws(() => v2.decode(v2._encrypt(only, SECRET), [SECRET], { publicUrl: page.publicUrl }), /rejected/);
    const bad = [...patches(), [['p', 'streams', 1, 'thumbs_vtt_url'], 'http://plain.example/t.css'], [['p', 'streams', 1, 'm3u8_url'], V2_MASTER + '&b=2']];
    const decoded = v2.decode(v2._encrypt(bad, SECRET), [SECRET], { publicUrl: page.publicUrl });
    assert.equal(decoded.streams[1].thumbsVtt, undefined);
});

test('item-level thumbnails stand in when a stream has none', () => {
    const list = patches().filter(([p]) => p[3] !== 'thumbs_vtt_url' && p[3] !== 'thumbs_sprite_url');
    const parsed = page.parse(htmlV2({ k: v2._encrypt(list, SECRET, { n: 4321 }) }), ctx, { secrets: [SECRET] });
    assert.deepEqual(parsed.sources[0].thumbs, { vtt: 'https://primary.example/range/item-thumb.css' });
});

test('v2 provider row carries thumbnails with the HubCloud Referer, and the row is unchanged otherwise', async () => {
    useV2();
    const rows = await hub.getHubcloudStreams('1709391');
    assert.deepEqual(rows[0].thumbnails, {
        vtt: 'https://primary.example/range/thumb.css', sprite: 'https://primary.example/range/sprite.html',
        headers: rows[0].headers,
    });
    assert.equal(rows[0].thumbnails.headers.Referer, 'https://hdplay4u.tv/');
    // The thumbnails are never fetched while resolving: playback path untouched.
    assert.ok(calls.every(c => !/thumb|sprite/.test(c.url)));
});

test('v1 page: plain thumbs_vtt_url on a stream reaches the row too', async () => {
    const text = html().replace('"streams":[{', '"streams":[{"thumbs_vtt_url":"https://cdn.example/t.vtt","thumbs_sprite_url":"https://cdn.example/s.jpg",');
    assert.deepEqual(page.parse(text, ctx).sources[0].thumbs, { vtt: 'https://cdn.example/t.vtt', sprite: 'https://cdn.example/s.jpg' });
});

test('v2 provider row keeps every tagged audio track from the real master text', async () => {
    useV2();
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, V2_MASTER);
    assert.equal(rows[0].audio.length, 12);
    assert.ok(rows[0].audio.filter(a => a.language === 'Telugu').length === 2);
});

test('relay retry: a failed primary master falls to the rv host and the row url uses it', async () => {
    useV2(url => {
        if (url.startsWith('https://primary.example/')) return { status: 503, text: 'down' };
        if (url.startsWith('https://relay-one.example/range/tok.js')) return { status: 200, text: '<html>not hls</html>' };
    });
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows[0].url, 'https://relay-two.example/range/tok.js?e=1');
    assert.ok(rows[0].audio.every(a => a.uri.startsWith('https://relay-two.example/range/')));
    assert.ok(rows[0].audio.some(a => a.language === 'Telugu'));
    assert.equal(rows.upstreamError, undefined);
    assert.deepEqual(hub._hosts(), { bad: ['https://primary.example', 'https://relay-one.example'], good: 'https://relay-two.example' });
});

test('bad hosts are skipped for 12 h and the last good host goes first', async () => {
    let clock = 1000;
    hub._deps.now = () => clock;
    useV2(url => url.startsWith('https://primary.example/') ? { status: 404, text: '' } : null);
    await hub.getHubcloudStreams('1709391');
    const masters = () => calls.filter(c => c.url.includes('/range/tok.js')).map(c => new globalThis.URL(c.url).origin);
    assert.deepEqual(masters(), ['https://primary.example', 'https://relay-one.example']);
    calls = [];
    await hub.getHubcloudStreams('1709391');
    assert.deepEqual(masters(), ['https://relay-one.example']);
    calls = []; clock += 12 * 3600 * 1000 + 1;
    hub._deps.read = (read => async (url, o) => url.startsWith('https://primary.example/') ? (calls.push({ url }), { status: 200, text: master }) : read(url, o))(hub._deps.read);
    await hub.getHubcloudStreams('1709391');
    // The 12 h skip is over, but relay-one worked last, so it still goes first.
    assert.deepEqual(masters(), ['https://relay-one.example']);
    assert.deepEqual(hub._hosts(), { bad: [], good: 'https://relay-one.example' });
});

test('a 429 on the primary master is not retried on relays and pauses only that host (review 2026-12-19 finding 3)', async () => {
    useV2(url => url.startsWith('https://primary.example/') ? { status: 429, text: '', retryAfter: '30' } : null);
    await assert.rejects(hub.getHubcloudStreams('1709391'), e => e.status === 429 && e.throttleScope === undefined);
    assert.equal(calls.filter(c => c.url.includes('relay-')).length, 0);
    assert.ok(hub._hosts().bad.includes('https://primary.example'));
    // The next call is not a provider cooldown: the primary is skipped, a relay serves.
    await hub.getHubcloudStreams('1709391').catch(e => assert.ok(!/cooldown/.test(e.message), e.message));
    assert.ok(calls.some(c => c.url.includes('relay-')));
});

test('all hosts failing marks the source partial, not a crash', async () => {
    useV2(url => url.includes('/range/tok.js') ? { status: 500, text: '' } : null);
    await assert.rejects(hub.getHubcloudStreams('1709391'), /no verified playable source/);
    assert.equal(calls.filter(c => c.url.includes('/range/tok.js')).length, 3);
});

// VM 2026-12-23 19:09 and 19:25 UTC: hdplay4u.tv resets some connections before
// it answers (like m1.multimovies.bar, lib/mmhub/page.js get()), and the next try
// works. One reset failed the whole title, and blocked the 301 move to .net.
test('a reset on the player page is tried again; other errors are not', async () => {
    let tries = 0;
    const normal = hub._deps.read;
    hub._deps.read = async (url, options) => {
        if (url.startsWith('https://hdplay4u.tv/') && ++tries < 3) throw Object.assign(new Error('request to x failed, reason: read ECONNRESET'), { code: 'ECONNRESET' });
        return normal(url, options);
    };
    assert.equal((await hub.getHubcloudStreams('1709391')).length, 1);
    assert.equal(tries, 3);
    tries = 0;
    hub._deps.read = async () => { tries++; throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); };
    await assert.rejects(hub.getHubcloudStreams('1709391'), /ENOTFOUND/);
    assert.equal(tries, 1);
});

// Review 2026-12-24: one test on the shipped default (hdplay4u.net). The
// page is read on .net with the .net Referer, and .tv is never asked.
test('the default base is hdplay4u.net and the old host is not asked', async () => {
    settings = { ...hub.CONFIG_DEFAULTS };
    assert.equal(settings.base, 'https://hdplay4u.net');
    hub._deps.read = async (url, options) => {
        calls.push({ url, options });
        if (url.startsWith('https://hdplay4u.net/')) return { status: 200, text: html() };
        if (url.startsWith('https://hdplay4u.tv/')) throw new Error('old host asked');
        return { status: 200, text: url.includes('master.m3u8') ? master : media(9000) };
    };
    const rows = await hub.getHubcloudStreams('1709391');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].headers.Referer, 'https://hdplay4u.net/');
    assert.ok(calls.some((c) => c.url.startsWith('https://hdplay4u.net/watch/')));
    assert.ok(calls.every((c) => c.options.headers.Referer === 'https://hdplay4u.net/'));
});
