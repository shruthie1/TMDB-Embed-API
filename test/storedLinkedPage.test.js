'use strict';
// Wave 1 close-out: a linked record names its catalogue page (source.cataloguePage).
// A custom linked row stored before that has none: on load it gets the page it
// always used (multimovies) and resolves exactly as a record that names it.
// Admin create and edit still require the setting. No request leaves this process.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');
require('../lib/providers/store'); // sets the stored row check (schema.checkStoredRecord)
const schema = require('../lib/providers/schema');
const linked = require('../providers/types/linked');
const contract = require('../lib/providers/contract');
const { cataloguePage } = require('../lib/media/cataloguePage');

const source = (extra = {}) => ({ base: 'https://embed.link.example',
    directUrls: { movie: '{base}/m/{imdb}?key={key}', tv: '{base}/t/{tmdb}/{season}/{episode}?key={key}' },
    linkFinderServer: '^demo link$', keyParam: 'key', ...extra });
const row = (id, src) => ({ id, isCustom: true, revision: 1, updatedBy: 't', updatedAt: 1, deletedAt: null,
    changes: { type: 'linked', label: 'Old Link', state: 'on', source: src, schemaVersion: 1 } });
const ctxFor = (record, title) => contract.createContext({ title: { season: null, episode: null, ...title }, record,
    lookups: { imdbId: async () => 'tt0000001', about: async () => ({}) } });

const guard = require('../lib/net/addressGuard');
// Names under .example answer from this stub; nothing else resolves.
test.before(() => guard._setLookupForTests((host, opts, cb) => (/\.example$/.test(host)
    ? cb(null, opts && opts.all ? [{ address: '93.184.215.14', family: 4 }] : '93.184.215.14', 4)
    : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })))));
test.after(() => { guard._setLookupForTests(null); records.setOverlay([]); });

async function runOnce(record) {
    linked._reset();
    const calls = [];
    const deps = { imdbOf: async () => 'tt0000001',
        read: async (title, pattern) => { calls.push(['page', String(pattern)]); return { site: 'https://mm.example', path: '/movie/x', servers: [{ name: 'Demo Link', url: 'https://embed.link.example/m/tt0000001?key=k1' }] }; },
        resolveLinked: async (url) => { calls.push(['start', url]); return [{ url: 'https://cdn.link.example/a.m3u8', provider: record.id }]; } };
    const p = linked.create(record, { deps });
    const out = [];
    for (const t of [{ type: 'movie', tmdbId: '1' }, { type: 'tv', tmdbId: '2', season: 1, episode: 3 }]) out.push(await p.resolve(ctxFor(record, t)));
    linked._reset();
    return { out: JSON.parse(JSON.stringify(out)), calls };
}

test('a stored custom linked row with no cataloguePage loads, gets multimovies, and resolves as before', async () => {
    records.setOverlay([row('oldlink', source()), row('newlink', source({ cataloguePage: 'multimovies' }))]);
    assert.deepEqual(records.brokenRows(), [], 'the old row is not broken');
    const old = records.get('oldlink');
    assert.ok(old, 'the old row is served');
    assert.equal(old.source.cataloguePage, 'multimovies');
    assert.equal(cataloguePage(old.source.cataloguePage).finder, require('../lib/linkfinder/multimovies'), 'the same page module as before wave 1');
    const named = { ...records.get('newlink'), id: 'oldlink', label: old.label };
    const a = await runOnce(old);
    const b = await runOnce(named);
    assert.equal(a.out[0].status, 'ok');
    assert.deepEqual(a, b);
});

test('a stored linked row that names its page keeps it; other types are untouched', () => {
    const js = { id: 'js1', isCustom: true, revision: 1, deletedAt: null,
        changes: { type: 'json-source', label: 'J', state: 'off', schemaVersion: 1, source: { engine: 1 } } };
    records.setOverlay([row('newlink', source({ cataloguePage: 'multimovies' })), js]);
    assert.equal(records.overlayOf('newlink').changes.source.cataloguePage, 'multimovies');
    assert.equal(records.overlayOf('js1').changes.source.cataloguePage, undefined);
});

test('admin create of a linked record without cataloguePage is refused', async () => {
    const v = await schema.validateCreate({ id: 'brandnew', label: 'Brand New', type: 'linked', state: 'off', source: source() }, { shippedIds: [] });
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.field === 'source.cataloguePage' && e.error === 'required'), JSON.stringify(v.errors));
    const ok = await schema.validateCreate({ id: 'brandnew', label: 'Brand New', type: 'linked', state: 'off', source: source({ cataloguePage: 'multimovies' }) }, { shippedIds: [] });
    assert.equal(ok.ok, true, JSON.stringify(ok.errors));
});

test('admin edit that clears cataloguePage is refused', async () => {
    records.setOverlay([row('oldlink', source())]);
    const v = await schema.validateChanges(records.get('oldlink'), { source: { cataloguePage: null } });
    assert.equal(v.ok, false);
    assert.ok(v.errors.some((e) => e.field === 'source.cataloguePage' && e.error === 'required'), JSON.stringify(v.errors));
    const keep = await schema.validateChanges(records.get('oldlink'), { label: 'Renamed' });
    assert.equal(keep.ok, true, JSON.stringify(keep.errors));
});
