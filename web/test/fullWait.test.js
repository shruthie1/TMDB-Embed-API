import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { markDead, nextAlive } from '../lib/player/deadSources';
import { FULL_WAIT_MS, failoverStep, wantedLanguage } from '../lib/player/fullWait';

// 784572, local web 2026-12-21: the partial answer held four CastleTV Telugu
// rows, all one wrong-length file ("runtime mismatch (103m vs 154m)"), and one
// untagged OneTouchTV row. The ?full=1 rows were still pending. The player
// left Telugu for OneTouchTV instead of waiting for them.
const castle = [0, 1, 2, 3].map((i) => ({
  id: `CastleTV-${i}`, provider: 'CastleTV', masterUrl: `https://cdn/castle-${i}.m3u8`,
  quality: '1080p', languages: ['Telugu'],
}));
const onetouch = { id: 'OneTouchTV-4', provider: 'OneTouchTV', masterUrl: 'https://cdn/ot.m3u8', quality: '1080p', languages: [] };
const partial = [...castle, onetouch];
// What ?full=1 adds: a good Telugu row.
const multimovies = { id: 'MultiMovies-0', provider: 'MultiMovies', masterUrl: 'https://cdn/mm.m3u8', quality: '1080p', languages: ['Telugu'] };
const full = [...partial, multimovies];
const allCastleDead = () => castle.reduce((d, s) => markDead(d, s), new Set());
const ctx = { lang: 'Telugu', height: 1080 };

describe('failover waits for the pending full list before it leaves Telugu', () => {
  it('the bug: nextAlive alone leaves Telugu for the untagged row', () => {
    expect(nextAlive(partial, allCastleDead(), ctx).id).toBe('OneTouchTV-4');
  });

  it('no Telugu row left and the full list pending: wait, do not switch', () => {
    const step = failoverStep({ sources: partial, dead: allCastleDead(), ctx, morePending: true, waitedMs: 0 });
    expect(step.wait).toBe(true);
  });

  it('the full list brings a good Telugu row: it plays, not the untagged row', () => {
    const step = failoverStep({ sources: full, dead: allCastleDead(), ctx, morePending: false, waitedMs: 3000 });
    expect(step.wait).toBe(false);
    expect(step.alt.id).toBe('MultiMovies-0');
  });

  it('a Telugu row that lands while the full list is still pending ends the wait at once', () => {
    const step = failoverStep({ sources: full, dead: allCastleDead(), ctx, morePending: true, waitedMs: 500 });
    expect(step).toMatchObject({ wait: false, alt: multimovies });
  });

  it('the full list ends without Telugu: the next row by the existing order plays', () => {
    const step = failoverStep({ sources: partial, dead: allCastleDead(), ctx, morePending: false, waitedMs: 4000 });
    expect(step.wait).toBe(false);
    expect(step.alt.id).toBe('OneTouchTV-4');
  });

  it(`the wait is capped at ${FULL_WAIT_MS} ms`, () => {
    expect(FULL_WAIT_MS).toBe(20000);
    const before = failoverStep({ sources: partial, dead: allCastleDead(), ctx, morePending: true, waitedMs: FULL_WAIT_MS - 1 });
    expect(before.wait).toBe(true);
    const after = failoverStep({ sources: partial, dead: allCastleDead(), ctx, morePending: true, waitedMs: FULL_WAIT_MS });
    expect(after).toMatchObject({ wait: false, alt: onetouch });
  });

  it('never waits when the full list is already complete', () => {
    const step = failoverStep({ sources: partial, dead: allCastleDead(), ctx, morePending: false, waitedMs: 0 });
    expect(step).toMatchObject({ wait: false, alt: onetouch });
  });

  it('never waits while a Telugu row is still alive', () => {
    const dead = markDead(new Set(), castle[0]);
    const step = failoverStep({ sources: partial, dead, ctx, morePending: true, waitedMs: 0 });
    expect(step).toMatchObject({ wait: false, alt: castle[1] });
  });

  it('with no language known, the preferred language (Telugu) decides', () => {
    const step = failoverStep({ sources: partial, dead: allCastleDead(), ctx: {}, morePending: true, waitedMs: 0 });
    expect(step.wait).toBe(true);
  });

  it('nothing alive at all: no wait (the old no-alternative path runs)', () => {
    const dead = partial.reduce((d, s) => markDead(d, s), new Set());
    expect(failoverStep({ sources: partial, dead, ctx, morePending: true, waitedMs: 0 })).toMatchObject({ wait: false, alt: null });
  });

  it('keeps every language tag on the rows it returns', () => {
    const step = failoverStep({ sources: full, dead: allCastleDead(), ctx, morePending: false, waitedMs: 0 });
    expect(step.alt.languages).toEqual(['Telugu']);
  });
});

// 1384528, local web 2026-12-21 (after the first fix): the CastleTV rows are
// multi-audio and list Hindi first, so the language read from the failed row
// was Hindi, a Hindi row "kept the language", and the wait never ran.
describe('the wanted language for a multi-audio row is the preferred one', () => {
  const multi = [0, 1, 2].map((i) => ({ id: `CastleTV-${i}`, provider: 'CastleTV', masterUrl: `https://cdn/m-${i}.m3u8`,
    quality: '1080p', languages: ['Hindi', 'Kannada', 'Malayalam', 'Tamil', 'Telugu'] }));
  const hindi = { id: 'gdmirror-3', provider: 'gdmirror', masterUrl: 'https://cdn/gd.m3u8', quality: '720p', languages: ['Hindi'] };
  const list = [...multi, hindi];
  const dead = multi.reduce((d, s) => markDead(d, s), new Set());
  const rowCtx = { lang: 'Hindi', height: 1080 };

  it('the row carries Telugu: Telugu is wanted, not its first tag', () => {
    expect(wantedLanguage({ from: multi[0], ctx: rowCtx })).toBe('Telugu');
  });
  it('the viewer\'s own pick wins', () => {
    expect(wantedLanguage({ picked: 'Hindi', from: multi[0], ctx: rowCtx })).toBe('Hindi');
  });
  it('a row without Telugu keeps its playing language', () => {
    expect(wantedLanguage({ from: hindi, ctx: rowCtx })).toBe('Hindi');
  });
  it('waits for the full list instead of taking the Hindi row', () => {
    const lang = wantedLanguage({ from: multi[0], ctx: rowCtx });
    expect(failoverStep({ sources: list, dead, ctx: rowCtx, lang, morePending: true }).wait).toBe(true);
    expect(failoverStep({ sources: [...list, multimovies], dead, ctx: rowCtx, lang, morePending: false }).alt.id).toBe('MultiMovies-0');
  });
});

// No test mounts Player.jsx, so the wiring is guarded in the source text.
describe('Player.jsx failover uses the wait', () => {
  const text = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');
  const start = text.indexOf('const recoverBySwitching = useCallback(');
  const body = text.slice(start, text.indexOf('recoverBySwitchingRef.current = recoverBySwitching;'));
  it('recoverBySwitching asks failoverStep with the pending flag', () => {
    expect(start).toBeGreaterThan(-1);
    expect(body).toMatch(/failoverStep\(/);
    expect(body).toMatch(/morePending/);
    expect(body).toMatch(/wantedLanguage\(/);
  });
  it('a switch that failed in flight asks it too', () => {
    const fs = text.slice(text.indexOf('failSwitchRef.current = (reason'), text.indexOf('const switchSource = useCallback('));
    expect(fs).toMatch(/waitForFull|failoverStep\(/);
  });
});
