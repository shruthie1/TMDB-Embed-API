'use strict';
// The per-call early answer (fix3-own, 2026-12-30): aggregate(req, res, { earlyAnswer }) answers once a
// preferred-language row has settled, or at early.budgetMs with what has settled, with no
// PRIMARY_PROVIDERS list. The web's own host uses it; the VM route never passes it, so with the env
// unset the VM still waits for every provider. A full=1 follow-up in the same process joins the
// runs the early answer left going. Fake providers, no network.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');

function stub(rel, exports) {
  const id = require.resolve(path.join(__dirname, '..', rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = {};
const plan = {};
const stream = (provider, lang) => ({ provider, name: provider, title: `${provider} ${lang}`, quality: '1080p',
  url: `https://cdn.example/${provider}/${lang}.mp4`, container: 'mp4', languages: [lang] });
const NAMES = ['silverline', 'vidout', 'showsst'];
const fake = Object.fromEntries(NAMES.map((name) => [name, {
  name, enabled: true,
  fetch: async (ctx) => {
    calls[`${name}:${ctx.tmdbId}`] = (calls[`${name}:${ctx.tmdbId}`] || 0) + 1;
    const f = plan[ctx.tmdbId] && plan[ctx.tmdbId][name];
    return f ? f() : [];
  },
}]));
stub('providers/registry.js', {
  listProviders: () => NAMES.map((name) => ({ name, enabled: true })),
  getProvider: (n) => fake[String(n).toLowerCase()] || null,
  PROVIDER_DEADLINE_MS: 20000,
});
delete process.env.PRIMARY_PROVIDERS;
process.env.PREFERRED_AUDIO_LANGUAGE = 'Telugu';
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (url, opts) => {
  const u = String(url && url.url ? url.url : url);
  if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, opts);
  outbound.push(u);
  return Promise.reject(new Error(`outbound fetch blocked in test: ${u}`));
};
stub('lib/media/segmentVerify.js', { ...require('../lib/media/segmentVerify'), verifyTopStreams: async (s) => s, prewarmTopStreams: () => [] });
const realTmdb = require('../utils/tmdb');
stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001' });
require('../apiServer');
const { streamsRoutes: routes } = require('../lib/pipeline/engineCore');
const { callRoute } = require('../lib/pipeline/callRoute');

const only = new Set(NAMES);
async function run(id, { early = null, full = false } = {}) {
  const t0 = Date.now();
  const r = await callRoute(routes.aggregate, { params: { type: 'movie', tmdbId: String(id) }, query: full ? { full: '1' } : {} }, { only, earlyAnswer: early });
  return { ms: Date.now() - t0, d: r.body };
}
const EARLY = { budgetMs: 1500, floorMs: 0 };

test('per call, no env list: a Telugu row at 300 ms answers after the grace, partial', async () => {
  plan[4101] = {
    silverline: async () => { await sleep(300); return [stream('silverline', 'Telugu')]; },
    vidout: async () => { await sleep(3000); return [stream('vidout', 'Hindi')]; },
  };
  const first = await run(4101, { early: EARLY });
  assert.ok(first.ms < 1100, `first answer took ${first.ms} ms`);
  assert.deepEqual(first.d.streams.map((s) => s.provider), ['silverline']);
  assert.equal(first.d.partial, true);
});

test('without `early` (the VM route, env unset) it still waits for every provider', async () => {
  plan[4102] = {
    silverline: async () => { await sleep(300); return [stream('silverline', 'Telugu')]; },
    vidout: async () => { await sleep(2000); return [stream('vidout', 'Hindi')]; },
  };
  const first = await run(4102);
  assert.ok(first.ms >= 1900, `answered at ${first.ms} ms without the env list`);
  assert.deepEqual(first.d.streams.map((s) => s.provider).sort(), ['silverline', 'vidout']);
  assert.notEqual(first.d.partial, true);
});

test('no Telugu row: the rows settled by budgetMs go out, partial', async () => {
  plan[4103] = {
    vidout: async () => { await sleep(300); return [stream('vidout', 'Hindi')]; },
    showsst: async () => { await sleep(4000); return [stream('showsst', 'Telugu')]; },
  };
  const first = await run(4103, { early: EARLY });
  assert.ok(first.ms >= 1400 && first.ms < 2300, `first answer took ${first.ms} ms`);
  assert.deepEqual(first.d.streams.map((s) => s.provider), ['vidout']);
  assert.equal(first.d.partial, true);
});

test('full=1 in the same process joins the run the early answer left going: no second fetch, no row lost', async () => {
  plan[4104] = {
    silverline: async () => { await sleep(200); return [stream('silverline', 'Telugu')]; },
    showsst: async () => { await sleep(1200); return [stream('showsst', 'Hindi')]; },
  };
  const first = await run(4104, { early: EARLY });
  assert.deepEqual(first.d.streams.map((s) => s.provider), ['silverline']);
  const full = await run(4104, { full: true });
  assert.deepEqual(full.d.streams.map((s) => s.provider).sort(), ['showsst', 'silverline']);
  assert.equal(calls['showsst:4104'], 1, 'full=1 started the late server again');
  assert.equal(calls['silverline:4104'], 1);
});

test('onRows hears each server whose rows land, before the answer', async () => {
  plan[4105] = {
    vidout: async () => { await sleep(100); return [stream('vidout', 'Hindi')]; },
    showsst: async () => { await sleep(300); return []; },
  };
  const heard = [];
  const t0 = Date.now();
  const r = await callRoute(routes.aggregate, { params: { type: 'movie', tmdbId: '4105' }, query: {} },
    { only, earlyAnswer: { ...EARLY, onRows: (name, n) => heard.push([name, n, Date.now() - t0]) } });
  assert.deepEqual(heard.map(([n, c]) => [n, c]), [['vidout', 1]]);
  assert.ok(heard[0][2] < 250, `heard at ${heard[0][2]} ms`);
  assert.deepEqual(r.body.streams.map((x) => x.provider), ['vidout']);
});

test('makes no outbound network call', () => {
  assert.deepStrictEqual(outbound, []);
});
