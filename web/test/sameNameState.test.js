import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resolveLive, answerFacts, STREAMS_RETRY_DELAYS_MS } from '../lib/backend';
import { nextSameNameFilm, strictLength } from '../lib/player/lengthFacts';
import { lengthVerdict } from '../lib/player/runtimeCheck';
import { _resetStreamCache } from '../lib/streamCache';
import { _resetClientPrewarm } from '../lib/clientPrewarm';

// Server `sameNameState` (2026-12-26, review engine2c F1). Leo 949229: TMDB
// 163 min, the 6407 s Telugu file is another film named Leo. A shorter copy
// (0.6 to 0.82) plays as a shorter version only when the answer says 'none'.
const LEO = 163;
const body = (streams, extra = {}) => ({ success: true, count: streams.length, providerTimings: {}, streams, ...extra });
const SHORT = { url: 'https://cdn/engine-te.mp4', provider: 'enginetwo', quality: '720p', container: 'mp4', languages: ['Telugu'], durationSec: 6407 };
const res = (json) => ({ ok: true, status: 200, json: async () => json });
function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
}
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  _resetStreamCache();
  _resetClientPrewarm();
  STREAMS_RETRY_DELAYS_MS.splice(0, STREAMS_RETRY_DELAYS_MS.length, 1, 1);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const verdictFor = (facts) => lengthVerdict(LEO, 6407, 'movie', { strict: strictLength({ sameNameFilm: nextSameNameFilm(false, facts) }) });

describe('answer sameNameState', () => {
  it('found, pending and failed are strict; none is not; absent (tv, older answer) keeps the old reading', () => {
    expect(answerFacts({ sameNameState: 'found', sameNameFilm: true })).toEqual({ sameNameFilm: true, sameNameState: 'found' });
    // A state alone is enough, even without the old field.
    expect(answerFacts({ sameNameState: 'pending' })).toEqual({ sameNameFilm: true, sameNameState: 'pending' });
    expect(answerFacts({ sameNameState: 'failed' })).toEqual({ sameNameFilm: true, sameNameState: 'failed' });
    expect(answerFacts({ sameNameState: 'none' })).toEqual({ sameNameFilm: false, sameNameState: 'none' });
    expect(answerFacts({ streams: [] })).toEqual({ sameNameFilm: false });
  });

  it('Leo 6407 s: never a shorter version while the lookup is late or failed; shorter only on none', () => {
    expect(verdictFor(answerFacts({ sameNameState: 'pending' }))).toBe('mismatch');
    expect(verdictFor(answerFacts({ sameNameState: 'failed' }))).toBe('mismatch');
    expect(verdictFor(answerFacts({ sameNameState: 'found', sameNameFilm: true }))).toBe('mismatch');
    expect(verdictFor(answerFacts({ sameNameState: 'none' }))).toBe('shorter');
  });

  it('a later answer resolves an earlier pending or failed one; found and unknown never relax', () => {
    expect(nextSameNameFilm(true, { sameNameFilm: false, sameNameState: 'none' })).toBe(false);
    expect(nextSameNameFilm(false, { sameNameFilm: true, sameNameState: 'pending' })).toBe(true);
    expect(nextSameNameFilm(true, { sameNameFilm: false })).toBe(true);
    expect(nextSameNameFilm(false, {})).toBe(false);
  });
});

describe('resolveLive carries the state', () => {
  const run = (id, extra = {}) => new Promise((resolve) => {
    resolveLive('movie', id, { ...extra, onDone: (s) => resolve({ ok: s }), onFail: (e) => resolve({ err: e }) });
  });

  it('a pending first answer is strict in onDone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(body([SHORT], { sameNameFilm: true, sameNameState: 'pending' }))));
    const out = await run(949251);
    expect(out.ok.sameNameFilm).toBe(true);
    expect(out.ok.sameNameState).toBe('pending');
    expect(out.ok.sources[0].durationSec).toBe(6407);
    expect(out.ok.sources[0].languages).toEqual(['Telugu']);
  });

  it('the full answer that says none reaches onMore even with no new row', async () => {
    const f = vi.fn(async (u) => (String(u).includes('full=1')
      ? res(body([SHORT], { sameNameState: 'none' }))
      : res(body([SHORT], { sameNameFilm: true, sameNameState: 'pending', partial: true }))));
    vi.stubGlobal('fetch', f);
    const more = await new Promise((resolve) => {
      resolveLive('movie', 1793054, { onDone: () => {}, onFail: (e) => resolve({ err: e }), onMore: (rows, facts) => resolve({ rows, facts }) });
    });
    expect(more.facts).toEqual({ sameNameFilm: false, sameNameState: 'none' });
  });

  it('no server answer (browser-side rows only) counts as a failed lookup for a film', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const out = await run(949252, { clientFallback: async () => [SHORT] });
    expect(out.ok.provider).toBe('enginetwo');
    expect(out.ok.sameNameFilm).toBe(true);
    expect(out.ok.sameNameState).toBe('failed');
  });

  it('an empty server answer keeps its own state for the browser-side rows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(body([], { sameNameState: 'none' }))));
    const out = await run(1793055, { clientFallback: async () => [SHORT] });
    expect(out.ok.sameNameFilm).toBe(false);
    expect(out.ok.sameNameState).toBe('none');
  });
});

describe('an unsettled answer is not kept long (review 2026-12-26)', () => {
  it('pending and failed answers are kept UNSETTLED_CACHE_TTL_MS; found and none keep the full time', async () => {
    const { keepStreamsAnswer, UNSETTLED_CACHE_TTL_MS } = await import('../lib/backend');
    const { getSlot, titleKey } = await import('../lib/streamCache');
    const t0 = Date.now();
    keepStreamsAnswer('movie', 949251, body([SHORT], { sameNameFilm: true, sameNameState: 'pending' }));
    keepStreamsAnswer('movie', 949252, body([SHORT], { sameNameFilm: true, sameNameState: 'failed' }));
    keepStreamsAnswer('movie', 949229, body([SHORT], { sameNameFilm: true, sameNameState: 'found' }));
    keepStreamsAnswer('movie', 1793054, body([SHORT], { sameNameState: 'none' }));
    expect(UNSETTLED_CACHE_TTL_MS).toBeLessThanOrEqual(60_000);
    // Kept, it is still used inside the short window (no new request loop).
    expect(getSlot(titleKey('movie', 949251), 'vm', t0 + 1000)).not.toBe(null);
    const later = t0 + UNSETTLED_CACHE_TTL_MS + 1000;
    expect(getSlot(titleKey('movie', 949251), 'vm', later)).toBe(null);
    expect(getSlot(titleKey('movie', 949252), 'vm', later)).toBe(null);
    expect(getSlot(titleKey('movie', 949229), 'vm', later)).not.toBe(null);
    expect(getSlot(titleKey('movie', 1793054), 'vm', later)).not.toBe(null);
  });
});
