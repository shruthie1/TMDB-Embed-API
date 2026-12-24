import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fatalFromOldSource } from '../lib/player/fatalPolicy';

// Review 2026-12-24: after the start hedge switches rows, the old head's hls
// instance lives until teardown. A fatal from it must not blame the new row.
describe('fatalFromOldSource', () => {
  it('a fatal from a stream that is no longer current is old', () => {
    expect(fatalFromOldSource({ id: 'Head-0' }, 'Win-2')).toBe(true);
  });
  it('the current stream, or no stream named, is not old', () => {
    expect(fatalFromOldSource({ id: 'Win-2' }, 'Win-2')).toBe(false);
    expect(fatalFromOldSource(null, 'Win-2')).toBe(false);
    expect(fatalFromOldSource({ id: 'Win-2' }, null)).toBe(false);
  });
  it('Player.onFatal drops an old-source fatal before anything is blamed', () => {
    const src = readFileSync(fileURLToPath(new URL('../components/Player.jsx', import.meta.url)), 'utf8');
    const body = src.slice(src.indexOf('const onFatal = useCallback('), src.indexOf('const onFatal = useCallback(') + 600);
    expect(body).toMatch(/const onFatal = useCallback\(\(data, hls, src\) => \{/);
    const guard = body.indexOf('fatalFromOldSource(src, currentSourceIdRef.current)');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(body.indexOf('failSwitchRef') === -1 ? Infinity : body.indexOf('failSwitchRef'));
    expect(guard).toBeLessThan(body.indexOf('addAudioJourney.deviceFailed'));
  });
});
