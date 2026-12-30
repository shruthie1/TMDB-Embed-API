import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { savePrefs } from '../../lib/prefs';
import { initDpad } from '../../lib/dpad';
import { TMDB_NOTICE } from '../../components/PrefsPicker';

vi.mock('next/navigation', () => ({ useRouter: () => ({ back() {}, push() {} }), usePathname: () => '/settings' }));
vi.mock('next/link', () => ({
  default: ({ href, children, onClick, ...p }) => (
    <a href={href} {...p} onClick={(e) => { onClick?.(e); e.preventDefault(); }}>{children}</a>),
}));

import SettingsPage from '../../app/settings/page';

const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/131 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const tvOn = () => localStorage.setItem('chitram.tv', JSON.stringify({ v: '1', until: Date.now() + 3600e3 }));
const langRow = () => document.querySelector('a.settings-row[href="/settings/languages"]');

beforeEach(() => { localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

describe('Settings screen', () => {
  it('is titled Settings with the Language group and a Languages row showing the current choice', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(DESKTOP);
    savePrefs({ langs: ['te', 'hi', 'ta', 'ml'] });
    render(<SettingsPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Settings');
    const groups = [...document.querySelectorAll('.settings-group-label')].map(h => h.textContent);
    expect(groups).toEqual(['Language']);
    const row = langRow();
    expect(row.querySelector('.settings-row-label').textContent).toBe('Languages');
    // Saved in the fixed order (te, ta, hi, ml), not the order given.
    expect(row.querySelector('.settings-row-value').textContent).toBe('Telugu, Tamil +2');
    expect(row.hasAttribute('data-focus')).toBe(true);
    // Nothing invented: no update button, no Version, no Playback group on web.
    expect(screen.queryByText('App updates')).toBeNull();
    expect(screen.queryByText('Version')).toBeNull();
    expect(screen.queryByText('Playback')).toBeNull();
  });

  it('nothing saved shows every language, Telugu first', () => {
    render(<SettingsPage />);
    expect(langRow().querySelector('.settings-row-value').textContent).toBe('Telugu, Tamil +4');
  });

  it('the value follows a save made elsewhere', () => {
    render(<SettingsPage />);
    act(() => { savePrefs({ langs: ['kn'] }); });
    expect(langRow().querySelector('.settings-row-value').textContent).toBe('Kannada');
  });

  it('Android web: groups are Language then App', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ANDROID);
    render(<SettingsPage />);
    const groups = [...document.querySelectorAll('.settings-group-label')].map(h => h.textContent);
    expect(groups).toEqual(['Language', 'App']);
    const rows = [...document.querySelectorAll('.settings-row-label')].map(r => r.textContent);
    expect(rows).toEqual(['Languages', 'Get the Android app']);
  });

  it('shows the TMDB notice, which used to sit in the languages dialog', () => {
    render(<SettingsPage />);
    expect(document.querySelector('.settings-credit').textContent).toBe(TMDB_NOTICE);
  });

  it('Back from Languages puts focus on the Languages row again', () => {
    render(<SettingsPage />);
    fireEvent.click(langRow());
    cleanup();
    render(<SettingsPage />);
    expect(document.activeElement).toBe(langRow());
  });

  it('a normal visit does not steal focus off TV', () => {
    render(<SettingsPage />);
    expect(document.activeElement).toBe(document.body);
  });

  it('on a TV the first row takes focus when nothing else has it', () => {
    tvOn();
    render(<SettingsPage />);
    expect(document.activeElement).toBe(langRow());
  });

  it('rows are at least 56px high and values ellipsize on one line', () => {
    const css = readFileSync(join(process.cwd(), 'app/settings.css'), 'utf8');
    expect(css).toMatch(/\.settings-row\{[^}]*min-height:var\(--space-14\)/);
    expect(css).toMatch(/\.settings-row-value\{[^}]*text-overflow:ellipsis/);
    expect(css).toMatch(/\.settings-row-value\{[^}]*white-space:nowrap/);
    expect(css).not.toMatch(/\boutline\s*:/);
    expect(css).not.toMatch(/gradient/);
    expect(readFileSync(join(process.cwd(), 'app/layout.jsx'), 'utf8')).toMatch(/import '\.\/settings\.css';/);
  });
});

describe('Settings on a TV remote', () => {
  let teardown;
  const press = (key) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    (document.activeElement || document.body).dispatchEvent(e);
  };
  const box = (el, left, top, width, height) => {
    el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
  };

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ opacity: '1', visibility: 'visible', pointerEvents: 'auto' });
    Element.prototype.scrollIntoView = () => {};
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1080 });
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(DESKTOP);
    tvOn();
    teardown = initDpad();
  });
  afterEach(() => teardown());

  it('Down and Up walk the rows top to bottom; nothing is lost to body', () => {
    // TV shows one row today (no APK link on TV), so a second row is added
    // by hand to prove the top-to-bottom order.
    render(<SettingsPage />);
    const first = langRow();
    const extra = document.createElement('a');
    extra.href = '#'; extra.id = 'next-row'; extra.className = 'settings-row focusable'; extra.setAttribute('data-focus', '');
    first.closest('section').after(extra);
    box(first, 200, 200, 800, 64);
    box(extra, 200, 300, 800, 64);
    expect(document.activeElement).toBe(first);
    press('ArrowDown');
    expect(document.activeElement).toBe(extra);
    press('ArrowDown');
    expect(document.activeElement).toBe(extra);
    press('ArrowUp');
    expect(document.activeElement).toBe(first);
  });
});
