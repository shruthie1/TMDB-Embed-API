'use strict';
// VidRock's Atlas and Astra masters (cdn2./cdn.ngcloud.app) state no expiry,
// yet answer 404 a fixed time after the link appears, and the api hands out
// the same dead link for minutes after. lib/urlExpiry remembers when such a
// link was first seen and ends every cache entry holding it before then.
// It never calls the row expired: a resolve reads the master and drops a
// dead one itself, so a live row is never lost to a guess.
const { test } = require('node:test');
const assert = require('node:assert');
const ue = require('../lib/urlExpiry');

const NOW = 1_800_000_000_000;
const MIN = 60 * 1000;
const ATLAS = 'https://cdn2.ngcloud.app/movie/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefghijklmn/bigtits.m3u8';
const ASTRA = 'https://cdn.ngcloud.app/movie/ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210zyxwvutsrqpo/bigtits.m3u8';
const NOVA = 'https://planetaryodyssey.xyz/movie/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefghijklmn/bigtits.m3u8';

test('a short-lived host link ends LINK_LIFE after it was first seen', () => {
  ue._resetFirstSeen();
  const life = ue.SHORT_LIVED_HOSTS[0].lifeMs;
  assert.ok(life >= 30 * MIN && life <= 50 * MIN, `life ${life / MIN} min`);
  assert.equal(ue.learnedEndAt(ATLAS, NOW), NOW + life);
  // Seen again later (the api keeps handing out the same link): the clock does not restart.
  assert.equal(ue.learnedEndAt(ATLAS, NOW + 20 * MIN), NOW + life);
  assert.equal(ue.learnedEndAt(ASTRA, NOW + 5 * MIN), NOW + 5 * MIN + life);
  assert.equal(ue.learnedEndAt(NOVA, NOW), null);
  assert.equal(ue.learnedEndAt(null, NOW), null);
});

test('a proxied short-lived link is found inside the proxy url', () => {
  ue._resetFirstSeen();
  const proxied = `https://api.example/m3u8-proxy?url=${encodeURIComponent(ATLAS)}&headers=${encodeURIComponent('{"Referer":"https://vidrock.net/"}')}`;
  assert.equal(ue.learnedEndAt(proxied, NOW), NOW + ue.SHORT_LIVED_HOSTS[0].lifeMs);
  // The same link, bare or proxied, has one first-seen time.
  assert.equal(ue.learnedEndAt(ATLAS, NOW + 10 * MIN), NOW + ue.SHORT_LIVED_HOSTS[0].lifeMs);
});

test('cappedTtlMs ends a cache entry before the learned end; other rows keep the base TTL', () => {
  ue._resetFirstSeen();
  const life = ue.SHORT_LIVED_HOSTS[0].lifeMs;
  const rows = [{ url: NOVA }, { url: ATLAS }];
  assert.equal(ue.cappedTtlMs(30 * MIN, rows, 30_000, NOW), 30 * MIN);
  // 20 min later the same link: only what is left of its life, minus skew.
  assert.equal(ue.cappedTtlMs(30 * MIN, rows, 30_000, NOW + 20 * MIN), life - 20 * MIN - 30_000);
  // Past its life: not cached at all, so the next request reads the master again.
  assert.ok(ue.cappedTtlMs(30 * MIN, rows, 30_000, NOW + life) <= 0);
  assert.equal(ue.cappedTtlMs(30 * MIN, [{ url: NOVA }], 30_000, NOW + life), 30 * MIN);
});

test('a learned end never drops or expires a row (no audio/video lost to a guess)', () => {
  ue._resetFirstSeen();
  const life = ue.SHORT_LIVED_HOSTS[0].lifeMs;
  ue.learnedEndAt(ATLAS, NOW);
  const later = NOW + life + 10 * MIN;
  assert.equal(ue.urlExpiresAt(ATLAS, later), null);
  assert.equal(ue.isUrlExpired(ATLAS, 30_000, later), false);
  assert.equal(ue.anyStreamExpired([{ url: ATLAS }], 30_000, later), false);
  assert.deepEqual(ue.dropExpiredStreams([{ url: ATLAS }], 30_000, later), [{ url: ATLAS }]);
});

test('the first-seen memory is bounded', () => {
  ue._resetFirstSeen();
  for (let i = 0; i < ue.FIRST_SEEN_MAX + 50; i++) ue.learnedEndAt(`https://cdn2.ngcloud.app/movie/t${i}/bigtits.m3u8`, NOW + i);
  assert.equal(ue._firstSeenSize(), ue.FIRST_SEEN_MAX);
  // The oldest went first: t0 counts as new again.
  assert.equal(ue.learnedEndAt('https://cdn2.ngcloud.app/movie/t0/bigtits.m3u8', NOW + 9e6), NOW + 9e6 + ue.SHORT_LIVED_HOSTS[0].lifeMs);
});
