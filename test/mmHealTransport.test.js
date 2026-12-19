'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const titlePage = require('../lib/selfheal/titlePage');

for (const name of ['vidbolt', 'vidrift']) test(`${name} heal transport preserves manual redirects and caller cancellation, then recovers`, async () => {
    const original = titlePage.read;
    let aborted = false, successful = 0;
    titlePage.read = async ({ fetch }) => {
        const controller = new AbortController();
        controller.abort(new Error('viewer left'));
        await assert.rejects(fetch('https://catalog.test/aborted', { redirect: 'manual', signal: controller.signal }), /viewer left/);
        await fetch('https://catalog.test/next', { redirect: 'manual' });
        return { failedAt: 'catalog' };
    };
    try {
        const run = require(`../lib/selfheal/${name}`).createRun({ cfg: (_provider, field, fallback) => field === 'sites' ? ['https://publisher.test'] : fallback });
        await run.trails[0]({ fetch: async (url, opts) => {
            if (url.startsWith('https://catalog.test')) {
                assert.equal(opts.redirect, 'manual');
                assert.ok(opts.signal);
                if (opts.signal.aborted) { aborted = true; throw opts.signal.reason; }
                successful++;
            }
            // Vidrift's normal path probe sees drift before its title-page trail.
            return new Response('', { status: url.endsWith('/') ? 200 : 404 });
        } });
        assert.equal(aborted, true);
        assert.equal(successful, 1);
    } finally { titlePage.read = original; }
});

test('VidBolt healer never follows a token-bearing resolve redirect; next fresh validation succeeds', async () => {
    const run = require('../lib/selfheal/vidbolt').createRun();
    let redirect = true, resolveCalls = 0;
    const fetch = async (url, opts) => {
        if (url.includes('/api/resolve')) {
            resolveCalls++;
            assert.equal(opts.redirect, 'manual');
            assert.equal(opts.headers['X-VB-Token'], 'fresh-token');
            return redirect ? new Response('', { status: 302, headers: { Location: 'https://different.test/' } }) : Response.json({ stream: { sources: [{ kind: 'hls', master: '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO' }] } });
        }
        return new Response('window.__vbTok="fresh-token";');
    };
    assert.equal(await run.validate('https://vidbolt.xyz', { fetch }), false);
    redirect = false;
    assert.equal(await run.validate('https://vidbolt.xyz', { fetch }), true);
    assert.equal(resolveCalls, 2);
});
