'use strict';
// Client flags (clean-up contract 2026-12-30): optional booleans in a record's `client` block.
// A missing flag means false; a served document without it keeps the shipped value.
//   retryFirst404  the app retries a first segment 404 once
//   rankLast       the app and web rank this server's rows last
//   audioHalf      this server's rows can be one half of an audio + video pair
const test = require('node:test');
const assert = require('node:assert/strict');
const records = require('../lib/providers/records');
const shipped = require('../lib/providers/records.json');
const { providerList } = require('../lib/providers/clientDoc');
const { outputs } = require('../tools/build-provider-files');

const FLAGS = ['race', 'muxedTs', 'retryFirst404', 'rankLast', 'audioHalf'];
const SET = { retryFirst404: ['vidout'], rankLast: ['vaplayer'], audioHalf: ['castletv', 'netmirror'] };
const KT = 'android/app/src/main/java/com/chitram/app/data/ShippedProviders.kt';

test('the shipped records set each new flag on exactly its servers', () => {
    for (const [flag, ids] of Object.entries(SET)) {
        assert.deepEqual(records.idsWhere((r) => r.client[flag] === true).sort(), ids.sort(), flag);
    }
});

test('every client flag in records.json is true or false, and no unknown key', () => {
    for (const r of shipped.providers) {
        for (const [k, v] of Object.entries(r.client)) {
            if (k === 'engineLimits') continue;
            assert.ok(FLAGS.includes(k), `${r.id}: unknown client key ${k}`);
            assert.equal(typeof v, 'boolean', `${r.id}: client.${k}`);
        }
        assert.equal(typeof r.client.race, 'boolean', `${r.id}: race is required`);
        assert.equal(typeof r.client.muxedTs, 'boolean', `${r.id}: muxedTs is required`);
    }
});

test('the served list carries the new flags where set', () => {
    const p = Object.fromEntries(providerList().map((x) => [x.id, x.client]));
    assert.equal(p.vidout.retryFirst404, true);
    assert.equal(p.vaplayer.rankLast, true);
    assert.equal(p.castletv.audioHalf, true);
    assert.equal(p.netmirror.audioHalf, true);
    assert.equal(p.hubcloud.retryFirst404, undefined, 'missing means false');
});

test('the app shipped list carries every flag, false when missing', () => {
    const kt = outputs()[KT];
    for (const f of ['retryFirst404', 'rankLast', 'audioHalf']) assert.match(kt, new RegExp(`val ${f}: Boolean = false,`), f);
    const line = (id) => kt.split('\n').find((l) => l.includes(`id = "${id}"`));
    assert.match(line('vidout'), /retryFirst404 = true, rankLast = false, audioHalf = false\)/);
    assert.match(line('vaplayer'), /retryFirst404 = false, rankLast = true, audioHalf = false\)/);
    assert.match(line('castletv'), /audioHalf = true\)/);
    assert.match(line('netmirror'), /audioHalf = true\)/);
    assert.match(line('hubcloud'), /retryFirst404 = false, rankLast = false, audioHalf = false\)/);
});

test('the player flags do not change a stream stamp: a deploy that adds them keeps saved rows', () => {
    const cv = require('../lib/providers/contentVersion');
    const all = require('../lib/providers/records').all();
    const flagged = all.filter((r) => ['retryFirst404', 'rankLast', 'audioHalf'].some((f) => f in r.client));
    assert.ok(flagged.length > 0);
    for (const r of flagged) {
        const { retryFirst404, rankLast, audioHalf, ...client } = r.client;
        assert.equal(cv.streamStamp(r), cv.streamStamp({ ...r, client }), r.id);
        assert.notEqual(cv.streamStamp(r), cv.streamStamp({ ...r, client: { ...r.client, muxedTs: !r.client.muxedTs } }), `${r.id}: muxedTs still counts`);
    }
});
