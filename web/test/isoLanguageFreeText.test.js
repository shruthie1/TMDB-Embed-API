import { describe, it, expect } from 'vitest';
import { languageFromTrackName, trackNameLanguage, trackAudioLanguage, isResolvedLanguage } from '../lib/player/languageSources';
import CORPUS from '../../test/fixtures/rowTextCorpus.json';
import JVM from '../../test/fixtures/jvmLanguageNames.json';

// languageName now names any ISO 639 code (bho -> Bhojpuri). Words split from
// a title, file name or track label ("NO", "SO", "IS", "IT", "TO", "AM", "MY")
// are codes too and must not become languages. The label readers run over
// 1245 real titles, labels and track names from the repo fixtures.
const WORDS = ['no', 'so', 'is', 'it', 'to', 'am', 'my', 'as', 'or', 'be', 'he', 'an', 'in', 'new', 'sun', 'ts', 'pro', 'man', 'war', 'fan', 'may', 'ext', 'even'];
const TEXTS = [...CORPUS, ...WORDS, ...WORDS.map((w) => w.toUpperCase()), ...WORDS.map((w) => w[0].toUpperCase() + w.slice(1)),
  'NO TIME TO DIE', 'IT 2017 1080p', 'MY NAME IS KHAN', 'IS IT CAKE', 'SO LONG', 'AM I OK', 'Even Stevens', 'Fang 5.1'];
// The names the web's table gave before 2026-12-27, the only ones a label word may produce.
const ALLOWED = new Set(['English', 'Hindi', 'Telugu', 'Tamil', 'Kannada', 'Malayalam', 'Bengali', 'Marathi', 'Gujarati', 'Punjabi', 'Urdu',
  'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Portuguese (BR)', 'Russian', 'Arabic', 'Japanese', 'Korean', 'Chinese',
  'Chinese (Trad)', 'Turkish', 'Indonesian', 'Malay', 'Thai', 'Vietnamese', 'Dutch', 'Swedish', 'Danish', 'Norwegian', 'Finnish',
  'Polish', 'Czech', 'Greek', 'Hebrew', 'Hungarian', 'Romanian', 'Ukrainian', 'Persian', 'Sinhala', 'Croatian', 'Serbian', 'Bulgarian', 'Odia']);
const ISO_NAMES = new Set(Object.values(JVM).filter(Boolean));

describe('label words never become ISO languages on the web', () => {
  it('track-name readers over real titles, labels and words', () => {
    const bad = [];
    for (const t of TEXTS) {
      for (const [where, l] of [['languageFromTrackName', languageFromTrackName(t)], ['trackNameLanguage', trackNameLanguage(t)],
        ['trackAudioLanguage', trackAudioLanguage({ name: t })]]) {
        if (l && ISO_NAMES.has(l) && !ALLOWED.has(l)) bad.push(`${where}: ${JSON.stringify(t)} -> ${l}`);
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('a tagged bho track still resolves (structured tags keep the ISO name)', () => {
    expect(isResolvedLanguage('bho')).toBe(true);
    expect(trackAudioLanguage({ tagged: true, lang: 'bho' })).toBe('Bhojpuri');
  });
});
