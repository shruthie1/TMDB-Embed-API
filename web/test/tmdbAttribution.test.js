import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TMDB_NOTICE } from '../components/PrefsPicker';

/**
 * TMDB API terms require this notice. Web shows it in the languages dialog,
 * the APK on its Languages screen (phone and TV). One text on both.
 */
const src = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const NOTICE = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';
const APK = '../../android/app/src/main/java/com/chitram/app/ui/';

describe('TMDB attribution', () => {
  it('web text is the required notice and the dialog renders it', () => {
    expect(TMDB_NOTICE).toBe(NOTICE);
    expect(src('../components/PrefsPicker.jsx')).toMatch(/<p className="lang-modal-credit">\{TMDB_NOTICE\}<\/p>/);
  });

  it('APK holds the same text and both Languages screens show it', () => {
    expect(src(`${APK}common/Common.kt`)).toContain(`const val TMDB = "${NOTICE}"`);
    for (const f of ['phone/PhoneApp.kt', 'tv/TvApp.kt']) expect(src(`${APK}${f}`)).toMatch(/Text\(Attribution\.TMDB,/);
  });

  it('stays less prominent than the brand: small, muted, never bold', () => {
    const css = src('../app/prefs-modal.css');
    expect(css).toMatch(/\.lang-modal-credit\{[^}]*font-size:var\(--text-xs\)[^}]*color:var\(--color-text-muted\)/);
    expect(css).not.toMatch(/\.lang-modal-credit\{[^}]*font-weight/);
  });
});
