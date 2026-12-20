import { describe, it, expect } from 'vitest';
import { tvPlayerKey, tvPlayerBack } from '../lib/tvKeys';
import { HIDE_TV_MS, HIDE_MS } from '../lib/player/useControlVisibility';
import { PLAYER_UI } from '../lib/player/playerUi';

// The TV remote model in docs/diagnostics/2026-12-20-player-redesign.md.
describe('TV remote, controls hidden', () => {
  const hidden = { controlsVisible: false, focusInBar: false };
  it('Left and Right seek and never move focus', () => {
    expect(tvPlayerKey({ ...hidden, key: 'ArrowLeft' })).toBe('rewind');
    expect(tvPlayerKey({ ...hidden, key: 'ArrowRight' })).toBe('forward');
  });
  it('OK toggles play', () => {
    expect(tvPlayerKey({ ...hidden, key: 'Enter' })).toBe('toggle');
    expect(tvPlayerKey({ ...hidden, key: ' ' })).toBe('toggle');
  });
  it('Up and Down bring the bar up on Play', () => {
    expect(tvPlayerKey({ ...hidden, key: 'ArrowUp' })).toBe('enter-bar');
    expect(tvPlayerKey({ ...hidden, key: 'ArrowDown' })).toBe('enter-bar');
  });
  it('focus left on a faded control still seeks', () => {
    expect(tvPlayerKey({ controlsVisible: false, focusInBar: true, key: 'ArrowLeft' })).toBe('rewind');
  });
});

describe('TV remote, controls visible', () => {
  it('keys in the bar belong to the bar', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter']) {
      expect(tvPlayerKey({ controlsVisible: true, focusInBar: true, key })).toBeNull();
    }
  });
});

describe('TV remote, Back', () => {
  it('closes an open panel first', () => {
    expect(tvPlayerBack({ menuOpen: true, controlsVisible: true })).toBe('close-menu');
  });
  it('then hides visible controls', () => {
    expect(tvPlayerBack({ menuOpen: false, controlsVisible: true })).toBe('hide-controls');
  });
  it('then leaves the player, one press, no confirm', () => {
    expect(tvPlayerBack({ menuOpen: false, controlsVisible: false })).toBe('exit');
  });
});

describe('auto-hide', () => {
  it('is about 5 s on TV in v2, unchanged otherwise', () => {
    expect(HIDE_TV_MS).toBe(PLAYER_UI === 'v2' ? 5000 : 7000);
    expect(HIDE_MS).toBe(4000);
  });
});
