'use strict';
// The web host's answers with WEB_OWN_STREAMS on (lib/web/ownStreams.js),
// review rev-web2 F2 and F4. Fakes only, no network.
//   F2: the per-server merge of a partial own set with our server's rows is put
//       in the shared order (Telugu first, R10), as the aggregate is.
//   F4: the host names `ownRunOnly` exactly when a server's part of the answer
//       is this call's run alone (web/lib/backend.js withHeldRows reads it).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnStreams } = require('../lib/web/ownStreams');
const { routeStreams } = require('../lib/routing/providerRoutes');
const { processStreamsForProxy } = require('../proxy/proxyServer');
const { createRank } = require('../lib/pipeline/rank');

const OWN_BASE = 'https://web.example';
const VM_BASE = 'https://vm.example';
const { sortStreamsCanonically } = createRank({ providerPrior: { score: () => 0 } });
const sort = (rows, learn) => sortStreamsCanonically(rows, learn);
const forBrowser = (rows, base) => routeStreams(rows, base, { enableProxy: false, processStreamsForProxy, rememberStreams: () => {} });
const raw = (provider, n, extra = {}) => ({ provider, name: provider, title: `${provider} ${n}`, quality: '1080p',
  url: `https://media.silverlinehub.org/${provider}/${n}/master.m3u8`, type: 'hls', languages: ['Telugu'], ...extra });
const answer = (streams, extra = {}) => ({ status: 200, headers: {},
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams, ...extra } });

function backend({ own, vm, ownProvider, ids = ['silverline', 'vidout'], gaps = [] }) {
  return createOwnStreams({
    runOwnAggregate: async () => own,
    runOwnProvider: async () => ownProvider,
    fetchVm: async () => (typeof vm === 'function' ? vm() : vm),
    ownIds: () => new Set(ids),
    gapIds: () => new Set(gaps),
    sort,
    ownTimeoutMs: 2000,
    log: () => {},
  });
}
const agg = (b) => b.handle({ segments: ['movie', '1'], query: {}, search: '', host: 'web.example', protocol: 'https' });
const one = (b) => b.handle({ segments: ['silverline', 'movie', '1'], query: {}, search: '', host: 'web.example', protocol: 'https' });
const down = () => { throw new Error('down'); };

test('F2: per-provider, a partial own set merged with our server\'s rows is Telugu first', async () => {
  const ownProvider = answer(forBrowser([raw('silverline', 1, { languages: ['Hindi'] })], OWN_BASE), { providerError: 'silverline: some sources were unavailable' });
  const vm = answer(forBrowser([raw('silverline', 2), raw('silverline', 1, { languages: ['Hindi'], quality: '720p' })], VM_BASE));
  const r = await one(backend({ ownProvider, vm }));
  assert.deepEqual(r.body.streams.map((s) => s.languages[0]), ['Telugu', 'Hindi', 'Hindi']);
  // No row lost: the own Hindi row, the VM Telugu row and the VM Hindi row of another quality.
  assert.deepEqual(r.body.streams.map((s) => s.title).sort(), ['silverline 1', 'silverline 1', 'silverline 2']);
  assert.equal(r.body.ownRunOnly, undefined, 'VM rows are in it: not this run alone');
});

test('F4: the aggregate names ownRunOnly when the VM is not asked or is down, never when VM rows are merged', async () => {
  const own = answer(forBrowser([raw('silverline', 1)], OWN_BASE));
  const notAsked = await agg(backend({ own, vm: down }));
  assert.match(notAsked.headers['x-own-streams'], /vm=not-asked/);
  assert.deepEqual(notAsked.body.ownRunOnly, ['silverline', 'vidout']);
  // A gap makes the host ask the VM; the VM down leaves the own rows alone.
  const vmDown = await agg(backend({ own, vm: down, gaps: ['showsst'] }));
  assert.match(vmDown.headers['x-own-streams'], /vm=down/);
  assert.deepEqual(vmDown.body.ownRunOnly, ['silverline', 'vidout']);
  const merged = await agg(backend({ own, vm: answer(forBrowser([raw('showsst', 1)], VM_BASE)), gaps: ['showsst'] }));
  assert.equal(merged.body.ownRunOnly, undefined);
});

test('F4: per-provider names ownRunOnly for an own-only answer, never when our server answers', async () => {
  const full = answer(forBrowser([raw('silverline', 1)], OWN_BASE));
  assert.deepEqual((await one(backend({ ownProvider: full, vm: down }))).body.ownRunOnly, ['silverline']);
  const partial = answer(forBrowser([raw('silverline', 1)], OWN_BASE), { providerError: 'silverline: some sources were unavailable' });
  assert.deepEqual((await one(backend({ ownProvider: partial, vm: down }))).body.ownRunOnly, ['silverline']);
  const vm = answer(forBrowser([raw('silverline', 2)], VM_BASE));
  assert.equal((await one(backend({ ownProvider: partial, vm }))).body.ownRunOnly, undefined);
  assert.equal((await one(backend({ ownProvider: answer([]), vm }))).body.ownRunOnly, undefined);
});
