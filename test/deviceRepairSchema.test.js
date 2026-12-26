'use strict';
// Client self-heal S2 (spec section 3): the `heal` event `field: "paths"`
// shape and the optional `fail` field on `provider` events.
const { test } = require('node:test');
const a = require('node:assert/strict');
const { parseBatch } = require('../lib/events/schema');

const NOW = 1766731200000;
let n = 0;
const uid = () => `evt-${String(++n).padStart(8, '0')}`;
const batch = (events) => ({ v: 1, app: '1.2.109', dev: 'mobile', events });
const heal = (over = {}) => ({ id: uid(), at: NOW - 1000, kind: 'heal', provider: 'mapple', field: 'paths',
    paths: { sessionPath: '/api/ui/bootstrap', encryptPath: '/api/media/prepare' },
    was: { sessionPath: '/api/ui/session', encryptPath: '/api/encrypt' }, proofTitle: 579974, ...over });
const one = (e) => parseBatch(batch([e]), { now: NOW }).items[0];

test('paths: a good report parses to sorted paths, was and proofTitle', () => {
    const r = one(heal());
    a.equal(r.error, undefined);
    a.equal(r.event.field, 'paths');
    a.deepEqual(r.event.paths, { encryptPath: '/api/media/prepare', sessionPath: '/api/ui/bootstrap' });
    a.deepEqual(Object.keys(r.event.paths), ['encryptPath', 'sessionPath']);
    a.deepEqual(r.event.was, { encryptPath: '/api/encrypt', sessionPath: '/api/ui/session' });
    a.equal(r.event.proofTitle, 579974);
    a.equal(r.event.value, undefined);
});

test('paths: watchPath keeps its {type} and {id} placeholders', () => {
    const r = one(heal({ paths: { watchPath: '/w/{type}/{id}' }, was: { watchPath: '/watch/{type}/{id}' } }));
    a.equal(r.error, undefined);
    a.equal(r.event.paths.watchPath, '/w/{type}/{id}');
    a.equal(one(heal({ paths: { watchPath: '/w/{id}' }, was: { watchPath: '/watch/{type}/{id}' } })).error, 'bad_value');
    a.equal(one(heal({ paths: { sessionPath: '/api/{id}' }, was: { sessionPath: '/api/ui/session' } })).error, 'bad_value');
});

test('paths: rejects keys outside the provider list, and NetMirror', () => {
    a.equal(one(heal({ paths: { fronts: '/x' }, was: { fronts: '/y' } })).error, 'unsupported_field');
    a.equal(one(heal({ paths: { apiKey: '/x' }, was: { apiKey: '/y' } })).error, 'unsupported_field');
    a.equal(one(heal({ provider: 'netmirror', paths: { sessionPath: '/x' }, was: { sessionPath: '/y' } })).error, 'unsupported_field');
    a.equal(one(heal({ provider: 'vidrift' })).error, 'unsupported_field');
    a.equal(one(heal({ paths: {}, was: {} })).error, 'bad_value');
    a.equal(one(heal({ paths: { sessionPath: '/a', encryptPath: '/b', mediaSessionPath: '/c', watchPath: '/{type}/{id}', x: '/e' } })).error, 'unsupported_field');
});

test('paths: rejects query strings, .., //, long tokens and secret-looking values', () => {
    const bad = ['/api/x?token=1', '/api/x=1', '/api/a&b', '/api/x#y', '/api/../x', '//evil.example/x', 'api/x',
        '/api/abcdefghijklmnopqrstuvwxyz012345', '/api/AbCdEfGhIjKlMnOpQrStUvWx', 'https://evil.example/api', '/' + 'a'.repeat(81)];
    for (const v of bad) a.equal(one(heal({ paths: { sessionPath: v }, was: { sessionPath: '/api/ui/session' } })).error, 'bad_value', v);
});

test('paths: was must name the same keys; proofTitle is required', () => {
    a.equal(one(heal({ was: { sessionPath: '/api/ui/session' } })).error, 'bad_was');
    a.equal(one(heal({ was: null })).error, 'bad_was');
    a.equal(one(heal({ proofTitle: undefined })).error, 'bad_proof');
    a.equal(one(heal({ proofTitle: 'abc' })).error, 'bad_proof');
});

test('host heals keep today\'s shape', () => {
    const r = one({ id: uid(), at: NOW, kind: 'heal', provider: 'vidrift', field: 'host', value: 'https://new.example/x?y=1' });
    a.equal(r.event.value, 'https://new.example');
    a.equal(one({ id: uid(), at: NOW, kind: 'heal', provider: 'vidrift', field: 'key', value: 'x' }).error, 'unsupported_field');
});

test('provider events: an optional fail field is kept when valid, dropped when not', () => {
    const p = (fail) => one({ id: uid(), at: NOW, kind: 'provider', provider: 'mapple', outcome: 'error', note: 'x', fail });
    a.deepEqual(p({ step: 'session', code: 403, cls: 'path' }).event.fail, { step: 'session', code: 403, cls: 'path' });
    a.deepEqual(p({ step: 'encrypt', code: '404', cls: 'path' }).event.fail, { step: 'encrypt', code: 404, cls: 'path' });
    a.equal(p({ step: 'nope', code: 403, cls: 'path' }).event.fail, undefined);
    a.equal(p({ step: 'session', code: 403, cls: 'weird' }).event.fail, undefined);
    a.equal(p('session').event.fail, undefined);
    a.equal(p(undefined).event.fail, undefined);
    a.deepEqual(p({ step: 'watch', code: 99999, cls: 'down' }).event.fail, { step: 'watch', code: 0, cls: 'down' });
});
