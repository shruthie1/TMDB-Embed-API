import { describe, it, expect } from 'vitest';
import { languageSummary, settingsGroups, navActive, NAV_TABS, TV_TAB_ORDER } from '../lib/settings';
import { APK_LATEST_PATH } from '../components/PrefsPicker';

/**
 * Navigation and Settings (2026-12-24 spec, web half). Four tabs; there is
 * no Browse (2026-12-25); Languages lives inside Settings. The APK pins the same
 * names, order and groups in its own guard test.
 */
describe('tabs', () => {
  it('phone and desktop order is Home, Search, My list, Settings', () => {
    expect(NAV_TABS.map(t => t.label)).toEqual(['Home', 'Search', 'My list', 'Settings']);
    expect(NAV_TABS.map(t => t.href)).toEqual(['/', '/search', '/list', '/settings']);
  });

  it('TV rail keeps Search first: Search, Home, My list, Settings', () => {
    expect(TV_TAB_ORDER.map(t => t.label)).toEqual(['Search', 'Home', 'My list', 'Settings']);
  });

  it('Settings uses the gear icon; there is no Browse or Languages tab', () => {
    expect(NAV_TABS.find(t => t.label === 'Settings').icon).toBe('gear');
    expect(NAV_TABS.some(t => /Browse|Languages/.test(t.label))).toBe(false);
  });

  it('each tab is active on its own path; Settings covers its inner screens', () => {
    expect(navActive('/browse', '/search')).toBe(false);
    expect(navActive('/search?q=vikram', '/search')).toBe(true);
    expect(navActive('/search', '/search')).toBe(true);
    expect(navActive('/settings/languages', '/settings')).toBe(true);
    expect(navActive('/', '/')).toBe(true);
    expect(navActive('/search', '/')).toBe(false);
    expect(navActive('/list', '/search')).toBe(false);
  });
});

describe('languageSummary', () => {
  it('preferred first; up to 3 names in full, otherwise 2 names and +N', () => {
    expect(languageSummary(['te'])).toBe('Telugu');
    expect(languageSummary(['te', 'hi'])).toBe('Telugu, Hindi');
    expect(languageSummary(['te', 'hi', 'ta'])).toBe('Telugu, Hindi, Tamil');
    expect(languageSummary(['te', 'hi', 'ta', 'ml'])).toBe('Telugu, Hindi +2');
    expect(languageSummary(['hi', 'te', 'ta', 'ml', 'kn'])).toBe('Hindi, Telugu +3');
  });

  it('nothing saved means every language, Telugu first', () => {
    expect(languageSummary([])).toBe('Telugu, Tamil +3');
    expect(languageSummary(null)).toBe('Telugu, Tamil +3');
  });
});

describe('settingsGroups', () => {
  const shape = (g) => g.map(x => [x.label, x.rows.map(r => r.label)]);

  it('desktop, iOS and TV: only the Language group (no fake update, no Version, no Playback)', () => {
    expect(shape(settingsGroups({ android: false }))).toEqual([['Language', ['Languages']]]);
  });

  it('Android web adds App: Get the Android app, the existing APK link', () => {
    const g = settingsGroups({ android: true });
    expect(shape(g)).toEqual([['Language', ['Languages']], ['App', ['Get the Android app']]]);
    const apk = g[1].rows[0];
    expect(apk.href).toBe(APK_LATEST_PATH);
    expect(apk.download).toBe(true);
  });

  it('the Languages row opens the inner screen', () => {
    expect(settingsGroups({ android: false })[0].rows[0].href).toBe('/settings/languages');
  });
});
