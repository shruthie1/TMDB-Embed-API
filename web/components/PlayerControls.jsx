'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon';
import { NO_WVC_HASH } from '../lib/cast';
import { audioLanguageKey, languageSourceIndex } from '../lib/player/languageSources';
import MenuRow from './player/MenuRow';
import QualityMenu from './player/QualityMenu';
import AudioMenu from './player/AudioMenu';
import VideoMenu from './player/VideoMenu';
import { SheetScrim, useAnchoredSheet } from './player/popover';
import { audioOptions } from '../lib/player/audioOptions';
import { videoChoices, audioChoices, pairingFor, videoIdOf } from '../lib/player/trackChoices';
import { SIZES } from '../lib/subtitles';
import { toggleFullscreen } from '../lib/player/useRotateFullscreen';
import { addAudioLanguages } from './player/addAudioJourney';
import { cueAt, tileStyle, previewBox } from '../lib/player/seekThumbs';
import { useSeekThumbnails } from '../lib/player/useSeekThumbnails';
import { seekStepSecs, SEEK_REPEAT_MS } from '../lib/tvKeys';

// How long the settings sheet stays open with no interaction; any action
// inside it restarts the clock. 3s was too short everywhere: a remote needs
// longer to read a row and press Down, and on a phone a tap after 3s landed on
// the video because the sheet had already closed under the thumb.
const SHEET_IDLE_MS = 10000;
const SHEET_IDLE_TV_MS = 10000;

/**
 * Idle close in ms, or null for none. A touch screen (coarse pointer) keeps a
 * picker open until the viewer closes it: a tap outside does that already,
 * and a timed close only turned slow taps into taps on the picture (W1).
 */
export function sheetIdleMs({ tv, coarse }) {
  if (tv) return SHEET_IDLE_TV_MS;
  return coarse ? null : SHEET_IDLE_MS;
}

const fmt = (s) => {
  if (!Number.isFinite(s)) return '0:00';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
           : `${m}:${String(sec).padStart(2, '0')}`;
};


// The selectable row moved to components/player/MenuRow.jsx so the settings
// sheet and the standalone quality/audio menus share one implementation.
const Row = MenuRow;

/** Remote scrub: ms after the last key before the seek happens. */
export const SCRUB_SETTLE_MS = 700;
/**
 * Seconds one remote scrub step moves, by how many steps this scrub has
 * taken. A tap moves 10s; holding the key speeds up to 2 minutes a step.
 */

export function sourceMeta(source) {
  const bits = [source.best];
  // Languages FIRST: on a multi-language Indian release the provider often
  // returns several streams and every row then reads just "CastleTV", with no
  // way to tell the Telugu one from the Kannada one without picking blind
  // (measured on 1511417: 4 identical CastleTV rows). `best`/`codecs` come
  // from capability probing, which is opt-in and usually absent, so without
  // this the meta line is empty for most rows.
  const langs = Array.isArray(source.languages) ? source.languages.filter(Boolean) : [];
  if (langs.length) bits.push(langs.length > 3 ? `${langs.slice(0, 3).join(', ')} +${langs.length - 3}` : langs.join(', '));
  const video = source.codecs?.video;
  if (video) bits.push(video);
  const audio = source.audioTracks?.length || 0;
  if (audio > 1) bits.push(`${audio} audio`);
  // Quality disambiguates same-provider rows that differ only by rung
  // (CastleTV returns 720p and 480p of the same file).
  if (!source.best && source.quality && source.quality !== 'Auto') bits.push(source.quality);
  return bits.filter(Boolean).join(' · ');
}

/**
 * Source and subtitle settings.
 *
 * Quality and audio USED to live here as groups three and five. They are the
 * two settings people actually reach for mid-playback - resolution on a weak
 * line, language on a multi-audio Indian release - and burying them cost a tap
 * to open, a scroll past the other groups, and a second tap, with no way to
 * see the current value without opening the sheet at all. Both now have their
 * own button in the control row (QualityMenu, AudioMenu) showing the active
 * value on the face.
 *
 * What is left is the subtitle track plus its size and timing. The provider
 * list moved out to its own "Servers" control on 2026-09-22, so this sheet no
 * longer duplicates it.
 */
const FITS = [['width', 'Fit width'], ['contain', 'Fit whole'], ['cover', 'Fill screen'], ['fill', 'Stretch']];

/**
 * Playback speed. The one setting every stream supports, so the sheet always
 * has something to offer. Before 2026-12-19 a desktop title with no English
 * subtitles opened a sheet with a title, a close button and an empty body.
 */
export const SPEEDS = [[0.5, '0.5x'], [0.75, '0.75x'], [1, 'Normal'], [1.25, '1.25x'], [1.5, '1.5x'], [2, '2x']];

/** Why the Subtitles group has nothing to pick, by useSubtitles listStatus. */
export function subsReason(status) {
  if (status === 'loading') return 'Looking for subtitles…';
  if (status === 'error') return 'Subtitles could not be loaded.';
  if (status === 'none') return 'No subtitles for this title.';
  return 'No English subtitles found for this title.';
}

/**
 * Player v2 settings (2026-12-20, user feedback "no empty spaces"): a short
 * top menu, one row per setting showing its value, each opening a sub-list in
 * the same panel with a back arrow. Right on a row opens it; Left or Escape in
 * a sub-list goes up a level. Quality and Server reuse their own menus
 * (`subOpen`), shown in place of the top menu.
 */
const SUB_KEYS = new Set(['ArrowLeft', 'Escape', 'Backspace']);
function SettingsMenuV2({ subs, subStatus, currentSub, onPickSub, subLoading, subPrefs, onSubPrefs,
                          onClose, picks, subOpen, fit, onSetFit, speed, onSetSpeed, level, onLevel }) {
  const ref = useRef(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const root = ref.current;
      // A Quality or Server list focuses its own active row (PlayerMenu).
      if (!root || subOpen) return;
      // Top menu: the first entry. A sub-list: the checked row, else its first row.
      // A sub-list with no rows (no subtitles): its back arrow.
      (root.querySelector('.pmenu-sheet-body [aria-checked="true"]') || root.querySelector('.pmenu-sheet-body :is(.pctl-pick-btn, .pmenu-item, button)')
        || root.querySelector('[aria-label="Back to settings"]'))
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [level, subOpen]);
  const speedLabel = (SPEEDS.find(([r]) => r === speed) || [1, 'Normal'])[1];
  const subLabel = currentSub ? (subs.find((t) => t.id === currentSub)?.name || 'On') : 'Off';
  const fitLabel = (FITS.find(([m]) => m === fit) || [fit, fit])[1];
  const head = (title, back) => (
    <div className="pmenu-sheet-head">
      {back
        ? <button className="icon-btn focusable" data-focus="" aria-label="Back to settings" onClick={() => onLevel(null)}><Icon name="back" size={18} /></button>
        : null}
      <span className="pmenu-heading">{title}</span>
      {!back && (
        <button className="icon-btn focusable" data-focus="" aria-label="Close settings" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      )}
    </div>
  );
  const entry = (key, icon, label, value) => (
    <button key={key} type="button" className="icon-btn pctl-pick-btn focusable" data-focus=""
            aria-label={`${label}: ${value}`} aria-haspopup="menu"
            onClick={() => onLevel(key)}
            onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); onLevel(key); } }}>
      <Icon name={icon} size={17} />
      <span className="pctl-pick-label">{label}</span>
      <span className="pctl-pick-badge">{value}</span>
      <Icon name="chevron" size={16} className="pctl-pick-chev" />
    </button>
  );
  const up = (e) => {
    if (!level || !SUB_KEYS.has(e.key)) return;
    if (e.key === 'Backspace' && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    e.preventDefault(); e.stopPropagation(); onLevel(null);
  };
  let body;
  if (subOpen) {
    body = <div className="pmenu-group sheet-picks sheet-sub">{picks}</div>;
  } else if (level === 'speed') {
    body = (<>{head('Speed', true)}<div className="pmenu-sheet-body">
      {SPEEDS.map(([rate, label]) => (
        <Row key={rate} label={label} selected={speed === rate} onClick={() => { onSetSpeed(rate); onLevel(null); }} />
      ))}</div></>);
  } else if (level === 'picture') {
    body = (<>{head('Picture', true)}<div className="pmenu-sheet-body">
      {FITS.map(([mode, label]) => (
        <Row key={mode} label={label} selected={fit === mode} onClick={() => { onSetFit(mode); onLevel(null); }} />
      ))}</div></>);
  } else if (level === 'subtitles') {
    body = (<>{head('Subtitles', true)}<div className="pmenu-sheet-body">
      {subs.length === 0 && <p className="pmenu-note" role="status">{subsReason(subStatus)}</p>}
      {subs.length > 0 && <Row label="Off" selected={!currentSub} onClick={() => onPickSub?.(null)} />}
      {subs.map((t) => (
        <Row key={t.id} label={t.name} selected={t.id === currentSub} loading={t.id === currentSub && subLoading}
             onClick={() => onPickSub?.(t.id)} />
      ))}
      {currentSub && (
        <div className="sub-settings">
          <div className="sub-set-row">
            <span className="sub-set-k">Text size</span>
            <div className="sub-seg" role="group" aria-label="Subtitle size">
              {SIZES.map((sz) => (
                <button key={sz.key} aria-pressed={subPrefs.scale === sz.key}
                        className={`sub-seg-btn focusable ${subPrefs.scale === sz.key ? 'on' : ''}`} data-focus=""
                        onClick={() => onSubPrefs?.({ scale: sz.key })}>{sz.label}</button>
              ))}
            </div>
          </div>
          <div className="sub-set-row sub-sync">
            <span className="sub-set-k">Timing</span>
            <div className="sub-sync-ctl">
              <button className="sub-step focusable" data-focus="" aria-label="Subtitles 0.5s earlier"
                      onClick={() => onSubPrefs?.({ offsetMs: subPrefs.offsetMs - 500 })}>−0.5s</button>
              <span className="sub-sync-val" aria-live="polite">
                {subPrefs.offsetMs === 0 ? 'In sync'
                  : `${subPrefs.offsetMs > 0 ? 'Later ' : 'Earlier '}${Math.abs(subPrefs.offsetMs / 1000).toFixed(1)}s`}
              </span>
              <button className="sub-step focusable" data-focus="" aria-label="Subtitles 0.5s later"
                      onClick={() => onSubPrefs?.({ offsetMs: subPrefs.offsetMs + 500 })}>+0.5s</button>
            </div>
          </div>
          {subPrefs.offsetMs !== 0 && (
            <button className="sub-reset focusable" data-focus="" onClick={() => onSubPrefs?.({ offsetMs: 0 })}>Reset timing</button>
          )}
        </div>
      )}
    </div></>);
  } else {
    body = (<>{head('Settings', false)}<div className="pmenu-sheet-body">
      <div className="pmenu-group sheet-picks"
           // Right on a › row opens it, Quality and Server included (their
           // trigger buttons belong to QualityMenu and VideoMenu).
           onKeyDown={(e) => {
             if (e.key !== 'ArrowRight' || !e.target.matches?.('[aria-haspopup]')) return;
             e.preventDefault(); e.stopPropagation(); e.target.click();
           }}>
        {picks}
        {onSetSpeed && entry('speed', 'clock', 'Speed', speedLabel)}
        {entry('subtitles', 'subtitles', 'Subtitles', subLabel)}
        {onSetFit && entry('picture', 'fit-width', 'Picture', fitLabel)}
      </div>
    </div></>);
  }
  return <div className="pmenu-v2" ref={ref} onKeyDownCapture={up}>{body}</div>;
}

function SettingsSheet({ subs, subStatus, currentSub, onPickSub, subLoading, subPrefs, onSubPrefs,
                          onClose, picks, fit, onSetFit, speed, onSetSpeed }) {
  return (
    <>
      <div className="pmenu-sheet-head">
        <span className="pmenu-heading"><Icon name="settings" size={18} />Settings</span>
        <button className="icon-btn focusable" data-focus="" aria-label="Close settings" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="pmenu-sheet-body">
      {/* The provider list used to live here. It moved out to its own
          "Servers" control in the row on 2026-09-22: with a dedicated button
          showing the provider and the best quality it supports, repeating the
          same list behind Settings was two places to change one thing, and
          the sheet is now just subtitles. */}

      {/* Phones: quality, server and audio live here, as rows that open their
          list in place, so the control row keeps one settings button. */}
      {picks && <div className="pmenu-group sheet-picks">{picks}</div>}

      {/* Phones: picture fit. The row drops the fit icon in compact mode to keep
          five buttons, so the choice lives here, named, with the current one
          ticked. Same labels as the TV bar. */}
      {onSetFit && (
        <div className="pmenu-group">
          <p className="pmenu-label">Picture</p>
          {FITS.map(([mode, label]) => (
            <Row key={mode} label={label} selected={fit === mode}
                 onClick={() => onSetFit(mode)} />
          ))}
        </div>
      )}

      {onSetSpeed && (
        <div className="pmenu-group">
          <p className="pmenu-label">Playback speed</p>
          {SPEEDS.map(([rate, label]) => (
            <Row key={rate} label={label} selected={speed === rate}
                 onClick={() => onSetSpeed(rate)} />
          ))}
        </div>
      )}

      {/* Always shown. With nothing to pick it says why (loading, none found,
          failed) instead of vanishing and leaving the sheet blank. */}
      {subs.length === 0 && (
        <div className="pmenu-group">
          <p className="pmenu-label">Subtitles</p>
          <p className="pmenu-note" role="status">{subsReason(subStatus)}</p>
        </div>
      )}

      {subs.length > 0 && (
        <div className="pmenu-group">
          <p className="pmenu-label">Subtitles</p>
          <Row label="Off" selected={!currentSub} onClick={() => onPickSub?.(null)} />
          {subs.map(t => (
            <Row key={t.id} label={t.name} selected={t.id === currentSub}
                 loading={t.id === currentSub && subLoading}
                 onClick={() => onPickSub?.(t.id)} />
          ))}
          {currentSub && (
            <div className="sub-settings">
              <div className="sub-set-row">
                <span className="sub-set-k">Text size</span>
                <div className="sub-seg" role="group" aria-label="Subtitle size">
                  {SIZES.map(sz => (
                    <button key={sz.key} aria-pressed={subPrefs.scale === sz.key}
                            className={`sub-seg-btn focusable ${subPrefs.scale === sz.key ? 'on' : ''}`} data-focus=""
                            onClick={() => onSubPrefs?.({ scale: sz.key })}>{sz.label}</button>
                  ))}
                </div>
              </div>

              <div className="sub-set-row sub-sync">
                <span className="sub-set-k">Timing</span>
                <div className="sub-sync-ctl">
                  {/* Named for what they DO. A bare -/+ says nothing about
                      which direction the subtitles move. */}
                  <button className="sub-step focusable" data-focus="" aria-label="Subtitles 0.5s earlier"
                          onClick={() => onSubPrefs?.({ offsetMs: subPrefs.offsetMs - 500 })}>
                    −0.5s
                  </button>
                  <span className="sub-sync-val" aria-live="polite">
                    {subPrefs.offsetMs === 0 ? 'In sync'
                      : `${subPrefs.offsetMs > 0 ? 'Later ' : 'Earlier '}${Math.abs(subPrefs.offsetMs / 1000).toFixed(1)}s`}
                  </span>
                  <button className="sub-step focusable" data-focus="" aria-label="Subtitles 0.5s later"
                          onClick={() => onSubPrefs?.({ offsetMs: subPrefs.offsetMs + 500 })}>
                    +0.5s
                  </button>
                </div>
              </div>
              {subPrefs.offsetMs !== 0 && (
                <button className="sub-reset focusable" data-focus=""
                        onClick={() => onSubPrefs?.({ offsetMs: 0 })}>Reset timing</button>
              )}
            </div>
          )}
        </div>
      )}
      </div>
    </>
  );
}

/**
 * Cast to a TV through Web Video Caster (lib/cast.js). Two taps on purpose:
 * preparing the cast master can take seconds (a pair is probed server-side),
 * and Chrome drops an intent:// navigation that no longer follows a tap. So
 * the first tap prepares, the second opens WVC from a real link.
 */
function CastButton({ prepare }) {
  const [st, setSt] = useState({ phase: 'idle' });
  // WVC not installed: Chrome's intent fallback brings the viewer back here
  // with #cast-no-wvc (lib/cast.js NO_WVC_HASH), never to the Play Store.
  useEffect(() => {
    const check = () => {
      if (window.location.hash !== `#${NO_WVC_HASH}`) return;
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', `${pathname}${search}`);
      setSt({ phase: 'missing' });
    };
    check();
    window.addEventListener('hashchange', check);
    return () => window.removeEventListener('hashchange', check);
  }, []);
  const start = async (e) => {
    e.stopPropagation();
    setSt({ phase: 'preparing' });
    try {
      const out = await prepare();
      setSt({ phase: 'ready', href: out.href, audio: out.audio || null });
    } catch (err) {
      setSt({ phase: 'error', reason: err?.message || 'cast failed' });
    }
  };
  const note = { fontSize: 12, marginRight: 8, maxWidth: '60vw', color: '#fff' };
  return (
    <span className="pctl-cast" style={{ display: 'inline-flex', alignItems: 'center' }}
          onClick={(e) => e.stopPropagation()}>
      {st.phase === 'ready' && (
        <a href={st.href} className="focusable" data-focus="" style={{ ...note, fontWeight: 600, textDecoration: 'underline' }}>
          Open Web Video Caster{st.audio?.name ? ` (${st.audio.name})` : ''}
        </a>
      )}
      {st.phase === 'missing' && (
        <span style={note} role="status">Web Video Caster is not installed. Install it, then tap Cast again.</span>
      )}
      {st.phase === 'preparing' && <span style={note} role="status">Preparing cast…</span>}
      {st.phase === 'error' && <span style={note} role="status">Cast failed: {st.reason}</span>}
      <button className="icon-btn focusable" data-focus="" aria-label="Cast to TV"
              disabled={st.phase === 'preparing'} onClick={start}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 16.1A5 5 0 0 1 5.9 20M2 12.05A9 9 0 0 1 9.95 20M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6" />
          <line x1="2" y1="20" x2="2.01" y2="20" />
        </svg>
      </button>
    </span>
  );
}

export default function PlayerControls({
  videoRef, hls, title, subtitle, onClose, busy = false,
  visible = true, onReveal, onHide, onMenuChange, menuOpen = null, tv = false,
  sources = [], currentSource, currentSourceId = null, onPickSource, sourcesPending = false,
  labels = null, onCheckSources, checkingSources = false, onPickLanguage, audioSources = sources,
  refreshSources = null,
  audioSync = null,
  subs = [], subStatus = 'loading', currentSub = null, onPickSub, subLoading = false,
  fit = 'width', onCycleFit, onSetFit,
  subPrefs = { scale: 1, offsetMs: 0 }, onSubPrefs,
  levels = [], currentLevel = -1, autoLevel, onPickLevel,
  audioTracks = [], currentAudio, onPickAudio, onPickPair,
  // Step 2: "Add <L> audio from another server" entries. playingLanguages is
  // what a pair carries when there are no audioTracks to read.
  onAddAudio, playingLanguages = null,
  embed = null, onPickEmbed,
  cast = null,
  // 'v2': the 2026-12-20 player redesign (docs/diagnostics/2026-12-20-player-redesign.md).
  // Quality and Server move into Settings, Audio and Subtitles stay in the bar,
  // and phones get a centre -10 / play / +10 cluster. null keeps the old layout.
  ui = null,
  // True while the loading screen covers the bar (before the first frame):
  // nothing behind it can take focus or a tap.
  covered = false,
}) {
  const [state, setState] = useState({ playing: false, t: 0, dur: 0, buffered: 0, muted: false, vol: 1 });
  // Which picker is open. Visibility itself is owned by the player
  // (useControlVisibility) - a single writer, because two of them racing is
  // what made the controls flash, auto-hide and ignore taps three times.
  const [menu, setMenu] = useState(null);
  // The Server sheet's drilled provider lives here so Back can go up a level.
  const [videoProvider, setVideoProviderState] = useState(null);
  const wentUp = useRef(false);
  const setVideoProvider = useCallback((next) => {
    setVideoProviderState((prev) => { if (prev && !next) wentUp.current = true; return next; });
  }, []);
  const sheetRef = useRef(null);

  // Languages, however they arrive. See web/lib/player/audioOptions.js.
  const audioMenu = useMemo(
    () => audioOptions({ audioTracks, currentAudio, sources, currentSourceId }),
    [audioTracks, currentAudio, sources, currentSourceId],
  );

  // Picture and language as two independent lists, so the viewer is not asked
  // to read "showsst+CastleTV" and work out which half is which.
  // See web/lib/player/trackChoices.js.
  // Row names come from the player's one stable label map (Player.jsx
  // rowLabels), so the menu, the server chip and the advance toast agree.
  const videoList = useMemo(() => videoChoices(sources)
    .map((c) => (labels?.[c.id] ? { ...c, label: labels[c.id] } : c)), [sources, labels]);
  // The Servers rows: our sources, then the VaPlayer embed LAST when the
  // title has one (lib/player/vaEmbed.js).
  const serverList = useMemo(
    () => (embed ? [...videoList, embed] : videoList), [videoList, embed]);
  const audioList = useMemo(
    () => audioChoices(sources, currentSourceId, audioTracks),
    [sources, currentSourceId, audioTracks],
  );

  // What the Audio button actually renders: whatever audioOptions already
  // found (in-file tracks, or sibling single-language sources), PLUS any
  // language that exists only in another provider and has to be paired. The
  // second group is what the removed hybrid row used to cover; now the viewer
  // asks for it directly instead of it being pre-fused into the source list.
  const mergedAudio = useMemo(() => {
    const have = new Set(audioMenu.options.map((o) => String(o.name).toLowerCase()));
    const extra = audioList
      .filter((c) => !have.has(c.language.toLowerCase()))
      .map((c) => ({ id: c.id, name: c.language, kind: c.kind }));
    if (!onPickLanguage) return [...audioMenu.options, ...extra];
    const index = languageSourceIndex(audioSources);
    const options = new Map(audioMenu.options.map(o => [audioLanguageKey(o.name), o]));
    for (const [key, entry] of index.byLanguage) {
      const existing = options.get(key);
      options.set(key, { ...existing, id: existing?.id ?? `language:${entry.language}`, name: entry.language,
        meta: `${entry.sources.length} stream${entry.sources.length === 1 ? '' : 's'}` });
    }
    return [...options.values()];
  }, [audioMenu.options, audioList, audioSources, onPickLanguage]);
  // Only with the explicit handler: a menu without it offers no pairing.
  const addLanguages = useMemo(() => (onAddAudio
    ? addAudioLanguages({ sources: audioSources, currentSourceId, audioTracks, playingLanguages })
    : []), [onAddAudio, audioSources, currentSourceId, audioTracks, playingLanguages]);
  const openMenu = (next) => { setMenu(next); onMenuChange?.(Boolean(next)); };

  /**
   * The player's Back closes a menu by clearing ITS flag (Player.jsx owns the
   * key). This component owns which menu is open, so without following that
   * flag the sheet stayed on screen after Back, and the next Back left the
   * film with the sheet still drawn.
   */
  // APK back(): a drilled Server sheet goes up to the server list first; only
  // the top level closes. The sheet's own Escape handler may already have gone
  // up in the same event (wentUp); either way the sheet stays open.
  useEffect(() => {
    const up = wentUp.current;
    wentUp.current = false;
    if (menuOpen !== false || !menu) return;
    if (menu === 'video' && (up || videoProvider)) {
      setVideoProvider(null);
      onMenuChange?.(true);
      return;
    }
    setMenu(null);
  }, [menuOpen, menu, videoProvider]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Focus follows the menu on a remote.
   *
   * Opening: focus moves to the selected row (else the first), so OK on the
   * gear lands IN the list rather than leaving the viewer to find it.
   * Closing: the row that had focus is unmounted, which drops focus on the
   * body - lost. It goes back to the button that opened the menu.
   */
  const opener = useRef(null);
  const rootRef = useRef(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (menu) {
      if (!tv) return;
      const list = root.querySelector('[role="menu"]');
      if (!list || list.contains(document.activeElement)) return;
      const target = list.querySelector('.pmenu-item.on[data-focus]')
        || list.querySelector('[data-focus]:not(.icon-btn)')
        || list.querySelector('[data-focus]');
      target?.focus({ preventScroll: true });
      return;
    }
    const a = document.activeElement;
    const lost = !a || a === document.body || !a.isConnected;
    if (lost && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    opener.current = null;
  }, [menu, tv]);

  /**
   * The settings sheet closes itself after a few idle seconds.
   *
   * It used to stay open indefinitely, which left it covering the picture
   * whenever someone opened it and looked away. Any interaction inside it -
   * a click, a key, a scroll through a long language list - restarts the
   * clock, so reading never gets interrupted.
   */
  const sheetTimer = useRef(null);
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(pointer:coarse)');
    const on = () => setCoarse(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const touchSheet = useCallback(() => {
    clearTimeout(sheetTimer.current);
    const ms = sheetIdleMs({ tv, coarse });
    if (ms == null) return;
    sheetTimer.current = setTimeout(() => {
      setMenu(null);
      onMenuChange?.(false);
    }, ms);
  }, [onMenuChange, tv, coarse]);

  useEffect(() => {
    if (!menu) { clearTimeout(sheetTimer.current); return; }
    touchSheet();
    return () => clearTimeout(sheetTimer.current);
  }, [menu, touchSheet]);
  // Phones get a different control model: settings behind one button, and
  // seeking by double-tap rather than by two more buttons in a cramped row.
  const [compact, setCompact] = useState(false);
  // Playback speed, read back from the element so a rate set elsewhere (or
  // reset by a new source) shows the right tick.
  const [speed, setSpeed] = useState(1);
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return undefined;
    const sync = () => setSpeed(el.playbackRate || 1);
    sync();
    el.addEventListener('ratechange', sync);
    return () => el.removeEventListener('ratechange', sync);
  }, [videoRef]);
  const pickSpeed = useCallback((rate) => {
    const el = videoRef.current;
    if (el) el.playbackRate = rate;
    setSpeed(rate);
  }, [videoRef]);
  useEffect(() => {
    const mq = window.matchMedia('(max-width:639px), (pointer:coarse) and (max-width:900px)');
    const on = () => setCompact(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const [scrubbing, setScrubbing] = useState(false);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const sync = () => setState({
      playing: !v.paused, t: v.currentTime, dur: v.duration || 0,
      buffered: v.buffered.length ? v.buffered.end(v.buffered.length - 1) : 0,
      muted: v.muted, vol: v.volume,
    });
    // `seeking`/`seeked` matter as much as `timeupdate`: setting currentTime
    // does NOT fire timeupdate while paused or stalled, so without them the
    // scrubber sat still after a click and only jumped once playback resumed.
    // `ratechange` and `waiting`/`playing` keep the rest of the row honest.
    const evts = ['play', 'pause', 'timeupdate', 'progress', 'volumechange',
                  'loadedmetadata', 'durationchange', 'seeking', 'seeked',
                  'waiting', 'playing', 'ratechange'];
    evts.forEach(e => v.addEventListener(e, sync));
    sync();
    return () => evts.forEach(e => v.removeEventListener(e, sync));
  }, [videoRef]);

  const v = () => videoRef.current;
  const toggle = () => { const el = v(); if (el) el.paused ? el.play().catch(() => {}) : el.pause(); };
  const seekTo = (frac) => { const el = v(); if (el?.duration) el.currentTime = el.duration * frac; };

  /**
   * Scrubbing, driven by pointer events.
   *
   * `drag` is the position under the finger while a drag is in progress, as a
   * percentage. It is null when not dragging, so the bar renders `pct` from
   * the video and there is exactly one source of truth at any moment.
   *
   * setPointerCapture is what makes it accurate: the pointer keeps reporting to
   * this element even when it leaves the track, so dragging past either end or
   * above the bar still tracks instead of dropping the gesture.
   *
   * The video is seeked ONCE, on release. A range input's onChange fired for
   * every intermediate value and seeked the decoder each time, which is what
   * made it feel unresponsive - the decoder was doing dozens of seeks for one
   * drag and the picture could not keep up.
   */
  const [drag, setDrag] = useState(null);
  const scrubRef = useRef(null);

  /**
   * Seek preview: the sprite tile for the time under the mouse, the finger or
   * the remote's preview marker, with the time under it. The playing picture's
   * row supplies the thumbnails (a pair's video half). Fetched once playback
   * has started, never before the first frame. No thumbnails: time only.
   */
  const [hover, setHover] = useState(null);
  const [started, setStarted] = useState(false);
  useEffect(() => { if (!started && state.playing && !covered) setStarted(true); }, [started, state.playing, covered]);
  const playingRow = useMemo(() => {
    const id = videoIdOf(currentSourceId, sources);
    return (sources || []).find((s) => s && s.id === id) || null;
  }, [currentSourceId, sources]);
  const thumbTrack = useSeekThumbnails(playingRow, started);
  const fracFrom = (clientX) => {
    const el = scrubRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    if (!r.width) return 0;
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };

  // Mouse only: a touch has no hover, its preview is the drag.
  const onScrubHover = (e) => { if (e.pointerType === 'mouse') setHover(fracFrom(e.clientX)); };
  const onScrubLeave = () => setHover(null);

  const onScrubDown = (e) => {
    const el = scrubRef.current;
    if (!el || !v()?.duration) return;
    e.preventDefault();
    setScrubbing(true);
    onReveal?.();
    const frac = fracFrom(e.clientX);
    setDrag(frac * 100);
    try { el.setPointerCapture(e.pointerId); } catch { /* older engines */ }

    const move = (ev) => setDrag(fracFrom(ev.clientX) * 100);
    const up = (ev) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      try { el.releasePointerCapture(ev.pointerId); } catch { /* already gone */ }
      seekTo(fracFrom(ev.clientX ?? e.clientX));
      setDrag(null);
      setScrubbing(false);
      // Restart the idle clock: a drag longer than it would otherwise hide
      // the bar the moment the finger lifts.
      onReveal?.();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  /**
   * Remote scrub on a TV, the model every TV player uses:
   * - Left/Right move a preview marker, not the video. A held key repeats and
   *   the step grows the longer it is held (seekStepSecs in lib/tvKeys.js).
   * - The seek happens once, on release: 700ms after the last key, on OK, or
   *   when focus leaves the bar. Playback then resumes.
   * - Down goes to Play. The first Up hides the bar; an Up after the bar was
   *   brought back goes on up to Close.
   */
  const preview = useRef(null);          // { t, start, last } while a remote scrub is open
  const commitTimer = useRef(null);
  const upHid = useRef(false);
  useEffect(() => () => clearTimeout(commitTimer.current), []);

  const commitScrub = () => {
    clearTimeout(commitTimer.current);
    const p = preview.current;
    const el = v();
    preview.current = null;
    if (!p || !el?.duration) return;
    el.currentTime = p.t;
    setDrag(null);
    setScrubbing(false);
    el.play().catch(() => {});
    onReveal?.();
  };

  /** Keyboard seeking, which the range input used to provide for free. */
  const onScrubKey = (e) => {
    const el = v();
    if (!el?.duration) return;
    if (tv) {
      if (e.key === 'ArrowDown') {
        if (preview.current) commitScrub();
        upHid.current = false;
        scrubRef.current?.closest('.pctl')?.querySelector('[data-primary]')?.focus({ preventScroll: true });
      } else if (e.key === 'ArrowUp') {
        if (preview.current) commitScrub();
        if (upHid.current) { upHid.current = false; return; }   // lib/dpad.js moves on to Close
        upHid.current = true;
        scrubRef.current?.blur();
        onHide?.();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        clearTimeout(commitTimer.current);
        upHid.current = false;
        // The step grows with how long the key is held (seekStepSecs).
        const now = Date.now();
        const p = preview.current ?? { t: el.currentTime, start: now, last: 0 };
        if (!e.repeat) p.start = now;
        else if (now - p.last < SEEK_REPEAT_MS) { e.preventDefault(); e.stopPropagation(); return; }
        p.last = now;
        const d = seekStepSecs(now - p.start) * (e.key === 'ArrowRight' ? 1 : -1);
        p.t = Math.max(0, Math.min(el.duration - 1, p.t + d));
        preview.current = p;
        setScrubbing(true);
        setDrag((p.t / el.duration) * 100);
        onReveal?.();
      } else if (e.key === 'Enter') {
        if (preview.current) commitScrub();
        else el.paused ? el.play().catch(() => {}) : el.pause();
      } else return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const step = e.shiftKey ? 60 : 5;
    const map = {
      ArrowRight: step, ArrowLeft: -step,
      PageUp: 60, PageDown: -60,
    };
    if (e.key === 'Enter') {
      // OK on the seek bar: a remote has no other key here, and doing nothing
      // read as a dead button.
      el.paused ? el.play().catch(() => {}) : el.pause();
    } else if (e.key in map) {
      el.currentTime = Math.max(0, Math.min(el.duration, el.currentTime + map[e.key]));
    } else if (e.key === 'Home') { el.currentTime = 0; }
    else if (e.key === 'End') { el.currentTime = el.duration; }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // Release settles the scrub: the seek waits until the key has been up for
  // a moment, so tapping Right three times is one seek, not three.
  const onScrubKeyUp = (e) => {
    if (!tv || !preview.current) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(commitScrub, SCRUB_SETTLE_MS);
  };

  const nudge = (d) => { const el = v(); if (el?.duration) el.currentTime = Math.max(0, Math.min(el.duration, el.currentTime + d)); };

  // Double-tap left/right seeks; a single tap reveals the controls. Both are
  // handled here, but VISIBILITY is owned by the player - this only asks.
  const [tapHint, setTapHint] = useState(null);   // 'back' | 'fwd' | null
  // Last tap's time and x, for telling a double-tap seek from a single tap.
  // This was read without ever being declared, so the FIRST tap threw
  // "tapRef is not defined" and the handler died before revealing anything -
  // tapping the picture did nothing at all on touch devices.
  const tapRef = useRef({ t: 0, x: 0 });
  const onSurfaceTap = (e) => {
    // Tapping the picture shows or hides the controls - it does NOT toggle
    // playback, which is far too easy to hit by accident while reaching for
    // the screen. The centre button and the control-row button both do that.
    if (!compact) { onReveal?.(); return; }
    const now = Date.now();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX ?? rect.width / 2) - rect.left;
    const isDouble = now - tapRef.current.t < 300
                     && Math.abs(x - tapRef.current.x) < rect.width * 0.4;
    tapRef.current = { t: now, x };
    // A single tap toggles the controls; only the second tap of a pair seeks.
    if (!isDouble) {
      setTimeout(() => {
        if (Date.now() - tapRef.current.t >= 290) onReveal?.();
      }, 300);
      return;
    }
    // Middle third is neutral, so a mistap near centre does not jump.
    const zone = x < rect.width * 0.35 ? 'back' : x > rect.width * 0.65 ? 'fwd' : null;
    if (!zone) return;
    nudge(zone === 'back' ? -10 : 10);
    setTapHint(zone);
    setTimeout(() => setTapHint(null), 520);
  };

  // Quality, server and audio. In the row on wider screens. On phones Server
  // and Audio stay in the row too (glyph only), so Telugu audio is one tap
  // away as on desktop, TV and the APK (audit U9); Quality moves into the
  // settings sheet. `back` is where closing Quality returns to.
  const v2 = ui === 'v2';
  // v2 settings level: null (top menu), 'speed', 'subtitles', 'picture'.
  const [sheetLevel, setSheetLevel] = useState(null);
  // v2 folds Quality and Server into Settings on every surface, as phones already did for Quality.
  const fold = compact || v2;
  const back = fold ? 'all' : null;
  const sheetOpen = menu === 'all' || (fold && menu === 'quality') || (v2 && menu === 'video');
  // Settings sheet: above the gear in landscape, like the other sheets.
  useAnchoredSheet(sheetRef, [sheetOpen]);
  const qualityPick = (
    <>
          {/* Quality and audio, each its own control showing its current value.
              They sit left of the gear because they are reached far more often
              than source or subtitles, and `menu` stays a single value so
              opening one closes the others - two open popups overlapping in a
              390px row is what the one-sheet design was avoiding. */}
          {/* A pick closes the menu: the button's badge and the tick are the
              confirmation, and an open list left over the picture after a
              choice read as "nothing happened". */}
          <QualityMenu levels={levels} currentLevel={currentLevel} autoLevel={autoLevel}
                       onPickLevel={(i) => { openMenu(null); onPickLevel?.(i); }}
                       open={menu === 'quality'} onTouch={touchSheet}
                       onToggle={() => openMenu(menu === 'quality' ? back : 'quality')} />
    </>
  );
  const videoPick = (
    <>
          <VideoMenu choices={serverList} currentId={currentSourceId} serverNames={v2}
                     currentSource={currentSource}
                     onCheckSources={onCheckSources} checkingSources={checkingSources}
                     refresh={refreshSources}
                     onPick={(c) => {
                       openMenu(null);
                       if (c?.embed) onPickEmbed?.(c);
                       else if (c?.source) onPickSource?.(c.source);
                     }}
                     open={menu === 'video'} onTouch={touchSheet}
                     provider={videoProvider} onProvider={setVideoProvider}
                     onToggle={() => openMenu(menu === 'video' ? (v2 ? 'all' : null) : 'video')} />

          {/* One Audio button regardless of how the provider ships languages.
              A multi-track file switches in place; a provider that ships one
              stream PER language (Salaar: 13 streams = 6 languages x 2
              qualities) switches source behind the same control, so the
              viewer never has to know the difference. */}
    </>
  );
  const audioPick = (
    <>
          <AudioMenu allowSingleSelection={Boolean(onPickLanguage)} audioTracks={mergedAudio} currentAudio={audioMenu.current}
                     onPickAudio={(id) => {
                       openMenu(null);
                       if (onPickLanguage) { const option = mergedAudio.find(o => o.id === id); if (option) onPickLanguage(option.name); return; }
                       // An in-file track switch is the cheap path, but the
                       // menu also lists languages from OTHER sources, whose
                       // ids are not hls track indices. pickAudio returns
                       // false when it refuses one, and we fall through to
                       // the source-switch / pairing paths below rather than
                       // leaving the label switched and the audio unchanged.
                       if (audioMenu.kind === 'muxed' && onPickAudio?.(id) !== false) return;
                       // onPickSource takes the SOURCE OBJECT, not an id:
                       // switchSource bails on `!src?.masterUrl`, so passing an
                       // id here would silently do nothing. It preserves the
                       // playback position (resumeAt), so switching language
                       // mid-film resumes where the viewer was.
                       const next = sources.find((sc) => sc.id === id);
                       if (next) {
                         // A per-language sibling source. Name the language so
                         // the choice outlives a later server switch, the same
                         // way an in-file pick and a pairing do.
                         const named = audioMenu.options.find((o) => o.id === id);
                         onPickSource?.(next, named?.name || null);
                         return;
                       }
                       // Not a sibling source: a language living in ANOTHER
                       // provider, to be paired with the picture already
                       // playing. pairingFor says whether that is possible or
                       // whether it has to substitute the picture instead.
                       const choice = audioList.find((c) => c.id === id);
                       if (!choice) return;
                       // The PICTURE that is playing. During a pairing the id
                       // is `pair-<video>-<audio>`, which is no row, so a
                       // plain id lookup found nothing and the pick silently
                       // did nothing; videoIdOf maps it to the video half.
                       const playingVideo = videoIdOf(currentSourceId, sources);
                       const video = videoList.find((c) => c.id === playingVideo);
                       const plan = pairingFor(video, choice);
                       onPickPair?.(plan);
                     }}
                     addAudio={addLanguages}
                     onAddAudio={(language) => { openMenu(null); onAddAudio?.(language); }}
                     sync={audioSync}
                     open={menu === 'audio'} onTouch={touchSheet}
                     onToggle={() => openMenu(menu === 'audio' ? null : 'audio')} />

    </>
  );
  const serverAudioPicks = <>{videoPick}{audioPick}</>;

  const pct = state.dur ? (state.t / state.dur) * 100 : 0;
  const bufPct = state.dur ? (state.buffered / state.dur) * 100 : 0;

  // Tile width: the study's 160 px box, 140 on a phone, larger at TV distance.
  const thumbW = tv ? 240 : compact ? 140 : 160;
  function seekPreview() {
    const frac = drag !== null ? drag / 100 : hover;
    if (frac == null || !state.dur) return null;
    const t = frac * state.dur;
    const cue = thumbTrack ? cueAt(thumbTrack.cues, t) : null;
    const tile = cue && thumbTrack.loaded.has(cue.url) ? tileStyle(cue, thumbTrack.sheets, thumbW) : null;
    const width = scrubRef.current?.getBoundingClientRect().width || 0;
    return (
      <div className={`pctl-thumb${tile ? '' : ' time-only'}`} aria-hidden="true"
           style={{ left: previewBox(frac, width, tile ? thumbW : 64) }}>
        {tile && <span className="pctl-thumb-img" style={tile} />}
        <span className="pctl-thumb-time">{fmt(t)}</span>
      </div>
    );
  }

  return (
    <div className={`pctl ${visible || scrubbing ? 'show' : ''}`} data-focus-group=""
         ref={rootRef} inert={covered ? '' : undefined}
         onFocusCapture={(e) => {
           // Remember the control a menu was opened from, so closing it can
           // put focus back there (see the focus effect above).
           if (!e.target.closest?.('[role="menu"]')) opener.current = e.target;
         }}
         onClick={() => openMenu(null)}>
      <div className="pctl-top">
        <div className="pctl-title">
          <b>{title}</b>
          {subtitle && <span>{subtitle}</span>}
        </div>
        {cast && !tv && <CastButton prepare={cast.prepare} />}
        <button className="icon-btn focusable" data-focus="" aria-label="Close player" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="pctl-mid"
           onClick={(e) => { e.stopPropagation(); onSurfaceTap(e); }}>
        {tapHint && (
          <span className={`tap-hint ${tapHint}`} aria-hidden="true">
            <Icon name={tapHint === 'back' ? 'seek-back' : 'seek-fwd'} size={30} />
          </span>
        )}
        {/* v2 phones: a centre -10 / play / +10 cluster, as Netflix, YouTube and
            Prime mobile do. It sits in the neutral middle third, so the
            double-tap seek zones either side still work. */}
        {v2 && compact && !tv && (
          <div className="pctl-center" onClick={e => e.stopPropagation()}>
            <button className="pbtn focusable" data-focus="" aria-label="Back 10 seconds" onClick={() => nudge(-10)}>
              <Icon name="seek-back" size={32} />
            </button>
            <button className="pbtn pbtn-play focusable" data-focus="" data-primary="" aria-label={state.playing ? 'Pause' : 'Play'} onClick={toggle}>
              <Icon name={state.playing ? 'pause' : 'play'} size={40} />
            </button>
            <button className="pbtn focusable" data-focus="" aria-label="Forward 10 seconds" onClick={() => nudge(10)}>
              <Icon name="seek-fwd" size={32} />
            </button>
          </div>
        )}
        {/* Old layout: no centre play/pause: the bottom-left button is the single place
            playback is toggled, and a second control in the middle of the
            picture competes with the double-tap seek zones. */}
      </div>

      <div className="pctl-bottom" onClick={e => e.stopPropagation()}>
        {/* Pointer-driven, not an <input type="range">.
            A range input quantises to its step, so a click landed on the
            nearest 1/1000th rather than exactly where the finger went down, and
            it fired onChange for every intermediate value - seeking the decoder
            dozens of times through one drag, which is what felt unsmooth. It
            also carries the browser's own focus ring, which is the outline.

            Pointer events give the exact fraction, and the seek happens once
            on release; during the drag only `drag` moves, so the bar tracks
            the finger at display rate with no decoder work at all. */}
        {/* data-focus makes the bar a D-pad STOP. Without it a remote could
            never land on it - lib/dpad.js only walks [data-focus] - so
            onScrubKey below was unreachable on a TV and the only way to seek
            was the +-10s buttons. Focused, left/right scrub; up/down leave for
            the rows above and below, which is the standard 10-foot pattern. */}
        <div className="pctl-scrub" ref={scrubRef} role="slider" tabIndex={0}
             data-focus=""
             data-scrubbing={drag !== null ? '' : undefined}
             aria-label="Seek" aria-valuemin={0} aria-valuemax={100}
             aria-valuenow={Math.round(drag ?? pct)}
             aria-valuetext={fmt(((drag ?? pct) / 100) * (state.dur || 0))}
             onPointerDown={onScrubDown}
             onPointerMove={onScrubHover} onPointerLeave={onScrubLeave}
             onKeyDown={onScrubKey} onKeyUp={onScrubKeyUp}
             onBlur={() => { if (preview.current) commitScrub(); }}>
          {seekPreview()}
          <div className="pctl-track">
            <span className="pctl-buf" style={{ width: `${bufPct}%` }} />
            <span className="pctl-played" style={{ width: `${drag ?? pct}%` }} />
            <span className="pctl-knob" style={{ left: `${drag ?? pct}%` }} />
          </div>
        </div>

        <div className="pctl-row">
          {!(v2 && compact && !tv) && (
          <button className="icon-btn focusable" data-focus="" data-primary="" aria-label={state.playing ? 'Pause' : 'Play'} onClick={toggle}>
            <Icon name={state.playing ? 'pause' : 'play'} size={17} />
          </button>
          )}
          {/* On a phone these are replaced by double-tap on the video, which
              is the convention and frees the row for what cannot be gestured. */}
          {!compact && (
            <>
              <button className="icon-btn focusable" data-focus="" aria-label="Back 10 seconds" onClick={() => nudge(-10)}>
                <Icon name="seek-back" size={17} />
              </button>
              <button className="icon-btn focusable" data-focus="" aria-label="Forward 10 seconds" onClick={() => nudge(10)}>
                <Icon name="seek-fwd" size={17} />
              </button>
            </>
          )}

          <button className="icon-btn pctl-mute focusable" data-focus="" aria-label={state.muted ? 'Unmute' : 'Mute'}
                  onClick={() => { const el = v(); if (el) el.muted = !el.muted; }}>
            <Icon name={state.muted || state.vol === 0 ? 'mute' : 'volume'} size={17} />
          </button>
          <input type="range" min="0" max="100" value={Math.round((state.muted ? 0 : state.vol) * 100)}
                 aria-label="Volume" className="pctl-vol"
                 onChange={e => { const el = v(); if (el) { el.volume = Number(e.target.value) / 100; el.muted = false; } }} />

          <span className="pctl-time">{fmt(state.t)} <em>/</em> {fmt(state.dur)}</span>

          <span className="pctl-spacer" />

          {!fold && qualityPick}
          {v2 ? audioPick : serverAudioPicks}
          {v2 && (
            <button className="icon-btn focusable" data-focus="" aria-label="Subtitles"
                    aria-haspopup="menu" aria-expanded={sheetOpen}
                    onClick={e => { e.stopPropagation(); setSheetLevel('subtitles'); openMenu(sheetOpen ? null : 'all'); }}>
              <Icon name="subtitles" size={18} />
            </button>
          )}

          <div className="pmenu-wrap pctl-picks">
            <button className="icon-btn focusable" data-focus="" aria-label="Settings"
                    title="Speed and subtitle settings"
                    aria-haspopup="menu" aria-expanded={sheetOpen}
                    onClick={e => { e.stopPropagation(); setSheetLevel(null); openMenu(sheetOpen ? null : 'all'); }}>
              <Icon name="settings" size={18} />
            </button>
            {sheetOpen && <SheetScrim onClose={() => openMenu(null)} />}
            {sheetOpen && (
              <div className="pmenu pmenu-sheet" role="menu" data-focus-group="" ref={sheetRef}
                   onClick={e => { e.stopPropagation(); touchSheet(); }}
                   onPointerDown={touchSheet}
                   onKeyDown={touchSheet}
                   onScroll={touchSheet}
                   onWheel={touchSheet}>
                {v2 ? (
                <SettingsMenuV2
                  subs={subs} subStatus={subStatus} currentSub={currentSub} onPickSub={onPickSub}
                  speed={speed} onSetSpeed={pickSpeed} subLoading={subLoading}
                  subPrefs={subPrefs} onSubPrefs={onSubPrefs}
                  onClose={() => openMenu(null)}
                  picks={<>{qualityPick}{videoPick}</>} subOpen={menu === 'quality' || menu === 'video'}
                  fit={fit} onSetFit={compact ? onSetFit : null}
                  level={sheetLevel}
                  // Up one level keeps the sheet open, the same as a drilled Server
                  // list: the player's Back handler closed it in this same event.
                  onLevel={(next) => { if (sheetLevel && !next) onMenuChange?.(true); setSheetLevel(next); }} />
                ) : (
                <SettingsSheet
                  subs={subs} subStatus={subStatus} currentSub={currentSub} onPickSub={onPickSub}
                  speed={speed} onSetSpeed={pickSpeed}
                  subLoading={subLoading}
                  subPrefs={subPrefs} onSubPrefs={onSubPrefs}
                  onClose={() => openMenu(null)}
                  picks={compact ? qualityPick : null}
                  fit={fit} onSetFit={compact ? onSetFit : null}
                />
                )}
              </div>
            )}
          </div>

          {/* Picture fit. Next to fullscreen because they are the same
              question - how the frame meets the screen. Hidden on TV: the
              panel is already full-screen and the remote has no use for it. */}
          {!compact && !tv && (
          <button className="icon-btn focusable" data-focus=""
                  aria-label={`Picture fit: ${fit === 'width' ? 'fit width'
                    : fit === 'contain' ? 'whole frame'
                    : fit === 'cover' ? 'fill and crop' : 'stretch'}`}
                  onClick={() => onCycleFit?.()}>
            <Icon name={fit === 'width' ? 'fit-width'
                      : fit === 'contain' ? 'fit-contain'
                      : fit === 'cover' ? 'fit-cover' : 'fit-fill'} size={17} />
          </button>
          )}

          {/* Fullscreen toggle. Hidden on TV, which already runs full-screen. */}
          {!tv && (
          <button className="icon-btn focusable" data-focus="" aria-label="Fullscreen"
                  onClick={() => {
                    // Box fullscreen on desktop/Android; <video> native path on iPhone.
                    toggleFullscreen(v()?.closest?.('.player') || v()?.parentElement);
                  }}>
            <Icon name="fullscreen" size={17} />
          </button>
          )}
        </div>
      </div>
    </div>
  );
}
