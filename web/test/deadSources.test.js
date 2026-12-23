import { describe, it, expect } from 'vitest';
import { failoverLanguage, fileKey, markDead, nextAlive } from '../lib/player/deadSources';

// GET /api/streams/movie/811941 (Devara), 2026-11-16: five CastleTV rows.
const CASTLE = [0, 1, 2, 3, 4].map((i) => ({
  id: `CastleTV-${i}`, provider: 'CastleTV', masterUrl: `https://x/${i}.m3u8`,
}));

describe('dead sources are tracked per row', () => {
  it('one CastleTV row failing does not mark the others dead', () => {
    const dead = markDead(new Set(), { id: 'CastleTV-0', provider: 'CastleTV' });
    expect(nextAlive(CASTLE, dead)?.id).toBe('CastleTV-1');
  });

  it('walks the remaining rows of the same provider before giving up', () => {
    const dead = new Set();
    const seen = [];
    let cur = CASTLE[0];
    while (cur) {
      markDead(dead, cur);
      cur = nextAlive(CASTLE, dead);
      if (cur) seen.push(cur.id);
    }
    expect(seen).toEqual(['CastleTV-1', 'CastleTV-2', 'CastleTV-3', 'CastleTV-4']);
  });

  it('falls back to the provider name for a row with no id', () => {
    const dead = markDead(new Set(), { provider: 'vidking' });
    expect(nextAlive([{ provider: 'vidking', masterUrl: 'https://a' },
                      { provider: 'mapple', masterUrl: 'https://b' }], dead)?.provider)
      .toBe('mapple');
  });
});

// RRR (movie/579974): providers differ in audio language for one title.
// List order puts Hindi first, as the server sort can when both carry a
// preferred language.
const RRR = [
  { id: 'A-hi-1080', provider: 'A', quality: '1080p', languages: ['Hindi'], masterUrl: 'https://a' },
  { id: 'B-te-480', provider: 'B', quality: '480p', languages: ['Telugu'], masterUrl: 'https://b' },
  { id: 'C-te-1080', provider: 'C', quality: '1080p', languages: ['te'], masterUrl: 'https://c' },
  { id: 'D-none', provider: 'D', quality: '1080p', languages: [], masterUrl: 'https://d' },
  { id: 'E-te-720', provider: 'E', quality: '720p', languages: ['Telugu'], masterUrl: 'https://e' },
];

describe('a failover keeps the spoken language', () => {
  it('a non-manual switch from Telugu stays in Telugu, not the first alive Hindi row', () => {
    const dead = markDead(new Set(), { id: 'E-te-720' });
    const alt = nextAlive(RRR, dead, { lang: 'Telugu', height: 720 });
    expect(alt.languages.map((l) => l.toLowerCase())).not.toContain('hindi');
    expect(alt.id).toBe('B-te-480'); // 240 away beats C at 360 away
  });

  it('matches a language code against a language name', () => {
    const dead = new Set(['E-te-720', 'B-te-480']);
    expect(nextAlive(RRR, dead, { lang: 'Telugu', height: 1080 })?.id).toBe('C-te-1080');
  });

  it('within the language, the nearest height wins', () => {
    expect(nextAlive(RRR, new Set(), { lang: 'Telugu', height: 1080 })?.id).toBe('C-te-1080');
    expect(nextAlive(RRR, new Set(), { lang: 'Telugu', height: 720 })?.id).toBe('E-te-720');
  });

  it('a hybrid row whose paired audio is the language counts as same-language', () => {
    const rows = [RRR[0], { id: 'hy', provider: 'A+B', hybrid: true, quality: '1080p',
                           languages: ['Telugu'], masterUrl: 'https://h' }];
    expect(nextAlive(rows, new Set(), { lang: 'Telugu', height: 1080 })?.id).toBe('hy');
  });

  it('with no Telugu row left, an undeclared row beats a known Hindi row', () => {
    const dead = new Set(['B-te-480', 'C-te-1080', 'E-te-720']);
    expect(nextAlive(RRR, dead, { lang: 'Telugu', height: 1080 })?.id).toBe('D-none');
  });

  it('still fails over to another language when nothing else is alive', () => {
    const dead = new Set(['B-te-480', 'C-te-1080', 'D-none', 'E-te-720']);
    expect(nextAlive(RRR, dead, { lang: 'Telugu' })?.id).toBe('A-hi-1080');
  });

  it('a manual language pick crosses languages: the picked language leads', () => {
    // switchSource(src, 'Hindi') sets wantLang, so the next failover asks for Hindi.
    const dead = markDead(new Set(), { id: 'E-te-720' });
    expect(nextAlive(RRR, dead, { lang: 'Hindi', height: 720 })?.id).toBe('A-hi-1080');
  });

  it('with no playing language, keeps the old first-alive order', () => {
    expect(nextAlive(RRR, new Set())?.id).toBe('A-hi-1080');
  });
});

describe('failover language for a generic rendition name (multimovies, vidrift NAME="Audio")', () => {
  const ROWS = [
    { id: 'mm-0', provider: 'multimovies', languages: ['Telugu'], masterUrl: 'https://m/0' },
    { id: 'x-1', provider: 'x', languages: ['Hindi'], masterUrl: 'https://x/1' },
    { id: 'mm-2', provider: 'multimovies', languages: ['Telugu'], masterUrl: 'https://m/2' },
  ];
  const track = { id: 0, name: 'Audio', lang: null };

  it('uses the row language when the track name is not a language', () => {
    expect(failoverLanguage({ track, row: ROWS[0] })).toBe('Telugu');
  });

  it('failover prefers another Telugu row', () => {
    const lang = failoverLanguage({ track, row: ROWS[0] });
    const dead = markDead(new Set(), ROWS[0]);
    expect(nextAlive(ROWS, dead, { lang })?.id).toBe('mm-2');
  });

  it('keeps a real track language and the viewer pick', () => {
    expect(failoverLanguage({ track: { name: 'Hindi', lang: 'hi' }, row: ROWS[0] })).toBe('Hindi');
    expect(failoverLanguage({ track: { name: 'Audio', lang: 'ta' }, row: ROWS[0] })).toBe('Tamil');
    expect(failoverLanguage({ wantLang: 'Hindi', track, row: ROWS[0] })).toBe('Hindi');
  });

  it('is null with no track language and no row language', () => {
    expect(failoverLanguage({ track, row: { languages: [] } })).toBe(null);
  });
});

describe('a second row for a file that just failed', () => {
  const file = (id, path, sig, over = {}) => ({ id, provider: 'multimovies', languages: ['Telugu'], quality: '1080p',
    masterUrl: `/m3u8-proxy?url=${encodeURIComponent(`https://cdn.example/${path}.mp4?sign=${sig}`)}`, ...over });
  const rows = [file('m-0', 'a', 1), file('m-1', 'a', 2), file('m-2', 'b', 1),
    { id: 'v-0', provider: 'vidrift', languages: [], quality: '1080p', masterUrl: 'https://v.example/x.m3u8' }];

  it('goes last, behind another file and another provider, and is never dropped', () => {
    const dead = new Set(['m-0']);
    const order = [];
    for (let n = nextAlive(rows, dead, { lang: 'Telugu' }); n; n = nextAlive(rows, dead, { lang: 'Telugu' })) {
      order.push(n.id); dead.add(n.id);
    }
    expect(order).toEqual(['m-2', 'v-0', 'm-1']);
  });

  // 2026-12-23: the Telugu twin sat behind a Hindi row, so a relay failure changed the language.
  it('is still tried before a row that declares only another language', () => {
    const hindi = file('h-0', 'c', 1, { languages: ['Hindi'] });
    expect(nextAlive([rows[0], hindi, rows[1]], new Set(['m-0']), { lang: 'Telugu' }).id).toBe('m-1');
  });

  it('another language or quality of the file is not the failed row', () => {
    const te = file('m-3', 'a', 3);
    expect(nextAlive([file('m-0', 'a', 1, { languages: ['Hindi'] }), te, rows[3]], new Set(['m-0']), { lang: 'Telugu' }).id).toBe('m-3');
    expect(fileKey(file('q', 'a', 1, { quality: '720p' }))).not.toBe(fileKey(te));
  });

  it('demux, relative and extensionless urls have no key', () => {
    for (const masterUrl of ['https://vm.example/castle-demux/master.m3u8?job=1', '/api/x.m3u8?id=1', 'https://p.example/m/TOKEN', '', null]) {
      expect(fileKey({ masterUrl })).toBe(null);
    }
  });
});
