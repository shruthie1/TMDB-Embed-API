'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Icon from './Icon';
import { PREF_LANGS, getPrefs, effectiveLangs, savePrefs } from '../lib/prefs';
import { isTv } from '../lib/dpad';

/**
 * TMDB API terms: apps that use the API show this notice. It sits at the foot
 * of the Settings screen (app/settings/page.jsx), in small muted text so it
 * never competes with the Chitram wordmark. Same text on the APK
 * (Attribution.TMDB in android ui/common/Common.kt, test/tmdbAttribution.test.js).
 * Text only: TMDB's logo files could not be fetched from this network
 * (2026-12-21), so no logo ships until an official copy is added.
 */
export const TMDB_NOTICE = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';

/**
 * The Android app for phones that do not have it yet: the latest published
 * APK from the API (routes/appUpdate.js, rewritten in next.config.mjs).
 * Android browsers only, and not in TV mode: iOS and desktop cannot install
 * it, and a TV already updates from inside the app.
 */
export const APK_LATEST_PATH = '/api/app/apk/latest';
export const APK_LINK_TEXT = 'Get the Android app';
export function showApkLink(ua, tv) {
  return /\bAndroid\b/i.test(String(ua || '')) && !tv;
}

/**
 * Settings > Languages: the preferred-languages picker as an inner screen.
 * Saved in the fixed order, Telugu first (prefs.js langsInOrder, as the APK),
 * not tap order; the UI shows no numbers.
 *
 * Nothing saved, or an old empty Skip choice, opens with every language
 * selected, Telugu first, since that is what the rows already use. Save needs
 * at least one language. Save, Cancel, Back and Escape return to Settings;
 * only Save writes.
 */
export function LanguagesScreen() {
  const router = useRouter();
  const [langs, setLangs] = useState(() => effectiveLangs(null));
  const listRef = useRef(null);

  // Back to Settings. A deep link with no history goes to Settings, not Home.
  const leave = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.length > 1) router.back();
    else router.push('/settings');
  }, [router]);

  useEffect(() => {
    setLangs(effectiveLangs(getPrefs()));
    // A TV has no pointer: the first tile takes focus and shows the ring.
    if (isTv()) listRef.current?.querySelector('.lang-opt')?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      leave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [leave]);

  // Functional update: two quick taps must not read the same stale list.
  const toggle = (code) =>
    setLangs(list => (list.includes(code) ? list.filter(x => x !== code) : [...list, code]));
  const save = () => { savePrefs({ langs }); leave(); };

  return (
    <div className="settings lang-screen">
      <div className="settings-head">
        <button type="button" className="icon-btn settings-back focusable" data-focus=""
                aria-label="Back" onClick={leave}>
          <Icon name="back" size={18} />
        </button>
        <h1 className="page-title">Languages</h1>
        <span className="lang-modal-count" aria-live="polite">
          {langs.length ? `${langs.length} selected` : ''}
        </span>
      </div>
      <p className="lang-modal-hint">Pick the languages you watch.</p>
      <div className="lang-options" data-focus-group="" ref={listRef}>
        {PREF_LANGS.map(l => {
          const on = langs.includes(l.code);
          return (
            <button key={l.code} type="button" data-focus=""
                    className={`lang-opt focusable lang-focus${on ? ' on' : ''}`}
                    aria-pressed={on} onClick={() => toggle(l.code)}>
              <span className="lang-opt-label">{l.label}</span>
              <span className="lang-opt-mark" aria-hidden="true">
                {on ? <Icon name="check" size={14} /> : null}
              </span>
            </button>
          );
        })}
      </div>
      <div className="lang-modal-actions">
        {!langs.length && <p className="lang-modal-need">Pick at least one language</p>}
        <button type="button" data-focus="" className="btn primary focusable lang-focus"
                disabled={!langs.length} onClick={save}>Save</button>
        <button type="button" data-focus="" className="btn focusable lang-focus"
                onClick={leave}>Cancel</button>
      </div>
    </div>
  );
}
