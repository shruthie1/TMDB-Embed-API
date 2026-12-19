'use strict';
// Review 2026-12-19 finding 8: NetMirror skips a mirror for the 6 h NXDOMAIN
// window only on a confirmed NXDOMAIN (DoH Status 3, err.nxdomain). A plain
// ENOTFOUND from the system resolver is transient: a short skip only.
const { test } = require('node:test');
const assert = require('node:assert');

const doh = require('../utils/dohResolver');
const nm = require('../providers/netmirror');

const enotfound = (host, nx) => Object.assign(new Error('fetch failed'), {
    cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host, ...(nx ? { nxdomain: true } : {}) }),
});

test('finding 8: a transient ENOTFOUND does not mark the mirror NXDOMAIN for 6 h', async (t) => {
    t.after(() => { doh._clearNxdomain(); nm._resetLiveMirror(); nm._clearMirrorSkips(); });
    const mirrors = nm._apiMirrors();
    assert.ok(mirrors.length >= 2);
    const first = new URL(mirrors[0]).hostname;
    nm._resetLiveMirror();
    const out = await nm._withMirror(async (base) => { if (base === mirrors[0]) throw enotfound(first, false); return 'ok'; });
    assert.strictEqual(out, 'ok');
    assert.strictEqual(doh.isNxdomain(first), false);
});

test('finding 8: a confirmed NXDOMAIN still marks the mirror', async (t) => {
    t.after(() => { doh._clearNxdomain(); nm._resetLiveMirror(); nm._clearMirrorSkips(); });
    const mirrors = nm._apiMirrors();
    const first = new URL(mirrors[0]).hostname;
    nm._resetLiveMirror();
    await nm._withMirror(async (base) => { if (base === mirrors[0]) throw enotfound(first, true); return 'ok'; });
    assert.strictEqual(doh.isNxdomain(first), true);
});
