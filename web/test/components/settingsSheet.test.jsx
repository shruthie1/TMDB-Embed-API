import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

// Repro for the prod report (2026-12-19): on desktop the Settings sheet opened
// with a title and a close button and NOTHING else. The sheet's only desktop
// content was the Subtitles group, gated on subs.length > 0, so a title with no
// English subtitles (or one whose list was still loading or failed) gave an
// empty body. Source: Vidout, one HLS variant, Telugu audio.
vi.mock('../../components/Icon', () => ({ default: () => null }));

let isCompact = false;
window.matchMedia = (q) => ({
  matches: isCompact, media: q,
  addEventListener() {}, removeEventListener() {},
  addListener() {}, removeListener() {},
});

const { default: PlayerControls } = await import('../../components/PlayerControls');

const vidout = {
  id: 'vidout-0', provider: 'Vidout', type: 'hls', quality: 'Auto',
  languages: ['Telugu'], url: 'https://example.invalid/master.m3u8',
};

// The sheet is a drill-down: the top level lists entries (Quality, Speed,
// Subtitles), and each entry opens its own list.
function openSettings(props = {}, level = null) {
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 6000, configurable: true });
  const videoRef = { current: video };
  const utils = render(
    <PlayerControls videoRef={videoRef} title="Vidout title" visible
                    sources={[vidout]} currentSource={vidout} currentSourceId="vidout-0"
                    levels={[{ height: 720, bitrate: 2_000_000 }]} currentLevel={0}
                    audioTracks={[{ id: 0, name: 'Telugu', lang: 'te' }]} currentAudio={0}
                    playingLanguages={['Telugu']}
                    subs={[]} {...props} />,
  );
  fireEvent.click(utils.getByLabelText('Settings'));
  if (level) fireEvent.click(utils.container.querySelector(`.pmenu-sheet [aria-label^="${level}:"]`));
  const body = utils.container.querySelector('.pmenu-sheet-body');
  return { ...utils, body, video };
}

beforeEach(() => { isCompact = false; });
afterEach(cleanup);

describe('Settings sheet is never empty', () => {
  it('desktop, Vidout single variant, no subtitles: the body has content', () => {
    const { body } = openSettings();
    expect(body).toBeTruthy();
    expect(body.textContent.trim()).not.toBe('');
    expect(body.querySelectorAll('button').length).toBeGreaterThan(0);
  });

  it('always offers playback speed, with Normal ticked, and a pick sets the rate', () => {
    const { body, getByText, video } = openSettings({}, 'Speed');
    expect(body.textContent).toContain('Normal');
    const normal = getByText('Normal').closest('button');
    expect(normal.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(getByText('1.5x').closest('button'));
    expect(video.playbackRate).toBe(1.5);
  });

  it('shows the Subtitles group with a reason when there is nothing to pick', () => {
    const { body, container } = openSettings({ subStatus: 'empty' }, 'Subtitles');
    expect(container.querySelector('.pmenu-heading').textContent).toBe('Subtitles');
    expect(body.textContent).toContain('No English subtitles found for this title');
  });

  it('says subtitles are loading while the list is still on its way', () => {
    const { body } = openSettings({ subStatus: 'loading' }, 'Subtitles');
    expect(body.textContent).toContain('Looking for subtitles');
  });

  it('says the list failed when the fetch failed', () => {
    const { body } = openSettings({ subStatus: 'error' }, 'Subtitles');
    expect(body.textContent).toContain('Subtitles could not be loaded');
  });

  it('still lists real subtitles with Off when they exist', () => {
    const { body } = openSettings({ subs: [{ id: 's1', name: 'English' }], subStatus: 'ok' }, 'Subtitles');
    expect(body.textContent).toContain('Off');
    expect(body.textContent).toContain('English');
    expect(body.textContent).not.toContain('No English subtitles');
  });

  it('leaves the audio chip reading Telugu', () => {
    const { container } = openSettings();
    const bar = container.querySelector('.pctl-row');
    expect(bar.textContent).toContain('Telugu');
  });
});
