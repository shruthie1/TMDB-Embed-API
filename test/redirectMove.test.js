'use strict';
// A 301/302/307/308 from a configured base is a move CANDIDATE only
// (lib/selfheal/redirectMove.js). Measured 2026-12-23 19:09 UTC from the VM:
// m1.multimovies.bar -> m1.multimovies.living and hdplay4u.tv -> hdplay4u.net,
// same path, HTTP 301.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const move = require('../lib/selfheal/redirectMove');

test('a same-brand, same-path, one-hop https 3xx is a candidate', () => {
    for (const [from, to, want] of [
        ['https://m1.multimovies.bar/api/search?q=RRR', 'https://m1.multimovies.living/api/search?q=RRR', 'https://m1.multimovies.living'],
        ['https://hdplay4u.tv/watch/tt8178634?embed=1', 'https://hdplay4u.net/watch/tt8178634?embed=1', 'https://hdplay4u.net'],
        ['https://hdplay4u.tv/', '/', null], // same host: not a move
        ['https://embed.vidrift.net/embed/movie/1', 'https://player.vidrift.in/embed/movie/1', 'https://player.vidrift.in'],
    ]) {
        for (const status of [301, 302, 307, 308]) {
            const r = move.candidate(from, status, to);
            assert.equal(r && r.origin || null, want, `${status} ${from} -> ${to}`);
        }
    }
});

test('every other redirect is refused, naming the host', () => {
    const from = 'https://m1.multimovies.bar/movie/rrr-10105';
    for (const [to, why] of [
        ['https://evil-multimovies.com/movie/rrr-10105', /brand/],
        ['https://multimovies.evil.com/movie/rrr-10105', /brand/],
        ['https://m1.multimovies.bar.evil.example/movie/rrr-10105', /brand/],
        ['https://multimovies.co.uk/movie/rrr-10105', /suffix/],
        ['http://m1.multimovies.living/movie/rrr-10105', /https/],
        ['https://m1.multimovies.living:8443/movie/rrr-10105', /public/],
        ['https://user:pw@m1.multimovies.living/movie/rrr-10105', /public/],
        ['https://m1.multimovies.living/', /path/],
        ['https://m1.multimovies.living/login?next=/movie/rrr-10105', /path/],
        ['https://google.com/', /brand|path/],
        // Review 2026-12-24 finding 7: a trailing-dot name is not a public host here.
        ['https://m1.multimovies.living./movie/rrr-10105', /public/],
    ]) {
        const r = move.candidate(from, 301, to);
        assert.equal(r.origin, undefined, to);
        assert.match(r.refused, why, to);
        assert.ok(r.to, 'the refused host is named');
    }
    // Not a redirect at all, or no Location: nothing to say.
    assert.equal(move.candidate(from, 200, 'https://m1.multimovies.living/movie/rrr-10105'), null);
    assert.equal(move.candidate(from, 303, 'https://m1.multimovies.living/movie/rrr-10105'), null);
    assert.equal(move.candidate(from, 301, null), null);
    // From a private suffix (pages.dev): anyone can register a sibling.
    assert.match(move.candidate('https://vidout.pages.dev/movie/1', 301, 'https://vidout.workers.dev/movie/1').refused, /suffix/);
});

test('the refusal text reads as moved and needing approval', () => {
    const r = move.candidate('https://hdplay4u.tv/watch/tt1?embed=1', 301, 'https://other.example/watch/tt1?embed=1');
    assert.equal(move.describe('https://hdplay4u.tv', r), 'HTTP 301 moved to other.example, needs approval (different brand)');
    const ok = move.candidate('https://hdplay4u.tv/watch/tt1?embed=1', 301, 'https://hdplay4u.net/watch/tt1?embed=1');
    assert.equal(move.describe('https://hdplay4u.tv', ok), 'HTTP 301 moved to hdplay4u.net');
});

// Guard: a provider with a configured base host must say how a move of that
// host is handled. Adding a provider with a base and no entry fails here.
test('every provider with a configured base is registered for redirect moves', () => {
    const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'routes', 'resolve-config.json'), 'utf8'));
    const baseKeys = /^(base|bases|site|sites|domains|mirrors|wrapperBases|apiUrl|playerOrigin|front)$/;
    const hasBase = (sec) => Object.entries(sec).some(([k, v]) => baseKeys.test(k) && JSON.stringify(v).includes('https://'));
    const missing = Object.entries(doc).filter(([, sec]) => sec && typeof sec === 'object' && !Array.isArray(sec) && hasBase(sec))
        .map(([name]) => name).filter((name) => !move.COVERAGE[name]);
    assert.deepEqual(missing, []);
    for (const [name, how] of Object.entries(move.COVERAGE))
        assert.match(how.path, /^(rediscover|mmhub|hubcloud|catalog|none)$/, name);
});
