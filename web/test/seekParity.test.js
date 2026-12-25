import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as rules from '../lib/player/seekPreviewRules';
import { SCRUB_SETTLE_MS } from '../lib/player/tvScrub';

// Seek previews and the TV hold rule are the same on web and APK.
const kt = (f) => readFileSync(new URL(`../../android/app/src/main/java/com/chitram/app/player/${f}`, import.meta.url), 'utf8');
const value = (src, name) => Number(src.match(new RegExp(`const val ${name} = ([\\d_]+)L?`))?.[1].replace(/_/g, ''));

describe('seek constants match the APK', () => {
  it.each(['PREVIEW_BUCKET_S', 'PREVIEW_REST_MS', 'PREVIEW_MIN_AHEAD_S', 'PREVIEW_CACHE', 'THUMB_MATCH_S', 'GRAB_GAP_MS'])('%s', (name) => {
    expect(rules[name]).toBeGreaterThan(0);
    expect(value(kt('SeekPreviewRules.kt'), name)).toBe(rules[name]);
  });
  it('SCRUB_SETTLE_MS', () => { expect(value(kt('PlayerRemote.kt'), 'SCRUB_SETTLE_MS')).toBe(SCRUB_SETTLE_MS); });
});
