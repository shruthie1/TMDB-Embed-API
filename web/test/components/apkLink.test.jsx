// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { showApkLink, APK_LATEST_PATH, APK_LINK_TEXT } from '../../components/PrefsPicker';

vi.mock('next/navigation', () => ({ useRouter: () => ({ back() {}, push() {} }), usePathname: () => '/settings' }));
vi.mock('next/link', () => ({ default: ({ children, ...p }) => <a {...p}>{children}</a> }));

import SettingsPage from '../../app/settings/page';

/** Settings > App links the latest APK on Android only (routes/appUpdate.js). */
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/131 Safari/537.36';

function withUa(ua) { vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua); }

describe('Android APK link', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

  it('renders on an Android phone, pointing at the latest APK', () => {
    withUa(ANDROID);
    render(<SettingsPage />);
    const a = screen.getByRole('link', { name: new RegExp(`^${APK_LINK_TEXT}`) });
    expect(a.getAttribute('href')).toBe('/api/app/apk/latest');
    expect(APK_LATEST_PATH).toBe('/api/app/apk/latest');
    expect(APK_LINK_TEXT).toBe('Get the Android app');
    expect(a.hasAttribute('download')).toBe(true);
  });

  it('is hidden on iOS and desktop', () => {
    for (const ua of [IPHONE, DESKTOP]) {
      withUa(ua);
      render(<SettingsPage />);
      expect(screen.queryByRole('link', { name: new RegExp(`^${APK_LINK_TEXT}`) })).toBeNull();
      cleanup(); vi.restoreAllMocks();
    }
  });

  it('is hidden in TV mode, and the rule is Android-only', () => {
    withUa(ANDROID);
    localStorage.setItem('chitram.tv', JSON.stringify({ v: '1', until: Date.now() + 3600e3 }));
    render(<SettingsPage />);
    expect(screen.queryByRole('link', { name: new RegExp(`^${APK_LINK_TEXT}`) })).toBeNull();
    expect(showApkLink(ANDROID, false)).toBe(true);
    expect(showApkLink(ANDROID, true)).toBe(false);
    expect(showApkLink(IPHONE, false)).toBe(false);
    expect(showApkLink(DESKTOP, false)).toBe(false);
    expect(showApkLink('', false)).toBe(false);
  });

  it('the web app forwards /api/app/* to the API', () => {
    const cfg = readFileSync(join(process.cwd(), 'next.config.mjs'), 'utf8');
    expect(cfg).toMatch(/source: '\/api\/app\/:path\*',\s*destination: `\$\{origin\}\/api\/app\/:path\*`/);
  });
});
