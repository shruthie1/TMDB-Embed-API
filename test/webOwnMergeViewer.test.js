'use strict';
// R9 (app-dedupe 2026-12-29): the web host's own rows and our server's rows for one
// server (lib/web/ownStreams.js mergeServer). A VM row of another file is dropped only
// when an own row is the same for the viewer: service label, languages, quality, at least
// the subtitles, headers. The app follows the same rule (StartRace.sameForViewer).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOwnStreams } = require('../lib/web/ownStreams');

const row = (u, extra = {}) => ({ provider: 'hubcloud', name: 'HubCloud', url: `https://cdn.example/hubcloud/${u}.mp4`, quality: '1080p', languages: ['Telugu'], ...extra });
const answer = (streams) => ({ status: 200, headers: {},
  body: { success: true, tmdbId: '1', count: streams.length, providerTimings: Object.fromEntries(streams.map((s) => [s.provider, 300])), streams } });

async function listed(own, vm) {
  const b = createOwnStreams({
    runOwnAggregate: async () => answer(own),
    runOwnProvider: async () => null,
    fetchVm: async () => answer(vm),
    ownIds: () => new Set(['hubcloud']),
    gapIds: () => new Set(['multimovies']),
    sort: (x) => x,
    log: () => {},
  });
  const r = await b.handle({ segments: ['movie', '1'], query: {}, search: '', host: 'w.example', protocol: 'https' });
  return r.body.streams.map((s) => s.url.split('/').pop()).sort();
}

test('another service of the same server stays (probe P1)', async () => {
  assert.deepEqual(await listed([row('a', { serverLabel: 'GD mirror / VidBolt' })], [row('b', { serverLabel: 'GD mirror / Vidrift' })]), ['a.mp4', 'b.mp4']);
});

test('another quality stays', async () => {
  assert.deepEqual(await listed([row('a', { quality: '720p' })], [row('b')]), ['a.mp4', 'b.mp4']);
});

test('a subtitle the own row lacks stays', async () => {
  assert.deepEqual(await listed([row('a')], [row('b', { subtitles: [{ url: 'https://s.example/en.vtt', lang: 'English' }] })]), ['a.mp4', 'b.mp4']);
});

test('other languages stay', async () => {
  assert.deepEqual(await listed([row('a', { languages: ['Telugu', 'Hindi'] })], [row('b')]), ['a.mp4', 'b.mp4']);
});

test('other headers stay', async () => {
  const direct = (u, ref) => ({ directUrl: `https://cdn.example/hubcloud/${u}.mp4`, directHeaders: { Referer: ref } });
  assert.deepEqual(await listed([row('a', direct('a', 'https://one.example/'))], [row('b', direct('b', 'https://two.example/'))]), ['a.mp4', 'b.mp4']);
});

test('true duplicates still collapse: the same file, or the same row for the viewer', async () => {
  const subs = [{ url: 'https://s.example/en.vtt', lang: 'English' }];
  const own = [row('a', { serverLabel: 'HubCloud / FSL', subtitles: subs, directUrl: 'https://cdn.example/hubcloud/a.mp4', directHeaders: { Referer: 'https://h.example/' } })];
  const vm = [
    row('a', { url: 'https://cdn.example/hubcloud/a.mp4?sig=vm' }),
    row('b', { serverLabel: 'hubcloud / fsl', subtitles: [{ url: 'https://t.example/x.vtt', lang: 'English' }], directUrl: 'https://cdn.example/hubcloud/b.mp4', directHeaders: { referer: 'https://h.example/' } }),
    row('c', { serverLabel: 'HubCloud / FSL', directUrl: 'https://cdn.example/hubcloud/c.mp4', directHeaders: { Referer: 'https://h.example/' } }),
  ];
  assert.deepEqual(await listed(own, vm), ['a.mp4']);
});

test('a proxied VM row is compared by the headers inside its wrapper', async () => {
  const own = [row('a', { directUrl: 'https://cdn.example/hubcloud/a.mp4', directHeaders: { Referer: 'https://h.example/' } })];
  const wrapped = (u, ref) => row(u, { url: `https://vm.example/mp4-proxy?url=${encodeURIComponent(`https://cdn.example/hubcloud/${u}.mp4`)}&headers=${encodeURIComponent(JSON.stringify({ Referer: ref }))}` });
  const names = await listed(own, [wrapped('b', 'https://h.example/'), wrapped('c', 'https://other.example/')]);
  assert.equal(names.length, 2);
  assert.ok(names.some((n) => n.includes('cdn.example%2Fhubcloud%2Fc.mp4')), names.join(' '));
});

// app-rows-1: a VM row with no serverLabel (an older path) is compared by its record label.
test('a VM row with no serverLabel is the same service as its record label', async () => {
  assert.deepEqual(await listed([row('a', { serverLabel: 'HubCloud' })], [row('b', { name: 'HubCloud 1080p' })]), ['a.mp4']);
});

test('a VM row with no serverLabel stays beside another service of the server', async () => {
  assert.deepEqual(await listed([row('a', { serverLabel: 'HubCloud / FSL' })], [row('b', { name: 'HubCloud 1080p' })]), ['a.mp4', 'b.mp4']);
});
