import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useRepick } from '../../lib/player/repick';

// A pick that showed a frame went back, and
// picking it again played the same url. Now a second pick asks the provider
// for a fresh url first; the same url back says so and stays.
const GD = { id: 'gdmirror-1', provider: 'gdmirror', masterUrl: 'https://b/m.m3u8' };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
function setup(found) {
  const fetchRows = vi.fn(async () => found);
  const apply = vi.fn();
  const stay = vi.fn();
  const { result } = renderHook(() => useRepick({ fetchRows, apply, stay, currentId: () => 'atlantic-0' }));
  return { r: result.current, fetchRows, apply, stay };
}

describe('a pick that went back', () => {
  it('a row that never went back is not held', () => {
    const { r, fetchRows } = setup([]);
    expect(r.tryPick(GD)).toBe(false);
    expect(fetchRows).not.toHaveBeenCalled();
  });

  it('picked again: the same url back stays on the current row', async () => {
    const { r, fetchRows, apply, stay } = setup([{ ...GD }]);
    r.noteBack(GD);
    expect(r.tryPick(GD)).toBe(true);
    await flush();
    expect(fetchRows).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    expect(stay).toHaveBeenCalledWith(GD);
  });

  it('picked again: a fresh url plays', async () => {
    const fresh = { ...GD, masterUrl: 'https://b/m.m3u8?exp=2' };
    const { r, apply, stay } = setup([fresh]);
    r.noteBack(GD);
    r.tryPick(GD);
    await flush();
    expect(apply).toHaveBeenCalledWith(GD, fresh);
    expect(stay).not.toHaveBeenCalled();
  });

  it('no answer from the provider stays too', async () => {
    const { r, stay } = setup(null);
    r.noteBack(GD);
    r.tryPick(GD);
    await flush();
    expect(stay).toHaveBeenCalledWith(GD);
  });

  it('a new title forgets it', () => {
    const { r } = setup([]);
    r.noteBack(GD);
    r.reset();
    expect(r.tryPick(GD)).toBe(false);
  });
});
