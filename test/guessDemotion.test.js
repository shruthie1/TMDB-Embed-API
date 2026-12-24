'use strict';
// Srimathi (TMDB 1737773, 2026-12-23): a row whose Telugu label is only a
// guess (a page listing, not a tag) stayed above a working untagged row after
// it failed again and again on that title. Rule: a guessed Telugu row with 2+
// failures on THIS title and no success since ranks below an untagged row that
// played or passed its byte check, and above every row known to be another
// language. A proven Telugu row never moves. Nothing is dropped.
const { test } = require('node:test');
const assert = require('node:assert');
const { preferredProven, guessDemotion, GUESS_FAILED, UNTAGGED_OK, GUESS_RETRY_MS } = require('../lib/media/guessDemotion');

const row = (o) => ({ provider: 'x', url: 'https://cdn.example/a.mp4', languages: [], audio: [], ...o });

test('preferredProven: file header tag, manifest tag, ISO tag code and the Castle listing prove Telugu', () => {
    assert.equal(preferredProven(row({ languages: ['Telugu'], languageSource: 'ts-pmt' }), 'Telugu'), true, 'PMT tag');
    assert.equal(preferredProven(row({ languages: ['Telugu'], languageSource: 'mp4-tag' }), 'Telugu'), true, 'mp4 tag');
    assert.equal(preferredProven(row({ languages: ['Telugu'], audio: [{ language: 'Telugu', tagged: true }] }), 'Telugu'), true, 'tagged rendition');
    assert.equal(preferredProven(row({ languages: ['Telugu'], audio: [{ language: 'Telugu', languageCode: 'tel' }] }), 'Telugu'), true, 'LANGUAGE="tel"');
    assert.equal(preferredProven(row({ languages: ['Telugu'], audio: [{ language: 'Telugu', languageCode: 'te-IN' }] }), 'Telugu'), true, 'LANGUAGE="te-IN"');
    assert.equal(preferredProven(row({ provider: 'CastleTV', languages: ['Telugu'] }), 'Telugu'), true, 'Castle lists each file');
    assert.equal(preferredProven(row({ hybrid: true, languages: ['Telugu'] }), 'Telugu'), true, 'hybrid audio is chosen by language');
});

test('preferredProven: a page label, a name or an embed hint is a guess', () => {
    // multimovies listedAudio: { language: 'Telugu' } from the page; the schema
    // copies it into languageCode as the full name.
    assert.equal(preferredProven(row({ provider: 'multimovies', languages: ['Telugu'], audio: [{ language: 'Telugu', languageCode: 'Telugu' }] }), 'Telugu'), false);
    assert.equal(preferredProven(row({ provider: 'vidrift', languages: ['Telugu'] }), 'Telugu'), false);
    // A tag for another language proves nothing about Telugu.
    assert.equal(preferredProven(row({ languages: ['Telugu'], audio: [{ language: 'English', languageCode: 'eng', tagged: true }] }), 'Telugu'), false);
    assert.equal(preferredProven(row({ languages: ['Hindi'], languageSource: 'ts-pmt' }), 'Telugu'), false, 'not Telugu at all');
});

const facts = (fails = 0, playedOk = false) => ({ fails, playedOk });

test('guessDemotion: a guess with 2 failures goes below a played untagged row', () => {
    const rows = [row({ provider: 'multimovies', languages: ['Telugu'] }), row({ provider: 'vidout' })];
    assert.deepEqual(guessDemotion(rows, [facts(2), facts(0, true)], 'Telugu'), [GUESS_FAILED, UNTAGGED_OK]);
});

test('guessDemotion: a passed byte check counts as working', () => {
    const rows = [row({ provider: 'multimovies', languages: ['Telugu'] }), row({ provider: 'vidout', byteCheck: { ok: true } })];
    assert.deepEqual(guessDemotion(rows, [facts(3), facts()], 'Telugu'), [GUESS_FAILED, UNTAGGED_OK]);
});

test('guessDemotion: nothing moves without 2 failures, without proof gap, or without a working untagged row', () => {
    const guess = row({ provider: 'multimovies', languages: ['Telugu'] });
    const proven = row({ provider: 'multimovies', languages: ['Telugu'], languageSource: 'ts-pmt' });
    const ok = row({ provider: 'vidout', byteCheck: { ok: true } });
    const none = [null, null];
    assert.deepEqual(guessDemotion([guess, ok], [facts(1), facts()], 'Telugu'), none, 'one failure is a blip');
    assert.deepEqual(guessDemotion([proven, ok], [facts(5), facts()], 'Telugu'), none, 'a proven row never moves');
    assert.deepEqual(guessDemotion([guess, row({ provider: 'vidout' })], [facts(2), facts()], 'Telugu'), none, 'an untagged row nobody checked is not working');
    assert.deepEqual(guessDemotion([guess, row({ provider: 'vidout', byteCheck: { ok: false, reason: 'timeout' } })], [facts(2), facts()], 'Telugu'), none);
    // A Hindi row that played is not untagged: it never rises because of this.
    assert.deepEqual(guessDemotion([guess, row({ provider: 'hi', languages: ['Hindi'] })], [facts(2), facts(0, true)], 'Telugu'), none);
});

test('guessDemotion: the guess gets another chance 7 days after its last failure', () => {
    const now = 1_800_000_000_000;
    const rows = [row({ provider: 'multimovies', languages: ['Telugu'] }), row({ provider: 'vidout' })];
    const at = (failedAt, fails = 2) => guessDemotion(rows, [{ ...facts(fails), failedAt }, facts(0, true)], 'Telugu', now);
    assert.equal(GUESS_RETRY_MS, 7 * 86400000);
    assert.deepEqual(at(now - GUESS_RETRY_MS + 1), [GUESS_FAILED, UNTAGGED_OK]);
    assert.deepEqual(at(now - GUESS_RETRY_MS), [null, null]);
    assert.deepEqual(at(now, 3), [GUESS_FAILED, UNTAGGED_OK], 'one new failure demotes it again');
    assert.deepEqual(at(null), [GUESS_FAILED, UNTAGGED_OK], 'no end for a wrong length');
});
