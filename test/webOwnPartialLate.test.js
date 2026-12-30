'use strict';
// Review 3 (fix3-own, 2026-12-30), D1: an own hand-over that is partial with an own server still
// running, beside a complete VM answer with rows for that server, went out without `partial` and
// with the VM's cache header. The client asks full=1 only on partial (web/lib/backend.js), so the
// own rows of that server never came. Now any own server that could still give rows makes the first
// list partial and no-store; one that settled (rows, none, or an error) or a gap server does not;
// full=1 always ends non-partial on the own side. D1 and D1b are the reviewer's tests, ported.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnStreams, settingMs } = require('../lib/web/ownStreams');

const wait = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
const row = (provider, n, lang = 'Telugu', extra = {}) => ({ provider, title: `${provider} ${n} ${lang}`, quality: '1080p', languages: [lang],
  url: `https://media.silverlinehub.org/${provider}/${n}/${lang}/master.m3u8`, container: 'hls', ...extra });
const vmRow = (provider, n, lang) => row(provider, n, lang, { url: `https://vm.example/m3u8-proxy?url=${provider}${n}${lang}`, title: `${provider} vm ${n} ${lang}` });
const answer = (streams, extra = {}, headers = {}) => ({ status: 200, headers, text: JSON.stringify({ streams }),
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams, ...extra } });
const titles = (r) => r.body.streams.map((s) => s.title);
function make({ own, vm, ids = ['silverline', 'vidout'], gaps = ['castletv'] }) {
  const calls = { own: [], vm: [] };
  const b = createOwnStreams({
    runOwnAggregate: async (a) => { calls.own.push(a); return own(a, calls.own.length); },
    runOwnProvider: async () => null,
    fetchVm: async (p) => { calls.vm.push(p); return vm(p); },
    ownIds: () => new Set(ids), gapIds: () => new Set(gaps),
    sort: (x) => x, log: () => {}, ownTimeoutMs: 3000, totalBudgetMs: 5000, headStartMs: 200, handoverMs: 100,
  });
  const agg = async (query = {}) => {
    const search = Object.keys(query).length ? `?${new URLSearchParams(query)}` : '';
    return b.handle({ segments: ['movie', '1'], query, search, host: 'web.example', protocol: 'https' });
  };
  return { calls, agg };
}
const vmComplete = (rows) => answer(rows, {}, { 'cache-control': 'private, max-age=300' });

test('D1: own vidout still running at the hand-over, VM (memo hit, complete) has vidout rows -> answer must stay partial', async () => {
  const firstOwn = answer([row('silverline', 1)], { partial: true, providerTimings: { silverline: 300, vidout: null } }, { 'cache-control': 'no-store' });
  const { agg } = make({ own: () => wait(60, firstOwn), vm: () => wait(20, vmComplete([vmRow('castletv', 1, 'Telugu'), vmRow('vidout', 9, 'Tamil')])) });
  const r = await agg();
  assert.equal(r.body.partial, true, 'vidout own rows never come: no full=1 follow-up');
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('D1b: same with no gap (VM not asked at once) but silverline erred', async () => {
  const firstOwn = answer([row('silverline', 1)], { partial: true, providerErrors: ['silverline'], providerTimings: { silverline: 300, vidout: null } }, { 'cache-control': 'no-store' });
  const { agg } = make({ own: () => wait(60, firstOwn), vm: () => wait(20, vmComplete([vmRow('silverline', 1, 'Telugu'), vmRow('vidout', 9, 'Tamil')])), gaps: [] });
  const r = await agg();
  assert.equal(r.body.partial, true);
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('then full=1: the own rows of the late server lead it, and the answer is not partial (no endless follow-up)', async () => {
  const firstOwn = answer([row('silverline', 1)], { partial: true, providerTimings: { silverline: 300, vidout: null } });
  const fullOwn = answer([row('vidout', 2, 'Tamil')]);
  const vm = vmComplete([vmRow('castletv', 1, 'Telugu'), vmRow('vidout', 9, 'Tamil')]);
  const { agg } = make({ own: (a) => wait(40, a.query.full === '1' ? fullOwn : firstOwn), vm: () => wait(20, vm) });
  const first = await agg();
  assert.equal(first.body.partial, true);
  const full = await agg({ full: '1', settled: first.body.ownSettled.join(',') });
  assert.notEqual(full.body.partial, true);
  // The own row leads its server. The VM row that is the same for the viewer is left out here
  // (mergeServer); the client still holds it from the first list, behind the own row (ownRows.js).
  const vidout = full.body.streams.filter((x) => x.provider === 'vidout').map((x) => x.title);
  assert.equal(vidout[0], 'vidout 2 Tamil', `own row does not lead its server: ${vidout}`);
});

test('full=1 with an own answer that still says partial: not partial on the own side', async () => {
  const fullOwn = answer([row('silverline', 1)], { partial: true, providerTimings: { silverline: 300, vidout: null } });
  const { agg } = make({ own: () => wait(40, fullOwn), vm: () => wait(20, vmComplete([vmRow('castletv', 1, 'Telugu')])) });
  const r = await agg({ full: '1' });
  assert.notEqual(r.body.partial, true);
});

test('an own server that settled with no rows, or erred, does not make the answer partial; a gap server neither', async () => {
  const firstOwn = answer([row('silverline', 1)], { partial: true, providerErrors: ['vidout'], providerTimings: { silverline: 300, vidout: null } });
  const { agg } = make({ own: () => wait(40, firstOwn), vm: () => wait(20, vmComplete([vmRow('castletv', 1, 'Telugu')])) });
  const erred = await agg();
  assert.notEqual(erred.body.partial, true, 'an erred server is settled');
  const notListed = answer([row('silverline', 1)], { partial: true, providerTimings: { silverline: 300, vidout: 800 } });
  const b2 = make({ own: () => wait(40, notListed), vm: () => wait(20, vmComplete([vmRow('castletv', 1, 'Telugu')])) });
  const r2 = await b2.agg();
  assert.notEqual(r2.body.partial, true, 'a server that answered with no rows is settled');
  assert.equal(r2.headers['cache-control'], 'private, max-age=300');
});

test('WEB_OWN_HEAD_START_MS=0 means 0; unset or empty means the default', () => {
  assert.equal(settingMs('0', 2000), 0);
  assert.equal(settingMs('1500', 2000), 1500);
  assert.equal(settingMs(undefined, 2000), 2000);
  assert.equal(settingMs('', 2000), 2000);
  assert.equal(settingMs('abc', 2000), 2000);
  assert.equal(settingMs('-5', 2000), 0);
});
