import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, cleanup } from '@testing-library/react';
import VideoMenu, { streamCount } from '../../components/player/VideoMenu';

vi.mock('../../components/Icon', () => ({ default: () => null }));
window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const { default: PlayerControls } = await import('../../components/PlayerControls');
afterEach(cleanup);

describe('APK sheet wording', () => {
  it('pluralises streams', () => {
    expect(streamCount(1)).toBe('1 stream');
    expect(streamCount(3)).toBe('3 streams');
  });
  it('re-tapping the playing row only closes the sheet (A2)', () => {
    const pick = vi.fn(), toggle = vi.fn();
    const choices = [{ id: 'a', label: 'CastleTV', quality: '720p', source: { id: 'a', provider: 'CastleTV', languages: ['Telugu'] } },
      { id: 'b', label: 'CastleTV', quality: '480p', source: { id: 'b', provider: 'CastleTV', languages: ['Telugu'] } }];
    const view = render(<VideoMenu open choices={choices} currentId="a" onPick={pick} onToggle={toggle} />);
    fireEvent.click(view.getByRole('menuitemradio', { name: /CastleTV/ }));
    fireEvent.click(view.getAllByRole('menuitemradio')[0]);
    expect(pick).not.toHaveBeenCalled();
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});

describe('player Back on a drilled Server sheet (APK back())', () => {
  function setup(menuOpen) {
    const video = document.createElement('video');
    const onMenuChange = vi.fn();
    const sources = ['a', 'b'].map((id) => ({ id, provider: 'CastleTV', masterUrl: `http://x/${id}.m3u8`, languages: ['Telugu'] }));
    const el = (open) => <PlayerControls videoRef={{ current: video }} title="RRR" visible sources={sources} currentSource="CastleTV"
      levels={[]} currentLevel={-1} subs={[]} currentSub={null} audioTracks={[]} currentAudio={null}
      onMenuChange={onMenuChange} menuOpen={open} />;
    const view = render(el(menuOpen));
    return { view, onMenuChange, rerender: (open) => view.rerender(el(open)) };
  }
  it('goes up to the server list first, then closes', () => {
    const { view, onMenuChange, rerender } = setup(true);
    // Server lives in Settings (the bar has Audio, Subtitles, Settings).
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    fireEvent.click(view.container.querySelector('[aria-label^="Server"]'));
    fireEvent.click(view.getByRole('menuitemradio', { name: /CastleTV/ }));
    expect(view.getByRole('menu', { name: 'CastleTV' })).toBeTruthy();
    rerender(false);                       // Player.jsx Back clears its flag
    expect(view.getByRole('menu', { name: 'Server' })).toBeTruthy();
    expect(onMenuChange).toHaveBeenLastCalledWith(true);
    rerender(true);
    // Rows still respond after going up: drill again, then back out.
    fireEvent.click(view.getByRole('menuitemradio', { name: /CastleTV/ }));
    expect(view.getAllByRole('menuitemradio')).toHaveLength(2);
    fireEvent.click(view.getByRole('button', { name: 'Back to servers' }));
    expect(view.getByRole('menu', { name: 'Server' })).toBeTruthy();
    rerender(false);
    expect(view.queryByRole('menu')).toBeNull();
  });
});
