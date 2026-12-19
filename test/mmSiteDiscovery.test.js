'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
process.env.UPSTREAM_BASES_FILE = require('path').join(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'mm-move-')), 'heals.json');
const page = require('../lib/mmhub/page');
const discovery = require('../lib/mmhub/siteDiscovery');
const seed = 'https://m1.multimovies.old';
const moved = 'https://m1.multimovies.bar';
const title = { tmdbId: '1709391', type: 'movie' };
const body = 'const watchConfig={"initialServers":[{"name":"VIDOUT","url":"https://vidout.pages.dev/movie/1709391"}]};';
beforeEach(() => page._reset());
function fixture({ fail = 404, prove = true } = {}) {
    const calls = [];
    const deps = { site: seed, details: async () => ({ title: 'Hanuman Ansh' }), log: () => {},
        fetch: async url => {
            calls.push(url);
            if (url.startsWith(seed)) return new Response('', { status: fail });
            if (url === discovery.PUBLISHER) return new Response(`<a href="${moved}/">Visit Site</a>`);
            if (url.startsWith(`${moved}/api/search`)) return Response.json({ results: [{ url: '/movie/hanuman-ansh-1' }] });
            if (url === `${moved}/movie/hanuman-ansh-1`) return new Response(prove ? body : body.replace('1709391', '999'));
            throw new Error('Unexpected URL');
        } };
    return { calls, deps };
}
test('removed search endpoints discover only a published, title-proven move; next lookup reuses lease', async () => {
    const { calls, deps } = fixture();
    assert.equal((await page.read(title, deps))?.site, moved);
    assert.equal(discovery.active(seed), moved);
    const count = calls.length;
    assert.equal((await page.read(title, deps)).site, moved);
    assert.equal(calls.length, count);
});
test('an unproven published destination never gains a lease; later correct data recovers', async () => {
    const bad = fixture({ fail: 503, prove: false });
    await page.read(title, bad.deps);
    assert.equal(discovery.active(seed), seed);
    // A different title has its own proof and cannot inherit the negative cache.
    const good = fixture({ fail: 503 });
    const nextTitle = { ...title, imdbId: 'tt39390582' };
    assert.equal((await page.read(nextTitle, good.deps)).site, moved);
    assert.equal(discovery.active(seed), moved);
});
test('lease expiry returns to configured seed; explicit config change has no inherited lease', () => {
    discovery.accept(seed, moved, 1000);
    assert.equal(discovery.active(seed, 1001), moved);
    assert.equal(discovery.active('https://configured.example', 1001), 'https://configured.example');
    assert.equal(discovery.active(seed, 1000 + discovery.LEASE_MS), seed);
});
test('publisher accepts actual HTTPS links only, not scripts, plain text, suffix tricks or redirects', async () => {
    for (const html of [`<script>const x="${moved}/"</script>`, moved, '<a href="https://m1.multimovies.bar.evil.example/">Visit Site</a>', '<a href="https://user:pass@m1.multimovies.bar/">Visit Site</a>'])
        assert.equal(await discovery.published({ fetch: async () => new Response(html) }), null);
    assert.equal(await discovery.published({ fetch: async () => new Response('', { status: 302, headers: { Location: moved } }) }), null);
    assert.equal(await discovery.published({ fetch: async () => new Response(`<a href="${moved}/">Visit Site</a>`) }), moved);
});
test('cancel during publisher read never probes the destination; the next independent read succeeds', async () => {
    const { calls, deps } = fixture({ fail: 503 });
    const controller = new AbortController(), normal = deps.fetch;
    deps.fetch = async (url, opts) => {
        const reply = await normal(url, opts);
        if (url === discovery.PUBLISHER) controller.abort(new Error('viewer left'));
        return reply;
    };
    await assert.rejects(page.read(title, { ...deps, signal: controller.signal }), /viewer left/);
    assert.equal(calls.some(url => url.startsWith(moved)), false);
    deps.fetch = normal;
    assert.equal((await page.read(title, deps)).site, moved);
});
test('a valid empty search remains title absence and does not request the publisher', async () => {
    let calls = 0;
    const result = await page.read(title, { site: seed, details: async () => ({ title: 'Absent' }),
        fetch: async url => { calls++; assert.ok(url.startsWith(seed)); return Response.json({ results: [] }); } });
    assert.equal(result.notListed, true);
    assert.equal(calls, 1);
});
test('invalidation during an outstanding response prevents cache/lease writes and next read succeeds', async () => {
    const { deps } = fixture({ fail: 503 });
    const normal = deps.fetch;
    let release, started;
    const gate = new Promise(r => { release = r; });
    const began = new Promise(r => { started = r; });
    deps.fetch = async (url, options) => {
        if (url === discovery.PUBLISHER) { started(); await gate; }
        return normal(url, options);
    };
    const pending = page.read(title, deps);
    await began;
    page._reset(); release();
    await assert.rejects(pending, /invalidated/);
    assert.equal(discovery.active(seed), seed);
    deps.fetch = normal;
    assert.equal((await page.read(title, deps)).site, moved);
});
test('oversized publisher body cancels collection and a later valid response can succeed', async () => {
    let closed = false;
    const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(128 * 1024)); }, cancel() { closed = true; } });
    await assert.rejects(discovery.published({ fetch: async () => new Response(body) }), /size limit/);
    assert.equal(closed, true);
    assert.equal(await discovery.published({ fetch: async () => new Response(`<a href="${moved}/">Visit Site</a>`) }), moved);
});
