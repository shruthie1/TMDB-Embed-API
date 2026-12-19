'use strict';
// Review 2026-12-19 finding 1 (HIGH): an anonymous langOk:false must never
// strip a language label (CLAUDE.md non-negotiable 1). The device computes
// langOk from track tags, so it is positive-only evidence; a refutation never
// deletes a label, whatever its source.
const { test } = require('node:test');
const assert = require('node:assert');

const { openStore, resolveAudioEvidence } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');
const { applyEvidence } = require('../lib/media/mp4AudioProbe');

const NOW = 1766131200000;
const ID = 'cdn.example.net/v/film.mp4';
const play = (id, over = {}) => ({ id, at: NOW - 1000, kind: 'play', t: 'movie', tmdb: 579974,
    provider: 'multimovies', identity: ID, ok: true, startupMs: 2100,
    wantLang: 'te', heardLangs: [], langOk: true, ...over });
const batch = (events) => ({ v: 1, app: '1.2.68', dev: 'tv', cfgRev: 'abc', events });

test('finding 1: an anonymous langOk:false keeps a Telugu label', () => {
    const s = openStore(':memory:');
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: () => {} });
    // A provider (or an earlier device) said Telugu.
    s.putAudioEvidence({ mediaIdentity: ID, source: 'provider', lang: 'Telugu' });
    ingest(parseBatch(batch([play('evt-00000001', { langOk: false })]), { now: NOW }), { ip: '9.9.9.9' });
    ingest(parseBatch(batch([play('evt-00000002', { langOk: false })]), { now: NOW }), { ip: '8.8.8.8' });
    const ev = resolveAudioEvidence(s.audioEvidenceFor(ID), 'mp4');
    assert.ok(ev.positive.has('telugu'), `positive=${[...ev.positive]}`);
    // The labelled track keeps its tag.
    const tracks = applyEvidence([{ language: 'tel' }, { language: 'hin' }], ev);
    assert.deepStrictEqual(tracks.map((t) => t.language), ['tel', 'hin']);
});

test('finding 1: a device langOk:true is positive manifest-grade evidence', () => {
    const s = openStore(':memory:');
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: () => {} });
    ingest(parseBatch(batch([play('evt-00000003')]), { now: NOW }), { ip: '9.9.9.9' });
    const rows = s.audioEvidenceFor(ID);
    assert.ok(rows.every((r) => r.source !== 'viewer'), 'tag-derived langOk is not viewer evidence');
    assert.ok(rows.every((r) => r.refuted === 0));
    assert.ok(resolveAudioEvidence(rows, 'mp4').positive.has('telugu'));
});

test('finding 1: a stored refutation (legacy viewer row) never nulls a label', () => {
    const rows = [
        { source: 'provider', lang: 'Telugu', confidence: 0.7, refuted: 0 },
        { source: 'viewer', lang: 'Telugu', confidence: 1, refuted: 1 },
    ];
    const ev = resolveAudioEvidence(rows, 'mp4');
    assert.ok(ev.positive.has('telugu'));
    assert.deepStrictEqual(applyEvidence([{ language: 'tel' }], ev).map((t) => t.language), ['tel']);
    // An untagged single track still inherits the claimed Telugu.
    assert.deepStrictEqual(applyEvidence([{ language: null }], ev).map((t) => t.language), ['Telugu']);
});
