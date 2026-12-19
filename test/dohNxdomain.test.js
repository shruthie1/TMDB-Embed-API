'use strict';
// iosmirror.cc is NXDOMAIN (Cloudflare DoH Status 3, 2026-12-19) and logged
// `[doh] iosmirror.cc failed` 3-26 times a day, plus one ENOTFOUND per mirror
// walk. A name that does not exist is an answer, not a DoH failure: it is
// remembered for a while and the NetMirror walk skips it, so the next dead
// mirror heals itself without a code change.
const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns');
const doh = require('../utils/dohResolver');

function stubDoh(t, answer) {
    const real = global.fetch;
    let n = 0;
    global.fetch = async () => { n++; return new Response(JSON.stringify(answer), { status: 200 }); };
    t.after(() => { global.fetch = real; doh._clearNxdomain(); });
    return () => n;
}

const NX = { Status: 3, Question: [{ name: 'gone.example', type: 1 }] };

test('iosmirror.cc is not a DoH host or a NetMirror mirror any more', () => {
    assert.equal(doh.DOH_HOSTS.has('iosmirror.cc'), false);
    const nm = require('../providers/netmirror');
    assert.ok(!nm._apiMirrors().some((m) => /iosmirror\.cc/.test(m)));
});

test('a DoH NXDOMAIN rejects with ENOTFOUND, is remembered, and is not asked again', async (t) => {
    const calls = stubDoh(t, NX);
    await assert.rejects(doh.resolveViaDoh('gone.example'), (e) => e.code === 'ENOTFOUND');
    assert.equal(doh.isNxdomain('gone.example'), true);
    await assert.rejects(doh.resolveViaDoh('gone.example'), (e) => e.code === 'ENOTFOUND');
    assert.equal(calls(), 1, 'negative answer cached');
});

test('dohLookup: an NXDOMAIN host answers ENOTFOUND without the system-DNS fallback', async (t) => {
    stubDoh(t, NX);
    doh.DOH_HOSTS.add('gone.example');
    const realLookup = dns.lookup;
    let system = 0;
    dns.lookup = (h, o, cb) => { system++; cb(Object.assign(new Error('x'), { code: 'ENOTFOUND' })); };
    t.after(() => { dns.lookup = realLookup; doh.DOH_HOSTS.delete('gone.example'); });
    const err = await new Promise((r) => doh.dohLookup('gone.example', {}, (e) => r(e)));
    assert.equal(err.code, 'ENOTFOUND');
    assert.equal(system, 0);
});

test('a DoH endpoint failure still falls back to system DNS', async (t) => {
    const real = global.fetch;
    global.fetch = async () => new Response('', { status: 502 });
    doh.DOH_HOSTS.add('flaky.example');
    const realLookup = dns.lookup;
    let system = 0;
    dns.lookup = (h, o, cb) => { system++; cb(null, '1.2.3.4', 4); };
    t.after(() => { global.fetch = real; dns.lookup = realLookup; doh.DOH_HOSTS.delete('flaky.example'); doh._clearNxdomain(); });
    const addr = await new Promise((r) => doh.dohLookup('flaky.example', {}, (e, a) => r(a)));
    assert.equal(addr, '1.2.3.4');
    assert.equal(system, 1);
    assert.equal(doh.isNxdomain('flaky.example'), false);
});

test('NetMirror mirror walk skips an NXDOMAIN mirror and learns one from a confirmed NXDOMAIN', async (t) => {
    const nm = require('../providers/netmirror');
    t.after(() => { doh._clearNxdomain(); nm._clearMirrorSkips(); });
    const [first, second] = nm._apiMirrors();
    // A mirror that answers a DoH NXDOMAIN is marked and skipped on the next walk.
    // (A plain ENOTFOUND is only a short skip: review 2026-12-19 finding 8.)
    const tried = [];
    const out = await nm._withMirror(async (base) => {
        tried.push(base);
        if (base === first) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND', nxdomain: true } });
        return base;
    });
    assert.equal(out, second);
    assert.deepEqual(tried, [first, second]);
    assert.equal(doh.isNxdomain(new URL(first).hostname), true);
    tried.length = 0;
    nm._resetLiveMirror();
    await nm._withMirror(async (base) => { tried.push(base); return base; });
    assert.deepEqual(tried, [second], 'the NXDOMAIN mirror is not asked');
});

test('NetMirror mirror walk still tries every mirror when all are marked NXDOMAIN', async (t) => {
    const nm = require('../providers/netmirror');
    t.after(() => doh._clearNxdomain());
    nm._resetLiveMirror();
    for (const m of nm._apiMirrors()) doh.markNxdomain(new URL(m).hostname);
    const tried = [];
    await nm._withMirror(async (base) => { tried.push(base); return base; });
    assert.equal(tried.length, 1, 'the first mirror is still asked');
});
