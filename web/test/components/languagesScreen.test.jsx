import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { PREFS_EVENT, getPrefs, effectiveLangs } from '../../lib/prefs';

const router = { back: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/settings/languages' }));
vi.mock('next/link', () => ({ default: ({ children, ...p }) => <a {...p}>{children}</a> }));

import LanguagesPage from '../../app/settings/languages/page';

/**
 * The languages picker as the inner Settings screen "Languages" (was a
 * dialog behind the Languages tab). Same stored data, same rules: every
 * language with Telugu first when nothing is saved, saved in the fixed order,
 * Save needs one language, Cancel keeps the saved choice.
 */
const chip = (name) => screen.getByRole('button', { name: new RegExp(`^${name}`) });
const ALL = ['Telugu', 'Tamil', 'Hindi', 'Malayalam', 'Kannada', 'English'];

beforeEach(() => {
  localStorage.clear();
  router.back.mockReset(); router.push.mockReset();
  Object.defineProperty(window.history, 'length', { configurable: true, value: 3 });
});
afterEach(() => { cleanup(); document.documentElement.removeAttribute('data-tv'); });

describe('Languages screen', () => {
  it('is titled Languages, with every language selected on a first visit, Telugu first', () => {
    render(<LanguagesPage />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Languages');
    for (const l of ALL) expect(chip(l).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('6 selected')).toBeTruthy();
    expect([...document.querySelectorAll('.lang-opt')][0].textContent).toMatch(/^Telugu/);
    expect(localStorage.getItem('chitram:prefs:v1')).toBeNull();
    expect(effectiveLangs(getPrefs())).toEqual(['te', 'ta', 'hi', 'ml', 'kn', 'en']);
    // Not a dialog any more: a screen in the page.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('an old empty (Skip) choice also opens with every language selected', () => {
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: [] }));
    render(<LanguagesPage />);
    for (const l of ALL) expect(chip(l).getAttribute('aria-pressed')).toBe('true');
  });

  it('saves the fixed order (Telugu first, not tap order), fires the refresh event and returns to Settings', () => {
    const seen = [];
    const onSave = (e) => seen.push(e.detail);
    window.addEventListener(PREFS_EVENT, onSave);
    render(<LanguagesPage />);
    for (const l of ALL) fireEvent.click(chip(l));  // clear all
    expect(screen.getByRole('button', { name: 'Save' }).disabled).toBe(true);
    expect(screen.getByText('Pick at least one language')).toBeTruthy();
    fireEvent.click(chip('Hindi'));
    fireEvent.click(chip('Telugu'));
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    window.removeEventListener(PREFS_EVENT, onSave);
    expect(JSON.parse(localStorage.getItem('chitram:prefs:v1'))).toEqual({ langs: ['te', 'hi'], v: 2 });
    expect(seen.at(-1).langs).toEqual(['te', 'hi']);
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('Cancel, Back and Escape keep the saved choice', () => {
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['ta'] }));
    render(<LanguagesPage />);
    expect(chip('Tamil').getAttribute('aria-pressed')).toBe('true');
    expect(chip('Telugu').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(chip('Hindi'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(router.back).toHaveBeenCalledTimes(3);
    expect(JSON.parse(localStorage.getItem('chitram:prefs:v1'))).toEqual({ langs: ['ta'] });
  });

  it('opened straight from a link (no history) goes to Settings, not out of the app', () => {
    Object.defineProperty(window.history, 'length', { configurable: true, value: 1 });
    render(<LanguagesPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(router.push).toHaveBeenCalledWith('/settings');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('focus never toggles a tile', () => {
    localStorage.setItem('chitram:prefs:v1', JSON.stringify({ langs: ['te'] }));
    render(<LanguagesPage />);
    const hi = chip('Hindi');
    act(() => { hi.focus(); });
    expect(hi.className).not.toMatch(/\bon\b/);
    fireEvent.click(hi);
    expect(hi.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('2 selected')).toBeTruthy();
  });

  it('on a TV the first tile takes focus', () => {
    localStorage.setItem('chitram.tv', JSON.stringify({ v: '1', until: Date.now() + 3600e3 }));
    render(<LanguagesPage />);
    expect(document.activeElement).toBe(chip('Telugu'));
  });
});
