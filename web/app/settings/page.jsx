'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Icon from '../../components/Icon';
import { TMDB_NOTICE, showApkLink } from '../../components/PrefsPicker';
import { getPrefs, PREFS_EVENT } from '../../lib/prefs';
import { languageSummary, settingsGroups } from '../../lib/settings';
import { isTv } from '../../lib/dpad';

// The row an inner screen was opened from, so Back lands on it again.
// Module state: it lives across client navigation, like search's savedSearch.
let returnRow = null;

/**
 * Settings (replaces the Languages tab). Rows show a label, the current value
 * and a chevron. Only things that exist today: see lib/settings.js.
 */
export default function SettingsPage() {
  const [android, setAndroid] = useState(false);
  const [langs, setLangs] = useState(null);
  const pageRef = useRef(null);

  useEffect(() => {
    setAndroid(showApkLink(typeof navigator === 'undefined' ? '' : navigator.userAgent, isTv()));
    setLangs(getPrefs().langs);
    const onSave = () => setLangs(getPrefs().langs);
    window.addEventListener(PREFS_EVENT, onSave);
    return () => window.removeEventListener(PREFS_EVENT, onSave);
  }, []);

  // Focus: back from an inner screen, the row it was opened from; on a TV
  // with nothing focused, the first row. Never steals focus otherwise.
  useEffect(() => {
    const root = pageRef.current;
    const row = returnRow && root?.querySelector(`[data-row="${returnRow}"]`);
    returnRow = null;
    if (row) { row.focus({ focusVisible: true }); return; }
    const a = document.activeElement;
    if (isTv() && (!a || a === document.body)) root?.querySelector('.settings-row')?.focus();
  }, []);

  const values = { languages: languageSummary(langs) };

  return (
    <div className="settings" ref={pageRef}>
      <div className="settings-head"><h1 className="page-title">Settings</h1></div>
      {settingsGroups({ android }).map(g => (
        <section key={g.id} className="settings-group" aria-labelledby={`settings-${g.id}`}>
          <h2 className="settings-group-label" id={`settings-${g.id}`}>{g.label}</h2>
          <ul className="settings-list" data-focus-group="">
            {g.rows.map(r => {
              const inner = (
                <>
                  <span className="settings-row-label">{r.label}</span>
                  {values[r.id] != null && <span className="settings-row-value">{values[r.id]}</span>}
                  <Icon name="chevron" size={16} className="settings-row-chevron" />
                </>
              );
              return (
                <li key={r.id}>
                  {r.download ? (
                    <a href={r.href} download className="settings-row focusable" data-focus="" data-row={r.id}>{inner}</a>
                  ) : (
                    <Link href={r.href} className="settings-row focusable" data-focus="" data-row={r.id}
                          onClick={() => { returnRow = r.id; }}>{inner}</Link>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="settings-credit">{TMDB_NOTICE}</p>
    </div>
  );
}
