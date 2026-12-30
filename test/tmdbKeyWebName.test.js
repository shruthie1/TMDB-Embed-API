'use strict';
// The web host keeps its TMDB key as TMDB_V3_KEY (web/lib/catalog.js). The
// engine's lookups (IMDb id, title, runtime) read TMDB_API_KEY only, so the
// web host's own run failed with "TMDB_API_KEY missing" while the site held a
// key (test copy 2026-12-30). The web name is the last fallback.
const test = require('node:test');
const assert = require('node:assert/strict');

function keyWith(env) {
  const saved = {};
  for (const k of ['TMDB_API_KEY', 'TMDB_V3_KEY', 'TMDB_API_KEYS']) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, env);
  for (const m of ['../utils/config', '../utils/tmdbKey']) delete require.cache[require.resolve(m)];
  try { return require('../utils/tmdbKey').getTmdbApiKey(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('the web host name is used when the server name is absent', () => {
  assert.equal(keyWith({ TMDB_V3_KEY: 'web-key' }), 'web-key');
});
test('the server name wins over the web host name', () => {
  assert.equal(keyWith({ TMDB_API_KEY: 'server-key', TMDB_V3_KEY: 'web-key' }), 'server-key');
});
test('no key at all stays null', () => {
  assert.equal(keyWith({}), null);
});
