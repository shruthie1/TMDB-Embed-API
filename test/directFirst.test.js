// Owner rule 2026-12-19: "avoid proxy wherever it's possible. Proxy is just for
// some providers who just don't support directly." Every proxied row whose
// upstream allows direct play carries directUrl + directHeaders for the APK;
// the proxied `url` stays for web. Only measured hosts are proxy-only.
// Measurements: docs/diagnostics/2026-12-19-direct-first.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const { routeFor, routeStreams } = require('../lib/routing/providerRoutes');
const { processStreamsForProxy } = require('../proxy/proxyServer');
require('../lib/selfheal/config').shared._setRemote(null);

const SERVER = 'https://vm.example';
const H = { 'User-Agent': 'UA', Referer: 'https://player.example/', Origin: 'https://player.example' };

const ENABLED = ['castletv', 'cineverse', 'gdmirror', 'hubcloud', 'insertunit', 'mapple', 'multimovies',
    'netmirror', 'nexus', 'onetouchtv', 'showsst', 'vaplayer', 'vidout', 'vidrift', 'vidrock'];

function route(streams) {
    const lines = [];
    const log = console.log; console.log = (...a) => lines.push(a.join(' '));
    try {
        const out = routeStreams(streams, SERVER, { enableProxy: false, processStreamsForProxy, rememberStreams: () => {} });
        return { out, lines };
    } finally { console.log = log; }
}

test('every enabled provider routes the APK direct on an unmeasured host', () => {
    for (const p of ENABLED) {
        assert.equal(routeFor(p, 'https://cdn.unmeasured.example/a.m3u8').apk, 'direct', p);
    }
});

test('an unknown provider goes APK direct (proxy fallback on the device), web still proxied', () => {
    assert.deepEqual(routeFor('someNewProvider', 'https://a.b/c.m3u8'), { web: 'proxy', apk: 'direct' });
});

test('hubcloud VM row keeps its proxied url and gains directUrl + directHeaders, audio intact', () => {
    const up = 'https://neopulse.vip/range/abc/master.m3u8';
    const audio = ['hi', 'ta', 'te', 'kn', 'ml'].map((l) => ({ language: l, uri: `a/${l}.m3u8` }));
    const row = { url: up, provider: 'hubcloud', headers: H, languages: ['Hindi', 'Tamil', 'Telugu', 'Kannada', 'Malayalam'], audio };
    const r = route([row]).out[0];
    assert.match(r.url, /^https:\/\/vm\.example\/m3u8-proxy\?url=/);
    assert.equal(r.directUrl, up);
    assert.deepEqual(r.directHeaders, H);
    assert.deepEqual(r.route, { web: 'proxy', apk: 'direct' });
    assert.deepEqual(r.languages, row.languages);
    assert.deepEqual(r.audio, audio);
});

test('cineverse, gdmirror, nexus and vidrock on the Castle CDN carry directUrl (measured 200 direct)', () => {
    for (const [provider, url] of [
        ['cineverse', 'https://s36.velvetbloomart.shop/x/master.txt'],
        ['gdmirror', 'https://2zo6sb3myz7fapc.globalexportgoods.shop/a/master.m3u8'],
        ['nexus', 'https://cdn.nexus.example/a.m3u8'],
        ['vidrock', 'https://img1.hscow.com/hls_mps/a/index.m3u8'],
    ]) {
        const r = route([{ url, provider, headers: H }]).out[0];
        assert.equal(r.directUrl, url, provider);
        assert.deepEqual(r.directHeaders, H, provider);
        assert.equal(r.route.apk, 'direct', provider);
        assert.equal(r.route.proxyOnly, undefined, provider);
    }
});

test('vidrock on vercetti.org stays proxy-only: no directUrl, route says proxyOnly', () => {
    const r = route([{ url: 'https://s1.vercetti.org/a.m3u8', provider: 'vidrock', headers: H }]).out[0];
    assert.match(r.url, /m3u8-proxy/);
    assert.equal(r.directUrl, undefined);
    assert.equal(r.directHeaders, undefined);
    assert.deepEqual(r.route, { web: 'proxy', apk: 'proxy', proxyOnly: true });
});

test('the route log line never carries header values or cookies', () => {
    const secret = 'sessionid=TOPSECRET42';
    const { out, lines } = route([{ url: 'https://neopulse.vip/m.m3u8', provider: 'hubcloud', headers: { ...H, Cookie: secret } }]);
    assert.equal(out[0].directHeaders.Cookie, secret);
    assert.ok(lines.length >= 1);
    for (const l of lines) {
        assert.doesNotMatch(l, /TOPSECRET42|player\.example|neopulse/);
    }
});

// Audit 2026-12-19 22:00 IST: hosts that served master, variant and first
// segment (or init) from a non-VM IP with the row's headers. None is proxy-only.
test('hosts measured direct on 2026-12-19 route the APK direct and are not proxy-only', () => {
    const measured = {
        insertunit: 'https://hye1eaipby4w.interkh.com/m.m3u8',
        mapple: 'https://proxy2.jordanblackwell.bid/m.m3u8',
        vaplayer: 'https://homemadenaturalcleaningproducts.space/m.m3u8',
        onetouchtv: 'https://aapanel.devcorp.me/m.m3u8',
    };
    for (const [p, u] of Object.entries(measured)) {
        const r = routeFor(p, u);
        assert.equal(r.apk, 'direct', p);
        assert.notEqual(r.proxyOnly, true, p);
    }
});
