'use strict';
// Server facts that moved from code into lib/providers/records.json (2026-12-29):
// the demux gate, the admin settings fields, the link finder's default hand-over
// and its page settings. Each must give what the code tables gave before.
const test = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');

test('demux gate: one shipped record gates, and holds the listed providers', () => {
    assert.deepEqual({ ...records.demuxGate(), holds: [...records.demuxGate().holds] }, { id: 'castletv', label: 'CastleTV', holds: ['netmirror'] });
});

test('admin settings fields come from the records, unchanged', () => {
    const cf = require('../lib/providers/configFields');
    assert.deepEqual(Object.keys(cf.FIELDS).sort(), ['castletv', 'cineverse', 'gdmirror', 'hubcloud', 'multimovies', 'onetouchtv', 'showsst', 'vaplayer', 'vidout', 'vidrift', 'vidrock']);
    assert.deepEqual(Object.keys(cf.LOCKED).sort(), ['mapple', 'netmirror']);
    assert.deepEqual(cf.fieldsOf('hubcloud').map((f) => [f.key, f.kind, f.in, f.min, f.max]), [['base', 'endpoint', 'config', undefined, undefined], ['budgetMs', 'ms', 'config', 1000, 12000]]);
    assert.deepEqual(cf.fieldsOf('gdmirror').map((f) => [f.key, f.in]), [['base', 'source']]);
    assert.deepEqual(cf.fieldsOf('onetouchtv')[1], { key: 'front', kind: 'origins', label: 'Front site', help: 'Sent as the Referer. One address.', in: 'config', max: 1, single: true });
    assert.equal(cf.fieldsOf('vidrift'), cf.fieldsOf('vidrift'), 'one list per provider');
    assert.deepEqual(cf.fieldsOf('atlantic').map((f) => [f.key, f.in]), [['base', 'source']], 'a json-source record without its own list gets the type fields');
    assert.deepEqual(cf.fieldsOf('nosuchid'), []);
    assert.equal(cf.lockedWhy('vidrock'), null);
});

test('the new record fields are never served and never move a stream stamp', () => {
    const { providerList } = require('../lib/providers/clientDoc');
    for (const p of providerList()) for (const k of ['adminFields', 'adminLocked', 'demuxGate']) assert.ok(!(k in p), `${p.id}.${k} served`);
    const cv = require('../lib/providers/contentVersion');
    const base = { id: 'p', type: 'embed-hls', source: { a: 1 } };
    assert.equal(cv.streamStamp(base), cv.streamStamp({ ...base, adminFields: [{ key: 'base' }], adminLocked: 'x', demuxGate: { holds: ['q'] } }));
});

test('link finder: page defaults and the default hand-over are its record', () => {
    const page = require('../lib/mmhub/page');
    assert.deepEqual(page.DEFAULTS, records.linkFinder.config);
    assert.ok(!Object.isFrozen(page.DEFAULTS), 'a copy, not the frozen record');
    assert.deepEqual(records.linkFinder.handTo, ['multimovies', 'vidrift', 'vidout']);
    assert.equal(records.linkFinder.directoryOf, 'gdmirror');
});
