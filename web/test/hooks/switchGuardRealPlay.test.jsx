import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSwitchGuard } from '../../lib/player/useSwitchGuard';
import { PLAY_RESET_MS } from '../../lib/player/switchRules';

// A hand pick keeps its way back until it really played (the app's
// PLAY_RESET_MS), not until one frame: one `playing` event used to land it
// (Player.jsx switch watchdog and loadeddata), so a pick that stalled a second
// later went to another server instead of back to what the viewer watched.
const PREV = { id: 'CastleTV-0', provider: 'CastleTV', masterUrl: 'https://vm/a.m3u8', at: 600 };
function setup() {
  const revert = vi.fn();
  const onRevert = vi.fn();
  const { result } = renderHook(() => useSwitchGuard({ revert, onRevert }));
  return { g: result.current, revert, onRevert };
}

describe('switch guard keeps the way back until real play', () => {
  it('a first frame does not drop it; a stall right after goes back', () => {
    const { g, revert, onRevert } = setup();
    const PICK = { id: 'HubCloud-0', provider: 'HubCloud', masterUrl: 'https://h/m.m3u8' };
    act(() => { g.begin(PREV, 'HubCloud', PICK); g.landed(); g.played(PLAY_RESET_MS - 500); });
    expect(g.isPending()).toBe(true);
    expect(g.fail()).toBe(true);
    // The picked row is handed back, so a second pick asks for a fresh url (repick.js).
    expect(revert).toHaveBeenCalledWith(PREV, PICK);
    expect(onRevert).toHaveBeenCalledWith('HubCloud stopped. Back on CastleTV.');
  });

  it('after 5 s of real play the pick stands', () => {
    const { g, revert } = setup();
    act(() => { g.begin(PREV, 'HubCloud'); g.landed(); g.played(PLAY_RESET_MS); });
    expect(g.fail()).toBe(false);
    expect(revert).not.toHaveBeenCalled();
  });

  it('play of the old stream before the pick has a frame does not count', () => {
    const { g } = setup();
    act(() => { g.begin(PREV, 'HubCloud'); g.played(PLAY_RESET_MS * 3); });
    expect(g.isPending()).toBe(true);
  });

  it('a pick that never framed says it did not load, as before', () => {
    const { g, onRevert } = setup();
    act(() => { g.begin(PREV, 'HubCloud'); });
    g.fail();
    expect(onRevert).toHaveBeenCalledWith('HubCloud did not load. Back on CastleTV.');
  });

  it('drop() ends it at once (an automatic advance replaces the way back)', () => {
    const { g } = setup();
    act(() => { g.begin(PREV, 'HubCloud'); g.drop(); });
    expect(g.fail()).toBe(false);
  });
});
