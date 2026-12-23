import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { listSubtitles, fitsFilm, SUB_LANGUAGES, SUB_SPARE } from '../lib/subtitles';

// The OpenSubtitles list on the web follows the APK (OpenSubs.kt): Telugu
// first (up to 3), then English (up to 6); song, trailer and wrong-cut files
// are dropped by the listing, then by cue count and span after a read.

// An SRT with `cues` cues spread evenly up to `endMin` minutes.
function srt(cues, endMin) {
  const out = [];
  for (let i = 0; i < cues; i += 1) {
    const m = Math.floor((endMin * i) / Math.max(1, cues - 1));
    const t = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00,000`;
    out.push(`${i + 1}\n${t} --> ${t.replace(',000', ',900')}\nline ${i}\n`);
  }
  return out.join('\n');
}

function stubCatalogue(subtitles, files) {
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url);
    if (u.includes('/subtitles/')) return { ok: true, json: async () => ({ subtitles }) };
    if (!(u in files) || files[u] === null) return { ok: false, text: async () => '' };
    return { ok: true, text: async () => files[u] };
  }));
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('listSubtitles: Telugu first, then English, as the APK', () => {
  it('RRR: the only Telugu file is a song, so no Telugu is offered and English leads', async () => {
    // Real RRR listing shape (2026-11-20 fixture in V121Test.kt): "Komuram
    // Bheemudo Song" at 24 fps scores -70, so only its 19 cues give it away.
    stubCatalogue([
      { id: '4', url: 'https://subs.example/song', lang: 'tel', subtitleFileName: 'Komuram Bheemudo Song (Telugu).srt', fpsMilli: 24000 },
      { id: '1', url: 'https://subs.example/en1', lang: 'eng', subtitleFileName: 'RRR.2022.1080p.BluRay.srt', fpsMilli: 24000 },
      { id: '2', url: 'https://subs.example/en2', lang: 'eng', subtitleFileName: 'RRR.2022.WEBRip.srt' },
    ], {
      'https://subs.example/song': srt(19, 4),
      'https://subs.example/en1': srt(900, 180),
      'https://subs.example/en2': srt(800, 179),
    });
    const list = await listSubtitles({ imdbId: 'tt8178634', runtimeMin: 187 });
    expect(list.map((t) => t.lang)).toEqual(['eng', 'eng']);
    expect(list.map((t) => t.name)).toEqual(['English (Blu-ray)', 'English (WEB-DL)']);
    expect(list.some((t) => /song/i.test(t.release || ''))).toBe(false);
  });

  it('Telugu first with its own labels and caps; a wrong span is dropped; an unreadable file stays', async () => {
    const te = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, url: `https://subs.example/te${i}`, lang: 'tel',
      subtitleFileName: `Film.${i === 0 ? 'BluRay' : 'x'}.${i}.srt` }));
    const en = Array.from({ length: 8 }, (_, i) => ({ id: `e${i}`, url: `https://subs.example/en${i}`, lang: i % 2 ? 'en' : 'eng',
      subtitleFileName: `Film.${i}.srt` }));
    const files = {};
    for (const s of [...te, ...en]) files[s.url] = srt(500, 160);
    files['https://subs.example/te1'] = srt(500, 100);  // cut for another film or release
    files['https://subs.example/te2'] = null;           // unreadable: unknown is not wrong
    stubCatalogue([...en, ...te], files);
    const list = await listSubtitles({ imdbId: 'tt0000001', runtimeMin: 167 });
    expect(list.map((t) => t.url)).toEqual([
      'https://subs.example/te0', 'https://subs.example/te2', 'https://subs.example/te3',
      ...en.slice(0, 6).map((s) => s.url),
    ]);
    expect(list.slice(0, 3).map((t) => t.name)).toEqual(['Telugu (Blu-ray)', 'Telugu · alternate 1', 'Telugu · alternate 2']);
    expect(list[3].name).toBe('English');
    expect(new Set(list.map((t) => t.id)).size).toBe(list.length);
  });

  it('other languages are never offered', async () => {
    stubCatalogue([{ id: '1', url: 'https://subs.example/hi', lang: 'hin', subtitleFileName: 'Film.srt' }],
      { 'https://subs.example/hi': srt(500, 160) });
    expect(await listSubtitles({ imdbId: 'tt0000002', runtimeMin: 167 })).toEqual([]);
  });
});

describe('fitsFilm (OpenSubs.fitsFilm)', () => {
  it('cue count and span against the runtime, as on the APK', () => {
    expect(fitsFilm(srt(1603, 112), 167)).toBe(false);   // Power Rangers under Baahubali 2
    expect(fitsFilm(srt(1531, 162), 167)).toBe(true);
    expect(fitsFilm(srt(433, 155), 167)).toBe(true);      // 155 >= 0.88 * 167
    expect(fitsFilm(srt(19, 160), 167)).toBe(false);      // a song file
    expect(fitsFilm(srt(400, 60), null)).toBe(true);      // no runtime: cue count only
  });
});

describe('guard: web and OpenSubs.kt keep the same languages, caps and checks', () => {
  const kt = readFileSync(fileURLToPath(new URL('../../android/app/src/main/java/com/chitram/app/player/OpenSubs.kt', import.meta.url)), 'utf8');
  const codes = (name) => {
    const m = new RegExp(`val ${name} = setOf\\(([^)]*)\\)`).exec(kt);
    return m ? m[1].split(',').map((s) => s.trim().replace(/"/g, '')) : null;
  };

  it('same languages, order, codes and caps', () => {
    expect(SUB_LANGUAGES.map((l) => l.name)).toEqual(['Telugu', 'English']);
    expect(SUB_LANGUAGES[0].codes).toEqual(codes('TELUGU'));
    expect(SUB_LANGUAGES[1].codes).toEqual(codes('ENGLISH'));
    expect(kt).toMatch(new RegExp(`MAX_TELUGU = ${SUB_LANGUAGES[0].max}\\b`));
    expect(kt).toMatch(new RegExp(`MAX_ENGLISH = ${SUB_LANGUAGES[1].max}\\b`));
    expect(kt).toMatch(new RegExp(`SPARE = ${SUB_SPARE}\\b`));
    expect(kt).toMatch(/bestOf\(all, TELUGU, "Telugu", "te".*\+ bestOf\(all, ENGLISH, "English", "en"/);
  });

  it('same checks and labels', () => {
    expect(kt).toContain('if (cues < 20) return false');
    expect(kt).toContain('span >= runtimeMin * 0.88');
    expect(kt).toContain('.filter { it.second > -100 }');
    expect(kt).toContain('"$language (${bits.joinToString(" · ")})"');
    expect(kt).toContain('"$language · alternate $index"');
  });
});
