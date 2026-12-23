import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { sourcesFromResponse, sourceTier, applyLastProvider } from '../lib/backend';
import { nextAlive } from '../lib/player/deadSources';

// The server labels a failed Telugu GUESS and the working untagged rows it
// goes below (lib/media/guessDemotion.js, Srimathi 1737773). The web tiers
// must keep that order: Telugu, untagged-ok, guess-failed, then the rest.
const row = (provider, languages, extra = {}) => ({
  url: `http://localhost:8790/m3u8-proxy?url=${encodeURIComponent(`https://cdn.example/${provider}.m3u8`)}`,
  provider, quality: '1080p', container: 'hls', languages, audio: [], selectableAudio: false, ...extra,
});

describe('guess-failed and untagged-ok (server langRank)', () => {
  // Server order, as /api/streams sends it.
  const answer = { streams: [
    row('castletv', ['Telugu']),
    row('vidout', [], { langRank: 'untagged-ok' }),
    row('multimovies', ['Telugu'], { langRank: 'guess-failed' }),
    // A Hindi row with an audio menu is tier 3 on its own; it must stay below the guess.
    row('vidrock', ['Hindi'], { selectableAudio: true, audio: [{ language: 'Hindi' }, { language: 'English' }] }),
    row('ott', ['Hindi']),
  ] };

  it('keeps the server order across tiers', () => {
    expect(sourcesFromResponse(answer).map((s) => s.provider))
      .toEqual(['castletv', 'vidout', 'multimovies', 'vidrock', 'ott']);
  });

  it('carries langRank, keeps the Telugu label, and takes the guess out of the Telugu tiers', () => {
    const [, ok, guess] = sourcesFromResponse(answer);
    expect(ok.langRank).toBe('untagged-ok');
    expect(guess.langRank).toBe('guess-failed');
    expect(guess.languages).toEqual(['Telugu']);
    expect(sourceTier(guess)).toBeGreaterThan(2);
  });

  it('an unknown langRank is ignored', () => {
    const [s] = sourcesFromResponse({ streams: [row('a', ['Telugu'], { langRank: 'boom' })] });
    expect(s.langRank).toBe(null);
    expect(sourceTier(s)).toBe(2);
  });

  it('a remembered provider never lifts the failed guess over the untagged-ok row', () => {
    const ranked = sourcesFromResponse({ streams: answer.streams.slice(1) });
    expect(applyLastProvider(ranked, 'multimovies').map((s) => s.provider)[0]).toBe('vidout');
  });

  it('same labels and the same order as the APK Ranking.kt', () => {
    const kt = readFileSync(fileURLToPath(new URL('../../android/app/src/main/java/com/chitram/app/data/Ranking.kt', import.meta.url)), 'utf8');
    expect(kt).toContain('const val UNTAGGED_OK = "untagged-ok"');
    expect(kt).toContain('const val GUESS_FAILED = "guess-failed"');
    const server = readFileSync(fileURLToPath(new URL('../../lib/media/guessDemotion.js', import.meta.url)), 'utf8');
    expect(server).toContain("const GUESS_FAILED = 'guess-failed'");
    expect(server).toContain("const UNTAGGED_OK = 'untagged-ok'");
  });

  it('failover from a dead Telugu row: untagged-ok, then the failed guess, then plain untagged, never Hindi first', () => {
    const rows = sourcesFromResponse({ streams: [
      row('castletv', ['Telugu']),
      row('plain', []),
      row('multimovies', ['Telugu'], { langRank: 'guess-failed' }),
      row('vidout', [], { langRank: 'untagged-ok' }),
      row('ott', ['Hindi']),
    ] });
    const dead = new Set([rows.find((s) => s.provider === 'castletv').id]);
    const order = [];
    for (let i = 0; i < 4; i += 1) {
      const next = nextAlive(rows, dead, { lang: 'Telugu' });
      order.push(next.provider);
      dead.add(next.id);
    }
    expect(order).toEqual(['vidout', 'multimovies', 'plain', 'ott']);
  });
});
