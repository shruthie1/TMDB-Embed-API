// GD mirror test 2026-12-21: the VIDOUT CDN rotates its root domain per title
// (21 domains in prod last_known_good). Only globalexportgoods.shop was in the
// route table, so every other VIDOUT row (vidout and GD mirror / VIDOUT) went
// through the VM proxy on the web although all 10 measured domains accept any
// https Referer. The CDN keeps one URL shape, so the route matches that shape.
const test = require('node:test');
const assert = require('node:assert/strict');
const { routeFor, routeStreams, builtInRoutesTable } = require('../lib/routing/providerRoutes');
const { processStreamsForProxy } = require('../proxy/proxyServer');
const { masters } = require('./fixtures/vidout/cdn-domains-2026-12-21.json');

const OWN = { web: 'direct', apk: 'direct', webReferrer: 'origin' };

test('VIDOUT CDN masters on any rotated domain: web direct with our origin as Referer', () => {
    for (const url of masters) {
        assert.deepEqual(routeFor('vidout', url), OWN, url);
        assert.deepEqual(routeFor('gdmirror', url), OWN, url);
    }
});

test('VIDOUT CDN shape: not widened to other rows or providers', () => {
    const shape = masters[0];
    // Other GD mirror children keep their routes.
    assert.deepEqual(routeFor('gdmirror', 'https://proxy.vidbolt.xyz/m/abc?f=.m3u8'), { web: 'proxy', apk: 'direct' });
    assert.deepEqual(routeFor('gdmirror', 'https://hazel9.grey58.top/x/master.m3u8'), { web: 'proxy', apk: 'direct' });
    assert.deepEqual(routeFor('gdmirror', 'https://bcdnt.hakunaymatata.com/cms/a.mp4?sign=x'), { web: 'direct', apk: 'direct' });
    // Same shape under a provider with no measurement: default.
    assert.deepEqual(routeFor('cineverse', shape), { web: 'proxy', apk: 'direct' });
    // A different path on a VIDOUT domain, a query trick, a variant playlist.
    assert.deepEqual(routeFor('vidout', 'https://x.contentpublishing.site/a/master.txt'), { web: 'proxy', apk: 'direct' });
    assert.deepEqual(routeFor('vidout', 'https://evil.example/a.m3u8?u=/T/hls3/01/1/a_n/master.txt'), { web: 'proxy', apk: 'direct' });
    assert.deepEqual(routeFor('vidout', shape.replace('master.txt', 'index-v1-a1.txt')), { web: 'proxy', apk: 'direct' });
});

test('routeStreams: a GD mirror / VIDOUT row on a rotated domain carries webReferrer and directUrl', () => {
    const url = masters[0];
    const [row] = routeStreams([{ provider: 'gdmirror', serverLabel: 'GD mirror / VIDOUT', url,
        headers: { Referer: 'https://vidout.pages.dev/', Origin: 'https://vidout.pages.dev' }, languages: ['Hindi'] }],
    'https://vm.example', { enableProxy: false, processStreamsForProxy, rememberStreams: () => {} });
    assert.deepEqual(row.route, OWN);
    assert.equal(row.directUrl, url);
    assert.match(row.url, /^https:\/\/vm\.example\/m3u8-proxy\?/);
    assert.deepEqual(row.languages, ['Hindi']);
});

test('builtInRoutesTable: the APK table is unchanged by the server-side shape rule', () => {
    const t = builtInRoutesTable();
    assert.equal(t.vidout.web, 'proxy');
    assert.equal(t.vidout.apk, 'direct');
    assert.equal(t.gdmirror.apk, 'direct');
    assert.equal(t.vidout.pathPatterns, undefined);
});
