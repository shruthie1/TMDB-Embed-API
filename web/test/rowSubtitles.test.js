import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { pickRowSubtitles, mergeSubtitleTracks, rowSubLanguage, rowSubLabel,
         ROW_PER_LANGUAGE, ROW_LANGUAGES, subProxyUrl } from '../lib/rowSubtitles';

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

// Vidrift RRR 579974 shape (2026-12-23): alphabetic, Telugu late in the list.
const many = [
  ...['Arabic', 'Bengali', 'Chinese', 'Croatian', 'Czech', 'Danish', 'Dutch'].map((l, i) => ({ url: `https://h/${i}.vtt`, lang: l, label: l })),
  ...Array.from({ length: 14 }, (_, i) => ({ url: `https://h/en${i}.vtt`, lang: 'English', label: i ? `English ${i + 1}` : 'English' })),
  ...['French', 'German', 'Hindi', 'Tamil'].map((l, i) => ({ url: `https://h/x${i}.vtt`, lang: l, label: l })),
  { url: 'https://h/te.vtt', lang: 'Telugu', label: 'Telugu' },
];

describe('row subtitles: language before the cap', () => {
  it('keeps Telugu even when it is last of 26, and puts it first', () => {
    const out = pickRowSubtitles(many);
    expect(out[0]).toMatchObject({ id: 'row:te:0', lang: 'te', name: 'Telugu · server', url: 'https://h/te.vtt' });
    expect(out.filter((t) => t.lang === 'en')).toHaveLength(ROW_PER_LANGUAGE);
    expect(out.map((t) => t.name)).toEqual(['Telugu · server', 'English · server', 'English · server 2', 'English · server 3']);
  });

  it('offers only Telugu and English (the owner rule in OpenSubs.kt)', () => {
    expect(pickRowSubtitles(many).every((t) => ['te', 'en'].includes(t.lang))).toBe(true);
  });

  it('reads codes and vidrock labels: tel, en-US, English2, English Hi4', () => {
    expect(rowSubLanguage({ lang: 'tel' })).toBe('te');
    expect(rowSubLanguage({ lang: 'en-US' })).toBe('en');
    expect(rowSubLanguage({ lang: 'English2' })).toBe('en');
    expect(rowSubLanguage({ lang: 'Subtitle 3', label: 'English Hi4' })).toBe('en');
    expect(rowSubLanguage({ lang: 'Tamil' })).toBe(null);
  });

  it('no url twice, no playlists or relative urls, no forced files', () => {
    const out = pickRowSubtitles([
      { url: 'https://h/a.vtt', lang: 'English' },
      { url: 'https://h/a.vtt', lang: 'English' },
      { url: '/rel.vtt', lang: 'English' },
      { url: 'https://h/p.m3u8?t=1', lang: 'English' },
      { url: 'https://api/m3u8-proxy?url=https%3A%2F%2Fh%2Fq.m3u8', lang: 'English' },
      { url: 'https://h/f.vtt', lang: 'English', label: 'English - English (forced)' },
      { url: 'https://h/b.vtt', lang: 'eng' },
    ]);
    expect(out.map((t) => t.url)).toEqual(['https://h/a.vtt', 'https://h/b.vtt']);
  });

  it('empty or bad input gives no tracks', () => {
    expect(pickRowSubtitles(undefined)).toEqual([]);
    expect(pickRowSubtitles([null, {}, { url: 5 }])).toEqual([]);
  });

  it('menu order: Telugu first (catalogue then row), then English', () => {
    const cat = [{ id: 'eng:0', lang: 'eng', name: 'English' }];
    const row = pickRowSubtitles(many);
    const ids = mergeSubtitleTracks(cat, row).map((t) => t.id);
    expect(ids).toEqual(['row:te:0', 'eng:0', 'row:en:0', 'row:en:1', 'row:en:2']);
  });

  it('sub-proxy url carries the encoded target', () => {
    expect(subProxyUrl('https://h/a b.vtt', '')).toBe('/sub-proxy?url=https%3A%2F%2Fh%2Fa%20b.vtt');
  });
});

describe('row subtitles: web and APK keep one rule', () => {
  const kt = read('../../android/app/src/main/java/com/chitram/app/player/RowSubs.kt');

  it('same cap per language', () => {
    expect(kt).toMatch(new RegExp(`PER_LANGUAGE\\s*=\\s*${ROW_PER_LANGUAGE}\\b`));
  });

  it('same languages, same order, same words', () => {
    for (const l of ROW_LANGUAGES) {
      const m = new RegExp(`Lang\\("${l.iso}",\\s*"${l.name}",\\s*setOf\\(([^)]*)\\)`).exec(kt);
      expect(m, `${l.iso} missing in RowSubs.kt`).toBeTruthy();
      expect(m[1].split(',').map((s) => s.trim().replace(/"/g, ''))).toEqual(l.words);
    }
    const order = [...kt.matchAll(/Lang\("(\w+)"/g)].map((m) => m[1]);
    expect(order).toEqual(ROW_LANGUAGES.map((l) => l.iso));
  });

  it('same labels', () => {
    expect(rowSubLabel('Telugu', 0)).toBe('Telugu · server');
    expect(rowSubLabel('Telugu', 1)).toBe('Telugu · server 2');
    expect(kt).toContain('"$name · server"');
    expect(kt).toContain('"$name · server ${index + 1}"');
  });
});
