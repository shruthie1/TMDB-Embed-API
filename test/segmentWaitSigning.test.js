'use strict';
// The signed segment limit (lib/routing/segmentWait.js, OneTouchTV 35 s).
// - SEGMENT_WAIT_KEY set (32+ chars): the key is HMAC(setting, label). The web host writes the
//   value on a row's proxy url and the VM's /ts-proxy checks it, so both hosts share it.
// - Unset on the VM or the root project: the key is HMAC(session secret, same label), exactly
//   as at 7647b6b, so a value survives a restart and values signed before the deploy still verify
//   (review recheck N1). Only a one-way derivation leaves utils/auth, never the secret.
// - The web host (lib/web/ownHost.js calls useSettingKeyOnly) never reads the session secret:
//   without the setting each process signs with its own random key, and /ts-proxy keeps its
//   base limits for any value it did not sign.

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const MOD = require.resolve('../lib/routing/segmentWait');
const AUTH = require.resolve('../utils/auth');
const URL1 = 'https://seg-cdn.example/a/b.ts';
const saved = { key: process.env.SEGMENT_WAIT_KEY, secret: process.env.SESSION_SECRET };

// A fresh copy of the module, as a separate process (the web host or the VM) would load it.
function instance({ key, secret }) {
    if (key === undefined) delete process.env.SEGMENT_WAIT_KEY; else process.env.SEGMENT_WAIT_KEY = key;
    if (secret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = secret;
    delete require.cache[MOD];
    delete require.cache[AUTH];
    const warn = console.warn;
    console.warn = () => {};
    try {
        const m = require(MOD);
        m.signWait(35000, URL1); // the key is read on first use
        return m;
    } finally { console.warn = warn; }
}

afterEach(() => {
    for (const [k, v] of [['SEGMENT_WAIT_KEY', saved.key], ['SESSION_SECRET', saved.secret]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    delete require.cache[MOD];
    delete require.cache[AUTH];
});

const KEY = 'k'.repeat(16) + 'segment-wait-shared-key-0123456789';

test('one SEGMENT_WAIT_KEY on two hosts: a value signed on one is accepted on the other, whatever their session secrets', () => {
    const web = instance({ key: KEY, secret: 'web-host-session-secret-aaaaaaaaaaaaaaaa' });
    const vm = instance({ key: KEY, secret: 'vm-session-secret-bbbbbbbbbbbbbbbbbbbbbbbbbb' });
    const tok = web.signWait(35000, URL1);
    assert.ok(tok, 'signed');
    assert.equal(vm.verifyWait(tok, URL1), 35000);
    assert.equal(vm.verifyWait(tok, 'https://other.example/a.ts'), null, 'bound to the host');
});

const crypto = require('crypto');
// The value as 7647b6b signed it: HMAC(HMAC(session secret, 'chitram-key|proxy-segment-wait/v1'), '<ms>|<host>').
function baseToken(secret, ms, url) {
    const k = crypto.createHmac('sha256', secret).update('chitram-key|proxy-segment-wait/v1').digest();
    return `${ms}.${crypto.createHmac('sha256', k).update(`${ms}|${new URL(url).host}`).digest('base64url').slice(0, 22)}`;
}

test('VM without SEGMENT_WAIT_KEY: a value signed before a restart verifies after it (N1)', () => {
    const secret = 'vm-session-secret-for-review-only-0123456789';
    const before = instance({ key: undefined, secret });
    const after = instance({ key: undefined, secret });
    assert.equal(after.verifyWait(before.signWait(35000, URL1), URL1), 35000);
    assert.equal(after.verifyWait(before.signWait(35000, URL1), 'https://other.example/a.ts'), null, 'bound to the host');
    const other = instance({ key: undefined, secret: 'another-session-secret-dddddddddddddddddd' });
    assert.equal(other.verifyWait(before.signWait(35000, URL1), URL1), null, 'another secret refuses it');
});

test('values signed before this deploy (7647b6b) verify without the key, and fall to base limits once the key is set', () => {
    const secret = 'vm-session-secret-for-review-only-0123456789';
    const old = baseToken(secret, 35000, URL1);
    assert.equal(instance({ key: undefined, secret }).verifyWait(old, URL1), 35000);
    assert.equal(instance({ key: 'short-key', secret }).verifyWait(old, URL1), 35000, 'a short key is ignored: base behaviour');
    const keyed = instance({ key: KEY, secret });
    assert.equal(keyed.verifyWait(old, URL1), null);
    assert.deepEqual(keyed.proxyDeadlines(old, URL1, { headerMs: 30000, stallMs: 25000 }), { headerMs: 30000, stallMs: 25000, segmentMs: null });
});

// A web host copy: useSettingKeyOnly before the first value.
function webInstance(opts) {
    if (opts.key === undefined) delete process.env.SEGMENT_WAIT_KEY; else process.env.SEGMENT_WAIT_KEY = opts.key;
    if (opts.secret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = opts.secret;
    delete require.cache[MOD];
    delete require.cache[AUTH];
    const warn = console.warn;
    console.warn = () => {};
    try {
        const m = require(MOD);
        m.useSettingKeyOnly();
        m.signWait(35000, URL1);
        return m;
    } finally { console.warn = warn; }
}

test('web host: never the session secret; without the key no value from another process is trusted', () => {
    const secret = 'shared-session-secret-cccccccccccccccccccccccccc';
    for (const key of [undefined, '', 'short-key']) {
        const a = webInstance({ key, secret });
        assert.equal(Boolean(require.cache[AUTH]), false, `${JSON.stringify(key)}: utils/auth not loaded`);
        const b = webInstance({ key, secret });
        const tok = a.signWait(35000, URL1);
        assert.equal(a.verifyWait(tok, URL1), 35000, 'its own value, same process');
        assert.equal(b.verifyWait(tok, URL1), null, 'another process refuses it');
        assert.equal(b.verifyWait(baseToken(secret, 35000, URL1), URL1), null, 'a session-secret value is refused');
    }
    const web = webInstance({ key: KEY, secret: 'web-' + 'w'.repeat(40) });
    assert.equal(Boolean(require.cache[AUTH]), false, 'with the key: utils/auth not loaded');
    assert.equal(instance({ key: KEY, secret }).verifyWait(web.signWait(35000, URL1), URL1), 35000, 'VM with the same key accepts it');
});

test('no key or a short key: no unsigned or foreign value is trusted, the proxy keeps its base limits', () => {
    for (const key of [undefined, '', 'short-key']) {
        const a = instance({ key, secret: undefined });
        const b = instance({ key, secret: undefined });
        const tok = a.signWait(35000, URL1);
        for (const v of [tok, '35000', `35000.${'A'.repeat(22)}`]) {
            assert.equal(b.verifyWait(v, URL1), null, `${JSON.stringify(key)}: ${v}`);
            assert.deepEqual(b.proxyDeadlines(v, URL1, { headerMs: 30000, stallMs: 25000 }), { headerMs: 30000, stallMs: 25000, segmentMs: null });
        }
    }
});

test('with SEGMENT_WAIT_KEY set, the VM does not load utils/auth either', () => {
    instance({ key: KEY, secret: undefined });
    assert.equal(Boolean(require.cache[AUTH]), false, 'utils/auth not loaded');
});
