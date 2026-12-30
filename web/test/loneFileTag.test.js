import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { probeTsAudio } from '../lib/player/tsAudio';
import { preferredState } from '../lib/player/lateTelugu';
import { buildTs } from './fixtures/ts';

// VidBolt movie/1322273 (2026-12-30): an unlisted row whose muxed TS has one AAC
// track tagged "eng" plays Telugu speech. The web keeps such a row Unknown and
// sends no prefOk; the APK matches it (PlayerVm.loneTagUnproven, LoneFileTagTest).
// One file tag alone, on a row with no listed language, is no proof of another language.
const useHls = readFileSync(new URL('../lib/player/useHls.js', import.meta.url), 'utf8');
const player = readFileSync(new URL('../components/Player.jsx', import.meta.url), 'utf8');
const row = (languages) => ({ id: 'r', provider: 'x', languages, audio: [] });

describe('a lone file tag on an unlisted row', () => {
  it('the PMT probe sees the one tagged track', () => {
    expect(probeTsAudio(buildTs([{ pid: 0x101, lang: 'eng' }]))).toEqual([{ pid: 0x101, lang: 'eng' }]);
  });

  it('a muxed file is offered as tracks only with two or more, so one track never relabels the row', () => {
    expect(useHls).toMatch(/active\(\) \{ return Array\.isArray\(this\.tracks\) && this\.tracks\.length > 1; \}/);
    expect(useHls).toMatch(/if \(this\.active\(\)\) \{[\s\S]{0,400}setAudioTracks\(/);
    // The relabel reads hls.audioTracks only (manifest renditions or an active muxed file).
    expect(player).toMatch(/const names = \[\.\.\.new Set\(hls\.audioTracks\.map\(trackAudioLanguage\)/);
  });

  it('unlisted + single eng tag: stays Unknown, prefOk is absent (null)', () => {
    expect(preferredState(row([]))).toBe(null);
  });

  it('unlisted + single tel tag: the web also keeps it unlabelled (prefOk null, still confirms)', () => {
    expect(preferredState(row([]))).toBe(null);
  });

  it('unlisted + two tracks: the muxed file is offered and the row takes its tags', () => {
    const t = probeTsAudio(buildTs([{ pid: 0x101, lang: 'eng' }, { pid: 0x102, lang: 'tel' }]));
    expect(t.length).toBe(2);
    expect(preferredState(row(['English', 'Telugu']))).toBe(true);
    expect(preferredState(row(['English', 'Hindi']))).toBe(false);
  });

  it('listed Telugu + single eng tag: the listed label stands', () => {
    expect(preferredState(row(['Telugu']))).toBe(true);
  });
});
