import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { lateTeluguTarget, preferredState, LATE_SWITCH_WINDOW_S } from '../lib/player/lateTelugu';
import { applyLastProvider } from '../lib/backend';

// 656908 (2026-12-19): the first answer held InsertUnit (Russian) and Hindi
// rows; MultiMovies' Telugu row came with ?full=1 and Russian kept playing.
const row = (id, provider, languages, extra = {}) => ({ id, provider, languages,
  masterUrl: `https://cdn/${id}.m3u8`, ...extra });
const first = [row('iu', 'InsertUnit', ['Russian']), row('vo', 'Vidout', ['Hindi'])];
const full = [...first, row('mm', 'MultiMovies', ['Telugu']), row('hc', 'HubCloud', ['Telugu', 'Hindi'], { selectableAudio: true })];

describe('late Telugu row: switch once', () => {
  it('switches from a Russian row to the best Telugu row in the first 60 s', () => {
    const t = lateTeluguTarget({ sources: full, playingId: 'iu', positionS: 12 });
    expect(t.id).toBe('hc'); // switchable Telugu (tier 1) before plain Telugu (tier 2)
  });

  it('does nothing while no Telugu row exists', () => {
    expect(lateTeluguTarget({ sources: first, playingId: 'iu', positionS: 3 })).toBe(null);
  });

  it('never after the window, never twice, never after a hand choice, never mid-switch', () => {
    expect(lateTeluguTarget({ sources: full, playingId: 'iu', positionS: LATE_SWITCH_WINDOW_S })).toBe(null);
    expect(lateTeluguTarget({ sources: full, playingId: 'iu', positionS: 5, used: true })).toBe(null);
    expect(lateTeluguTarget({ sources: full, playingId: 'iu', positionS: 5, viewerChose: true })).toBe(null);
    expect(lateTeluguTarget({ sources: full, playingId: 'iu', positionS: 5, switching: true })).toBe(null);
  });

  it('never leaves a Telugu or an untagged row', () => {
    expect(lateTeluguTarget({ sources: full, playingId: 'mm', positionS: 5 })).toBe(null);
    const untagged = [row('x', 'VaPlayer', []), ...full.slice(2)];
    expect(lateTeluguTarget({ sources: untagged, playingId: 'x', positionS: 5 })).toBe(null);
  });

  it('skips dead and undecodable Telugu rows', () => {
    const dead = new Set(['hc']);
    expect(lateTeluguTarget({ sources: full, playingId: 'iu', positionS: 5, dead }).id).toBe('mm');
    const bad = full.map((s) => (s.id === 'hc' ? { ...s, unsupported: true } : s));
    expect(lateTeluguTarget({ sources: bad, playingId: 'iu', positionS: 5 }).id).toBe('mm');
  });

  it('preferredState: true, false, unknown', () => {
    expect(preferredState(row('a', 'A', ['Telugu']))).toBe(true);
    expect(preferredState(row('a', 'A', ['Russian']))).toBe(false);
    expect(preferredState(row('a', 'A', []))).toBe(null);
    expect(preferredState({ id: 'h', hybrid: true })).toBe(true);
  });
});

describe('remembered provider without Telugu', () => {
  let logs;
  beforeEach(() => { logs = []; vi.spyOn(console, 'info').mockImplementation((...a) => logs.push(a.join(' '))); });
  afterEach(() => vi.restoreAllMocks());

  it('a remembered Russian row no longer jumps the Hindi rows', () => {
    const list = [row('vo', 'Vidout', ['Hindi']), row('iu', 'InsertUnit', ['Russian'])];
    expect(applyLastProvider(list, 'insertunit', 'movie:656908:0:0').map((s) => s.id)).toEqual(['vo', 'iu']);
    expect(logs).toContain('[last] movie:656908:0:0 provider=insertunit miss reason=no-preferred-language');
  });
});
