import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { toSource } from '../../lib/backend';
import { languageName } from '../../lib/subtitles';
import om from '../fixtures/player-preview/om.json';
import hub from '../fixtures/player-audio/om-hubcloud-tracks.json';

// Bug (2026-12-21, O.M 1384528): picking Hindi made the bar read
// "Audio language: Default". HubCloud carries every language twice (5.1 and
// stereo). The language menu keyed options by name and kept the LAST track id
// per language, while pickLanguage selects the FIRST matching track, so the
// playing id matched no row. Rule 1: never lose the audio language.

window.matchMedia = (q) => ({
  matches: false, media: q,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
});
vi.mock('../../components/Icon', () => ({ default: () => null }));
const { default: PlayerControls } = await import('../../components/PlayerControls');
const { default: TvBar } = await import('../../components/player/TvBar');

afterEach(cleanup);

const SOURCES = om.rows.map(toSource).filter(Boolean);
const HUB = SOURCES.find((s) => s.provider === 'hubcloud');
// Exactly what useHls builds from hls.audioTracks for this master.
const TRACKS = hub.hlsAudioRenditions.map((t, i) => ({
  id: i, tagged: true, name: languageName(t.lang) || t.name, lang: t.lang,
}));
const at = (lang, channels) => hub.hlsAudioRenditions.findIndex((t) => t.lang === lang && t.channels === channels);

function mount({ row = HUB, tracks = TRACKS, currentAudio = 0, wantLang } = {}) {
  const video = document.createElement('video');
  Object.defineProperty(video, 'duration', { value: 6000, configurable: true });
  const view = render(
    <PlayerControls videoRef={{ current: video }} title="O.M" visible
                    sources={SOURCES} audioSources={SOURCES}
                    currentSource={row.provider} currentSourceId={row.id}
                    levels={[]} currentLevel={-1} subs={[]} currentSub={null}
                    audioTracks={tracks} currentAudio={currentAudio} wantLang={wantLang}
                    onPickLanguage={vi.fn()} onPickSource={vi.fn()} />,
  );
  const button = view.container.querySelector('[aria-label^="Audio"]');
  return { view, button };
}
const checked = (view) => [...view.container.querySelectorAll('.pmenu-item.on')].map((r) => r.textContent);

describe('audio label on the real O.M HubCloud track list', () => {
  it('fixture: every language twice, 10 tracks', () => {
    expect(HUB).toBeTruthy();
    expect(TRACKS).toHaveLength(10);
    expect(at('hi', '6')).toBe(0);
    expect(at('hi', '2')).toBe(5);
  });

  it.each([
    ['Hindi 5.1 (the track pickLanguage selects)', 'hi', '6', 'Hindi'],
    ['Hindi stereo', 'hi', '2', 'Hindi'],
    ['Telugu 5.1', 'te', '6', 'Telugu'],
    ['Telugu stereo', 'te', '2', 'Telugu'],
  ])('%s: bar and the Audio panel check name the language', (_n, lang, ch, want) => {
    const { view, button } = mount({ currentAudio: at(lang, ch) });
    expect(button.getAttribute('aria-label')).toMatch(new RegExp(`^Audio language: ${want}\\.`));
    expect(within(button).getByText(want)).toBeTruthy();
    fireEvent.click(button);
    expect(checked(view)).toEqual([expect.stringMatching(new RegExp(`^${want}`))]);
  });
});

describe('fallbacks when the stream has no language tag', () => {
  const MULTI = { ...HUB, id: 'multi-untagged', provider: 'multimovies', audio: [], languages: ['Telugu', 'Hindi', 'Tamil'] };
  const sources = [...SOURCES, MULTI];
  const untagged = [{ id: 0, name: 'Audio', lang: null }, { id: 1, name: 'Audio 2', lang: null }];
  function mountUntagged(props) {
    const video = document.createElement('video');
    return render(
      <PlayerControls videoRef={{ current: video }} title="O.M" visible
                      sources={sources} audioSources={sources}
                      currentSource="multimovies" currentSourceId="multi-untagged"
                      levels={[]} currentLevel={-1} subs={[]} currentSub={null}
                      onPickLanguage={vi.fn()} onPickSource={vi.fn()} {...props} />,
    ).container.querySelector('[aria-label^="Audio"]').getAttribute('aria-label');
  }

  it('no tracks reported: the language the viewer picked', () => {
    expect(mountUntagged({ audioTracks: [], currentAudio: null, wantLang: 'Hindi' })).toMatch(/^Audio language: Hindi\./);
  });

  it('a picked language the row does not list is not shown', () => {
    expect(mountUntagged({ audioTracks: [], currentAudio: null, wantLang: 'Kannada' })).toMatch(/^Audio language: Default\./);
  });

  it('nothing known at all: Default', () => {
    expect(mountUntagged({ audioTracks: [], currentAudio: null })).toMatch(/^Audio language: Default\./);
  });

  it('a row with one known language names it', () => {
    const solo = { ...MULTI, id: 'solo', languages: ['Tamil'] };
    const video = document.createElement('video');
    const label = render(
      <PlayerControls videoRef={{ current: video }} title="O.M" visible
                      sources={[...SOURCES, solo]} audioSources={[...SOURCES, solo]}
                      currentSource="multimovies" currentSourceId="solo"
                      levels={[]} currentLevel={-1} subs={[]} currentSub={null}
                      audioTracks={[]} currentAudio={null}
                      onPickLanguage={vi.fn()} onPickSource={vi.fn()} />,
    ).container.querySelector('[aria-label^="Audio"]').getAttribute('aria-label');
    expect(label).toMatch(/^Audio language: Tamil\./);
  });

  it('several untagged tracks: picked language, row lists it', () => {
    expect(mountUntagged({ audioTracks: untagged, currentAudio: 0, wantLang: 'Hindi' })).toMatch(/^Audio language: Hindi\./);
  });
});

describe('Fire TV native bar (TvBar) on the same track list', () => {
  it('marks Hindi when the Hindi 5.1 track plays', () => {
    const { container } = render(
      <TvBar sources={SOURCES} currentSource="hubcloud" currentSourceId={HUB.id}
             audioTracks={TRACKS} currentAudio={at('hi', '6')}
             onPickLanguage={vi.fn()} audioSources={SOURCES} />,
    );
    const k = [...container.querySelectorAll('.tvbar-k')].find((el) => el.textContent.trim() === 'Audio');
    const pressed = [...k.parentElement.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent);
    expect(pressed).toEqual(['Hindi']);
  });
});
