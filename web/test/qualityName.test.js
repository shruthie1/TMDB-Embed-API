import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { qualityName } from '../lib/player/qualityName';

describe('qualityName', () => {
  // The same cases run in the APK: PlayerMenuLayoutTest.qualityNamesFollowTheWidthOfAWideFilm
  it.each([
    [1920, 820, '1080p'], [1920, 804, '1080p'], [1280, 536, '720p'], [854, 356, '480p'], [848, 352, '480p'],
    [1920, 1080, '1080p'], [1718, 720, '720p'], [1440, 1080, '1080p'], [3840, 1600, '2160p'],
    [1000, 420, '420p'], [0, 820, '820p'], [720, 1280, '1280p'], [1920, 0, ''],
  ])('%ix%i is %s', (w, h, name) => expect(qualityName(w, h)).toBe(name));

  it('names the menu and the Auto badge', () => {
    const src = fs.readFileSync(new URL('../lib/player/useHls.js', import.meta.url), 'utf8');
    expect(src.match(/qualityName\(l\.width, l\.height\)/g)).toHaveLength(2);
    expect(src).not.toMatch(/\$\{(l\.height|decoded|vh)\}p/);
  });
});
