import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as policy from '../lib/player/fatalPolicy';

// Live web, headless Chrome, movie 1322273, 2026-12-29 (web-play-116 net-gd2.log, ev-gd2.log,
// run-gd2.log). A hand pick at 19:54:53.281Z: master and two playlists 200, then media segments
// 403 at +1.7 s (level 1), +3.8 s, +4.1 s (level 2), +6.3 s (level 3) and +11.0 s (an audio
// segment, second time). hls.js 1.7 does not retry a 4xx fragment: each 403 is a NON-fatal
// fragLoadError and hls.js moves to another level. The player ignored them, the fatal 403 at
// +11.0 s went to the stale-link refresh (refresh=1 at 19:55:04.295), and the row was left only
// by the 20 s switch limit. Rule (as the APK's PlayPolicy.segmentRefused): a media segment
// refused (403, 404, 410) before the first frame ends the row now, once nothing in the row that
// could still play is left: every video level refused, or every audio track of the wanted
// language (all tracks when none carries it) refused.
// The guard answers { end: label } (the row ends), { audioTrack: id } (try that track now) or null.
const end = (r) => (r && r.end) || null;
const err = (type, level, code, o = {}) => ({ type: 'networkError', details: 'fragLoadError', fatal: false,
  frag: { type, level, sn: o.sn ?? 1 }, response: { code }, ...o.extra });

describe('a refused media segment before the first frame ends the row', () => {
  it('one video level: the first refused segment ends the row', () => {
    expect(typeof policy.segmentRefusalGuard).toBe('function');
    const g = policy.segmentRefusalGuard();
    expect(end(g.onError(err('main', 0, 403), { levels: 1 }))).toMatch(/http 403/);
  });

  it('1322273 replay: three levels refused end the row at the third, not at the 20 s limit', () => {
    expect(typeof policy.segmentRefusalGuard).toBe('function');
    const g = policy.segmentRefusalGuard();
    const row = { levels: 3, audioTracks: [{ id: 0, lang: 'te' }, { id: 1, lang: 'hi' }, { id: 2, lang: 'ta' }], want: ['Telugu'] };
    expect(end(g.onError(err('main', 0, 403), row))).toBeNull(); // +1.7 s: another level may play
    expect(end(g.onError(err('audio', 1, 403), row))).toBeNull(); // Hindi, not the wanted track
    expect(end(g.onError(err('main', 1, 403), row))).toBeNull(); // +4.1 s
    expect(end(g.onError(err('main', 2, 403), row))).toMatch(/http 403/); // +6.3 s: no level left
    expect(end(g.onError(err('main', 2, 403), row))).toBeNull(); // fires once
  });

  it('the wanted audio refused ends the row; an alternate track does not', () => {
    expect(typeof policy.segmentRefusalGuard).toBe('function');
    const tracks = [{ id: 0, lang: 'hi' }, { id: 1, lang: 'te' }];
    const a = policy.segmentRefusalGuard();
    expect(end(a.onError(err('audio', 0, 404), { levels: 2, audioTracks: tracks, want: ['Telugu'] }))).toBeNull();
    expect(end(a.onError(err('audio', 1, 404), { levels: 2, audioTracks: tracks, want: ['Telugu'] }))).toMatch(/http 404/);
    // Two Telugu tracks: one refused leaves the other.
    const two = [{ id: 0, lang: 'te' }, { id: 1, name: 'Telugu 5.1' }, { id: 2, lang: 'hi' }];
    const b = policy.segmentRefusalGuard();
    expect(end(b.onError(err('audio', 0, 410), { levels: 1, audioTracks: two, want: ['Telugu'] }))).toBeNull();
    expect(end(b.onError(err('audio', 1, 410), { levels: 1, audioTracks: two, want: ['Telugu'] }))).toMatch(/http 410/);
    // No track carries the wanted language: every track counts.
    const c = policy.segmentRefusalGuard();
    expect(end(c.onError(err('audio', 0, 403), { levels: 1, audioTracks: [{ id: 0, lang: 'hi' }, { id: 1, lang: 'ta' }], want: ['Telugu'] }))).toBeNull();
    expect(end(c.onError(err('audio', 1, 403), { levels: 1, audioTracks: [{ id: 0, lang: 'hi' }, { id: 1, lang: 'ta' }], want: ['Telugu'] }))).toMatch(/http 403/);
    // A single audio rendition with no tag list: its refusal ends the row.
    expect(end(policy.segmentRefusalGuard().onError(err('audio', 0, 403), { levels: 3 }))).toMatch(/http 403/);
  });

  it('not a refusal: playlist, captions, timeout, network error, 429, 5xx, or after the first frame', () => {
    expect(typeof policy.segmentRefusalGuard).toBe('function');
    const g = policy.segmentRefusalGuard();
    const one = { levels: 1 };
    expect(end(g.onError({ ...err('main', 0, 403), details: 'levelLoadError' }, one))).toBeNull();
    expect(end(g.onError({ ...err('main', 0, 403), details: 'manifestLoadError' }, one))).toBeNull();
    expect(end(g.onError(err('subtitle', 0, 403), one))).toBeNull();
    expect(end(g.onError({ ...err('main', 0, 0), details: 'fragLoadTimeOut' }, one))).toBeNull();
    expect(end(g.onError(err('main', 0, 0), one))).toBeNull();
    expect(end(g.onError(err('main', 0, 429), one))).toBeNull();
    expect(end(g.onError(err('main', 0, 500), one))).toBeNull();
    expect(end(g.onError(err('main', 0, 503), one))).toBeNull();
    expect(end(g.onError(err('main', 0, 403), { levels: 1, framed: true }))).toBeNull();
    expect(end(g.onError(err('main', 0, 403), one))).toMatch(/http 403/);
  });

  it('the row ends as a refusal, not a stale link: no refresh, the next row now', () => {
    expect(policy.fatalAction({ fatal: true, type: 'networkError', details: 'segmentsRefused', reason: 'segments refused http 403 main/1', response: { code: 403 } }))
      .toMatchObject({ kind: 'refused', failover: true });
  });

  it('useHls asks the guard on every error before the direct and fatal paths', () => {
    const src = readFileSync(fileURLToPath(new URL('../lib/player/useHls.js', import.meta.url)), 'utf8');
    const i = src.indexOf('hls.on(Hls.Events.ERROR, (_e, data) => {');
    const body = src.slice(i, src.indexOf('hls.loadSource(src);', i));
    const own = body.indexOf('refusals.onError(');
    expect(own).toBeGreaterThan(0);
    expect(own).toBeLessThan(body.indexOf('isEarlyFailure('));
    expect(own).toBeLessThan(body.indexOf('if (data.fatal)'));
    expect(body).toMatch(/details: 'segmentsRefused'/);
  });
});

// 2026-12-29 20:16 (run-l-vidbolt-unchecked.log, net-l-*): the row had Hindi (default), Telugu 5.1
// and Telugu stereo. hls.js retried the one refused Telugu fragment (403 at +3.6 s, +7.2 s,
// +12.7 s) and never tried the other Telugu track, so a guard waiting for every Telugu track to be
// refused never fired. The third failure was fatal; fatalAction called it a stale link and the
// hand pick waited for a provider refresh (9 s) until the 20 s switch limit.
describe('the verdict comes as early as is safe', () => {
  const tracks = [{ id: 0, lang: 'hi', name: 'Hindi' }, { id: 1, lang: 'te', name: 'Telugu' }, { id: 2, lang: 'te', name: 'Telugu' }];
  const row = (selected) => ({ levels: 3, audioTracks: tracks, want: ['Telugu'], audioTrack: selected });

  it('a refused Telugu track moves to the other Telugu track at once; the last one ends the row', () => {
    const g = policy.segmentRefusalGuard();
    expect(g.onError(err('main', 0, 403), row(1))).toBeNull();
    expect(g.onError(err('audio', 1, 403), row(1))).toEqual({ audioTrack: 2 });
    expect(end(g.onError(err('audio', 2, 403), row(2)))).toMatch(/http 403 audio\/2/);
  });

  it('the selected Hindi default refused: a Telugu track is tried, the row is kept', () => {
    const g = policy.segmentRefusalGuard();
    expect(g.onError(err('audio', 0, 403), row(0))).toEqual({ audioTrack: 1 });
  });

  it('a refused Hindi track that is not playing does not touch a row playing Telugu', () => {
    const g = policy.segmentRefusalGuard();
    expect(g.onError(err('audio', 0, 403), row(1))).toBeNull();
  });

  it('a fatal refusal before the first frame ends the row: hls.js tries nothing more', () => {
    const g = policy.segmentRefusalGuard();
    expect(g.onError(err('main', 0, 403), row(1))).toBeNull();
    expect(end(g.onError({ ...err('audio', 1, 403), fatal: true }, row(1)))).toMatch(/http 403 audio\/1/);
    const v = policy.segmentRefusalGuard();
    expect(end(v.onError({ ...err('main', 1, 404), fatal: true }, row(1)))).toMatch(/http 404 main\/1/);
    // After the first frame a fatal 403 stays hls.js's own (a stale link mid-film).
    expect(policy.segmentRefusalGuard().onError({ ...err('main', 1, 403), fatal: true }, { ...row(1), framed: true })).toBeNull();
  });

  it('useHls tries the track the guard names', () => {
    const src = readFileSync(fileURLToPath(new URL('../lib/player/useHls.js', import.meta.url)), 'utf8');
    const i = src.indexOf('hls.on(Hls.Events.ERROR, (_e, data) => {');
    const body = src.slice(i, src.indexOf('hls.loadSource(src);', i));
    expect(body).toMatch(/hls\.audioTrack = refused\.audioTrack/);
    expect(body).toMatch(/audioTrack: hls\.audioTrack/);
  });
});
