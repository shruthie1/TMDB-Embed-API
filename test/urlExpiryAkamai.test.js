'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { urlExpiresAt, isUrlExpired, cappedTtlMs } = require('../lib/urlExpiry');

// OneTouchTV (measured 2026-12-23, laptop, RRR 579974): the master url is
// akm-cdn-play.hitv.ltd/...-sd.m3u8?hdnts=exp=<epoch s>_acl=..._hmac=<hex>&sign=...&cp=...
// The Akamai token's exp was 2843 s ahead after a fresh resolve (audit: 2728 s).
// urlExpiresAt returned null for it, so the 30 min last-good, provider-hit and
// memo caches each kept the full 30 min and could serve the row after it died.
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const sec = (ms) => Math.floor(ms / 1000);
const EXP = NOW + 2843 * 1000;
const OT = `https://akm-cdn-play.hitv.ltd/abc/def-sd.m3u8?hdnts=exp=${sec(EXP)}_acl=/abc/*_hmac=0123456789abcdef0123456789abcdef&sign=xyz%252B&cp=ff`;

test('akamai hdnts: exp inside the token is read (underscore form)', () => {
    assert.equal(urlExpiresAt(OT, NOW), sec(EXP) * 1000);
});

test('akamai hdnts: tilde form st=..~exp=..~acl, raw and percent-encoded', () => {
    const st = sec(NOW);
    assert.equal(urlExpiresAt(`https://a.akamaized.net/x.m3u8?hdnts=st=${st}~exp=${sec(EXP)}~acl=/*~hmac=ab`, NOW), sec(EXP) * 1000);
    assert.equal(urlExpiresAt(`https://a.akamaized.net/x.m3u8?hdnts=st%3D${st}%7Eexp%3D${sec(EXP)}%7Eacl%3D%2F*%7Ehmac%3Dab`, NOW), sec(EXP) * 1000);
    assert.equal(urlExpiresAt(`https://a.akamaized.net/x.m3u8?__token__=exp=${sec(EXP)}~acl=/*~hmac=ab`, NOW), sec(EXP) * 1000);
});

test('akamai hdnts: a proxied OneTouchTV url still finds the expiry', () => {
    const proxied = `https://api.example/m3u8-proxy?url=${encodeURIComponent(OT)}&headers=%7B%7D`;
    assert.equal(urlExpiresAt(proxied, NOW), sec(EXP) * 1000);
});

test('akamai hdnts: caches are capped below the 30 min TTL and the row expires', () => {
    const rows = [{ url: OT }];
    // A fresh row: the token outlives the 30 min TTL, so the TTL stands.
    assert.equal(cappedTtlMs(30 * 60 * 1000, rows, 30 * 1000, NOW), 30 * 60 * 1000);
    // Served from last-good 29 min later, then cached again: capped to the token.
    const later = NOW + 29 * 60 * 1000;
    assert.equal(cappedTtlMs(30 * 60 * 1000, rows, 30 * 1000, later), EXP - 30 * 1000 - later);
    assert.equal(isUrlExpired(OT, 30 * 1000, NOW + 2843 * 1000), true);
    assert.equal(isUrlExpired(OT, 30 * 1000, NOW + 30 * 60 * 1000), false);
});

test('akamai hdnts: an exp= elsewhere in a value is not read as the token', () => {
    assert.equal(urlExpiresAt(`https://cdn.x/a.m3u8?name=myexp=${sec(EXP)}`, NOW), null);
    assert.equal(urlExpiresAt(`https://cdn.x/a.m3u8?hdnts=exp=${sec(EXP)}9`, NOW), null);
});
