'use strict';
// Recheck fixes (~/.chitram-fixtures/work/rev-web/REVIEW.md "Recheck", X2):
// N5 per-server merge by language and quality, N6 every chosen server settled,
// the own route's cache header and per-IP limit. Fakes only, no network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnStreams, createIpLimit } = require('../lib/web/ownStreams');

const row = (provider, u, lang, extra = {}) => ({ provider, url: `https://cdn.example/${provider}/${u}.mp4`, quality: '1080p', languages: [lang], ...extra });
const answer = (streams, extra = {}, headers = {}) => ({ status: 200, headers,
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams, ...extra } });

function make(o) {
  const calls = { own: [] };
  const b = createOwnStreams({
    runOwnAggregate: async (a) => { calls.own.push(a); return typeof o.own === 'function' ? o.own(a) : o.own; },
    runOwnProvider: async () => null,
    fetchVm: async (p) => (typeof o.vm === 'function' ? o.vm(p) : o.vm),
    ownIds: () => new Set(o.ids || ['hubcloud', 'vidout']),
    gapIds: () => new Set(o.gaps || ['multimovies']),
    sort: (x) => x,
    log: () => {},
  });
  const agg = (query = {}, search = '') => b.handle({ segments: ['movie', '1'], query, search, host: 'w.example', protocol: 'https' });
  return { agg, calls };
}

// copy of web/lib/player/useResolve.js sameSource (the player's identity)
const srcUrl = (s) => s.url || s.masterUrl || '';
const sameSource = (a, b) => { if (a.provider !== b.provider) return false; const ua = srcUrl(a), ub = srcUrl(b); if (!ua || !ub) return true; return ua === ub && (a.quality || '') === (b.quality || ''); };

test('N5: a complete own answer never drops a language the VM has for that server', async () => {
  const { agg } = make({ own: answer([row('hubcloud', 'h1', 'Hindi')]), vm: answer([row('hubcloud', 't1', 'Telugu'), row('hubcloud', 'h1', 'Hindi')]) });
  const r = await agg();
  const hub = r.body.streams.filter((s) => s.provider === 'hubcloud');
  assert.deepEqual(hub.map((s) => s.languages[0]).sort(), ['Hindi', 'Telugu']);
  assert.equal(r.body.count, r.body.streams.length);
});

test('N5: a complete own answer keeps a VM quality it lacks; the same language and quality is not listed twice', async () => {
  const { agg } = make({ own: answer([row('hubcloud', 'a', 'Telugu')]),
    vm: answer([row('hubcloud', 'b', 'Telugu'), row('hubcloud', 'c', 'Telugu', { quality: '720p' })]) });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => `${s.url.split('/').pop()} ${s.quality}`).sort(), ['a.mp4 1080p', 'c.mp4 720p']);
});

test('N5: an own server that erred keeps every VM file it lacks; a re-signed copy of its own file is not added', async () => {
  const { agg } = make({ own: answer([row('hubcloud', 'a', 'Telugu', { url: 'https://cdn.example/hubcloud/a.mp4?sig=own' })], { providerErrors: ['hubcloud'] }),
    vm: answer([row('hubcloud', 'a', 'Telugu', { url: 'https://cdn.example/hubcloud/a.mp4?sig=vm' }), row('hubcloud', 'b', 'Telugu'), row('hubcloud', 'c', 'Telugu')]) });
  const r = await agg();
  assert.deepEqual(r.body.streams.map((s) => s.url).sort(),
    ['https://cdn.example/hubcloud/a.mp4?sig=own', 'https://cdn.example/hubcloud/b.mp4', 'https://cdn.example/hubcloud/c.mp4']);
  assert.equal(r.body.providerErrors, undefined, 'the VM set is complete and listed');
});

test('N6: every server chosen in the first answer is settled; full=1 does not run it again and adds no row', async () => {
  let n = 0;
  const signed = (k) => ['a', 'b', 'c'].map((x) => row('hubcloud', x, 'Telugu', { url: `https://cdn.example/hubcloud/${x}.mp4?sig=${k}` }));
  const { agg, calls } = make({
    own: () => { n++; return answer(signed(n), { partial: n === 1, providerErrors: n === 1 ? ['hubcloud'] : [] }); },
    vm: (p) => answer([row('hubcloud', 'a', 'Telugu', { url: 'https://cdn.example/hubcloud/a.mp4?sig=vm' })], { partial: !/full=1/.test(p) }),
  });
  const first = await agg();
  assert.equal(first.body.streams.length, 3);
  assert.ok((first.body.ownSettled || []).includes('hubcloud'), `ownSettled=${JSON.stringify(first.body.ownSettled)}`);
  const full = await agg({ full: '1', settled: first.body.ownSettled.join(',') }, `?full=1&settled=${first.body.ownSettled.join(',')}`);
  assert.ok(!calls.own.slice(1).some((c) => c.only.has('hubcloud')), 'hubcloud not run again');
  const merged = [...first.body.streams];
  for (const s of full.body.streams) if (merged.findIndex((m) => sameSource(m, s)) === -1) merged.push(s);
  assert.equal(merged.filter((s) => s.provider === 'hubcloud').length, 3);
});

test('cache: a merged answer that is partial or names an error is no-store, as the VM would send it', async () => {
  const late = answer([row('hubcloud', 'a', 'Telugu')], { partial: true });
  late.body.providerTimings.vidout = null;
  const { agg } = make({ own: late, vm: answer([row('multimovies', 'm', 'Telugu')], {}, { 'cache-control': 'private, max-age=300' }) });
  const r = await agg();
  assert.equal(r.body.partial, true);
  assert.equal(r.headers['cache-control'], 'no-store');
  const done = await make({ own: answer([row('hubcloud', 'a', 'Telugu'), row('vidout', 'v', 'Telugu')]),
    vm: answer([row('multimovies', 'm', 'Telugu')], {}, { 'cache-control': 'private, max-age=300' }) }).agg();
  assert.equal(done.headers['cache-control'], 'private, max-age=300', 'a complete answer keeps the VM header');
});

test('cache: no answer of the own route is ever shareable (signed per-viewer urls)', async () => {
  const shapes = [
    make({ own: answer([row('hubcloud', 'a', 'Telugu')]), vm: answer([], {}, { 'cache-control': 'private, max-age=300' }) }),
    make({ gaps: [], own: answer([row('hubcloud', 'a', 'Telugu')], {}, { 'cache-control': 'private, max-age=300' }), vm: answer([]) }),
    make({ own: answer([row('hubcloud', 'a', 'Telugu')]), vm: () => { throw new Error('down'); } }),
  ];
  for (const s of shapes) {
    const cc = String((await s.agg()).headers['cache-control'] || '');
    assert.ok(!/public|s-maxage/i.test(cc), cc);
  }
});

test('per-IP limit: the VM proxy limiter (lib/runtime/rateLimit.js), keyed on the platform client address', () => {
  let t = 0;
  const check = createIpLimit({ max: 2, windowMs: 60000, now: () => t });
  const a = { 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9' };
  assert.equal(check(a), null);
  assert.equal(check(a), null);
  const over = check(a);
  assert.equal(over.status, 429);
  assert.equal(over.body.error, 'RATE_LIMITED');
  assert.equal(over.headers['retry-after'], '60');
  assert.equal(over.headers['cache-control'], 'no-store');
  assert.equal(check({ 'x-real-ip': '198.51.100.1' }), null, 'another address has its own window');
  assert.equal(check({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }).status, 429, 'first forwarded address when x-real-ip is absent');
  t = 60000;
  assert.equal(check(a), null, 'a new window');
  const off = createIpLimit({ max: 0 });
  for (let i = 0; i < 5; i++) assert.equal(off(a), null);
});

test('per-IP limit: route.js checks it after the path shape and before the backend or its VM fallback', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'web', 'app', 'api', 'streams', '[...path]', 'route.js'), 'utf8');
  assert.match(src, /createIpLimit\(/);
  const get = src.slice(src.indexOf('export async function GET'));
  const at = get.indexOf('overLimit(');
  assert.ok(at > get.indexOf('streamsPathOk(') && at < get.indexOf('backend()') && at < get.indexOf('forwardToVm('), 'order: shape, limit, backend');
  assert.doesNotMatch(src, /s-maxage|public,/, 'no shared cache on the streams route');
});

// Review N12 (rev-web REVIEW.md "Recheck 2", repro r2c D): our server down on
// both calls, an own server erred part way with rows listed. Its rows are
// settled, so a client that echoes only `settled` never gets them again
// re-signed. It is also named in `ownOpen`: a client that knows that may let
// it run again and drops the same files itself (web/lib/backend.js).
test('N12: VM down, an erred server with rows is settled and open; the follow-up lists no file twice', async () => {
  let n = 0;
  const { agg, calls } = make({
    own: () => { n += 1; return answer([row('hubcloud', `a`, 'Telugu', { url: `https://cdn.example/hubcloud/a.mp4?sig=${n}` }),
      row('hubcloud', 'b', 'Telugu', { url: `https://cdn.example/hubcloud/b.mp4?sig=${n}` }), row('vidout', 'v', 'Hindi')],
    { partial: true, providerErrors: ['hubcloud'] }); },
    vm: () => { throw new Error('ECONNREFUSED'); },
  });
  const first = await agg();
  assert.equal(first.body.partial, true);
  assert.deepEqual(first.body.ownSettled, ['hubcloud', 'vidout']);
  assert.deepEqual(first.body.ownOpen, ['hubcloud']);
  const settled = first.body.ownSettled.join(',');
  const full = await agg({ full: '1', settled }, `?full=1&settled=${settled}`);
  assert.equal(calls.own.length, 1, 'no own run: every own server is settled');
  const merged = [...first.body.streams];
  for (const s of full.body.streams || []) if (merged.findIndex((m) => sameSource(m, s)) === -1) merged.push(s);
  assert.deepEqual(merged.map((s) => s.url.split('/').pop()).sort(), ['a.mp4?sig=1', 'b.mp4?sig=1', 'v.mp4']);
});

test('N12: VM down, a server with no rows stays unsettled and runs again', async () => {
  const { agg } = make({ own: answer([row('vidout', 'v', 'Hindi')], { partial: true, providerErrors: ['hubcloud'] }),
    vm: () => { throw new Error('ECONNREFUSED'); } });
  const first = await agg();
  assert.deepEqual(first.body.ownSettled, ['vidout']);
  assert.equal(first.body.ownOpen, undefined);
});
