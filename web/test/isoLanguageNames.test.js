import { describe, it, expect } from 'vitest';
import { languageName, NOT_ONE_LANGUAGE } from '../lib/subtitles';

// ISO 639-2 collective codes (a family, not one spoken language), Bihari
// included, and the special codes. Same list as the server's streamSchema.js.
const COLLECTIVE = ['afa', 'alg', 'apa', 'art', 'ath', 'aus', 'bad', 'bai', 'bat', 'ber', 'bh', 'bih', 'bnt', 'btk', 'cai', 'cau', 'cel',
  'cmc', 'cpe', 'cpf', 'cpp', 'crp', 'cus', 'day', 'dra', 'fiu', 'gem', 'him', 'ijo', 'inc', 'ine', 'ira', 'iro', 'kar', 'khi', 'kro',
  'map', 'mkh', 'mno', 'mun', 'myn', 'nah', 'nai', 'nic', 'nub', 'oto', 'paa', 'phi', 'pra', 'roa', 'sai', 'sal', 'sem', 'sgn', 'sio',
  'sit', 'sla', 'smi', 'son', 'ssa', 'tai', 'tup', 'tut', 'wak', 'wen', 'ypk', 'znd'];
const SPECIAL = ['mis', 'mul', 'und', 'zxx', 'qaa', 'qtz'];
import { langName, langOf } from '../lib/player/loadingModel';
import { audioLanguageKey, displayLanguage, isResolvedLanguage } from '../lib/player/languageSources';
import JVM from '../../test/fixtures/jvmLanguageNames.json';

// HubCloud 656908 (2026-12-27): a `bho` track showed as "BHO" (languageName
// upper-cased every code outside its table) and the server's old "Bho" too.
// The app names any ISO 639 code its JVM names (Ranking.codeName): Bhojpuri.
// The fixture holds JDK 17's English names, the app's JVM-test rule.
describe('ISO 639 codes get their names on the web', () => {
  it('bho is Bhojpuri in row labels, the audio menu and the language key', () => {
    for (const v of ['bho', 'BHO', 'Bho', 'bho-IN']) expect(languageName(v)).toBe('Bhojpuri');
    expect(langName('bho')).toBe('Bhojpuri');
    expect(langName('Bho')).toBe('Bhojpuri');
    expect(langOf({ languages: ['Telugu', 'bho'] }, 'Bhojpuri')).toBe('Bhojpuri');
    expect(displayLanguage('bho')).toBe('Bhojpuri');
    expect(isResolvedLanguage('Bhojpuri')).toBe(true);
    expect(audioLanguageKey('bho')).toBe(audioLanguageKey('Bhojpuri'));
  });

  it('unknown codes stay visible as before; Telugu and Bengali unchanged', () => {
    expect(languageName('xqz')).toBe('XQZ');
    expect(languageName('qaa')).toBe('QAA');
    expect(langName('xqz')).toBe('xqz');
    for (const v of ['te', 'tel', 'tel-IN']) expect(languageName(v)).toBe('Telugu');
    for (const v of ['bn', 'ben']) expect(languageName(v)).toBe('Bengali');
    expect(langOf({ languages: ['bho', 'te'] })).toBe('Telugu');
  });

  it('collective and special codes get no language name: 76c71ec behaviour', () => {
    expect([...NOT_ONE_LANGUAGE].sort()).toEqual([...COLLECTIVE.filter((c) => c.length === 3), ...SPECIAL.slice(0, 4)].sort());
    for (const c of [...COLLECTIVE, ...SPECIAL]) {
      // 76c71ec: languageName gave the code in capitals, langName the value as given.
      for (const v of [c, c.toUpperCase(), `${c}-IN`]) expect(languageName(v)).toBe(v.toUpperCase());
      expect(langName(c)).toBe(c);
    }
  });

  it('every code the app names gets the same name on the web, outside the old subtitle table', () => {
    const diffs = Object.entries(JVM)
      .filter(([code, name]) => name && !COLLECTIVE.includes(code) && !SPECIAL.includes(code) && languageName(code) !== name)
      .map(([code, name]) => `${code}: ${languageName(code)} vs ${name}`);
    expect(diffs).toEqual(KNOWN_TABLE_DIFFS);
  });
});

// Names the web's subtitle table gave before this change; kept as they were.
const KNOWN_TABLE_DIFFS = ['nb: Norwegian vs Norwegian Bokmål'];
