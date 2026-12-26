'use strict';
const { test } = require('node:test');
const assert = require('node:assert');

// mapple.fun renamed its endpoints again by 2026-12-26 (read from its
// /_next/static chunks): /api/ui/session answers 403 {"error":"Forbidden"},
// the page now POSTs /api/ui/bootstrap for the request token and
// /api/media/prepare for the signed path (was /api/encrypt). Measured from a
// home IP with the APK resolver: old paths 0 rows on 579974 and 1433117,
// new paths 1 row each, decoded. Stub fetch and check the chain.
function stub(calls) {
    return async (url, opts = {}) => {
        const u = new URL(String(url));
        calls.push(`${opts.method || 'GET'} ${u.pathname}`);
        const headers = { get: () => null, getSetCookie: () => [] };
        const res = (o, status = 200) => ({ ok: status < 400, status, headers, json: async () => o, text: async () => JSON.stringify(o) });
        if (u.pathname === '/api/ui/session') return res({ success: false, error: 'Forbidden' }, 403);
        if (u.pathname === '/api/ui/bootstrap') return res({ token: 'RT' });
        if (u.pathname === '/api/media-session') return res({ token: 'ST' });
        if (u.pathname === '/api/media/prepare') return res({});
        return res({});
    };
}

test('mapple calls /api/ui/bootstrap, /api/media-session, then /api/media/prepare', async (t) => {
    const calls = [];
    const realFetch = global.fetch;
    t.after(() => { global.fetch = realFetch; });
    global.fetch = stub(calls);
    delete require.cache[require.resolve('../providers/mapple')];
    const { getMappleStreams } = require('../providers/mapple');
    await getMappleStreams('693134', 'movie').catch(() => {});
    assert.ok(calls.includes('POST /api/ui/bootstrap'), calls.join(', '));
    assert.ok(calls.includes('POST /api/media-session'), calls.join(', '));
    assert.ok(calls.includes('POST /api/media/prepare'), calls.join(', '));
    assert.ok(!calls.some((c) => /\/api\/(ui\/session|encrypt|request-token|playback-init)$/.test(c)), calls.join(', '));
});
