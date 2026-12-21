// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrefsModal, showApkLink, APK_LATEST_PATH, APK_LINK_TEXT } from '../../components/PrefsPicker';

/** The languages dialog links the latest APK on Android only (routes/appUpdate.js). */
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/131 Safari/537.36';

function withUa(ua) { vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(ua); }

describe('Android APK link', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); document.documentElement.removeAttribute('data-tv'); });

  it('renders on an Android phone, pointing at the latest APK', () => {
    withUa(ANDROID);
    render(<PrefsModal open onClose={() => {}} />);
    const a = screen.getByRole('link', { name: APK_LINK_TEXT });
    expect(a.getAttribute('href')).toBe('/api/app/apk/latest');
    expect(APK_LATEST_PATH).toBe('/api/app/apk/latest');
    expect(a.hasAttribute('download')).toBe(true);
  });

  it('is hidden on iOS and desktop', () => {
    for (const ua of [IPHONE, DESKTOP]) {
      withUa(ua);
      render(<PrefsModal open onClose={() => {}} />);
      expect(screen.queryByRole('link', { name: APK_LINK_TEXT })).toBeNull();
      cleanup(); vi.restoreAllMocks();
    }
  });

  it('is hidden in TV mode, and the rule is Android-only', () => {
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
