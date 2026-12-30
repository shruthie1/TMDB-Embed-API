'use strict';
// Review 2026-12-30 L2: the registry copied only notListed=true, so the why and
// what the answer was (seen) never reached the route. Real registry, real route,
// a next-rsc record found by its shape; the upstream page is faked (no network).
process.env.PRIMARY_PROVIDERS = '';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const records = require('../lib/providers/records');
const rec = records.all().find((r) => r.type === 'json-source' && r.state === 'on' && r.surfaces && r.surfaces.web
  && r.source && !r.source.requests && r.source.extract && r.source.extract.from === 'next-rsc');
const page = (props) => `<html><body><script>self.__next_f.push([1,${JSON.stringify(`5:["$","$Ld",null,${JSON.stringify(props)}]\n`)}])</script></body></html>`;
const TEXT = page({ type: 'movie', tmdbId: '579974', embed: '', meta: null });
const sf = require('../lib/providers/safeFetch');
sf.read = async (url) => ({ status: 200, text: TEXT, url, header: () => null, headers: {} });
require('../utils/tmdb').resolveImdbId = async () => null;

const app = require('../apiServer');
const { callRoute } = require('../lib/pipeline/callRoute');
const routes = app.locals.streamsRoutes;
const key = rec && (rec.source.extract.startKey.movie || rec.source.extract.startKey);
const WHY = `not in its answer; request HTTP 200, ${TEXT.length} bytes, no "${key}"`;

test('a next-rsc web record exists', () => assert.ok(rec));

test('registry fetch keeps why and seen on a not-listed empty', async () => {
  const out = await require('../providers/registry').getProvider(rec.id).fetch({ tmdbId: '579974', type: 'movie' });
  assert.equal(out.length, 0);
  assert.equal(out.notListed, true);
  assert.equal(out.why, 'not in its answer');
  assert.equal(out.seen, `request HTTP 200, ${TEXT.length} bytes, no "${key}"`);
});

test('provider route answers the reason through the real registry', async () => {
  const r = await callRoute(routes.provider, { params: { provider: rec.id, type: 'movie', tmdbId: '579975' }, query: { client: 'web', refresh: '1' }, host: 'web.example', protocol: 'https' });
  assert.equal(r.body.count, 0);
  assert.equal(r.body.notListed, WHY);
});

test('aggregate answers providersNotListed through the real registry', async () => {
  const r = await callRoute(routes.aggregate, { params: { type: 'movie', tmdbId: '579976' }, query: { client: 'web', refresh: '1' }, host: 'web.example', protocol: 'https' }, { only: new Set([rec.id]) });
  assert.equal(r.body.providersNotListed && r.body.providersNotListed[rec.id], WHY);
});
