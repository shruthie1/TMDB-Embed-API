// Navigation and Settings (2026-12-24 spec, shared with the APK). Four tabs;
// Languages lives inside Settings. There is no Browse (2026-12-25).
// Pure data, so the guard tests and both navs read one list.
import { PREF_LANGS, effectiveLangs } from './prefs';
import { APK_LATEST_PATH, APK_LINK_TEXT } from '../components/PrefsPicker';

const HOME = { href: '/', label: 'Home', icon: 'home' };
const SEARCH = { href: '/search', label: 'Search', icon: 'search' };
const LIST = { href: '/list', label: 'My list', icon: 'bookmark' };
const SETTINGS = { href: '/settings', label: 'Settings', icon: 'gear' };

/** Phone tab bar and desktop top bar. */
export const NAV_TABS = [HOME, SEARCH, LIST, SETTINGS];
/** TV rail: Search first, as in Netflix and Hotstar. */
export const TV_TAB_ORDER = [SEARCH, HOME, LIST, SETTINGS];

/** Is `href`'s tab the current one for `path`? */
export function navActive(path, href) {
  const p = String(path || '/').split('?')[0];
  if (href === '/') return p === '/';
  return p === href || p.startsWith(`${href}/`);
}

/**
 * The Languages row value: preferred first. Three or fewer read in full;
 * more show the first two and "+N" ("Telugu, Hindi +2"), so the value never
 * runs past three parts. Nothing saved means every language, Telugu first.
 */
export function languageSummary(codes) {
  const names = effectiveLangs({ langs: codes || [] })
    .map(c => PREF_LANGS.find(l => l.code === c)?.label)
    .filter(Boolean);
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
}

/**
 * Settings groups, only from things that exist today. No Playback group: the
 * web's remembered playback choices are set inside the player. Subtitle size
 * and timing (lib/subtitles.js) have no APK twin; subtitles off
 * (lib/player/subsOff.js) has one in the APK player. No
 * update check and no exposed version on web. So: Language, plus App on
 * Android browsers, where the APK link was already offered.
 */
export function settingsGroups({ android }) {
  const groups = [{
    id: 'language', label: 'Language',
    rows: [{ id: 'languages', label: 'Languages', href: '/settings/languages' }],
  }];
  if (android) {
    groups.push({
      id: 'app', label: 'App',
      rows: [{ id: 'apk', label: APK_LINK_TEXT, href: APK_LATEST_PATH, download: true }],
    });
  }
  return groups;
}
