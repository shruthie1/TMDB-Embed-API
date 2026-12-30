'use strict';
// Review 2026-12-30 L1: a failed TMDB request put node-fetch's text, with the whole
// url and api_key=, into the error; titleInfo passed it on and the route answered
// it as providerError. The helper's error now holds no query and no key, and the
// shared scrub removes every TMDB key value and key-like query values. Fake keys only.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const FAKE = 'FAKEtmdbKEY0123456789';

function freshTmdb(env) {
  for (const k of ['TMDB_API_KEY', 'TMDB_V3_KEY']) delete process.env[k];
  Object.assign(process.env, env);
  for (const m of ['../utils/config', '../utils/tmdbKey', '../utils/tmdb']) delete require.cache[require.resolve(m)];
  const { config } = require('../utils/config');
  config.tmdbApiKey = null; config.tmdbApiKeys = [];
  return require('../utils/tmdb');
}

test('a failed TMDB request throws text with no key and no query; host, path and reason stay', async () => {
  for (const name of ['TMDB_API_KEY', 'TMDB_V3_KEY']) {
    const tmdb = freshTmdb({ [name]: FAKE });
    let err = null;
    try { await tmdb.getDetails('movie', '949229'); } catch (e) { err = e; }
    assert.ok(err, 'the request failed (no network in tests)');
    assert.ok(!err.message.includes(FAKE), `${name}: key in the message`);
    assert.ok(!String(err.stack).includes(FAKE), `${name}: key in the stack`);
    assert.ok(!/api_key|append_to_response/.test(err.message), `${name}: query in the message: ${err.message}`);
    assert.match(err.message, /^TMDB request failed: request to https:\/\/api\.tmdb\.org\/3\/movie\/949229 failed, reason: /);
    assert.equal(err.cause, undefined);
  }
});

test('scrubText removes a configured TMDB key anywhere, for any server', () => {
  freshTmdb({ TMDB_V3_KEY: FAKE });
  const { scrubText } = require('../lib/providers/secretScrub');
  const out = scrubText(`lookup ${FAKE} and ${encodeURIComponent(FAKE)}`, [], { provider: 'gdmirror' });
  assert.equal(out, 'lookup [secret] and [secret]');
  delete process.env.TMDB_V3_KEY;
});

test('scrubText removes key-like query values and keeps host, path, other params and status', () => {
  const { scrubText } = require('../lib/providers/secretScrub');
  const text = 'GET https://cdn.example/a/master.m3u8?e=17&api_key=abc123&sig=zz9&Token=t0k&lang=te HTTP 403; https://h.example/p?key=k1#x';
  assert.equal(scrubText(text),
    'GET https://cdn.example/a/master.m3u8?e=17&api_key=[secret]&sig=[secret]&Token=[secret]&lang=te HTTP 403; https://h.example/p?key=[secret]#x');
  // Words in plain text are not query values.
  assert.equal(scrubText('the api key token was refused (HTTP 401)'), 'the api key token was refused (HTTP 401)');
});
