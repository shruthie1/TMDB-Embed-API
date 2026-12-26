import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lengthVerdict, confirmVerdict } from '../lib/player/runtimeCheck';
import {
  fullLengthKnown, knownShort, shareLanguage, shorterExit, preferFullLength, strictLength,
} from '../lib/player/lengthFacts';
import {
  toSource, sourcesFromResponse, rankSources, applyLastProvider, answerFacts, sinkLengthSuspect,
} from '../lib/backend';
import { nextAlive, markDead } from '../lib/player/deadSources';
import { lateTeluguTarget } from '../lib/player/lateTelugu';
import { orderMenuChoices } from '../lib/player/menuOrder';

// Server fields (2026-12-24): top-level sameNameFilm, row durationSec and
// row lengthSuspect. Same rules as the APK (PlayPolicy, Ranking).
const LEO = 163; // movie/949229
const row = (id, langs, extra = {}) => ({
  id, provider: id, masterUrl: `https://h.example/${id}.m3u8`, languages: langs, ...extra,
});

describe('sameNameFilm: the strict 0.82 rule', () => {
  it('rejects a 0.6 to 0.82 film copy when another film has the same name', () => {
    expect(lengthVerdict(LEO, 6407, 'movie')).toBe('shorter');
    expect(lengthVerdict(LEO, 6407, 'movie', { strict: true })).toBe('mismatch');
    expect(confirmVerdict({ runtimeMin: LEO, durationSec: 6407, mediaType: 'movie', strict: true })).toBe('mismatch');
    // A full-length copy is still ok.
    expect(lengthVerdict(LEO, 9688, 'movie', { strict: true })).toBe('ok');
  });

  it('never takes away a row the viewer picked by hand', () => {
    expect(strictLength({ sameNameFilm: true, pickedByHand: false })).toBe(true);
    expect(strictLength({ sameNameFilm: true, pickedByHand: true })).toBe(false);
    expect(strictLength({ sameNameFilm: false, pickedByHand: false })).toBe(false);
  });

  it('reads the flag from the answer, absent means false', () => {
    expect(answerFacts({ sameNameFilm: true, streams: [] })).toEqual({ sameNameFilm: true });
    expect(answerFacts({ streams: [] })).toEqual({ sameNameFilm: false });
    expect(answerFacts({ sameNameFilm: 'yes' })).toEqual({ sameNameFilm: false });
    expect(answerFacts(null)).toEqual({ sameNameFilm: false });
  });
});

describe('row durationSec and lengthSuspect', () => {
  it('toSource keeps both, and drops a bad durationSec', () => {
    const s = toSource({ url: 'https://x/a.m3u8', provider: 'p', durationSec: 9688.4, lengthSuspect: true });
    expect(s.durationSec).toBe(9688.4);
    expect(s.lengthSuspect).toBe(true);
    const t = toSource({ url: 'https://x/a.m3u8', provider: 'p', durationSec: 'x' });
    expect(t.durationSec).toBe(null);
    expect(t.lengthSuspect).toBe(false);
    expect(toSource({ url: 'https://x/a.m3u8', durationSec: -5 }).durationSec).toBe(null);
  });

  it('a lengthSuspect row sorts below every other row, across language groups, and is kept', () => {
    const out = sourcesFromResponse({ streams: [
      { url: 'https://x/te.m3u8', provider: 'castletv', languages: ['Telugu'], lengthSuspect: true },
      { url: 'https://x/hi.m3u8', provider: 'vidrock', languages: ['Hindi'] },
      { url: 'https://x/te2.m3u8', provider: 'multimovies', languages: ['Telugu'] },
      { url: 'https://x/un.m3u8', provider: 'onetouchtv', languages: [] },
    ] });
    expect(out.map((s) => s.provider)).toEqual(['multimovies', 'vidrock', 'onetouchtv', 'castletv']);
    expect(out).toHaveLength(4);
  });

  it('an unsupported row does not rise above it either way: suspect is the last key', () => {
    const ranked = rankSources([
      row('sus', ['Telugu'], { lengthSuspect: true }),
      row('unsup', ['Hindi'], { unsupported: true }),
    ]);
    expect(ranked.map((s) => s.id)).toEqual(['unsup', 'sus']);
  });

  it('sinkLengthSuspect is stable and keeps every row (useResolve merges)', () => {
    const list = [row('a', ['Telugu'], { lengthSuspect: true }), row('b', ['Hindi']), row('c', ['Telugu'])];
    expect(sinkLengthSuspect(list).map((s) => s.id)).toEqual(['b', 'c', 'a']);
  });

  it('failover (nextAlive) never lifts a suspect row over another row', () => {
    const list = [row('sus', ['Telugu'], { lengthSuspect: true }), row('hi', ['Hindi']), row('un', [])];
    expect(nextAlive(list, new Set(), { lang: 'Telugu' }).id).toBe('un');
    expect(nextAlive(list, markDead(new Set(), { id: 'un' }), { lang: 'Telugu' }).id).toBe('hi');
    // Still reachable when it is the only one left.
    expect(nextAlive(list, new Set(['un', 'hi']), { lang: 'Telugu' }).id).toBe('sus');
  });

  it('the remembered provider and the late Telugu switch never lift a suspect row', () => {
    const list = rankSources([row('castletv', ['Telugu'], { lengthSuspect: true }), row('multimovies', ['Telugu'])]);
    expect(applyLastProvider(list, 'castletv', 'k')[0].id).toBe('multimovies');
    const target = lateTeluguTarget({ sources: [row('hi', ['Hindi']), row('castletv', ['Telugu'], { lengthSuspect: true })],
      playingId: 'hi', positionS: 5 });
    expect(target).toBe(null);
  });
});

describe('Servers menu order', () => {
  it('lists a lengthSuspect Telugu row after a Hindi row, and keeps it', () => {
    const out = orderMenuChoices([
      { source: row('sus', ['Telugu'], { lengthSuspect: true, quality: '1080p' }) },
      { source: row('hi', ['Hindi'], { quality: '480p' }) },
    ]);
    expect(out.map((c) => c.source.id)).toEqual(['hi', 'sus']);
  });
});

describe('durationSec exception (two-level band)', () => {
  const full = row('gd', ['Telugu'], { durationSec: 9688 });
  const short = row('mm', ['Telugu'], { durationSec: 6407 });

  it('knows full and short only from a real durationSec', () => {
    expect(fullLengthKnown(full, LEO)).toBe(true);
    expect(knownShort(full, LEO)).toBe(false);
    expect(knownShort(short, LEO)).toBe(true);
    expect(fullLengthKnown(row('u', ['Telugu']), LEO)).toBe(false);
    expect(knownShort(row('u', ['Telugu']), LEO)).toBe(false);
    expect(fullLengthKnown(full, null)).toBe(false);
  });

  it('same language means a shared tag; an untagged row has no known language', () => {
    expect(shareLanguage(full, short)).toBe(true);
    expect(shareLanguage(full, row('h', ['Hindi']))).toBe(false);
    expect(shareLanguage(row('a', []), row('b', []))).toBe(false);
  });

  it('leaves a shorter row only for an untried same-language row known to be full length', () => {
    const playing = row('mm', ['Telugu']);
    expect(shorterExit({ sources: [playing, full], playing, runtimeMin: LEO }).id).toBe('gd');
    // Another language is never a reason to leave a Telugu copy.
    expect(shorterExit({ sources: [playing, row('hi', ['Hindi'], { durationSec: 9688 })], playing, runtimeMin: LEO })).toBe(null);
    // Unknown lengths change nothing.
    expect(shorterExit({ sources: [playing, row('te', ['Telugu'])], playing, runtimeMin: LEO })).toBe(null);
    // Tried (dead) or left before: not again.
    expect(shorterExit({ sources: [playing, full], playing, runtimeMin: LEO, dead: new Set(['gd']) })).toBe(null);
    expect(shorterExit({ sources: [playing, full], playing, runtimeMin: LEO, left: new Set(['gd']) })).toBe(null);
    // A suspect or undecodable row is no exit.
    expect(shorterExit({ sources: [playing, { ...full, lengthSuspect: true }], playing, runtimeMin: LEO })).toBe(null);
    expect(shorterExit({ sources: [playing, { ...full, unsupported: true }], playing, runtimeMin: LEO })).toBe(null);
  });

  it('first pick: a known full row of the same language goes ahead of a known short one', () => {
    expect(preferFullLength([short, full], LEO).map((s) => s.id)).toEqual(['gd', 'mm']);
    // Unknown top length, unknown other length, other language: unchanged.
    const unknownTop = row('u', ['Telugu']);
    expect(preferFullLength([unknownTop, full], LEO).map((s) => s.id)).toEqual(['u', 'gd']);
    expect(preferFullLength([short, row('t', ['Telugu'])], LEO).map((s) => s.id)).toEqual(['mm', 't']);
    expect(preferFullLength([short, row('h', ['Hindi'], { durationSec: 9688 })], LEO).map((s) => s.id)).toEqual(['mm', 'h']);
    expect(preferFullLength([short, full], null).map((s) => s.id)).toEqual(['mm', 'gd']);
  });
});

describe('wiring (Player.jsx, useResolve.js, backend.js)', () => {
  const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
  const player = read('../components/Player.jsx');
  const hook = read('../lib/player/useResolve.js');
  const backend = read('../lib/backend.js');

  it('the length rule is strict on sameNameFilm unless the row was picked by hand', () => {
    expect(player).toMatch(/strictLength\(\{ sameNameFilm: resolve\.sameNameFilm, pickedByHand: pickedIdRef\.current != null && pickedIdRef\.current === currentSourceIdRef\.current \}\)/);
    expect(player).toMatch(/lengthVerdict\(expected, durationSec, title\.mediaType, \{ strict \}\)/);
    expect(player).toMatch(/confirmVerdict\(\{[^}]*strict: strictNow\(\)/);
  });

  it('a late sameNameFilm re-judges the row now playing', () => {
    expect(player).toMatch(/useEffect\(\(\) => \{\s*if \(resolve\.sameNameFilm\) rejectRuntimeMismatch\(\);/);
  });

  it('a shorter row leaves only through shorterExit, and is not reported or marked dead', () => {
    expect(player).toMatch(/const exit = shorterExit\(/);
    const leave = player.slice(player.indexOf('const exit = shorterExit('), player.indexOf("if (verdict !== 'mismatch') return false;"));
    expect(leave.length).toBeGreaterThan(100);
    expect(leave).not.toMatch(/reportFailure|markDead/);
    expect(leave).toMatch(/switchSourceRef\.current\?\.\(exit\)/);
  });

  it('the answer carries sameNameFilm into useResolve from both answers', () => {
    expect(backend).toMatch(/onDone\?\.\(\{ \.\.\.sources\[0\], sources, \.\.\.answerFacts\(d\) \}\)/);
    expect(backend).toMatch(/const facts = answerFacts\(full\);\s*if \(more\.length \|\| facts\.sameNameFilm \|\| facts\.sameNameState === 'none'\) onMore\(more, facts\)/);
    expect(backend).toMatch(/sources = preferFullLength\(sources, runtimeMin\)/);
    expect(hook).toMatch(/sameNameFilm,/);
    expect(hook).toMatch(/sinkLengthSuspect\(merged\)/);
  });
});
