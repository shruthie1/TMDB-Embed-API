'use strict';
// The web host's tag profile (lib/media/tagHost.js): forWebHost sets the
// serverless profile, so a file tag read that the VM runs after the answer is
// waited for inside the call. A local run of the web host has memory and
// background timers; without the profile the tag lands after the answer and
// the row goes out unlabelled. Fake provider on the engine's own deps; no network.
process.env.PRIMARY_PROVIDERS = '';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function stub(rel, exports) {
  const id = require.resolve(path.join(__dirname, '..', rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
// A real engine record id (own by rule): its file tag is read by the engine's
// later + awaitInCall path, as providers/types/steps/3proof.js does.
const ID = 'atlantic';
const READ_MS = 150;
const fake = { name: ID, enabled: true, fetch: async (tmdbId) => {
  const d = require('../providers/types/jsonSourceParts').defaultDeps();
  const row = { provider: ID, name: ID, title: `${ID} ${tmdbId}`, quality: '1080p', type: 'mp4', container: 'mp4',
    url: `https://bcdnt.hakunaymatata.com/${ID}/${tmdbId}.mp4`, languages: [] };
  const work = d.later(ID, tmdbId, async () => {
    await new Promise((r) => setTimeout(r, READ_MS));
    row.languages = ['Telugu']; row.languageSource = 'mp4-tag';
    return [row];
  });
  await require('../lib/media/tagHost').awaitInCall({ d, startedAt: Date.now(), budgetMs: 12000, tag: `[${ID}]`, desc: String(tmdbId) }, work);
  return [row];
} };
stub('providers/registry.js', {
  listProviders: () => [{ name: ID, enabled: true }],
  getProvider: (n) => (String(n).toLowerCase() === ID ? fake : null),
  PROVIDER_DEADLINE_MS: 20000,
});
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });

const tagHost = require('../lib/media/tagHost');
const ask = (backend, tmdbId) => backend.handle({ segments: ['movie', String(tmdbId)], query: { client: 'web', refresh: '1' },
  search: '?client=web&refresh=1', host: 'web.example', protocol: 'https' });

test('without the web host profile (a local host with memory): the tag lands after the answer, the row goes out unlabelled', async () => {
  assert.equal(tagHost.finishInCall(), false, 'this test needs the local (VM-like) profile');
  const app = require('../apiServer');
  const { callRoute } = require('../lib/pipeline/callRoute');
  const { createOwnStreams } = require('../lib/web/ownStreams');
  const routes = app.locals.streamsRoutes;
  const b = createOwnStreams({
    runOwnAggregate: ({ params, query, host, protocol, only }) => callRoute(routes.aggregate, { params, query, host, protocol }, { only }),
    runOwnProvider: () => null, fetchVm: async () => { throw new Error('down'); },
    ownIds: () => new Set([ID]), gapIds: () => new Set(), sort: routes.sortStreamsCanonically, log: () => {},
  });
  const r = await ask(b, 71);
  const row = r.body.streams.find((s) => s.provider === ID);
  assert.ok(row);
  assert.deepEqual(row.languages || [], []);
});

test('forWebHost sets the serverless tag profile: the file tag is in the same answer', async () => {
  const { forWebHost } = require('../lib/web/ownHost');
  const before = tagHost.capabilities();
  try {
    // A stubbed served config: this test is about tags, not about the host config fallbacks.
    const b = forWebHost({ apiOrigin: 'http://127.0.0.1:9', hostConfig: { refresh: async () => {}, current: () => ({ source: 'stub' }) } });
    assert.equal(tagHost.finishInCall(), true);
    assert.equal(tagHost.canSpawn(), false);
    const t0 = Date.now();
    const r = await ask(b, 72);
    assert.equal(r.status, 200);
    const row = r.body.streams.find((s) => s.provider === ID);
    assert.ok(row, JSON.stringify(r.body.streams.map((s) => s.provider)));
    assert.deepEqual(row.languages, ['Telugu']);
    assert.ok(Date.now() - t0 >= READ_MS - 20);
  } finally { tagHost.useCapabilities(before === require('../lib/runtime/environment').capabilities ? null : before); }
});
