'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PlayerControls from './PlayerControls';
import VideoMenu from './player/VideoMenu';
import { audioLanguageKey, displayAudioTracks, isKnownAudioLanguage, languageSwitchCandidates, sourceAudioLanguages, trackAudioLanguage } from '../lib/player/languageSources';
import { Loading, NextUp, PlayerError } from './player/overlays';
import { useRefreshSources } from '../lib/player/useRefreshSources';
import { refreshAutoStart } from '../lib/player/refreshModel';
import TvBar from './player/TvBar';
import Icon from './Icon';
import { poster, reportPlayback } from '../lib/api';
import { planPlayUrl, reportReason } from '../lib/player/directRoute';
import { isTv as isTvMode, readOverride } from '../lib/dpad';
import { isVidaa, mediaKeyAction, tvPlayerKey, tvPlayerBack } from '../lib/tvKeys';
import { scrubDir, clockText } from '../lib/player/tvScrub';
import { playableFor } from '../lib/player/seekPreviewRules';
import { useTvScrub, useTvScrubState } from '../lib/player/useTvScrub';
import { forgetProvider, rememberProvider, playedTimer } from '../lib/lastProvider';
import { lateTeluguTarget, preferredState } from '../lib/player/lateTelugu';
import useAudioSync from '../lib/player/useAudioSync';
import useNetmirrorSources from '../lib/player/useNetmirrorSources';
import useSwitchGuard from '../lib/player/useSwitchGuard';
import useStaleRefresh from '../lib/player/staleRefresh';
import useRepick from '../lib/player/repick';
import { videoChoices, videoIdOf } from '../lib/player/trackChoices';
import {
  CHECK_SERVER, Copy, Phase, Reason, RowState, labelRows, loadingView, noLanguageLeftNotice, reasonFromText,
} from '../lib/player/loadingModel';
import { stallAction } from '../lib/player/switchRules';
import EmbedStage from './player/EmbedStage';
import useFocusTrap from './useFocusTrap';
import { VA_EMBED_ID, vaEmbedChoice, shouldAutoEmbed } from '../lib/player/vaEmbed';
import { failoverLanguage, markDead, nextAlive, qualityHeight, deadKey } from '../lib/player/deadSources';
import { signOfLife, lateReturn } from '../lib/player/startRace';
import { fatalAction, fatalFromOldSource } from '../lib/player/fatalPolicy';
import { FULL_WAIT_MS, failoverStep, wantedLanguage } from '../lib/player/fullWait';
import { canFailOver, offlineAction, retryResumeAt } from '../lib/player/offlineRecovery';
import { watchHlsLoads } from '../lib/player/useRecovery';
import { linkUp } from '../lib/player/linkCheck';
import { lengthVerdict, confirmVerdict, judgeBeforeFrame, shorterNote } from '../lib/player/runtimeCheck';
import { strictLength, shorterExit } from '../lib/player/lengthFacts';
import { playRuntime, useEpisodeRuntime } from '../lib/player/episodeRuntime';
import {
  SWITCH_HARD_MS, SWITCH_TICK_MS, advanceNotice, advanceTarget, beginSourceSwitch, hasLife, refusedPickTarget, sameServerNext, tickSourceSwitch,
} from '../lib/player/switchFlow';
import { noByteLimitMs } from '../lib/player/segmentLimit';
import { createWarmScheduler } from '../lib/player/warmSources';
import { createLongFrameMonitor } from '../lib/player/longFrames';
import useNoPictureGuard from '../lib/player/useNoPictureGuard';
import useBackHold from '../lib/player/useBackHold';
import useStartupSwitch from '../lib/player/useStartupSwitch';
import { pairSources, listSources as listBackendSources, forgetTitleStreams } from '../lib/backend';
import { canCast, castBody, prepareCast } from '../lib/cast';
import { pairDecodable } from '../lib/player/codecSupport';
import { pairDonors } from '../lib/player/addAudio';
import { makeNotice } from '../lib/player/notice';
import { createFailoverBudget, createReportOnce, NO_STREAM_WORKS, realPlay } from '../lib/player/failoverBudget';
import { DEFAULT_FIT, normalizeFit } from '../lib/player/autoFit';
import { useAutoFit } from '../lib/player/useAutoFit';
import { capCueLines, cueBottomPx, cueFontPx, cueLiftPx, isPhoneCaptionsNow } from '../lib/player/cueStyle';
import { createAddAudioJourney, makeCheckPair, pairedStream, resumePoint, streamKey } from './player/addAudioJourney';
import { useResolve } from '../lib/player/useResolve';
import { useHls } from '../lib/player/useHls';
import { useRecovery } from '../lib/player/useRecovery';
import { useControlVisibility, HIDE_MS, HIDE_TV_MS } from '../lib/player/useControlVisibility';
import { useSubtitles } from '../lib/player/useSubtitles';
import { useEpisodeProgress } from '../lib/player/useEpisodeProgress';
import { useDeviceCapability } from '../lib/player/useDeviceCapability';
import { useCueOverlay } from '../lib/player/useCueOverlay';
import { useRotateFullscreen, toggleFullscreen } from '../lib/player/useRotateFullscreen';
import { useNetworkStatus } from '../lib/player/useNetworkStatus';
import { configFor, isTvDevice, tvLevelCap, networkLevelCap, defaultLevelCap } from '../lib/player/hlsConfig';

/**
 * The player.
 *
 * This component composes hooks and renders; it holds no timers and no
 * derived playback state. Each behaviour has exactly one owner:
 *
 *   useResolve            the SSE resolve, sources, progress log
 *   useHls                attaching hls.js, the quality ladder, audio
 *   useRecovery           the stall ladder
 *   useControlVisibility  whether the control bar is showing
 *   useSubtitles          caption tracks and preferences
 *   useEpisodeProgress    watch position and the next episode
 *   useRotateFullscreen   rotate-to-fullscreen and its activation problem
 *
 * That rule exists because the previous 887-line version had 34 write sites
 * into a handful of shared values, and every regression was two of them
 * racing. See lib/player/README.md.
 */
/** Random per playback session, never per device or install. */
// "No Telugu server left" for an automatic failover onto `alt`: a failed row
// carried the language and no row left to try is tagged with it or untagged
// (loadingModel noLanguageLeftNotice). More rows still coming: say nothing yet.
function languageLeftFor({ lang, alt, rows, dead, failed = null, morePending = false }) {
  if (morePending) return null;
  const list = rows || [];
  const gone = (s) => dead.has(deadKey(s)) || (failed != null && s === failed)
    || (failed?.id != null && s.id === failed.id);
  return noLanguageLeftNotice(lang, alt, {
    failed: [...list.filter(gone), ...(failed ? [failed] : [])],
    left: list.filter((s) => s?.masterUrl && !gone(s)),
  });
}

function newPlayId() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '');
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function playbackDevice() {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/TV|Tizen|webOS|AFT[A-Z]|SMART-TV/i.test(ua)) return 'tv';
  if (window.matchMedia?.('(max-width: 600px)').matches) return 'mobile';
  return 'desktop';
}

function playbackConnection() {
  if (typeof navigator === 'undefined') return null;
  return navigator.connection?.effectiveType || null;
}


// The offline banner's words, also used by the error card an outage leaves.
const OFFLINE_MESSAGE = "You're offline. Playback will resume when the connection returns.";

export default function Player({ title, startAt = 0, season = 0, episode = 0,
                                 epTitle = null, onClose, onNext, runtimeFinal = false }) {
  const videoRef = useRef(null);
  /**
   * A transient message over the picture.
   *
   * It clears itself. Nothing ever cleared it before, so every notice - a
   * subtitle error, the autoplay warning, a picture-fit change - stayed on
   * screen for the rest of the film once shown. Keyed by an id so an identical
   * repeat message still restarts the timer rather than being swallowed.
   */
  const [notice, setNoticeState] = useState(null);
  const noticeSeq = useRef(0);
  // opts.holdMs keeps a notice up longer (the add-audio "Checking …" line,
  // I1); every other notice clears after NOTICE_MS.
  const setNotice = useCallback((text, opts) => {
    setNoticeState(makeNotice(text, ++noticeSeq.current, opts));
  }, []);
  // Take a notice down only while it is still the one shown.
  const clearNotice = useCallback((text) => {
    setNoticeState((n) => (n && n.text === text ? null : n));
  }, []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNoticeState(null), notice.ms);
    return () => clearTimeout(t);
  }, [notice]);
  const [playing, setPlaying] = useState(false);
  // Has a frame ever been painted for THIS stream? Distinct from `playing`,
  // which follows pause/resume: this is one-way per stream, so the initial
  // loader does not re-arm every time the viewer pauses. Declared here rather
  // than beside `switching`, which sits below the effects that set it.
  const [started, setStarted] = useState(false);
  const startedRef = useRef(false);
  // Startup failover is a single escape from a slow first source. It must not
  // reset on every replacement stream, otherwise two slow sources produce a
  // visible provider carousel every 8 seconds.
  const startupFallbackUsedRef = useRef(false);
  // Position to restore across a source switch, so swapping provider never
  // costs your place in the film.
  const resumeAt = useRef(0);
  // Last position that played in this title, for a Retry after the element reset.
  const lastPlayedAtRef = useRef(0);
  // The stream that fired `playing`, so a frame from the OLD stream can never
  // count as a server switch landing (see startSourceSwitch).
  const playedStreamRef = useRef(null);
  // How a failed row played, for its report (reportReason): set after useHls.
  const reportRouteRef = useRef(() => ({ direct: false, framed: true }));

  // A film's play runtime, for the first pick: a known-short first row gives
  // way to a known full-length one (lengthFacts.preferFullLength). Set below,
  // once playRuntime is known; read by the resolve when it starts.
  const firstPickRuntimeRef = useRef(null);
  // Start hedge on the first list (lib/player/startRace.js, RACE-SPEC-V2.md).
  // Filled below once the dead set and the play runtime exist.
  const raceCtxRef = useRef({ enabled: false });
  const resolve = useResolve({
    mediaType: title.mediaType, tmdbId: title.tmdbId, season, episode,
    runtimeRef: firstPickRuntimeRef, raceRef: raceCtxRef,
  });
  const { stream, sources, currentSource, currentSourceId, sourcesPending, error,
          mergeSources } = resolve;
  const online = useNetworkStatus();
  // True when the error on screen was set while offline: the connection
  // coming back then retries everything (offlineAction 'retryAll').
  const errorWhileOfflineRef = useRef(false);
  const onlineRef = useRef(online);
  onlineRef.current = online;
  // Declared with the end card below; the online effect reaches it here.
  const retryAllRef = useRef(null);

  const isTv = title.mediaType === 'tv' && episode > 0;
  const epTag = isTv ? `S${season}E${episode}` : null;

  // switchSource is declared further down (it depends on beginSwitch), so the
  // recovery path reaches it through a ref rather than being reordered around
  // hooks that must keep their current order.
  const switchSourceRef = useRef(null);
  const recoverBySwitchingRef = useRef(null);
  const pickSourceRef = useRef(null);
  const repickRef = useRef(null);
  // "No Telugu server left. Playing Hindi audio.": set by an automatic
  // failover onto a row without the wanted language, shown at its first frame.
  const languageLeftRef = useRef(null);
  // Urls that failed and were reloaded away from in this title (autoReload).
  const reloadFailedUrlsRef = useRef(new Set());
  const sourceListRef = useRef([]);
  const currentSourceRef = useRef(null);
  const currentSourceIdRef = useRef(null);
  // The row id whose stream sent its first byte (useHls onAnyBytes): the late plan's sign of life.
  const headBytesRef = useRef(null);
  sourceListRef.current = sources;
  currentSourceRef.current = currentSource;
  currentSourceIdRef.current = currentSourceId;
  // lib/player/lateTelugu.js: a late Telugu row replaces a non-Telugu one at
  // most once per title, and never after the viewer picked a server or track.
  const lateSwitchUsedRef = useRef(false);
  const viewerChoseRef = useRef(false);
  // The row the viewer picked by hand (pickSource). The length rule never
  // takes it away (lib/player/lengthFacts.js strictLength).
  const pickedIdRef = useRef(null);
  // Rows a shorter version was left for (lengthFacts.shorterExit), per title.
  const leftShortRef = useRef(new Set());

  // "Refresh sources" (owner 2026-11-22): the source list's first row and the
  // failure card. Playback goes on; only the failure card starts the best new
  // row (refreshRowsRef, set beside retryAll below).
  const refreshRowsRef = useRef(null);
  const refreshBefore = useCallback(() => sourceListRef.current.map((s) => s.masterUrl), []);
  const refreshOnRows = useCallback((rows, answer, request) => refreshRowsRef.current?.(rows, answer, request), []);
  const refreshSources = useRefreshSources({
    mediaType: title.mediaType, tmdbId: title.tmdbId, season, episode,
    before: refreshBefore, onRows: refreshOnRows,
  });

  // The VaPlayer embed is on the stage (see vaEmbed below). Declared here
  // because the key handler must step aside while it is.
  const [embedOn, setEmbedOn] = useState(false);
  const embedOnRef = useRef(false);
  embedOnRef.current = embedOn;

  // A manual pick that fails goes back to what was playing, at the same
  // position, with a one-line notice. See lib/player/useSwitchGuard.js.
  // `stopSwitchRef` clears the switch overlay; beginSwitch is declared below.
  const stopSwitchRef = useRef(null);
  // Declared with switchSource below; onFatal reaches it through this ref.
  const failSwitchRef = useRef(null);
  const switchGuard = useSwitchGuard({
    revert: (prev, target) => {
      // A second pick of this row asks for a fresh url first (repick.js).
      repickRef.current?.noteBack(target);
      stopSwitchRef.current?.();
      resumeAt.current = prev.at || 0;
      resolve.setError(null);
      resolve.switchSource(prev);
    },
    onRevert: setNotice,
  });
  // "Add <L> audio from another server" (Step 2). One journey object for the
  // player's life; its deps are filled below (addAudioDeps) once applyPair and
  // snapshot exist. onFatal and the frame listener reach it from here.
  const addAudioDeps = useRef({});
  const [addAudioJourney] = useState(() => createAddAudioJourney({
    checkPair: (...a) => addAudioDeps.current.checkPair(...a),
    applyPair: (...a) => addAudioDeps.current.applyPair(...a),
    snapshot: () => addAudioDeps.current.snapshot(),
    position: () => addAudioDeps.current.position(),
    restore: (snap) => addAudioDeps.current.restore(snap),
    notice: (text, opts) => addAudioDeps.current.notice(text, opts),
    clearNotice: (text) => addAudioDeps.current.clearNotice(text),
    label: (donor) => addAudioDeps.current.label(donor),
  }));
  useEffect(() => () => addAudioJourney.cancel(), [addAudioJourney]);
  // A pick whose signed url expired while the page sat open gets one fresh
  // url from its provider before the guard reverts. See staleRefresh.js.
  const staleRefresh = useStaleRefresh({
    fetchRows: (target) => listBackendSources(title.mediaType, title.tmdbId, {
      season, episode, provider: String(target.provider).toLowerCase(), refresh: true,
    }),
    apply: (target, fresh) => {
      resolve.replaceSource(target.id, fresh);
      resolve.switchSource({ ...target, ...fresh, id: target.id });
    },
    giveUp: () => { if (!failSwitchRef.current?.('stale url')) switchGuard.fail(); },
    currentId: () => currentSourceIdRef.current,
  });
  // Rows that failed a server switch. Taken out of the menus (owner: a failed
  // server is not kept selectable). Keyed by url, so a re-resolve that mints
  // a fresh url for the same row brings it back.
  const [sourceChooserOpen, setSourceChooserOpen] = useState(false);
  useEffect(() => setSourceChooserOpen(false), [title.mediaType, title.tmdbId, season, episode]);
  const [failedUrls, setFailedUrls] = useState(() => new Set());
  // What the menus offer: every row except the ones that failed a switch.
  const menuSources = useMemo(
    () => (failedUrls.size ? sources.filter((s) => !failedUrls.has(s.masterUrl)) : sources),
    [sources, failedUrls]);
  // The label a viewer sees for a row ("CastleTV 2"). ONE map per title,
  // over the full list with failed rows included (loadingModel labelRows), so
  // a name never changes during a start: the overlay, the advance toast, the
  // server chip and the Servers menu all read it. It used to be re-numbered
  // over the menu list, which drops failed rows, so one moment showed
  // "Switching to CastleTV 4" beside "playing CastleTV 3" (loading-ux finding 4).
  const titleKey = `${title.mediaType}:${title.tmdbId}:${season}:${episode}`;
  const rowLabelsRef = useRef({ key: null, map: {} });
  const rowLabels = useMemo(() => {
    const prev = rowLabelsRef.current.key === titleKey ? rowLabelsRef.current.map : {};
    const map = labelRows(prev, videoChoices(sources).map((c) => c.source));
    rowLabelsRef.current = { key: titleKey, map };
    return map;
  }, [sources, titleKey]);
  const rowLabel = useCallback((id, fallback) => {
    const vid = videoIdOf(id, sources);
    return (vid != null && rowLabels[vid]) || fallback || 'That server';
  }, [rowLabels, sources]);
  // A pick that went back: picked again, it plays only a fresh url (repick.js).
  const repick = useRepick({
    fetchRows: (target) => listBackendSources(title.mediaType, title.tmdbId, {
      season, episode, provider: String(target.provider).toLowerCase(), refresh: true,
    }),
    apply: (target, fresh) => {
      resolve.replaceSource(target.id, fresh);
      pickSourceRef.current?.({ ...target, ...fresh, id: target.id });
    },
    stay: (target) => {
      const here = rowLabel(currentSourceIdRef.current, resolve.currentSource);
      setNotice(`${rowLabel(target.id, target.provider)} has no new link. Staying on ${here}.`);
    },
    currentId: () => currentSourceIdRef.current,
  });
  repickRef.current = repick;

  /*
   * The loading screen's clock and attempts (lib/player/loadingModel.js).
   * One clock from Play (or an episode change) to the first frame, never
   * reset per overlay. Each source put on screen is one attempt; `k` in
   * "k of n tried" is their count, so it only goes up.
   */
  const playAtRef = useRef(Date.now());
  const searchAtRef = useRef(playAtRef.current);
  const firstListSizeRef = useRef(0);
  const [framedOnce, setFramedOnce] = useState(false);
  const framedOnceRef = useRef(false);
  const [attempts, setAttempts] = useState([]);
  const attemptsRef = useRef([]);
  // Why the open attempt is about to end, set where the failure is known
  // (onFatal) and read where the next attempt begins.
  const pendingReasonRef = useRef(null);
  const [loadNow, setLoadNow] = useState(() => Date.now());
  const putAttempts = useCallback((next) => { attemptsRef.current = next; setAttempts(next); }, []);
  const closeAttempt = useCallback((reason, state = RowState.FAILED) => {
    const list = attemptsRef.current;
    const last = list[list.length - 1];
    if (!last || last.endedAt != null) return;
    putAttempts([...list.slice(0, -1), { ...last, endedAt: Date.now(), state,
      reason: state === RowState.PLAYING || state === RowState.LEFT ? null : (reason || Reason.STOPPED) }]);
  }, [putAttempts]);
  // `asked`: the viewer picked another server, so the row being left closes
  // as LEFT (neutral, not counted as tried), never as a failure.
  const beginAttempt = useCallback((id, asked = false) => {
    if (id == null) return;
    const last = attemptsRef.current[attemptsRef.current.length - 1];
    if (last && last.endedAt == null && last.id === id) return;
    if (last && last.endedAt == null) {
      if (asked) closeAttempt(null, RowState.LEFT);
      else closeAttempt(pendingReasonRef.current);
    }
    pendingReasonRef.current = null;
    putAttempts([...attemptsRef.current,
      { id, startedAt: Date.now(), endedAt: null, state: RowState.STARTING, reason: null }]);
  }, [closeAttempt, putAttempts]);
  useEffect(() => {
    playAtRef.current = Date.now();
    searchAtRef.current = playAtRef.current;
    firstListSizeRef.current = 0;
    framedOnceRef.current = false;
    setFramedOnce(false);
    languageLeftRef.current = null;
    reloadFailedUrlsRef.current = new Set();
    pendingReasonRef.current = null;
    putAttempts([]);
  }, [titleKey, putAttempts]);

  /**
   * Recover from a dead stream without going back to the network.
   *
   * A resolve usually validates SEVERAL providers and keeps them in `sources`,
   * each with its own masterUrl - switching costs no round-trip at all. Falling
   * straight to resolve.load(true) threw that away: it cleared the stream, reset
   * the progress log and re-resolved from scratch, so a stale url meant a
   * spinner and 3-16s even though a working source was already in hand.
   *
   * Measured on the live box, that is the common case rather than the rare one:
   * of 95 validation failures, the two retried today both came back healthy on
   * the next attempt (vidzee and vidking, expired signed urls), and titles
   * routinely carry 5 sources.
   *
   * Returns true when it took over, so the caller only re-resolves as a last
   * resort. Never picks the source that just died.
   */
  // Sources whose url died THIS session, by source ID (lib/player/
  // deadSources.js: a provider name covers several rows). Skipped when
  // recovering, because
  // `provider !== currentSource` alone is not enough: after one switch the
  // original becomes eligible again, so two stale urls could hand the player
  // back and forth between them.
  //
  // Not repaired here, deliberately. Re-extracting costs a median 8.4-9.0s of
  // Chromium on a 2-core VM, and we would be spending it on a source nobody is
  // watching any more - the switch already restored the picture. The resolver
  // repairs it lazily instead: validate-on-read drops the stale row, and the
  // race re-extracts once on a 403 (see isExpiredReason) the next time this
  // title is resolved.
  const deadSources = useRef(new Set());
  // What is PLAYING (language, height), read by recoverBySwitching so a
  // failover keeps the spoken language. Filled after useHls below, because
  // the callback is declared before `hls` exists.
  const failoverCtxRef = useRef({ lang: null, height: null });
  // What a playback report needs, refreshed every render. Handlers below are
  // attached once per stream, so they must read this rather than close over
  // props that will be stale by the time an event fires.
  // One playback session per title/episode opened: every report of it carries
  // the same random playId, so the server counts one play (lib/plays/counter.js).
  // Set during render, so the first report of a new episode already has its id.
  const playIdRef = useRef(null);
  const playKeyRef = useRef(null);
  const playKey = `${title.mediaType}:${title.tmdbId}:${season}:${episode}`;
  // Per play: how often failover may re-resolve on its own, and which row
  // failures were already reported (lib/player/failoverBudget.js).
  const failoverBudgetRef = useRef(null);
  const reportOnceRef = useRef(null);
  // Per play: the "Shorter version" note was shown (runtimeCheck.lengthVerdict).
  const shorterNotedRef = useRef(false);
  // True while the hls.js level playing has no ENDLIST (live or growing): its
  // length is judged only after the first frame. Set once useHls is up.
  const lengthGrowingRef = useRef(() => false);
  if (playKeyRef.current !== playKey) {
    playKeyRef.current = playKey; playIdRef.current = newPlayId();
    if (failoverBudgetRef.current) failoverBudgetRef.current.reset();
    else failoverBudgetRef.current = createFailoverBudget();
    reportOnceRef.current = createReportOnce();
    shorterNotedRef.current = false;
  }
  // Long frames from Play to the first frame, per play (lib/player/longFrames.js).
  const longFramesRef = useRef(null);
  useEffect(() => {
    if (!longFramesRef.current) longFramesRef.current = createLongFrameMonitor();
    longFramesRef.current.start();
    return () => longFramesRef.current?.stop();
  }, [playKey]);
  // The runtime this play is checked against: the episode's, then the
  // series', then unknown (lib/player/episodeRuntime.js, APK Vms.kt parity).
  const episodeRuntime = useEpisodeRuntime({ mediaType: title.mediaType, tmdbId: title.tmdbId, season, episode });
  const { runtimeMin: playRuntimeMin, final: playRuntimeFinal } = playRuntime({
    mediaType: title.mediaType, seriesRuntimeMin: title.runtimeMin,
    episodeRuntimeMin: episodeRuntime.runtimeMin, lookup: episodeRuntime.lookup, recordFinal: runtimeFinal,
  });
  firstPickRuntimeRef.current = title.mediaType === 'movie' ? playRuntimeMin : null;
  raceCtxRef.current = {
    enabled: true, dead: deadSources.current, mediaType: title.mediaType,
    runtimeMin: title.mediaType === 'movie' ? playRuntimeMin : null,
    picked: viewerChoseRef.current || pickedIdRef.current != null,
    // The hedge's one move (rule 4): a server switch, not a failure. The head
    // is not marked dead or reported; it stays in the list.
    // A late move names the head it left (useResolve lateHedge): its failure goes back there (lateReturn).
    onSwitch: (row, opts) => switchSourceRef.current?.(row, null, opts?.lateFrom
      ? { ctx: { ...failoverCtxRef.current, lateFrom: opts.lateFrom, lateTo: row.id } } : undefined),
  };
  const reportCtx = useRef({});
  reportCtx.current = {
    playId: playIdRef.current,
    mediaType: title.mediaType, tmdbId: title.tmdbId, season, episode,
    provider: resolve.currentSource,
    // The server reduces this to a media identity (signature dropped), so the
    // learned ranking can tell two files from one provider apart.
    mediaUrl: stream?.masterUrl || null,
  };
  // One success report per stream.
  const reportedRef = useRef(false);
  const streamStartedAt = useRef(null);
  const playbackStats = useRef({ count: 0, totalMs: 0, activeSince: null, recoveries: 0 });
  // A manifest can be perfectly valid while belonging to the wrong title.
  // Keep this per stream so a bad provider is rejected before `playing` can
  // record it as a successful playback.
  const runtimeMismatchRef = useRef(false);
  // Metrics captured at the first frame. The success report can be deferred
  // until the runtime check can run, but startupMs must stay the first-frame
  // time: it feeds cachedStartupMaxMs and the learned ranking.
  const firstFrameMetricsRef = useRef(null);
  // Set after 10 s of real play on the current stream (effect below confirmPlayback).
  const playedEnoughRef = useRef(false);
  // Held in a ref of its own because reportMetrics is a useCallback([]) that
  // several handlers close over. Reading `resolve` directly there would capture
  // the first render's object and quietly go stale if the hook ever returns a
  // new one; a ref-of-ref cannot.
  const requestedAtRef = useRef(null);
  requestedAtRef.current = resolve.requestedAt ?? null;
  const reportMetrics = useCallback(() => {
    const s = playbackStats.current;
    const activeMs = s.activeSince ? Date.now() - s.activeSince : 0;
    return {
      // Time from the stream url arriving to the first frame. Deliberately
      // UNCHANGED, because it is not only a stat: it is compared against
      // cachedStartupMaxMs (8000) to decide whether to skip a cached source,
      // and it carries 1.5x weight in RANK. Widening it to include the resolve
      // would add 1.3s on a cache hit and 14.4s on a cold one (7-day p50s,
      // live VM), pushing ordinary rows past 8s and skipping caches that are
      // perfectly fine. Same number, same meaning, same threshold.
      startupMs: streamStartedAt.current ? Date.now() - streamStartedAt.current : 0,
      // What the viewer actually experiences: press Play to first frame,
      // resolve included. Reported alongside rather than instead, so the two
      // clocks are never mixed in one column and the gap between them IS the
      // resolve cost. Falls back to 0 when no request was recorded.
      waitMs: requestedAtRef.current?.current
        ? Date.now() - requestedAtRef.current.current
        : 0,
      stallCount: s.count,
      stallMs: s.totalMs + activeMs,
      recoveryCount: s.recoveries,
      device: playbackDevice(),
      connection: playbackConnection(),
      // The language playing (or chosen) when the report fires. Recorded as
      // context only: no langOk is sent, so it never becomes audio evidence.
      audioLang: failoverCtxRef.current?.lang || null,
      ...(longFramesRef.current?.snapshot() || {}),
    };
  }, []);

  // A failover waiting for the ?full=1 rows because no alive row carries the
  // wanted language (lib/player/fullWait.js, 784572 2026-12-21).
  // { ctx, startedAt, done(alt) }; the effect below settles it.
  const fullWaitRef = useRef(null);
  const [fullWaiting, setFullWaiting] = useState(false);
  const beginFullWait = useCallback((ctx, done) => {
    fullWaitRef.current = { ctx, startedAt: Date.now(), done };
    // The failed row (a wrong film on a runtime mismatch) must not play on.
    try { videoRef.current?.pause(); } catch { /* no element */ }
    setFullWaiting(true);
    try { console.info(`[failover] no ${ctx?.wanted || 'preferred-language'} row left; waiting up to ${FULL_WAIT_MS}ms for the full list`); } catch { /* log only */ }
  }, [videoRef]);
  const cancelFullWait = useCallback(() => {
    if (!fullWaitRef.current) return;
    fullWaitRef.current = null;
    setFullWaiting(false);
  }, []);

  // Every failure report goes through here: one failure of one row (provider +
  // file) is reported once per play, however often the row is retried.
  // `row`: the row that failed (default: the stream playing). A direct play that
  // failed before its frame is not host evidence for other viewers (reportReason).
  const reportFailure = useCallback((r, row) => {
    const out = { ...r, reason: reportReason(r.reason, reportRouteRef.current(row)) };
    if (!reportOnceRef.current.first(out)) return;
    reportPlayback(out);
  }, []);

  // Every row has failed. Re-resolve once per play (a refresh can find new
  // rows); after that end on the "no stream works" card, whose Try again is
  // the viewer's. movie/1793054 looped 18 minutes without this.
  // An automatic reload (every row failed) never plays a url that already
  // failed in this title, and keeps the viewer's position for a fresh one.
  // Nothing new back: the normal error. An outage is
  // not a dead url, so offline marks nothing.
  const autoReload = useCallback((why) => {
    const noStream = () => {
      try { console.info(`[failover] every row failed again (${why}); no stream works`); } catch { /* log only */ }
      try { videoRef.current?.pause(); } catch { /* no element */ }
      resolve.stop({ message: NO_STREAM_WORKS });
    };
    if (!failoverBudgetRef.current.take()) { noStream(); return; }
    const url = resolve.stream?.masterUrl;
    if (url && canFailOver(globalThis.navigator?.onLine)) reloadFailedUrlsRef.current.add(url);
    resumeAt.current = retryResumeAt(videoRef.current?.currentTime, lastPlayedAtRef.current);
    resolve.load(true, { skipUrls: [...reloadFailedUrlsRef.current],
      onNothing: () => { resumeAt.current = 0; noStream(); } });
  }, [resolve]);

  const recoverBySwitching = useCallback((reason = 'switch', { reported = false, prefer = null } = {}) => {
    // Already waiting for the full list: the failed row was handled once.
    if (fullWaitRef.current) return { waiting: true };
    closeAttempt(pendingReasonRef.current || reasonFromText(reason));
    if (resolve.currentSource) {
      markDead(deadSources.current,
        { id: resolve.currentSourceId, provider: resolve.currentSource });
      forgetProvider(title.mediaType, title.tmdbId, resolve.currentSource, season, episode);
      // Its kept rows may be stale: the next resolve of this title is fresh.
      forgetTitleStreams(title.mediaType, title.tmdbId, { season, episode, reason: 'row-failed' });
      // We are abandoning this source, so say why. Without this the knowledge
      // dies with the tab and the same bad source is chosen again next time.
      // `reported`: the caller already sent it (one failure is one report).
      if (!reported) reportFailure({ ...reportCtx.current, ...reportMetrics(), ok: false, reason });
    }
    // The start hedge's proven row for a head that failed outright
    // (RACE-SPEC-V2.md rule 5), while it is still alive.
    if (prefer?.masterUrl && !deadSources.current.has(deadKey(prefer))) {
      switchSourceRef.current?.(prefer);
      return prefer;
    }
    // No alive row in the wanted language and the full list still pending:
    // wait for it (capped at FULL_WAIT_MS) instead of leaving Telugu.
    const ctx = failoverCtxRef.current;
    const lang = wantedLanguage({ picked: ctx.picked,
      from: resolve.sources.find((s) => s.id === resolve.currentSourceId), ctx });
    const step = failoverStep({ sources: resolve.sources, dead: deadSources.current,
      ctx, lang, morePending: resolve.morePending });
    if (step.wait) {
      beginFullWait({ ...ctx, wanted: step.lang }, (alt) => {
        if (alt) switchSourceRef.current?.(alt);
        else autoReload('full-list wait');
      });
      return { waiting: true };
    }
    const alt = step.alt;
    if (!alt) return false;
    languageLeftRef.current = languageLeftFor({ lang, alt, rows: resolve.sources,
      dead: deadSources.current, morePending: resolve.morePending });
    switchSourceRef.current?.(alt);
    return alt;
  }, [resolve, reportMetrics, reportFailure, autoReload, closeAttempt, beginFullWait, title.mediaType, title.tmdbId, season, episode]);

  // Settle a wait: a wanted-language row landed, the full list ended, or the
  // cap passed. Then the same pick runs on the merged list.
  const { sources: resolveSources, morePending } = resolve;
  useEffect(() => {
    const w = fullWaitRef.current;
    if (!fullWaiting || !w) return undefined;
    const settle = () => {
      const cur = fullWaitRef.current;
      if (!cur) return;
      const waitedMs = Date.now() - cur.startedAt;
      const step = failoverStep({ sources: resolveSources, dead: deadSources.current,
        ctx: cur.ctx, lang: cur.ctx.wanted, morePending, waitedMs });
      if (step.wait) return;
      fullWaitRef.current = null;
      setFullWaiting(false);
      try { console.info(`[failover] full-list wait ended after ${waitedMs}ms -> ${step.alt?.provider || 'none'} (${(step.alt?.languages || []).join('/') || 'untagged'})`); } catch { /* log only */ }
      cur.done(step.alt);
    };
    settle();
    const t = setTimeout(settle, Math.max(0, FULL_WAIT_MS - (Date.now() - w.startedAt)));
    return () => clearTimeout(t);
  }, [fullWaiting, resolveSources, morePending]);
  // A new title or episode ends a wait.
  useEffect(() => { cancelFullWait(); }, [titleKey, cancelFullWait]);
  recoverBySwitchingRef.current = recoverBySwitching;

  // sameNameFilm (server): another film has this name, so a shorter copy may
  // be that film. One level (0.82), except on the viewer's own pick.
  const strictNow = useCallback(() => strictLength({ sameNameFilm: resolve.sameNameFilm, pickedByHand: pickedIdRef.current != null && pickedIdRef.current === currentSourceIdRef.current }),
    [resolve.sameNameFilm]);

  const rejectRuntimeMismatch = useCallback(() => {
    const expected = Number(playRuntimeMin);
    const actual = Number(videoRef.current?.duration) / 60;
    const durationSec = videoRef.current?.duration;
    // Before the first frame only a final length is judged: a live or growing
    // playlist is judged after it, as before (runtimeCheck.judgeBeforeFrame).
    if (!startedRef.current && !judgeBeforeFrame({ durationSec, growing: lengthGrowingRef.current() })) return false;
    if (runtimeMismatchRef.current) return false;
    const strict = strictNow();
    const verdict = lengthVerdict(expected, durationSec, title.mediaType, { strict });
    // A film's shorter version (0.6 to 0.82 of the runtime, 40 min or more)
    // plays on: confirmPlayback notes it. It leaves only for an untried row of
    // its language whose server durationSec is full length. Not a failure:
    // no report, not marked dead, so it stays the fallback if that row dies.
    if (verdict === 'shorter') {
      const playing = sourceListRef.current.find((s) => s.id === currentSourceIdRef.current);
      if (!playing || pickedIdRef.current === playing.id) return false;
      const exit = shorterExit({ sources: sourceListRef.current, playing, runtimeMin: expected,
        dead: deadSources.current, left: leftShortRef.current });
      if (!exit) return false;
      leftShortRef.current.add(exit.id);
      runtimeMismatchRef.current = true;
      try { console.info(`[runtime] ${playing.provider}: ${shorterNote(expected, durationSec)}; leaving for ${exit.provider} (full length ${Math.round(exit.durationSec / 60)} min)`); } catch { /* log only */ }
      switchSourceRef.current?.(exit);
      return true;
    }
    if (verdict !== 'mismatch') return false;
    runtimeMismatchRef.current = true;
    const reason = `runtime mismatch (${Math.round(actual)}m vs ${Math.round(expected)}m)`;
    reportFailure({ ...reportCtx.current, ...reportMetrics(), ok: false, reason });
    // The stream is technically valid, so HLS will not raise a fatal error.
    // Treat the identity mismatch like any other dead source and use an
    // already validated alternative before asking the resolver again.
    if (!recoverBySwitching(reason, { reported: true })) autoReload(reason);
    return true;
  }, [playRuntimeMin, recoverBySwitching, reportMetrics, reportFailure, autoReload, title.mediaType, strictNow]);

  // sameNameFilm can arrive with the ?full=1 answer, after a shorter row
  // started: from then on that row is judged strictly (not a hand pick).
  useEffect(() => {
    if (resolve.sameNameFilm) rejectRuntimeMismatch();
  }, [resolve.sameNameFilm, rejectRuntimeMismatch]);

  // 10 s of confirmed play on this stream (failoverBudget.realPlay): the
  // automatic re-resolve comes back (links can expire mid-film).
  const afterRealPlay = useCallback(() => {
    if (!realPlay({ playedEnough: playedEnoughRef.current, confirmed: reportedRef.current, mismatch: runtimeMismatchRef.current })) return false;
    failoverBudgetRef.current.reset();
    return true;
  }, []);

  // Confirm the stream as good, once per stream, and only when the runtime
  // check has passed. While runtimeMin or the duration is unknown nothing is
  // sent: the durationchange/poll effect below calls this again when the
  // check can run. A truncated file confirmed early ranked first forever.
  const confirmPlayback = useCallback(() => {
    if (reportedRef.current || runtimeMismatchRef.current || !startedRef.current) return false;
    // A title with no TMDB runtime is confirmed after 10 s of play, once the
    // full record says the runtime is really absent (lib/player/runtimeCheck.js).
    const durationSec = videoRef.current?.duration;
    const verdict = confirmVerdict({ runtimeMin: playRuntimeMin, durationSec,
                         runtimeFinal: playRuntimeFinal, playedEnough: playedEnoughRef.current,
                         mediaType: title.mediaType, strict: strictNow() });
    if (verdict !== 'ok' && verdict !== 'shorter') return false;
    reportedRef.current = true;
    // Played 10 s already (a title with no runtime): the play is real now.
    afterRealPlay();
    if (verdict === 'shorter') {
      // A shorter version plays on (Leo 949229: every Telugu copy 107 of 163
      // min). One note per play. No report: not a failure (no play_fails), and
      // not a confirmation, so it never outranks a full-length row of its
      // language (apiServer.js learnedFacts ranks confirmed rows first).
      if (!shorterNotedRef.current) { shorterNotedRef.current = true; setNotice(shorterNote(playRuntimeMin, durationSec)); }
      try { console.info(`[runtime] ${reportCtx.current.provider}: ${shorterNote(playRuntimeMin, durationSec)}, plays on`); } catch { /* log only */ }
      return true;
    }
    const c = reportCtx.current;
    // The last provider is remembered after 10 s of real play (P8), by the
    // timeupdate effect below, not here.
    // prefOk false: it played, but without Telugu. The server then does not
    // count it as a confirmation (656908: a Russian play lifted its row).
    const row = sourceListRef.current.find((s) => s.id === currentSourceIdRef.current);
    reportPlayback({ ...c, ...(firstFrameMetricsRef.current || reportMetrics()),
      provider: c.provider, ok: true, prefOk: preferredState(row) });
    return true;
  }, [playRuntimeMin, playRuntimeFinal, reportMetrics, afterRealPlay, title.mediaType, setNotice, strictNow]);

  // 10 s of real play on this stream (seeks do not count). Only a title with
  // no TMDB runtime needs it: confirmVerdict then reports the play good.
  useEffect(() => {
    playedEnoughRef.current = false;
    const v = videoRef.current;
    if (!stream || !v) return undefined;
    const reached = playedTimer();
    const onTime = () => {
      if (playedEnoughRef.current || !reached(v.currentTime)) return;
      playedEnoughRef.current = true;
      confirmPlayback();
      // Confirmed earlier: the play is real now (links can expire mid-film).
      afterRealPlay();
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [stream, confirmPlayback, afterRealPlay]);

  // P8: remember the provider once this stream has PLAYED 10 s (seeks do not
  // count). A runtime mismatch (wrong film) is never remembered.
  useEffect(() => {
    const v = videoRef.current;
    if (!stream?.provider || !v) return undefined;
    const reached = playedTimer();
    const onTime = () => {
      if (!reached(v.currentTime) || runtimeMismatchRef.current) return;
      // A row without Telugu is remembered only when the viewer chose it.
      const row = sourceListRef.current.find((s) => s.id === currentSourceIdRef.current);
      if (preferredState(row) === false && !viewerChoseRef.current) return;
      rememberProvider(title.mediaType, title.tmdbId, stream.provider, season, episode);
    };
    v.addEventListener('timeupdate', onTime);
    return () => v.removeEventListener('timeupdate', onTime);
  }, [stream, title.mediaType, title.tmdbId, season, episode]);

  const onFatal = useCallback((data, hls, src) => {
    // A fatal from the old head after the start hedge moved rows (its hls
    // lives until teardown) must not blame the new row.
    if (fatalFromOldSource(src, currentSourceIdRef.current)) {
      try { console.info(`[race] fatal from old row ${src.provider || src.id} ignored`); } catch { /* log only */ }
      return;
    }
    if (addAudioJourney.deviceFailed()) return; // add-audio: restore, check next
    // A viewer's own pick failed: put back what they were watching instead of
    // jumping to the first source in the list or covering the picture.
    // An expired signed url on the viewer's own pick: renew it once before
    // going back to the previous server.
    if (switchGuard.isPending() && fatalAction(data).kind === 'stale'
        && staleRefresh.tryRefresh(
          sourceListRef.current.find((s) => s.id === currentSourceIdRef.current))) return;
    // A server switch in flight that failed outright: drop that server and
    // move on to the next alive one (same language first), as the timeout does.
    const fa = fatalAction(data);
    // Offline, every source fails the same way. Blame none of them: end any
    // switch being judged, show the offline note, and retry on 'online'.
    if (fa.failover && !canFailOver(globalThis.navigator?.onLine)) {
      failSwitchRef.current?.('offline');
      resolve.setError({ message: OFFLINE_MESSAGE });
      return;
    }
    pendingReasonRef.current = reasonFromText(fa.kind);
    if (fa.failover && failSwitchRef.current?.(fa.reason || fa.kind)) return;
    if (switchGuard.fail()) return;
    // A 403/410 means the signed url went stale. Another provider's url is
    // almost certainly still good, so try that FIRST - it resumes at the same
    // position with no network round-trip - and only re-resolve if this was
    // the last source we had.
    const action = fatalAction(data);
    // The head failed while its start hedge runs (RACE-SPEC-V2.md rule 5):
    // the best proven row now, or on the first proof, or this failover after
    // RACE_MAX_MS. `finish` runs later then, so it reads the refs.
    const recover = (reason, opts) => (recoverBySwitchingRef.current || recoverBySwitching)(reason, opts);
    const finish = (prefer = null) => {
      if (action.kind === 'stale') {
        if (!recover(action.reason, { prefer })) autoReload(action.reason);
        return;
      }
      if (!action.failover) {
        try { hls?.startLoad(); } catch { /* torn down */ }
        return;
      }
      // Any other dead source: fail over to the next validated one first. It is
      // already in memory, so this costs no round trip. recoverBySwitching
      // marks this source dead and reports why, so the list cannot loop.
      // Only with nothing left does the viewer see an error.
      const who = currentSourceRef.current || 'This server';
      const whoLabel = rowLabel(currentSourceIdRef.current, who);
      const alt = recover(action.reason, { prefer });
      // Waiting for the full list: the loading state says so.
      if (alt?.waiting) return;
      if (alt) {
        // Before the first frame the loading card already says this.
        if (framedOnceRef.current) {
          // It was playing, so it stopped; it did not fail to start.
          setNotice(advanceNotice(whoLabel, rowLabel(alt.id, alt.provider),
            action.kind === 'novideo' || action.kind === 'codecs', true));
        }
        return;
      }
      // (recoverBySwitching already reported this source's failure.)
      // hls.js's own text ("manifestLoadError") names no provider and tells a
      // viewer nothing, so an unreachable origin gets plain words.
      resolve.setError({ message: action.kind === 'unreachable'
        ? `${who} is not responding, and no other server is left. Try again in a moment.`
        : action.message });
    };
    if ((action.failover || action.kind === 'stale')
        && resolve.hedgeHeadFailed(currentSourceIdRef.current, (row) => finish(row))) return;
    finish();
  }, [resolve, recoverBySwitching, switchGuard, staleRefresh, setNotice, rowLabel, addAudioJourney]);

  // Declared before useHls, which captures it in onHlsReady.
  const hlsInstance = useRef(null);
  /**
   * A TV gets leaner buffers and a 1080p ceiling.
   *
   * Resolved ONCE: useHls reads config through a ref, but a new object identity
   * every render is the exact hazard that once re-attached hls.js in a loop
   * until the tab ran out of memory.
   */
  const onTvDevice = useMemo(() => isTvDevice(), []);

  /**
   * Native controls instead of ours, on a TV.
   *
   * Fire TV's Silk is Chrome 70. Our overlay leans on :has() (Chrome 105),
   * min() (79), ResizeObserver, sticky-in-scroller and a capture-phase key
   * handler - and the reported symptom is that the settings sheet does not
   * open there. I cannot test that engine: a Silk user-agent on a modern
   * Chrome reported everything healthy while the real device failed.
   *
   * `<video controls>` on Fire TV was built and tested by Amazon against their
   * own remote, so it cannot be broken by our CSS or our key handling. The
   * source picker moves OUTSIDE the video, where native controls cannot reach
   * it - and on a TV that is the control that matters, because switching
   * provider is the real remedy for buffering.
   *
   * ?native=1 / ?native=0 overrides the guess and is remembered, so a wrong
   * call on either side costs one URL rather than a rebuild.
   */
  // Shares readOverride with ?tv=, so both remember for the same 24h and
  // neither can strand a laptop in the 10-foot layout indefinitely. These were
  // two near-identical copies before, and only one of them expired.
  //
  // NOT on VIDAA. Odin's native bar is a desktop bar driven by an on-screen
  // pointer: the remote cannot reach its buttons, which was the reported
  // "player is built for a mouse". There our own bar, which the D-pad drives
  // end to end, is the better default.
  const useNative = useMemo(
    () => readOverride('chitram.native', 'native',
      () => onTvDevice && !isVidaa(typeof navigator === 'undefined' ? '' : navigator.userAgent)),
    [onTvDevice]);
  /**
   * Remote-control key model. isTv() is the same sniff as onTvDevice plus the
   * remembered ?tv= override, so a desktop with ?tv=1 drives the player
   * exactly as a TV does. onTvDevice alone stays the buffer-profile switch.
   */
  const tvRemote = useMemo(() => isTvMode(), []);
  // A hybrid stream (video from one provider, audio renditions from another)
  // needs looser gap handling: the two sides share a cut but not a segmentation,
  // so fragment boundaries drift by up to ~2s and the default 0.5s maxBufferHole
  // stalls every seek. See HLS_CONFIG_HYBRID for the measurements.
  //
  // Read from the backend's own flag rather than sniffed from the URL, so only a
  // stream we actually assembled gets the looser tolerances.
  const isHybrid = Boolean(stream?.hybrid)
    || /\+/.test(String(stream?.provider || ''));
  const hlsConfig = useMemo(
    () => configFor({ tv: onTvDevice, hybrid: isHybrid }),
    [onTvDevice, isHybrid],
  );
  // The language the viewer last chose, which survives a source switch.
  //
  // Starts undefined so useHls falls back to the build-time PREFERRED_LANGUAGE
  // until the viewer actually expresses a preference; once they do, THAT wins
  // on every subsequent source. Held here rather than in useHls because a
  // paired/substituted language never goes through hls.pickAudio at all.
  const [wantLang, setWantLang] = useState(null);

  // "Alive, no frame" on a direct row: the next row at once (RACE-SPEC.md).
  // Set with the switch flow below. A direct row is never retried through
  // the proxy (owner decision 2026-12-26).
  const aliveNoFrameRef = useRef(null);
  // The stall ladder is made below; a fatal held for the link reaches it here.
  const recoveryRef = useRef(null);
  const hls = useHls({ videoRef, stream, onFatal, config: hlsConfig, linkUp,
    // The link came back after a held fatal: failures from before are not the server's.
    onLinkBack: () => recoveryRef.current?.noteLinkBack?.(),
    // An old row's verdict after the hedge moved rows: not the new row's.
    onAliveNoFrame: (src) => (fatalFromOldSource(src, currentSourceIdRef.current) ? true : aliveNoFrameRef.current?.() === true),
    // Real media on the playing row: the start hedge stands down (RACE-SPEC-V2.md).
    onMediaBytes: () => resolve.hedgeHeadBytes(currentSourceIdRef.current),
    onAnyBytes: () => { headBytesRef.current = currentSourceIdRef.current; },
    audioTagsOnly: sources?.find(source => source.id === currentSourceId)?.audioTagsOnly,
    preferredLanguage: wantLang, onLanguage: setWantLang,
    onHlsReady: (h) => { hlsInstance.current = h; } });
  reportRouteRef.current = (row = stream) => {
    const playing = Boolean(row && stream && row.id === stream.id);
    return {
      direct: playing ? hls.routeRef.current === 'direct' : planPlayUrl(row).mode === 'direct',
      framed: playing ? startedRef.current : false,
    };
  };
  // The level playing (or loading) has no ENDLIST: a live or growing playlist.
  lengthGrowingRef.current = () => {
    const h = hls.hlsRef.current;
    if (!h || !Array.isArray(h.levels)) return false;
    const lv = h.levels[h.currentLevel >= 0 ? h.currentLevel : h.loadLevel];
    return Boolean(lv?.details?.live);
  };
  // Menu labels only; failover and pairing read hls.audioTracks.
  const currentRow = sources?.find((s) => s.id === currentSourceId) || null;
  const menuAudioTracks = useMemo(() => displayAudioTracks(hls.audioTracks, currentRow),
    [hls.audioTracks, currentRow]);
  const discoveredTracksRef = useRef(null);
  discoveredTracksRef.current = { tracks: hls.audioTracks, selected: hls.currentAudio };
  // Same fallback as switchSource: the viewer's pick, else the track playing
  // (initialAudioTrack auto-picks Telugu without ever setting wantLang), else
  // the row's language when the track name is generic ("Audio").
  failoverCtxRef.current = {
    lang: failoverLanguage({
      wantLang,
      track: hls.audioTracks?.find((t) => t.id === hls.currentAudio),
      row: sources?.find((s) => s.id === currentSourceId),
    }),
    // The viewer's own language pick, if any (fullWait.wantedLanguage).
    picked: wantLang || null,
    height: qualityHeight(sources?.find((s) => s.id === currentSourceId)?.quality)
      || hls.levels?.[hls.currentLevel]?.height
      || null,
  };

  // Audio playing over a black screen raises no hls.js error (HEVC on Chrome
  // Android, The Paradise 2026-11-19). Treat it as fatal so the normal
  // failover path and its toast run. Not for the embed or an audio-only row.
  // TV: Home stops the film (APK BackHold.kt).
  useBackHold({ videoRef, enabled: tvRemote, streamKey: `${stream?.masterUrl || ''}:${embedOn}` });
  useNoPictureGuard({
    videoRef,
    streamKey: stream?.masterUrl || null,
    enabled: !embedOn && !stream?.audioOnly,
    onNoPicture: () => onFatal({ details: 'noVideoFrames', fatal: true,
      message: 'This device cannot show the picture for this stream.' }, hlsInstance.current),
  });

  // A browser can report the network back before hls.js has decided to retry
  // its last fragment. Nudge it once, and retry playback if the element was
  // paused by the outage. This is intentionally best-effort; the normal HLS
  // recovery ladder still owns provider switching.
  // Record whether an error appeared while offline (any producer: onFatal,
  // failSwitch, a resolve that failed offline).
  useEffect(() => {
    errorWhileOfflineRef.current = Boolean(error)
      && (!onlineRef.current || !canFailOver(globalThis.navigator?.onLine));
  }, [error]);

  useEffect(() => {
    const act = offlineAction({ online, error, errorWhileOffline: errorWhileOfflineRef.current });
    // The error card came from the outage: retry everything now it is back.
    if (act === 'retryAll') { errorWhileOfflineRef.current = false; retryAllRef.current?.(); return; }
    if (act !== 'nudge' || !stream) return;
    try { hls.hlsRef.current?.startLoad?.(); } catch { /* hls may be tearing down */ }
    const v = videoRef.current;
    if (v?.paused) v.play().catch(() => {});
  }, [online, stream, error, hls.hlsRef]);

  const retryNetwork = useCallback(() => {
    try { hls.hlsRef.current?.startLoad?.(-1); } catch { /* best-effort */ }
    videoRef.current?.play?.().catch(() => {});
  }, [hls.hlsRef]);

  /**
   * Keep ABR off rungs a TV box cannot decode in real time.
   *
   * A dropped-frame stall from a 4K rung looks identical to a network problem,
   * so this bounds what ABR reaches for. Re-applied per stream because the
   * ladder belongs to the source, and cleared for a non-TV so a shared cache
   * of this component never leaks a cap onto a laptop.
   */
  useEffect(() => {
    const h = hlsInstance.current;
    if (!h) return;
    const levels = h.levels || [];
    const tvCap = onTvDevice ? tvLevelCap(levels) : -1;
    // Every web segment is relayed through /api/seg and billed as Vercel
    // egress, so the 4K rung costs ~2.6x the bytes for a picture no screen in
    // this household can show. Applies everywhere, not just on a TV; the
    // manual quality picker sets currentLevel and is unaffected.
    const defaultCap = defaultLevelCap(levels);
    const network = typeof navigator !== 'undefined' ? navigator.connection : null;
    const apply = (connection) => {
      const netCap = networkLevelCap(levels, connection);
      const caps = [tvCap, netCap, defaultCap].filter(i => i >= 0);
      if (!caps.length) { h.autoLevelCapping = -1; return; }
      const cap = caps.sort((a, b) => (levels[a]?.height || Infinity) - (levels[b]?.height || Infinity))[0];
      h.autoLevelCapping = cap;
    };
    apply(network);
    const onChange = () => apply(navigator.connection);
    network?.addEventListener?.('change', onChange);
    return () => network?.removeEventListener?.('change', onChange);
  }, [onTvDevice, stream, hls.levels]);

  const recovery = useRecovery({
    videoRef, hlsRef: hls.hlsRef, stream, online, titleKey,
    // The server record's own no-byte limit (lib/player/segmentLimit.js).
    segmentTimeoutMs: currentRow?.segmentTimeoutMs ?? null,
    // A failure with no HTTP status: our origin answers = the host's fault,
    // switch; no answer = the viewer's link, hold and resume this server.
    linkUp,
    // A STALL is a dead source too, so take the same route a 403 does:
    // switch to another provider first, and only re-resolve if this was the
    // last one we had.
    //
    // This used to call resolve.load(true) directly, which re-resolves and is
    // handed the SAME top-ranked source back - so a provider that stalls
    // stalled again, and the viewer sat buffering with validated alternatives
    // unused in the cache. Observed on Karuppu (tmdb 1367220): mapple's 4K
    // stalls where vidking's 1600p plays immediately.
    //
    // recoverBySwitching marks the current source dead first, so the ladder
    // cannot hand back the provider that just failed.
    // A source that never started (`startup`) only switches: with nothing
    // left, the ladder's own 'stuck' stage offers the manual escape instead
    // of a refresh=1 fan-out every 25s against rate-limited providers.
    // A mid-play stall (lib/player/switchRules.js stallAction): a hand pick
    // that has not really played goes back; the last row left is kept while
    // its bytes still come (returning false tells the ladder it was kept).
    onReResolve: ({ startup = false, bytesCame = false } = {}) => {
      if (!canFailOver(globalThis.navigator?.onLine)) return undefined;  // outage, not a dead source
      const current = resolve.currentSourceId;
      const otherAlive = Boolean(resolve.morePending) || resolve.sources.some((s) => s?.masterUrl
        && s.id !== current && !deadSources.current.has(deadKey(s)));
      const action = stallAction({ guardPending: switchGuard.isPending(), startup, bytesCame, otherAlive });
      if (action === 'back' && switchGuard.fail()) return undefined;
      if (action === 'keep') return false;
      playbackStats.current.recoveries += 1;
      if (!recoverBySwitching(startup ? 'startup stall' : 'stall') && !startup) autoReload('stall');
      return undefined;
    },
  });
  recoveryRef.current = recovery;

  /**
   * Learn what this device can decode, and cap to it.
   *
   * This is the half that ABR cannot do: a box whose decoder cannot keep up
   * drops frames while the bytes arrive perfectly on time, so no bandwidth
   * estimate - however fast - would ever notice. Dropped frames are the only
   * signal that separates "the network is slow" from "this hardware cannot
   * play this rung", and the two need opposite responses.
   */
  useDeviceCapability({
    videoRef, hlsRef: hls.hlsRef, stream,
    onCap: (h) => setNotice(`Playing at ${h}p. This device was dropping frames above it.`),
  });

  const subtitles = useSubtitles({
    imdbId: title.imdbId, season, episode,
    // The runtime lets the picker reject a file cut for a different length -
    // measured on RRR, whose English variants span 172-180min against 187.
    // The episode's own runtime for a series (lib/player/episodeRuntime.js);
    // 0 while unknown, which filters nothing.
    runtimeMin: playRuntimeMin || 0,
    onError: setNotice,
    // The playing row's own files (ShowsSt, Vidrift, Nexus, Insertunit,
    // VidRock), shown beside the catalogue's; they change with the source.
    rowSubtitles: currentRow?.subtitles,
    // The video's own subtitle tracks, listed first as the APK lists them and
    // loaded only when picked (lib/player/videoSubs.js).
    videoSubs: hls.videoSubs,
    videoSubsReady: hls.videoSubsReady,
  });
  // Load and show the picked video track, or none. Only a viewer's pick sets it.
  const pickVideoSub = hls.pickVideoSub;
  useEffect(() => { pickVideoSub?.(subtitles.videoSub); }, [pickVideoSub, subtitles.videoSub, hls.videoSubs]);

  /**
   * Captions are painted by us, not the browser.
   *
   * The UA positions cues against the <video> ELEMENT; object-fit:contain
   * letterboxes the picture inside it, so on a 1280x900 element showing a
   * 16:9 film the cues landed 90px below the picture, in the black bar - and
   * further out on a taller window. Our own overlay is sized to the picture.
   */
  /**
   * How the picture fills the screen.
   *
   * A window that is not 16:9 letterboxes - measured 172px of black on each
   * side of a 1578px window. `contain` shows the whole frame with bars,
   * `cover` fills the screen and crops the overhang, `fill` stretches. Every
   * TV player offers this because the right answer depends on the film and on
   * how much the viewer minds either bars or a crop.
   */
  const [fit, setFit] = useState(DEFAULT_FIT);
  // Every film starts in Fit width on the REAL picture (baked bars removed,
  // autoFit.js), on every screen: no side bars, top and bottom cut where the
  // screen is wider than the film (owner, 2026-12-25: the old 10% crop limit
  // left side bars on phones). Re-placed on every resize and rotation.
  // A hand choice holds for this film only: the previous choice is
  // deliberately not restored. An old 'auto' value means Fit width.
  //
  // The value is still WRITTEN on change, so nothing else that reads
  // chitram.fit breaks; it is simply not read back at startup.
  const cycleFit = useCallback(() => {
    setFit(f => {
      const next = { width: 'contain', contain: 'cover', cover: 'fill', fill: 'width' }[normalizeFit(f)];
      try { localStorage.setItem('chitram.fit', next); } catch { /* private mode */ }
      // No toast. A fit change is the most self-evident action in the player -
      // the picture visibly reframes - so naming it puts a card over the very
      // frame the viewer is looking at to judge the change.
      return next;
    });
  }, []);

  /**
   * Set a specific fit mode.
   *
   * cycleFit only advances to the next one, which suits a single icon button.
   * The TV bar shows all three at once, so it needs to pick one directly - and
   * the persistence and the notice have to happen either way, so both paths go
   * through here.
   */
  const applyFit = useCallback((next) => {
    if (!['auto', 'width', 'contain', 'cover', 'fill'].includes(next)) return;
    const mode = normalizeFit(next);
    setFit(mode);
    try { localStorage.setItem('chitram.fit', mode); } catch { /* private mode */ }
    // Silent, like cycleFit: the reframe is its own feedback, and the settings
    // sheet already shows which mode is selected.
  }, []);

  const ep = useEpisodeProgress({
    videoRef, title, season, episode, epTitle, enabled: Boolean(onNext),
  });

  // Controls stay up while a menu is open or playback is paused — hiding them
  // mid-interaction is the classic player annoyance.
  const [menuOpen, setMenuOpen] = useState(false);

  /**
   * NetMirror, as its own flow.
   *
   * The backend skips NetMirror in the main list whenever Castle's demux
   * already offers Telugu (apiServer.js GATED_BY_DEMUX): NetMirror takes 5-22s
   * and rate limits per IP, and the first picture should not wait on it. But
   * that dropped it entirely - each NetMirror row is a different audio
   * language / platform (Netflix Telugu, Prime Hindi...), and none of them
   * reached the Source list.
   *
   * So ask for it separately, once per title, after playback has started, and
   * merge whatever comes back. The picture never waits; the rows appear when
   * they land. When the main list already carried NetMirror this is a cache
   * hit on the server and merges onto the same rows.
   *
   * Keyed on whether a stream EXISTS, not on the stream object: a source
   * switch replaces the object, and must not re-ask or cancel this.
   */
  const netmirrorSources = useNetmirrorSources({
    hasStream: Boolean(stream), mediaType: title.mediaType, tmdbId: title.tmdbId,
    season, episode, mergeSources,
  });
  // Buffering keeps the bar up, so a stall shows where playback is instead
  // of a frozen picture with nothing on it.
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return undefined;
    const on = () => setStalled(true);
    const off = () => setStalled(false);
    v.addEventListener('waiting', on);
    v.addEventListener('playing', off);
    v.addEventListener('emptied', off);
    return () => {
      v.removeEventListener('waiting', on);
      v.removeEventListener('playing', off);
      v.removeEventListener('emptied', off);
      setStalled(false);
    };
  }, [stream, videoRef]);
  const controls = useControlVisibility({
    holdOpen: menuOpen || !playing || stalled,
    surface: videoRef.current?.parentElement ?? null,
    hideMs: (onTvDevice || tvRemote) ? HIDE_TV_MS : HIDE_MS,
  });

  /** The player root — the element that goes fullscreen, and the cue-lift base. */
  const playerRef = useRef(null);
  // Declared after playerRef (no-use-before-define broke `next build`).
  const closeSourceChooser = () => {
    setSourceChooserOpen(false);
    playerRef.current?.querySelector('[data-action="choose-server"]')?.focus();
  };
  // aria-modal: Tab stays in the player instead of walking to the page behind.
  useFocusTrap(playerRef);
  // Picture placement from the real picture for the chosen fit, recomputed on
  // resize, rotation, fullscreen and source or quality change (autoFit.js).
  // One file = title (and episode), provider and row; useAutoFit adds the frame size.
  const autoFitRow = sources.find((s) => s.id === currentSourceId);
  const autoFitFile = stream?.provider
    ? [`${title.mediaType}/${title.tmdbId}${season || episode ? `/${season}x${episode}` : ''}`, stream.provider,
       [autoFitRow?.name || stream.name, autoFitRow?.quality || stream.quality].filter(Boolean).join(' ')]
    : null;
  const autoFit = useAutoFit({ videoRef, stageRef: playerRef, fit, native: useNative, file: autoFitFile });
  const cues = useCueOverlay({ videoRef, subUrl: subtitles.subUrl,
                               videoTrack: subtitles.videoSub ? hls.videoSubTrack : null, fit: autoFit.resolved || normalizeFit(fit),
                               enabled: !useNative, layout: autoFit.layout });
  const revealControls = controls.reveal;
  // One TV scrub for every key that moves the film (bar, hidden bar, media
  // keys, native path). The film keeps playing while a key is held; the seek
  // happens once after release (lib/player/tvScrub.js). Declared before the
  // keydown effect below so its Back/OK listener runs first.
  // Overlays read at key time: a menu, the server chooser, the Next-episode
  // card or an error card owns OK (okTakesScrub).
  const scrubOverlayRef = useRef(false);
  const tvScrub = useTvScrub({
    videoRef, onCommit: () => revealControls(),
    request: resolve.requestKey,
    overlay: () => scrubOverlayRef.current,
  });
  scrubOverlayRef.current = Boolean(menuOpen || sourceChooserOpen || (ep.ended && ep.nextEp) || error);
  const tvScrubState = useTvScrubState(tvScrub);
  // The bar control a remote last stood on: revealing the bar returns there.
  const lastBarFocus = useRef(null);
  useEffect(() => {
    const root = playerRef.current;
    if (!root) return undefined;
    const onIn = (e) => { if (e.target.closest?.('.pctl')) lastBarFocus.current = e.target; };
    root.addEventListener('focusin', onIn);
    return () => root.removeEventListener('focusin', onIn);
  });

  /**
   * Rotate-to-fullscreen.
   *
   * Fullscreened on the .player root rather than the <video>: the control bar,
   * the cue layer and the settings sheet are all siblings of the video, and
   * fullscreening the video alone would leave every one of them behind on a
   * page nobody can see. Disabled on the native-controls path, where the UA's
   * own player owns the fullscreen affordance.
   */
  const rotate = useRotateFullscreen({
    boxRef: playerRef,
    enabled: Boolean(stream) && !useNative,
  });

  /**
   * Record real interactions so a rotation can spend their activation.
   *
   * Listened for at the root in the capture phase rather than wired into each
   * handler: every control already stops propagation to keep taps off the
   * picture, so a bubbling listener would never see the play button - the one
   * tap most likely to precede a rotation. These are exactly the event types
   * the HTML spec counts as activation triggers, so nothing else is worth
   * recording.
   */
  const armRotate = rotate.arm;
  useEffect(() => {
    const root = playerRef.current;
    if (!root) return;
    const evts = ['pointerdown', 'pointerup', 'touchend', 'keydown'];
    evts.forEach(n => root.addEventListener(n, armRotate, { capture: true, passive: true }));
    return () => evts.forEach(n =>
      root.removeEventListener(n, armRotate, { capture: true }));
  }, [armRotate, stream]);

  /**
   * How far to lift captions so the control bar does not cover them.
   *
   * CSS cannot answer this. The bar is a strip at the foot of the WINDOW while
   * the picture is a letterboxed box floating inside it, so whether they touch
   * at all is a relationship between two boxes. The flat 96px this replaced -
   * and the 26% that replaced that - lifted the caption even when the bar was
   * nowhere near the picture. Measured from the live DOM on a tall narrow
   * window: the picture ended at y499 and the bar began at y1054, 555px apart,
   * yet the caption still rose 36px inside a 138px-tall picture.
   *
   * The lift is the actual overlap, and 0 whenever they do not meet.
   */
  useEffect(() => {
    const root = playerRef.current;
    if (!root) return;
    const apply = () => {
      const bar = root.querySelector('.pctl-bottom');
      const layer = root.querySelector('.cue-layer');
      if (!layer) return;
      const l = layer.getBoundingClientRect();
      // Only the part of the bar that actually sits over the picture, capped
      // so a short picture never pushes the caption out of frame.
      const lift = bar
        ? cueLiftPx({ layer: l, bar: bar.getBoundingClientRect(), visible: controls.visible })
        : 0;
      // 8% of the picture at rest, overlap + 12px while the bar covers it.
      root.style.setProperty('--cue-bottom', `${cueBottomPx(l.height, lift)}px`);
    };
    apply();
    // The bar animates in, so its box is not final on the first frame.
    const t = setTimeout(apply, 260);
    window.addEventListener('resize', apply);
    return () => { clearTimeout(t); window.removeEventListener('resize', apply); };
  }, [controls.visible, cues.box, cues.text]);

  /**
   * Lock the page behind the player.
   *
   * The player is a fixed, full-screen dialog, but the detail page underneath
   * kept its own scroll - so its scrollbar showed over the film and a stray
   * wheel or D-pad press scrolled a page nobody could see. The offset is
   * restored on close, or leaving the player would jump you to the top of a
   * page you had scrolled.
   */
  useEffect(() => {
    const y = window.scrollY;
    const { overflow, position, top, width } = document.body.style;
    // position:fixed rather than overflow:hidden alone - iOS Safari ignores
    // the latter on body and keeps rubber-banding.
    document.body.style.overflow = 'hidden';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${y}px`;
    document.body.style.width = '100%';
    return () => {
      document.body.style.overflow = overflow;
      document.body.style.position = position;
      document.body.style.top = top;
      document.body.style.width = width;
      window.scrollTo({ top: y, left: 0, behavior: 'instant' });
    };
  }, []);

  /**
   * Keyboard and remote control of playback.
   *
   * The help overlay has always advertised nine player shortcuts and NONE of
   * them existed - no keydown handler lived in the player at all. On a laptop
   * that was a missing nicety; on a TV it made the player a trap, because the
   * only way out was the X button inside a control bar that hides itself and
   * that the D-pad could not reach.
   *
   * Back/Escape closes. TV remotes send Backspace or BrowserBack rather than
   * Escape, and some Tizen/webOS builds report keyCode 461/10009 with no
   * usable `key`, so all of those are treated as Back.
   */
  useEffect(() => {
    // Native controls own the remote entirely: Amazon's bar handles play,
    // seek and volume, and a capture-phase handler competing with it is
    // exactly the kind of interference this mode exists to avoid. Back still
    // needs to work, so that alone is kept.
    const onKey = (e) => {
      const el = document.activeElement;
      // Never steal keys from a text field or a native select.
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      const v = videoRef.current;

      // Remote media keys (VIDAA sends bare keyCodes 415/19/413/417/412).
      // Stop leaves the film, the same as Back.
      const media = mediaKeyAction(e);
      const isBack = e.key === 'Escape' || e.key === 'Backspace'
        || e.key === 'BrowserBack' || e.key === 'GoBack'
        || e.keyCode === 461 || e.keyCode === 10009 || e.keyCode === 8
        || media === 'stop';
      // Inside the embed their player owns the keys; only Back is ours.
      if (embedOnRef.current && !isBack) return;
      if (isBack) {
        const back = tvPlayerBack({ menuOpen, chooserOpen: sourceChooserOpen,
          controlsVisible: controls.visible, framed: framedOnce });
        // The loading screen's server chooser sits over everything: close it first.
        if (back === 'close-chooser') { closeSourceChooser(); e.preventDefault(); return; }
        // A menu is the innermost layer: close that first, so Back means
        // "up one level" rather than always "leave the film".
        if (menuOpen) { setMenuOpen(false); e.preventDefault(); return; }
        // TV model (Netflix, YouTube TV, Leanback): Back hides visible controls
        // before it leaves the player. One press each, no confirm. User
        // 2026-12-20: never leave on the first Back while the controls are open.
        // Before the first frame the bar is covered, so Back leaves (tvPlayerBack).
        if ((onTvDevice || tvRemote) && !useNative && back === 'hide-controls') {
          controls.hide(); e.preventDefault(); return;
        }
        e.preventDefault();
        onClose?.();
        return;
      }
      if (!v) return;

      // A focused control owns Enter, Space AND the arrows - that is how a
      // remote's OK presses a button and how the D-pad moves between them.
      // Declared before the native branch because both paths need it.
      const onControl = el && el !== document.body
        && el.matches?.('button, a, [role="button"], [role="menuitemradio"], input');

      /**
       * Seeking works on BOTH paths.
       *
       * The native branch used to stop here, on the assumption that Fire TV's
       * own control bar owns the remote - but its arrow handling is not
       * reliable, and standing down entirely left the viewer with no way to
       * skip at all. Left/right seek is the single most-used control on a
       * remote, so it is handled here regardless.
       *
       * Only when focus is NOT on a control: arrows are also how the D-pad
       * moves between buttons, and stealing them there would trap focus. The
       * `onControl` guard above already returns for Enter and Space; this is
       * the same idea for the arrows.
       */
      // FastForward/Rewind are dedicated keys, so unlike the arrows they seek
      // even with focus on a control, and on the native path too.
      // They move the TV scrub marker; the film seeks once after release.
      if (media === 'forward' || media === 'rewind') {
        tvScrub.press(media === 'forward' ? 'right' : 'left', { repeat: e.repeat });
        if (!useNative) revealControls();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // Explicit Play and Pause are idempotent, so they are safe on the native
      // path too, where a TV defaults (VIDAA included) and where the native
      // bar may or may not handle the remote's vendor keyCodes.
      if (media === 'play') { v.play().catch(() => {}); e.preventDefault(); return; }
      if (media === 'pause') { v.pause(); e.preventDefault(); return; }

      /**
       * TV remote on our own bar: one rule, in tvPlayerKey (lib/tvKeys.js).
       * Left/Right seek and OK toggles unless focus is on a visible control;
       * Up/Down bring the bar up with focus on Play, so the bar is always one
       * press away and focus never starts on an invisible button.
       */
      if (tvRemote && !useNative) {
        const onSlider = el?.getAttribute?.('role') === 'slider';
        const bar = playerRef.current?.querySelector('.pctl');
        const inBar = Boolean((onControl || onSlider) && bar?.contains(el));
        // A card over the film (Next episode, an error, the embed bar) owns
        // its own buttons: OK on "Play next" must press it, not pause.
        if (onControl && !inBar && playerRef.current?.contains(el)) return;
        const act = tvPlayerKey({ key: e.key, controlsVisible: controls.visible, focusInBar: inBar });
        if (act) {
          // Focus lands in the bar it reveals, never on <body>: a seek on the
          // timeline (the next Left/Right scrubs, as on Netflix), OK on Play.
          if (act === 'rewind' || act === 'forward') {
            // The first press with the bar hidden is a scrub too: marker only,
            // one seek after release. Stopped here so the slider, focused
            // below, never sees the same key twice.
            tvScrub.press(act === 'rewind' ? 'left' : 'right', { repeat: e.repeat });
            if (!inBar) bar?.querySelector('[role="slider"]')?.focus({ preventScroll: true });
            e.stopPropagation();
          } else if (act === 'toggle') {
            v.paused ? v.play().catch(() => {}) : v.pause();
            if (!inBar) bar?.querySelector('[data-primary]')?.focus({ preventScroll: true });
          }
          else if (act === 'enter-bar') {
            // Back to the control used last, else Play.
            const last = lastBarFocus.current;
            const target = last && bar?.contains(last) ? last
              : playerRef.current?.querySelector('.pctl [data-primary]');
            target?.focus({ preventScroll: true });
          }
          revealControls();
          e.preventDefault();
          return;
        }
        if (inBar) return;                    // the bar's: dpad moves, OK presses
      }

      if (useNative) {
        if (onControl) return;               // let the D-pad navigate
        // A TV remote: the same scrub, shown by the label over the film.
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          tvScrub.press(scrubDir(e), { repeat: e.repeat });
          e.preventDefault();
          return;
        }
        // Everything else on native belongs to the UA's own controls.
        return;
      }

      // Arrows are the D-pad's navigation keys on a TV, so they must not scrub
      // while a remote moves between buttons. That was implemented as
      // `controls.visible`, which is wrong on a LAPTOP: any mouse move or key
      // press reveals the controls, so left/right were swallowed almost all of
      // the time and the seek keys appeared dead.
      //
      // The real condition is whether focus is sitting ON a control, which is
      // what `onControl` already tells us and is how Enter and Space are
      // handled just below. A keyboard user with focus on the picture now
      // seeks; a remote moving across the button row still navigates.
      const navigating = (onTvDevice || tvRemote) && (controls.visible || onControl);
      const seek = (d) => { if (v.duration) v.currentTime =
        Math.max(0, Math.min(v.duration, v.currentTime + d)); };

      // Enter and Space belong to a focused control - that is how a remote's OK
      // presses a button. Space defers on a TV ONLY: there, focus is the only
      // way to point at anything, so a button legitimately holds it. On a
      // laptop the pointer does the pointing and focus is merely left behind by
      // the last click, so after touching any control once Space was handed to
      // that button for the rest of the film - play/pause looked dead until the
      // viewer clicked the picture to move focus away. Enter still defers
      // everywhere, being the unambiguous "activate the focused thing" key.
      if (onControl && e.key === 'Enter') return;
      if (onControl && (onTvDevice || tvRemote) && (e.key === ' ' || e.key === 'Spacebar')) return;
      // Off-TV Space is the player's, so stop the browser ALSO scrolling the
      // page or re-firing the button focus was left on.
      if (onControl && (e.key === ' ' || e.key === 'Spacebar')) e.preventDefault();

      // Toggle only off the native path: there the UA's own bar may toggle
      // too, and two toggles cancel out.
      if (media === 'toggle') {
        v.paused ? v.play().catch(() => {}) : v.pause();
        e.preventDefault();
        return;
      }

      switch (e.key) {
        case ' ': case 'Spacebar': case 'k':
          v.paused ? v.play().catch(() => {}) : v.pause(); break;
        case 'l': seek(10); break;
        case 'j': seek(-10); break;
        // A TV keeps playing while the key is held (tvScrub); a laptop seeks.
        case 'ArrowRight': if (navigating) return; if (onTvDevice) tvScrub.press('right', { repeat: e.repeat }); else seek(10); break;
        case 'ArrowLeft':  if (navigating) return; if (onTvDevice) tvScrub.press('left', { repeat: e.repeat }); else seek(-10); break;
        case 'ArrowUp':    if (navigating) return;
          v.volume = Math.min(1, v.volume + 0.1); v.muted = false; break;
        case 'ArrowDown':  if (navigating) return;
          v.volume = Math.max(0, v.volume - 0.1); break;
        case 'm': v.muted = !v.muted; break;
        case 'f':
          // The player box on desktop/Android; the <video> native path on iPhone.
          toggleFullscreen(playerRef.current || v.parentElement);
          break;
        case 'c': setMenuOpen(o => !o); break;
        default:
          if (/^[0-9]$/.test(e.key) && v.duration) {
            v.currentTime = v.duration * (Number(e.key) / 10);
            break;
          }
          return;   // not ours: leave it for the D-pad
      }
      e.preventDefault();
    };
    // Capture, so the player owns these keys before the global D-pad handler
    // turns an arrow into a focus move.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [videoRef, onClose, menuOpen, controls.visible, revealControls, useNative, onTvDevice, tvRemote, framedOnce, sourceChooserOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * When the bar fades out, focus leaves it.
   *
   * Otherwise focus stays on a button nobody can see, and the next Left/Right
   * walks the invisible row instead of seeking. With focus back on the page
   * the next key is the "bar hidden" case in tvPlayerKey.
   */
  useEffect(() => {
    if (!tvRemote || controls.visible) return;
    const a = document.activeElement;
    if (a && a !== document.body && playerRef.current?.querySelector('.pctl')?.contains(a)) a.blur();
  }, [tvRemote, controls.visible]);

  // Opening the player leaves focus on the page's Play button BEHIND it. On a
  // remote that is an invisible focus; drop it so the first key is the
  // player's.
  useEffect(() => {
    if (!tvRemote) return;
    const a = document.activeElement;
    if (a && a !== document.body && !playerRef.current?.contains(a)) a.blur();
  }, [tvRemote]);

  // Feed the stall ladder bytes, request starts and failed loads, so it can
  // tell a slow stream from a stuck one (useRecovery rule 3).
  useEffect(() => {
    const h = hls.hlsRef.current;
    if (!h) return undefined;
    return watchHlsLoads(h, recovery);
  }, [hls.hlsRef, recovery, stream]);

  // The loading screen's seconds tick until the first frame of this start.
  useEffect(() => {
    if (framedOnce || error) return undefined;
    setLoadNow(Date.now());
    const id = setInterval(() => setLoadNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [framedOnce, error]);

  // Every stream put on screen is an attempt (the first answer, a failover,
  // a pick). A pair id counts as its video row.
  useEffect(() => {
    if (!stream) return;
    const id = currentSourceIdRef.current;
    beginAttempt(videoIdOf(id, sourceListRef.current) ?? id);
  }, [stream, beginAttempt]);

  // Remember the last position that played (retryResumeAt). A new title starts at 0.
  useEffect(() => { lastPlayedAtRef.current = 0; }, [titleKey]);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const note = () => { if (v.currentTime > 0) lastPlayedAtRef.current = v.currentTime; };
    v.addEventListener('timeupdate', note);
    return () => v.removeEventListener('timeupdate', note);
  }, [stream]);

  // Held: the viewer paused, or play() was refused (autoplay blocked; iOS
  // native HLS loads nothing until play). The start watchdogs do not count
  // that time (switchFlow `held`). A `pause` from a stream teardown is cleared
  // by the next stream's own play() request.
  const playHeldRef = useRef(false);
  const isHeld = useCallback(() => Boolean(videoRef.current?.paused && playHeldRef.current), [videoRef]);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return undefined;
    const onPause = () => { if (!v.ended) playHeldRef.current = true; };
    const onPlay = () => { playHeldRef.current = false; };
    v.addEventListener('pause', onPause);
    v.addEventListener('play', onPlay);
    return () => { v.removeEventListener('pause', onPause); v.removeEventListener('play', onPlay); };
  }, [stream, videoRef]);

  // Seek to the resume point once the media is ready. A pending source switch
  // wins over the initial position.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return;
    const seekTo = resumeAt.current || startAt;
    resumeAt.current = 0;
    if (seekTo > 0) { try { v.currentTime = seekTo; } catch {} }

    /**
     * Start playing, and if the browser refuses, say why and try once more.
     *
     * Pressing Play on the detail page IS a gesture, but a browser spends it
     * on the task that handled it - and resolving a stream takes 10-13s cold,
     * so this call lands in an unrelated task with no gesture left. Chrome
     * then rejects with NotAllowedError and the viewer has to press play a
     * second time for a film they already asked for.
     *
     * `canplay` is the retry point: permission is sometimes granted only once
     * the element genuinely has media, and a second attempt there costs
     * nothing. The reason is surfaced rather than swallowed - the silent catch
     * here is why this went undiagnosed.
     */
    let done = false;
    const attempt = () => v.play().then(() => { done = true; }, (err) => {
      if (err?.name === 'AbortError') return;   // superseded by a newer load
      if (!done && err?.name === 'NotAllowedError') {
        playHeldRef.current = true;
        setNotice('Tap play to start. Your browser blocked autoplay.');
      }
    });
    attempt();
    v.addEventListener('canplay', attempt, { once: true });
    return () => v.removeEventListener('canplay', attempt);
  }, [stream, startAt, setNotice]);

  // Mirror the element's own play state rather than tracking it separately.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const sync = () => setPlaying(!v.paused);
    // `playing` fires when frames are actually being presented - `play` only
    // says the request was made, which is true long before anything is on
    // screen. The loader must stay up until there is a picture.
    const onPlaying = () => {
      // First frame. Reported once per stream: reportedRef is cleared when the
      // stream changes, so a source switch reports again but a pause/resume
      // does not. Read through a ref because this listener is attached once
      // per stream - closing over `started` would capture the value from that
      // render and never see it change.
      if (!reportedRef.current) {
        if (rejectRuntimeMismatch()) return;
        if (!firstFrameMetricsRef.current) firstFrameMetricsRef.current = reportMetrics();
        // The start is over: later frames belong to playback, not to the start.
        longFramesRef.current?.stop();
      }
      setStarted(true);
      startedRef.current = true;
      closeAttempt(null, RowState.PLAYING);
      if (!framedOnceRef.current) { framedOnceRef.current = true; setFramedOnce(true); }
      if (languageLeftRef.current) { setNotice(languageLeftRef.current); languageLeftRef.current = null; }
      playedStreamRef.current = stream;
      setPlaying(true);
      confirmPlayback();
    };
    ['play', 'pause'].forEach(e => v.addEventListener(e, sync));
    v.addEventListener('playing', onPlaying);
    sync();
    return () => {
      ['play', 'pause'].forEach(e => v.removeEventListener(e, sync));
      v.removeEventListener('playing', onPlaying);
    };
  }, [stream, reportMetrics, rejectRuntimeMismatch, confirmPlayback, closeAttempt, setNotice]);

  // A new stream means a new wait: clear the flag so the loader shows again
  // for a source switch, which is a fresh load however long the last one ran.
  useEffect(() => {
    setStarted(false);
    startedRef.current = false;
    // Also arm the report again. Without this a source switch would play but
    // never report success, so the new source would look untried forever while
    // the one we abandoned kept its failure.
    reportedRef.current = false;
    runtimeMismatchRef.current = false;
    firstFrameMetricsRef.current = null;
    streamStartedAt.current = stream ? Date.now() : null;
    playbackStats.current = { count: 0, totalMs: 0, activeSince: null, recoveries: 0 };
  }, [stream]);

  // `durationchange` is normally emitted before the first frame, but some HLS
  // implementations only publish the final duration after playback starts.
  // Re-check there as well; the guard is idempotent per stream.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return;
    // Also sends the deferred success report once the check can pass
    // (runtimeMin loaded later re-runs this effect).
    const check = () => { if (!rejectRuntimeMismatch()) confirmPlayback(); };
    check();
    v.addEventListener('loadedmetadata', check);
    v.addEventListener('durationchange', check);
    // Some hls.js/CDN combinations expose duration only after the first
    // fragment, after both events above have already fired. Poll briefly
    // during startup so a wrong but playable title cannot slip through.
    const poll = setInterval(check, 1000);
    const stop = setTimeout(() => clearInterval(poll), 30000);
    return () => {
      clearInterval(poll);
      clearTimeout(stop);
      v.removeEventListener('loadedmetadata', check);
      v.removeEventListener('durationchange', check);
    };
  }, [stream, rejectRuntimeMismatch, confirmPlayback]);

  // A new title/episode is a new startup session. Source replacements within
  // the same title deliberately keep the one-fallback guard armed.
  useEffect(() => {
    startupFallbackUsedRef.current = false;
    lateSwitchUsedRef.current = false;
    viewerChoseRef.current = false;
    pickedIdRef.current = null;
    leftShortRef.current = new Set();
    // Row ids repeat across titles ("OneTouchTV-11"), so a new title starts clean.
    staleRefresh.reset();
    repick.reset();
  }, [title.mediaType, title.tmdbId, season, episode, staleRefresh, repick]);

  // Startup server switch (15 s, longer while bytes arrive, cap 45 s; once per
  // stream): lib/player/useStartupSwitch.js.
  // One row, no picture, nothing to switch to by 45 s: the end card ("Couldn't
  // play any source": Try again, Pick a source), not "Starting <server>" forever.
  const startupGiveUpRef = useRef(null);
  startupGiveUpRef.current = (reason) => {
    const label = rowLabel(resolve.currentSourceId, resolve.currentSource);
    if (recoverBySwitchingRef.current?.(reason)) return;
    resolve.setError({ message: `${label} didn't start, and no other server is left.` });
  };
  useStartupSwitch({ stream, videoRef, usedRef: startupFallbackUsedRef,
    startedRef, sourceListRef, currentSourceRef, currentSourceIdRef, deadRef: deadSources, recoverBySwitchingRef, giveUpRef: startupGiveUpRef,
    isProven: () => resolve.raceVerdict(currentSourceIdRef.current) === 'proven', isHeld,
    segmentTimeoutMs: currentRow?.segmentTimeoutMs ?? null });

  // Measure viewer-visible stalls, not hls.js retries. A repeated `waiting`
  // event belongs to one stall episode and must not inflate the metric.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return;
    const onWaiting = () => {
      // Before the first frame it is the start (startupMs), not a stall.
      if (!startedRef.current) return;
      const s = playbackStats.current;
      if (s.activeSince == null) { s.activeSince = Date.now(); s.count += 1; }
    };
    const onPlaying = () => {
      const s = playbackStats.current;
      if (s.activeSince != null) { s.totalMs += Date.now() - s.activeSince; s.activeSince = null; }
    };
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('stalled', onWaiting);
    v.addEventListener('playing', onPlaying);
    return () => {
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('stalled', onWaiting);
      v.removeEventListener('playing', onPlaying);
    };
  }, [stream]);

  /**
   * Show the loader for a deliberate switch, not only for a stall.
   *
   * `recovery.stallStage` fires when playback is in trouble. Choosing another
   * quality or source is not trouble - but it does take a few seconds, because
   * hls.js applies a level from the NEXT fragment rather than discarding what
   * is buffered, and segments here run 6-10s. With no loader the press looked
   * like it had done nothing until the picture changed several seconds later.
   *
   * Cleared by the video itself: `playing` after a `waiting`, or a `seeked`,
   * means frames are flowing again. A timeout is the backstop so a switch that
   * silently no-ops cannot leave the spinner up for the rest of the film.
   */
  const [switching, setSwitching] = useState(null);   // label | null
  // True while the switch in flight is one the VIEWER asked for (a menu or
  // loading-screen pick). The loading card then reads "Switching server…"
  // rather than a slow or failed-server line. An automatic advance is false.
  const [switchAsked, setSwitchAsked] = useState(false);
  const switchTimer = useRef(null);
  // The video+audio pair currently fused, so an offset change can rebuild it.
  const lastPair = useRef(null);
  const audioSyncState = useAudioSync(videoRef);
  // Set when /hybrid/pair accepted a pairing only because TMDB's runtime
  // vouched for both halves - the two are the same film cut with different
  // padding, which the automatic PTS rebase cannot correct. Surfaced in the
  // Audio menu so the viewer knows to use the timing bar.
  const [pairPadding, setPairPadding] = useState(null);

  // `onTimeout` reports a switch that never landed.
  //
  // The backstop used to hide the spinner and say nothing, which is how a dead
  // provider looked identical to a slow one: picking VaPlayer on 1408162 left
  // the last frame frozen, paused, with no message and zero further network
  // activity, because their origin answers Cloudflare 522 and hls.js had
  // already exhausted its manifest retries. Silence there reads as "the click
  // did nothing".
  //
  // Returns the timer handle so a caller that later decides to abandon its own
  // switch can cancel ONLY the timer it started. A bare
  // `clearTimeout(switchTimer.current)` after an `await` kills whatever switch
  // began in the meantime: measured on 1408162, pickPair's 409 path ran its
  // clear AFTER switchSource had already fallen through and armed the VaPlayer
  // backstop, so the "not responding" callback was silently cancelled and no
  // message could ever appear.
  // A SERVER switch in flight (lib/player/switchFlow.js): it owns the overlay,
  // the source lock and its own bounded timeout, so beginSwitch stands aside
  // while one runs. `streamRef` is the stream on screen, read by the checker.
  const srcSwitch = useRef(null);
  const srcTick = useRef(null);
  const switchProgressAt = useRef(0);
  const [sourceLocked, setSourceLocked] = useState(false);
  const streamRef = useRef(stream);
  streamRef.current = stream;
  // A switch that replaces the stream (a pairing, an audio re-timing) is not
  // landed by the OLD picture moving on while the backend works.
  const switchFromStream = useRef(null);

  const beginSwitch = useCallback((label, onTimeout = null, { replacesStream = false } = {}) => {
    if (srcSwitch.current) return null;
    setSwitching(label);
    clearTimeout(switchTimer.current);
    switchFromStream.current = replacesStream ? streamRef.current : null;
    const id = setTimeout(() => {
      setSwitching(null);
      onTimeout?.();
    }, 12000);
    switchTimer.current = id;
    return id;
  }, []);

  // Cancel a switch this caller started, and only if it is still the live one.
  const endSwitch = useCallback((id) => {
    if (id == null || switchTimer.current !== id) return;
    clearTimeout(id);
    switchTimer.current = null;
    setSwitching(null);
  }, []);
  stopSwitchRef.current = () => {
    clearTimeout(switchTimer.current);
    switchTimer.current = null;
    setSwitching(null);
  };

  useEffect(() => {
    const v = videoRef.current;
    // A server switch is judged by its own checker (startSourceSwitch).
    if (!v || !switching || srcSwitch.current) return;
    const done = () => {
      // Still the old picture: the new stream has not been attached yet.
      if (switchFromStream.current && streamRef.current === switchFromStream.current) return;
      clearTimeout(switchTimer.current);
      setSwitching(null);
    };

    /**
     * Clear when the NEW rendition is actually on screen.
     *
     * `playing` and `seeked` were the wrong signals for a quality change: the
     * video never pauses and never seeks, it just starts decoding a different
     * rendition, so neither event fired and the loader stayed up for the rest
     * of the film. `resize` DOES fire, because videoWidth/Height change with
     * the rendition - that is the moment the switch became visible.
     *
     * `seeked` is kept for a source switch, which does restore position.
     */
    // A resize to 0x0 is a TEARDOWN, not a landed switch. Detaching the old
    // source clears the element's dimensions, which fires `resize` just like a
    // new rendition does - so treating every resize as success cancelled the
    // 12s backstop for a provider that never came up, and the "not responding"
    // message could never appear. Measured on 1408162 with VaPlayer down:
    // videoWidth went 1722 -> 0 and no message rendered.
    const onResize = () => { if (v.videoWidth > 0) done(); };
    v.addEventListener('resize', onResize);
    v.addEventListener('seeked', done);
    // A rendition of the SAME dimensions fires no resize, so poll as a
    // fallback: once frames are flowing and the buffer has moved past where we
    // started, the switch has landed.
    const startTime = v.currentTime;
    const id = setInterval(() => {
      if (!v.paused && v.readyState >= 3 && v.currentTime > startTime + 0.6) done();
    }, 300);

    return () => {
      clearInterval(id);
      v.removeEventListener('resize', onResize);
      v.removeEventListener('seeked', done);
    };
  }, [switching, videoRef]);

  // Background warming of the next 2-3 servers (lib/player/warmSources.js).
  // Reads the player through refs when its timer fires, never a stale render.
  const stallStageRef = useRef(null);
  stallStageRef.current = recovery.stallStage;
  const warmStateRef = useRef(null);
  warmStateRef.current = () => {
    const v = videoRef.current;
    const list = sourceListRef.current;
    return {
      sources: list,
      // During a pairing the id is `pair-<video>-<audio>`; the video row is
      // the one playing and must not be warmed.
      currentId: videoIdOf(currentSourceIdRef.current, list),
      dead: deadSources.current,
      lang: failoverCtxRef.current.lang,
      height: failoverCtxRef.current.height,
      at: v?.currentTime || 0,
      stable: Boolean(v && !v.paused && !v.ended && v.readyState >= 3
        && !srcSwitch.current && !stallStageRef.current && !embedOnRef.current),
    };
  };
  const warm = useMemo(() => createWarmScheduler({ getState: () => warmStateRef.current() }), []);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream || !started || embedOn) { warm.stop(); return undefined; }
    // Every `playing` re-arms the full 10s delay, so a stall or a seek
    // restarts the clock; any stop of playback cancels the round in flight.
    const on = () => warm.start();
    const off = () => warm.stop();
    const stops = ['pause', 'ended', 'waiting', 'emptied'];
    warm.start();
    v.addEventListener('playing', on);
    stops.forEach((e) => v.addEventListener(e, off));
    return () => {
      warm.stop();
      v.removeEventListener('playing', on);
      stops.forEach((e) => v.removeEventListener(e, off));
    };
  }, [stream, started, embedOn, warm, videoRef]);

  const endSourceSwitch = useCallback(() => {
    clearInterval(srcTick.current);
    srcTick.current = null;
    srcSwitch.current = null;
    setSourceLocked(false);
    setSwitching(null);
    setSwitchAsked(false);
  }, []);
  // A new title or episode ends any switch still being judged, so its
  // "Switching server…" and its verdict cannot carry over.
  useEffect(() => { endSourceSwitch(); }, [titleKey, endSourceSwitch]);

  /**
   * Show "Switching to X…" at once, lock the server list, and judge the new
   * stream on its own frames: landed, or dead after SWITCH_NO_LIFE_MS (nothing
   * at all) / SWITCH_HARD_MS (something, but no frame). Dead advances.
   */
  const startSourceSwitch = useCallback((src, label, at, ctx, asked = false) => {
    clearTimeout(switchTimer.current);
    switchTimer.current = null;
    clearInterval(srcTick.current);
    warm.stop();
    srcSwitch.current = beginSourceSwitch({ target: src, label, at, ctx, streamKey: streamRef.current });
    switchProgressAt.current = 0;
    beginAttempt(src?.id, asked);
    setSourceLocked(true);
    setSwitching(`Switching to ${label}…`);
    setSwitchAsked(Boolean(asked));
    srcTick.current = setInterval(() => {
      const pending = srcSwitch.current;
      if (pending?.ctx.strictLanguage && streamRef.current !== pending.streamKey && playedStreamRef.current === streamRef.current) {
        const known = (discoveredTracksRef.current?.tracks || []).map(trackAudioLanguage).filter(isKnownAudioLanguage);
        if (known.length && !known.some(name => audioLanguageKey(name) === audioLanguageKey(pending.ctx.lang))) {
          failSwitchRef.current?.(`${pending.ctx.lang} audio missing`, null, pending.ctx.lang);
          return;
        }
      }
      const r = tickSourceSwitch(srcSwitch.current, {
        streamKey: streamRef.current,
        frames: playedStreamRef.current != null && playedStreamRef.current === streamRef.current,
        alive: hasLife(videoRef.current),
        lastProgressAt: switchProgressAt.current,
        // A target proven in the start race gets PROVEN_NO_FRAME_MS, unless
        // it is the last playable row (today's patience then).
        proven: raceProvenWithOther(srcSwitch.current?.target),
        held: isHeld(),
      });
      if (r.verdict === 'wait') { srcSwitch.current = r.state; return; }
      if (r.verdict === 'landed') { endSourceSwitch(); switchGuard.landed(); return; }
      // What the viewer reads: nothing at all in 8s, or something but no
      // frame by the 20s cap (the verdicts themselves are switchFlow's).
      const took = Date.now() - (srcSwitch.current?.startedAt ?? Date.now());
      failSwitchRef.current?.('switch timeout', took >= noByteLimitMs(srcSwitch.current?.target, SWITCH_HARD_MS) ? Reason.NO_PICTURE : Reason.NO_ANSWER);
    }, SWITCH_TICK_MS);
  }, [warm, endSourceSwitch, switchGuard, videoRef, beginAttempt, isHeld]);
  useEffect(() => () => clearInterval(srcTick.current), []);
  // Bytes arriving for the stream being judged (a `progress` event): the switch
  // watchdog waits while they flow (switchFlow SWITCH_FLOWING_MAX_MS).
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return undefined;
    const onProgress = () => { if (srcSwitch.current) switchProgressAt.current = Date.now(); };
    v.addEventListener('progress', onProgress);
    return () => v.removeEventListener('progress', onProgress);
  }, [videoRef, stream]);

  // The server being switched to failed (timeout or a fatal error). Mark it
  // dead, take it out of the menus, and play the next alive row in the
  // language that was playing at the click. Returns true when it handled it.
  failSwitchRef.current = (reason, uiReason = null, missingLang = null) => {
    const m = srcSwitch.current;
    if (!m) return false;
    // Offline: the target is not dead, the network is. Stop judging the switch
    // without marking it; the stall ladder holds and resumes on 'online'.
    if (!canFailOver(globalThis.navigator?.onLine)) { endSourceSwitch(); return true; }
    closeAttempt(uiReason || pendingReasonRef.current || reasonFromText(reason));
    endSourceSwitch();
    // Advancing replaces the old "go back" revert for a server pick.
    switchGuard.drop();
    const failed = m.target;
    forgetProvider(title.mediaType, title.tmdbId, failed.provider, season, episode);
    forgetTitleStreams(title.mediaType, title.tmdbId, { season, episode, reason: 'switch-failed' });
    reportFailure({ ...reportCtx.current, ...reportMetrics(), provider: failed.provider,
      mediaUrl: failed.masterUrl || null, ok: false, reason: `switch: ${reason}` }, failed);
    if (failed.masterUrl) setFailedUrls((prev) => new Set(prev).add(failed.masterUrl));
    // Review 1.2.110: a late move whose row failed goes back to the head it left (startRace.js lateReturn).
    const back = lateReturn({ failedId: failed.id ?? null, lateTo: m.ctx?.lateTo ?? null, head: m.ctx?.lateFrom ?? null,
      dead: deadSources.current, framed: false, picked: viewerChoseRef.current || pickedIdRef.current != null });
    if (back) {
      markDead(deadSources.current, { id: failed.id ?? null, provider: failed.provider ?? null });
      const { lateFrom: _from, lateTo: _to, ...ctx } = m.ctx;
      switchSourceRef.current?.(back, null, { at: m.at, ctx });
      return true;
    }
    // 1322273: a hand pick that failed plays its own server's next row first (switchFlow.sameServerNext).
    const own = pickedIdRef.current === failed.id && !m.ctx.strictLanguage
      ? sameServerNext(sourceListRef.current, deadSources.current, failed,
        { ...m.ctx, lang: wantedLanguage({ picked: m.ctx.picked, from: failed, ctx: m.ctx }) }) : null;
    if (own) {
      markDead(deadSources.current, { id: failed.id ?? null, provider: failed.provider ?? null });
      pickedIdRef.current = own.id ?? null;
      if (framedOnceRef.current) setNotice(advanceNotice(m.label, rowLabel(own.id, own.provider), false, false, null));
      switchSourceRef.current?.(own, null, { at: m.at, ctx: m.ctx });
      return true;
    }
    let alt = advanceTarget(sourceListRef.current, deadSources.current, failed, m.ctx);
    // An automatic advance (not a language pick) keeps the wanted language and
    // waits for the full list when no alive row carries it (lib/player/fullWait.js).
    if (alt && !m.ctx.strictLanguage) {
      const lang = wantedLanguage({ picked: m.ctx.picked, from: failed, ctx: m.ctx });
      const step = failoverStep({ sources: sourceListRef.current, dead: deadSources.current,
        ctx: m.ctx, lang, morePending: resolve.morePending });
      if (!step.wait && step.alt) alt = step.alt;
      if (step.wait) {
        beginFullWait({ ...m.ctx, wanted: step.lang }, (next) => {
          if (next) switchSourceRef.current?.(next, null, { at: m.at, ctx: m.ctx });
          else resolve.setError({ message: `${m.label} didn't respond, and no other server is left. Try again in a moment.` });
        });
        return true;
      }
    }
    if (!alt && m.ctx.strictLanguage && m.ctx.fallback?.source?.masterUrl) {
      const previous = m.ctx.fallback;
      resumeAt.current = previous.at;
      setWantLang(previous.lang);
      resolve.setError(null);
      resolve.switchSource(previous.source);
      setNotice(`No playable ${m.ctx.lang} stream responded. Restored previous stream.`);
      return true;
    }
    if (!alt) {
      resolve.setError({ message: `${m.label} didn't respond, and no other server is left. Try again in a moment.` });
      return true;
    }
    // Before the first frame the loading card already names both servers.
    // `missingLang`: the target played, but without the picked language (I2).
    if (framedOnceRef.current || missingLang) {
      setNotice(advanceNotice(m.label, rowLabel(alt.id, alt.provider),
        attemptsRef.current[attemptsRef.current.length - 1]?.reason === Reason.UNSUPPORTED, false, missingLang));
    }
    if (!missingLang && !m.ctx.strictLanguage) {
      languageLeftRef.current = languageLeftFor({ lang: wantedLanguage({ picked: m.ctx.picked, from: failed, ctx: m.ctx }),
        alt, rows: sourceListRef.current, dead: deadSources.current, failed, morePending: resolve.morePending });
    }
    switchSourceRef.current?.(alt, m.ctx.strictLanguage ? m.ctx.lang : null, { at: m.at, ctx: m.ctx });
    return true;
  };

  // Start race (RACE-SPEC.md): another playable row exists besides `row`.
  // Without one, the row is the last playable row and keeps today's patience.
  const otherAlive = (row) => Boolean(nextAlive(
    sourceListRef.current.filter((s) => s.id !== row?.id), deadSources.current,
    { lang: failoverCtxRef.current.lang || null }));
  function raceProvenWithOther(row) {
    return row?.id != null && resolve.raceVerdict(row.id) === 'proven' && otherAlive(row);
  }
  // Bytes arrived on a direct row but no frame by its 10 s check: leave the
  // row now (no repeat lookup). false = last playable row, or not ours to
  // judge: the startup and switch clocks keep today's patience.
  aliveNoFrameRef.current = () => {
    const row = sourceListRef.current.find((s) => s.id === currentSourceIdRef.current) || null;
    if (!row || !otherAlive(row) || !canFailOver(globalThis.navigator?.onLine)) return false;
    try { console.info(`[race] alive-no-frame provider=${row.provider} -> next row`); } catch { /* log only */ }
    if (srcSwitch.current) return Boolean(failSwitchRef.current?.('alive, no frame', Reason.NO_PICTURE));
    if (startupFallbackUsedRef.current || framedOnceRef.current) return false;
    startupFallbackUsedRef.current = true;
    return Boolean(recoverBySwitchingRef.current?.('alive, no frame'));
  };

  // `lang` is supplied only when the switch EXISTS to change the language (a
  // per-language sibling source). The Servers menu passes nothing, so picking a
  // different server keeps whatever language is already standing.
  // `opts.at` / `opts.ctx` carry the click-time position and language through
  // an auto-advance: by then the failed attach has reset both.
  const switchSource = useCallback(async (src, lang = null, opts = {}) => {
    cancelFullWait();
    // Leaving a pairing behind clears its padding hint; a single-source
    // reel is aligned with its own audio by construction.
    setPairPadding(null);
    if (lang) setWantLang(lang);
    // Comparing the provider NAME blocked a switch between two streams from
    // the SAME provider - and that is a real case here: NetMirror returns
    // three variants on movie/1440735, only one of which carries the Kannada
    // and Telugu audio renditions. Compare identity when we have it.
    if (!src?.masterUrl) { setNotice(`${rowLabel(src?.id, src?.provider) || 'This server'} has no playable stream.`); return; }
    // A row kept from the previous episode never plays under this one.
    if (!playableFor(src, resolve.requestKey)) return;
    const sameRow = src.id != null && currentSourceId != null
      ? src.id === currentSourceId
      : src.provider === currentSource;
    if (sameRow) return;
    // Feedback first, before any network: the click must change the screen
    // NOW, before the new stream attaches.
    const at = opts.at ?? (videoRef.current?.currentTime || 0);
    startSourceSwitch(src, rowLabel(src.id, src.provider), at,
      opts.ctx || { ...failoverCtxRef.current, ...(lang ? { lang, strictLanguage: true } : {}) },
      Boolean(opts.asked));
    // A server switch never starts audio pairing (owner rule 2026-11-21).
    // Pairing is only the viewer's explicit pick in the Audio menu. A standing
    // language that the new source carries in-file is picked on attach by
    // useHls (preferredLanguage = wantLang -> initialAudioTrack).
    // Manual and recovery switches also count as the startup escape. Do not
    // immediately replace the chosen source again after another 8 seconds.
    startupFallbackUsedRef.current = true;
    // A source switch tears down hls.js and re-attaches, then restores
    // position. The overlay and the bounded verdict (landed / dead and
    // advance) are startSourceSwitch's, armed above. The old 12s + 6s
    // backstop only ever ended in an error; a slow-but-alive server that
    // answered a manifest was never judged again.
    resumeAt.current = at;
    recovery.clearStall();
    resolve.switchSource(src);
  }, [currentSource, currentSourceId, recovery, resolve,
      startSourceSwitch, rowLabel, videoRef, setNotice, cancelFullWait]);

  // Let the recovery path above reach switchSource without reordering hooks.
  switchSourceRef.current = switchSource;

  // A Telugu row that arrived after a non-Telugu row started (the ?full=1
  // follow-up, onMore): switch once, keeping the position, in the first
  // LATE_SWITCH_WINDOW_S seconds. lib/player/lateTelugu.js.
  useEffect(() => {
    const at = videoRef.current?.currentTime || 0;
    const target = lateTeluguTarget({ sources, playingId: currentSourceId, positionS: at,
      used: lateSwitchUsedRef.current, viewerChose: viewerChoseRef.current,
      switching: Boolean(srcSwitch.current), dead: deadSources.current });
    if (!target) return;
    lateSwitchUsedRef.current = true;
    try { console.info(`[lang] late Telugu row ${target.provider}: switching once from ${currentSource} at ${Math.round(at)}s`); } catch { /* log only */ }
    switchSource(target, null, { at });
  }, [sources, currentSourceId, currentSource, switchSource, videoRef]);

  // F2 (phone 1.2.108): a row of the head's language that joined after the
  // start, while the head shows no sign of life, starts from the head's start
  // + HEDGE_START_MS (useResolve lateHedge, startRace.js latePlan; APK parity).
  useEffect(() => {
    resolve.lateHedge({
      currentId: () => currentSourceIdRef.current,
      // Read again at the due time: a hand pick made meanwhile wins.
      picked: () => viewerChoseRef.current || pickedIdRef.current != null,
      // The APK's sign of life (RowRace.signOfLife): any byte of the head counts, not only buffer or duration.
      alive: () => signOfLife({ frame: startedRef.current, bytes: headBytesRef.current === currentSourceIdRef.current,
        buffered: hasLife(videoRef.current) }),
      dead: deadSources.current,
    });
  }, [sources, currentSourceId, resolve.lateHedge, videoRef]);

  // Actual tracks discovered during playback remain available after changing server.
  useEffect(() => {
    if (playedStreamRef.current !== stream || !hls.audioTracks?.length) return;
    const source = sources.find(s => s.id === currentSourceId);
    if (!source || String(currentSourceId).startsWith('pair-')) return;
    const names = [...new Set(hls.audioTracks.map(trackAudioLanguage).filter(isKnownAudioLanguage))];
    if (!names.length || names.map(audioLanguageKey).join('|') === sourceAudioLanguages(source).map(audioLanguageKey).join('|')) return;
    resolve.replaceSource(source.id, { ...source, languages: names, audio: names.map(language => ({ language })), selectableAudio: names.length > 1 });
  }, [started, stream, hls.audioTracks, sources, currentSourceId, resolve.replaceSource]);



  /**
   * Play the viewer's chosen picture with their chosen language.
   *
   * Three outcomes, decided by trackChoices.pairingFor:
   *   'in-file'    nothing to do here - the rendition switch already happened.
   *   'substitute' the language only exists welded into its own file, so that
   *                file becomes the picture too. An ordinary source switch.
   *   'pair'       the two halves live in different providers; the backend
   *                muxes them and hands back one master.
   *
   * A refused pair is not an error to shout about: the backend's duration gate
   * declines combinations whose halves disagree on runtime, which usually
   * means they are two different films. Leaving playback untouched is the
   * correct response.
   */
  // Put a server pair answer on screen: `video` picture, `audio` donor sound.
  // The wanted language changes HERE, only once a pair is accepted, so a
  // refused pair leaves it as it was (Step 2: the old code set it before the
  // pair call and kept it on failure).
  // `at`: the add-audio run's position, used when the element has no live
  // position yet (a restored stream still loading reads 0, RI1).
  const applyPair = useCallback((video, audio, language, paired, at) => {
    resumeAt.current = resumePoint(videoRef.current, at);
    recovery.clearStall();
    // Kept so the Audio timing bar can rebuild this exact pairing with a
    // different offset without the viewer re-picking the language.
    // `language` too, so a timing re-pair keeps the asked language as the
    // master's DEFAULT=YES track (M1), not the server's Telugu default.
    lastPair.current = { video, audio, language };
    setPairPadding(paired.padded ? { deltaSeconds: paired.delta } : null);
    // The fused master carries this language; remember it so a later server
    // change keeps it rather than reverting to that provider's default.
    if (language) setWantLang(language);
    resolve.switchSource(pairedStream(video, audio, paired));
  }, [recovery, resolve, videoRef]);

  // Returns TRUE only when it actually put something new on screen, so a
  // caller that was merely TRYING to keep the language can fall back.
  const pickPair = useCallback(async (plan) => {
    if (!plan) return false;
    if (plan.mode === 'in-file') return false;
    if (plan.mode === 'substitute') {
      // Record it before switching: the substituted file becomes the picture
      // too, and its own DEFAULT track may not be the language just asked for.
      if (plan.audio?.language) setWantLang(plan.audio.language);
      // The viewer asked for this in the Audio menu: "Switching server…".
      switchSource(plan.audio?.source, null, { asked: true });
      return true;
    }
    const video = plan.video?.source;
    const audio = plan.audio?.source;
    if (!video || !audio) return false;
    const pairTimer = beginSwitch(`Pairing ${audio.provider} audio…`, null, { replacesStream: true });
    const paired = await pairSources(video, audio,
      { tmdbId: title.tmdbId, mediaType: title.mediaType });
    // The server switch that asked for this pairing already gave up on it.
    if (plan.stale?.()) return false;
    if (!paired?.url) {
      // Nothing changed, so clear the overlay rather than leaving it hanging
      // for its full 12s timeout on a combination we already know is refused.
      endSwitch(pairTimer);
      return false;
    }
    // The pair is real but this browser cannot decode what it declares (an
    // HEVC picture or AC-3 donor on Chrome Android): switching would play a
    // black or silent stream, so take the refused path instead (H8).
    if (pairDecodable(paired.codecs) === false) {
      console.warn(`[pair] undecodable here, not switching: video=${(paired.codecs?.video || []).join('|')} audio=${paired.codecs?.audio}`);
      endSwitch(pairTimer);
      return false;
    }
    applyPair(video, audio, plan.audio?.language, paired);
    return true;
  }, [switchSource, beginSwitch, endSwitch, applyPair, title.tmdbId, title.mediaType]);

  // What the menus call. Same switch, but remembered first so a failure can
  // go back: `stream` is the playable shape of what is on screen now.
  // Before the first frame there is nothing to go back to: null, so every
  // pre-frame failure moves on through failSwitch and no revert can put the
  // viewer back on a source that never gave a picture.
  // M5: while an add-audio pair is on screen but has not landed, "what is on
  // screen" for a revert is the stream from before that run, not the pair.
  const snapshot = useCallback(() => addAudioJourney.unsettled()?.stream || (stream && framedOnceRef.current ? {
    ...stream, id: currentSourceId, provider: currentSource,
    label: rowLabel(currentSourceId, currentSource),
    at: videoRef.current?.currentTime || 0,
  } : null), [stream, currentSourceId, currentSource, rowLabel, addAudioJourney]);
  // Also the server branch of pickLanguage, so a failed language switch goes
  // back the same way a failed server pick does. `opts` reaches switchSource.
  const { raceVerdict } = resolve;
  const pickSource = useCallback((src, lang = null, opts = undefined) => {
    // The list is locked while a server switch runs: it ends in a frame, or
    // in a bounded timeout that moves on by itself.
    if (srcSwitch.current) {
      setNotice(`Still switching to ${srcSwitch.current.label}…`);
      return undefined;
    }
    // A row already refused is not tried again: the picked server's own next row plays
    // instead (APK PlayPolicy.manualPick). None: the pick plays as asked.
    if (!opts?.ctx?.strictLanguage) {
      const own = refusedPickTarget(sourceListRef.current, deadSources.current, src,
        { ...failoverCtxRef.current, lang: lang || failoverCtxRef.current?.lang },
        (s) => s?.id != null && raceVerdict(s.id) === 'refused');
      if (own && own.id != null && own.id === currentSourceId) {
        setNotice(`${rowLabel(src.id, src.provider)} refused to play. Staying on ${rowLabel(own.id, own.provider)}.`);
        return undefined;
      }
      if (own) src = own;
    }
    viewerChoseRef.current = true;
    pickedIdRef.current = src?.id ?? null;
    if (src?.id == null || src.id !== currentSourceId) {
      // It went back once: its provider is asked for a fresh url first.
      if (repick.tryPick(src)) return undefined;
      switchGuard.begin(snapshot(), rowLabel(src?.id, src?.provider), src);
    }
    // A plain pick ends any add-audio run; it never starts one. After the
    // guard, so the guard's snapshot can still see the run (M5).
    addAudioJourney.cancel();
    // `asked`: the viewer picked this, so the loading card says "Switching
    // server…" and not that the old server was slow.
    opts = { ...opts, asked: true };
    return switchSource(src, lang, opts);
  }, [switchSource, switchGuard, snapshot, rowLabel, currentSourceId, setNotice, addAudioJourney, repick, raceVerdict]);
  pickSourceRef.current = pickSource;
  const pickLanguage = useCallback((language) => {
    if (srcSwitch.current) { setNotice(`Still switching to ${srcSwitch.current.label}…`); return; }
    viewerChoseRef.current = true;
    const track = hls.audioTracks?.find(t => audioLanguageKey(trackAudioLanguage(t)) === audioLanguageKey(language));
    setWantLang(language);
    if (track && hls.pickAudio(track.id) !== false) { addAudioJourney.cancel(); return; }
    // W2: the playing source is never a candidate; its tracks were tried above.
    const candidates = languageSwitchCandidates(sourceListRef.current, language, currentSourceIdRef.current);
    let next = nextAlive(candidates, deadSources.current, { lang: language });
    // An explicit language click retries its failed sources without reviving unrelated rows.
    if (!next && candidates.length) {
      for (const source of candidates) deadSources.current.delete(source.id ?? source.provider);
      setFailedUrls(prev => new Set([...prev].filter(url => !candidates.some(s => s.masterUrl === url))));
      next = nextAlive(candidates, deadSources.current, { lang: language });
    }
    // Guarded like a manual server pick (pickSource): a failed switch returns
    // to the previous server and position.
    if (next) pickSource(next, language, { ctx: {
      ...failoverCtxRef.current, lang: language, strictLanguage: true,
      fallback: { source: sourceListRef.current.find(s => s.id === currentSourceIdRef.current),
        lang: hls.audioTracks?.find(t => t.id === hls.currentAudio)?.name || wantLang,
        at: videoRef.current?.currentTime || 0 },
    } });  // pickSource ends any add-audio run.
    else { addAudioJourney.cancel(); setNotice(`No other ${language} stream found`); }
  }, [hls.audioTracks, hls.currentAudio, hls.pickAudio, pickSource, wantLang, videoRef, addAudioJourney]);
  // An audio track picked in the menu is a hand choice (lib/player/lateTelugu.js).
  const pickAudioByHand = useCallback((...args) => {
    viewerChoseRef.current = true;
    return hls.pickAudio(...args);
  }, [hls.pickAudio]);
  const pickPairGuarded = useCallback((plan) => {
    if (srcSwitch.current) {
      setNotice(`Still switching to ${srcSwitch.current.label}…`);
      return false;
    }
    viewerChoseRef.current = true;
    switchGuard.begin(snapshot(), plan?.audio?.language || 'That language');
    addAudioJourney.cancel();
    return pickPair(plan);
  }, [pickPair, switchGuard, snapshot, setNotice, addAudioJourney]);

  // "Add <L> audio from another server": the explicit journey (Step 2). Only
  // the menu entry calls this; nothing starts it automatically. During a
  // pair the playing id is `pair-<video>-<audio>`, so the picture is the
  // video half (videoIdOf), which is also what the donor audio joins.
  addAudioDeps.current = {
    checkPair: makeCheckPair({ pairSources, pairDecodable, tmdbId: title.tmdbId, mediaType: title.mediaType }),
    applyPair,
    // Taken once, at the run's first switch: stream, position, wanted
    // language, and the pair the timing bar would rebuild.
    snapshot: () => {
      const prev = snapshot();
      return prev ? { key: streamKey(prev), at: prev.at, stream: prev, wantLang, lastPair: lastPair.current, padding: pairPadding } : null;
    },
    restore: (snap) => {
      switchGuard.begin(snap.stream, snap.wantLang || 'That language');
      switchGuard.fail();
      setWantLang(snap.wantLang);
      lastPair.current = snap.lastPair;
      setPairPadding(snap.padding);
    },
    notice: setNotice,
    clearNotice,
    position: () => resumePoint(videoRef.current),
    label: (donor) => rowLabel(donor.id, donor.provider),
  };
  const addAudio = useCallback((language) => {
    if (srcSwitch.current) { setNotice(`Still switching to ${srcSwitch.current.label}…`); return; }
    const list = sourceListRef.current;
    const videoId = videoIdOf(currentSourceIdRef.current, list);
    const video = list.find(s => s.id === videoId);
    const donors = video ? pairDonors(list, language, video) : [];
    if (!donors.length) { setNotice(Copy.noWorkingAudio(language)); return; }
    addAudioJourney.start({ language, video, donors });
  }, [addAudioJourney, setNotice]);
  // I1: every stream change reaches the journey. A change the run did not
  // make (failover, stall recovery, a pick, a stale-url refresh) ends it.
  useEffect(() => {
    addAudioJourney.streamChanged(streamKey({ id: currentSourceId, masterUrl: stream?.masterUrl }));
  }, [addAudioJourney, stream, currentSourceId]);
  // A new title or episode: the run belongs to the old one.
  useEffect(() => {
    addAudioJourney.cancel();
  }, [addAudioJourney, title.tmdbId, title.mediaType, season, episode]);
  // Languages a pair carries, for the menus' "missing" test on the native path
  // where audioTracks is empty and the pair id is no row.
  const pairLanguages = String(currentSourceId ?? '').startsWith('pair-')
    ? (lastPair.current?.audio?.languages || null) : null;

  // VaPlayer's own page in an iframe, the last Servers row. See
  // lib/player/vaEmbed.js. `embedOn` is the one switch: while it is set the
  // stage shows the frame and our video is paused underneath, so picking our
  // current source again resumes where it was.
  const vaEmbed = useMemo(() => vaEmbedChoice({
    imdbId: title.imdbId, mediaType: title.mediaType, season, episode,
  }), [title.imdbId, title.mediaType, season, episode]);
  const autoEmbedUsed = useRef(false);
  useEffect(() => {
    setEmbedOn(false);
    autoEmbedUsed.current = false;
  }, [title.tmdbId, title.mediaType, season, episode]);
  const pickEmbed = useCallback(() => {
    if (!vaEmbed) return;
    try { videoRef.current?.pause(); } catch { /* element gone */ }
    setMenuOpen(false);
    setEmbedOn(true);
  }, [vaEmbed]);
  // A Servers row picked from inside the embed: back to our player.
  const leaveEmbed = useCallback((choice) => {
    setEmbedOn(false);
    const src = choice?.source;
    if (!src) return;
    if (stream && src.id === currentSourceId) {
      videoRef.current?.play().catch(() => {});
      return;
    }
    pickSource(src);
  }, [stream, currentSourceId, pickSource]);
  // Automatic only when the resolve returned NO sources at all. Once per
  // title, so Close is not undone.
  useEffect(() => {
    if (embedOn || autoEmbedUsed.current) return;
    if (!shouldAutoEmbed({ embed: vaEmbed, error, sources })) return;
    autoEmbedUsed.current = true;
    try { videoRef.current?.pause(); } catch { /* element gone */ }
    setEmbedOn(true);
  }, [embedOn, vaEmbed, error, sources]);
  // The TV bar lists sources itself; the embed rides along as one more entry.
  const tvSources = useMemo(
    () => (vaEmbed ? [...menuSources, { ...vaEmbed, provider: vaEmbed.label }] : menuSources),
    [menuSources, vaEmbed]);
  const pickTvSource = useCallback((s) => {
    if (s?.id === VA_EMBED_ID) pickEmbed();
    else pickSource(s);
  }, [pickEmbed, pickSource]);

  // Real play on this stream (the play position, not a frame or an event):
  // a hand pick keeps its way back until PLAY_RESET_MS of it (useSwitchGuard).
  // A jump over 1.5 s is a seek, not play.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return undefined;
    let total = 0;
    let last = null;
    const onTime = () => {
      const t = v.currentTime;
      if (last != null && !v.seeking) {
        const d = t - last;
        if (d > 0 && d < 1.5) { total += d * 1000; switchGuard.played(total); }
      }
      last = t;
    };
    const onSeek = () => { last = null; };
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('seeking', onSeek);
    return () => { v.removeEventListener('timeupdate', onTime); v.removeEventListener('seeking', onSeek); };
  }, [stream, switchGuard]);

  // The new stream decoded a frame: the pick has a picture. Its way back stays
  // until real play (above); staleRefresh may try this row again.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return;
    // The key of THIS stream: the journey counts only its own pair's frame.
    const key = streamKey({ id: currentSourceId, masterUrl: stream.masterUrl });
    const landed = () => { switchGuard.landed(); staleRefresh.reset(); addAudioJourney.landed(key); };
    v.addEventListener('loadeddata', landed);
    return () => v.removeEventListener('loadeddata', landed);
  }, [stream, currentSourceId, switchGuard, staleRefresh, addAudioJourney]);

  // Commit an audio offset. The browser absorbs small POSITIVE shifts with a
  // DelayNode and nothing else has to happen; anything it cannot do (audio
  // EARLIER, or more than ~2s later) needs the segments restamped, which means
  // re-pairing on the server and reloading the master.
  const commitAudioSync = useCallback(async (seconds) => {
    const want = Number(seconds) || 0;
    if (audioSyncState.applyClient(want)) return;
    const pair = lastPair.current;
    // Nothing fused means there is nothing to restamp: a single provider's own
    // muxed audio is already aligned with its own video by construction.
    if (!pair?.video || !pair?.audio) return;
    const syncTimer = beginSwitch('Adjusting audio timing…', null, { replacesStream: true });
    const paired = await pairSources(pair.video, pair.audio,
      { nudge: want, language: pair.language || undefined, tmdbId: title.tmdbId, mediaType: title.mediaType });
    if (!paired?.url || pairDecodable(paired.codecs) === false) {
      if (paired?.url) console.warn(`[pair] undecodable here, keeping current timing: video=${(paired.codecs?.video || []).join('|')} audio=${paired.codecs?.audio}`);
      endSwitch(syncTimer);
      return;
    }
    resumeAt.current = videoRef.current?.currentTime || 0;
    recovery.clearStall();
    resolve.switchSource({
      ...pair.video,
      id: `pair-${pair.video.id}-${pair.audio.id}-n${want}`,
      provider: `${pair.video.provider}+${pair.audio.provider}`,
      masterUrl: paired.url,
      hybrid: true,
      languages: pair.audio.languages || [],
      selectableAudio: true,
    });
  }, [audioSyncState, beginSwitch, endSwitch, recovery, resolve, title.tmdbId, title.mediaType]);


  // Cast to a TV through Web Video Caster (lib/cast.js). Phone only: hidden
  // on desktop and on a TV, which is the receiver, not the sender.
  const castable = useMemo(() => typeof navigator !== 'undefined'
    && canCast({ ua: navigator.userAgent, tv: tvRemote || onTvDevice }), [tvRemote, onTvDevice]);
  const castPrepare = useCallback(() => {
    const name = epTag ? `${title.title} ${epTag}` : title.title;
    return prepareCast({
      body: castBody({
        stream, pair: lastPair.current, tmdbId: title.tmdbId, mediaType: title.mediaType,
        title: name, nudge: audioSyncState.offset,
      }),
      meta: { title: name, poster: poster(title.poster, 'w500') || undefined },
      ua: navigator.userAgent,
    });
  }, [stream, title.title, title.tmdbId, title.mediaType, title.poster, epTag, audioSyncState.offset]);
  const cast = useMemo(() => (castable ? { prepare: castPrepare } : null), [castable, castPrepare]);

  // Embeddable providers for this title, fetched only once our own playback
  // has failed - there is no reason to ask otherwise, and it keeps the happy
  // path free of an extra request.
  // Always empty: `/api/embed/...` was a resolver endpoint and 404s on the
  // local backend (measured 2026-09-22), so this fetch only ever produced a
  // failed request in the network panel - one per playback failure, exactly
  // when the panel is being read. The embed-fallback UI below is left intact
  // and simply renders nothing while the list is empty.
  const [embeds] = useState([]);

  // True from the moment we have a url until the first frame is painted.
  //
  // `Resolving` hides as soon as `stream` is set, and `busy` used to cover only
  // a STALL or a source switch - so the window in between rendered nothing at
  // all while hls.js fetched the manifest, the variant and the first segment.
  // On a 4K source that is several seconds of a black screen with no spinner
  // and no play icon, which reads as stuck rather than loading.
  //
  // `started` flips on the first `playing` event and stays set, so this does
  // not re-arm on an ordinary pause.
  const busy = Boolean(recovery.stallStage) || Boolean(switching) || fullWaiting || (Boolean(stream) && !started);
  const statusMessage = useMemo(() => {
    // A deliberate switch says what it is doing. It takes precedence: the
    // viewer just pressed something and wants that acknowledged, not a
    // generic buffering message.
    if (switching) return switching;
    // A failover waiting for the full list (lib/player/fullWait.js).
    if (fullWaiting) return Copy.FINDING;
    switch (recovery.stallStage) {
      case 'switching':  return 'Trying another source…';
      case 'recovering': return 'Reconnecting…';
      case 'stuck':      return 'This source is struggling';
      default:           return null;   // plain buffering: a spinner says it better
    }
  }, [recovery.stallStage, switching, fullWaiting]);

  // The loading screen's view (lib/player/loadingModel.js). The list counts
  // as ready once the first answer is in; rows that arrive later are
  // "more found", not a bigger n.
  const listReady = sources.length > 0;
  if (listReady && !firstListSizeRef.current) firstListSizeRef.current = sources.length;
  const loadView = useMemo(() => loadingView({
    now: loadNow, playAt: playAtRef.current, title: title.title,
    sources: listReady ? sources : null, labels: rowLabels,
    firstListSize: firstListSizeRef.current, attempts,
    // One request answers the whole search, so one honest row.
    checks: [{ id: CHECK_SERVER, label: 'Chitram server', startedAt: searchAtRef.current, endedAt: null }],
    framed: framedOnce, failed: Boolean(error), switching: switchAsked, waitingMore: fullWaiting,
    // /api/health failed during the search: "Streams service is down, retrying".
    serviceDown: resolve.serviceDown,
  }), [loadNow, title.title, listReady, sources, rowLabels, attempts, framedOnce, error, switchAsked,
    fullWaiting, resolve.serviceDown]);
  // 45 s with no rows (loadingModel LOADING_NO_SOURCES_MS): the search ends on
  // the no-sources card. The request is dropped so the count-up stops for good.
  const searchOver = !error && !framedOnce && loadView.phase === Phase.FAILED;
  useEffect(() => {
    if (searchOver) {
      resolve.stop({ message: resolve.serviceDown ? Copy.SERVICE_DOWN_FAILED : 'No playable source found.', timedOut: true });
    }
  }, [searchOver, resolve]);
  // One greppable line per no-sources end card (0 rows answered, or 45 s).
  const noSourcesShown = Boolean(error) && loadView.noSources;
  useEffect(() => {
    if (!noSourcesShown) return;
    console.debug('[resolve] no sources', {
      type: title.mediaType, tmdbId: title.tmdbId, season, episode,
      timedOut: Boolean(error?.timedOut), afterMs: Date.now() - playAtRef.current,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noSourcesShown]);
  // Search-phase Try again (only offered at 30s with no list): ask again
  // WITHOUT the refresh path. A non-refresh ask joins the /api/streams
  // request still running (lib/backend.js fetchStreamsShared) rather than
  // aborting it for a slower refresh resolve.
  const retrySearch = useCallback(() => {
    searchAtRef.current = Date.now();
    resolve.load(false);
  }, [resolve]);
  // The end card's Retry is a fresh start: new clock, new attempts.
  const retryAll = useCallback(() => {
    playAtRef.current = Date.now();
    searchAtRef.current = playAtRef.current;
    firstListSizeRef.current = 0;
    pendingReasonRef.current = null;
    putAttempts([]);
    // The viewer asked: automatic failover gets its one re-resolve back.
    failoverBudgetRef.current.reset();
    // Resume where the viewer was, not at the original start point.
    resumeAt.current = retryResumeAt(videoRef.current?.currentTime, lastPlayedAtRef.current);
    resolve.load(true);
  }, [resolve, putAttempts]);
  retryAllRef.current = retryAll;
  // A refresh came back with rows. Failure card: start the best one from that
  // answer, with retryAll's resets and no second request. Anything else: the
  // list is replaced in one update and what plays keeps playing.
  refreshRowsRef.current = (rows, answer, request) => {
    // A refresh started for another title or episode: its rows are not this list's.
    if (request !== resolve.requestKey) return;
    if (refreshAutoStart(Boolean(resolve.error), rows)) {
      playAtRef.current = Date.now();
      searchAtRef.current = playAtRef.current;
      firstListSizeRef.current = 0;
      pendingReasonRef.current = null;
      putAttempts([]);
      failoverBudgetRef.current.reset();
      resumeAt.current = retryResumeAt(videoRef.current?.currentTime, lastPlayedAtRef.current);
      resolve.load(false, { prefetched: answer });
    } else {
      resolve.replaceSources(rows, currentSourceIdRef.current, request);
    }
  };
  // A row picked in Details plays at once, like the Servers menu. It ends a
  // switch still being judged (the viewer's pick wins over an automatic
  // advance), then goes through pickSource like every other manual pick, so
  // a failed pick goes back through switchGuard.
  const pickFromLoading = useCallback((id) => {
    const src = sources.find((s) => s.id === id);
    if (!src) return;
    if (srcSwitch.current) endSourceSwitch();
    pickSource(src);
  }, [sources, endSourceSwitch, pickSource]);

  return (
    <div className="player" ref={playerRef} role="dialog" aria-modal="true"
         aria-label={`Playing ${title.title}`}
         data-switching={sourceLocked ? 'true' : undefined}>
      {!framedOnce && !error && title.backdrop && (
        <div className="player-art"
             style={{ backgroundImage: `url(${poster(title.backdrop, 'w1280')})` }}
             aria-hidden="true" />
      )}
      <video ref={videoRef} className="video" playsInline referrerPolicy="no-referrer"
             controls={useNative || undefined}
             data-fit={fit}
             style={autoFit.style}>
        {/* Keyed on the url so React replaces the element on a language
            change - reusing it leaves the previous cues showing. */}
        {subtitles.subUrl && (
          <track key={subtitles.subUrl} kind="subtitles" src={subtitles.subUrl} default
                 data-chitram-sub=""
                 srcLang={subtitles.subs.find(t => t.id === subtitles.currentSub)?.lang || 'en'}
                 label={subtitles.subs.find(t => t.id === subtitles.currentSub)?.name || 'Subtitles'} />
        )}
      </video>

      {/* Sized to the PICTURE, not the element, so a letterboxed film keeps its
          captions over the image. */}
      {cues.text && (
        <div className="cue-layer" aria-hidden="true"
             style={cues.box ? {
               left: cues.box.left, top: cues.box.top,
               width: cues.box.width, height: cues.box.height,
               // Size from the picture height: 2.66% (4.2% on a phone).
               '--cue-px': `${cueFontPx(cues.box.height, { phone: isPhoneCaptionsNow(onTvDevice || tvRemote) })}px`,
             } : undefined}>
          <div className="cue-text">
            {capCueLines(cues.lines).map((segs, i) => (
              <span key={i}>
                {segs.map((sg, j) => {
                  if (sg.i) return <i key={j}>{sg.text}</i>;
                  if (sg.b) return <b key={j}>{sg.text}</b>;
                  return <span key={j}>{sg.text}</span>;
                })}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* On a TV the native bar handles playback and this carries only what it
          cannot: which provider, and which rung. Gated on framedOnce: before the
          first frame the loading overlay owns the screen, and TvBar mounts open
          (z-index 5) and showed through the semi-transparent overlay on Fire TV
          (Chrome 70 ignores the :has() guard, so gate it here). */}
      {/* Native path: the remote scrub's target, while a seek key moves it. */}
      {useNative && tvScrubState.active && (
        <div className="tvscrub-label" aria-hidden="true">{clockText(tvScrubState.target)}</div>
      )}

      {stream && useNative && !embedOn && framedOnce && (
        <TvBar
          sources={tvSources}
          currentSource={currentSource}
          currentSourceId={currentSourceId}
          onPickSource={pickTvSource}
          sourcesPending={sourcesPending}
          onCheckSources={netmirrorSources.check}
          checkingSources={netmirrorSources.loading}
          refreshSources={refreshSources}
          audioTracks={menuAudioTracks}
          currentAudio={hls.currentAudio}
          onPickAudio={pickAudioByHand}
          onPickLanguage={pickLanguage} audioSources={sources}
          onAddAudio={addAudio} playingLanguages={pairLanguages} wantLang={wantLang}
          levels={hls.levels}
          currentLevel={hls.currentLevel}
          autoLevel={hls.autoLevel}
          onPickLevel={(i) => {
            const l = hls.levels.find(x => x.index === i);
            beginSwitch(i === -1 ? 'Switching to Auto…'
                                 : `Switching to ${l?.label ?? 'another quality'}…`);
            hls.pickLevel(i);
          }}
          fit={fit}
          onSetFit={applyFit}
          subs={subtitles.subs}
          currentSub={subtitles.currentSub}
          onPickSub={subtitles.setCurrentSub}
          subLoading={subtitles.subLoading}
          onClose={onClose}
        />
      )}

      {stream && !useNative && !embedOn && (
        <PlayerControls
          cast={cast}
          embed={vaEmbed}
          onPickEmbed={pickEmbed}
          videoRef={videoRef}
          title={title.title}
          logo={title.logo}
          subtitle={epTag}
          onClose={onClose}
          busy={busy}
          visible={controls.visible}
          onReveal={controls.reveal}
          onHide={controls.hide}
          onMenuChange={setMenuOpen}
          menuOpen={menuOpen}
          tv={tvRemote}
          tvScrub={tvScrub}
          requestKey={resolve.requestKey}
          sources={menuSources}
          labels={rowLabels}
          covered={!framedOnce}
          currentSource={currentSource}
          currentSourceId={currentSourceId}
          sourcesPending={sourcesPending}
          onCheckSources={netmirrorSources.check}
          checkingSources={netmirrorSources.loading}
          refreshSources={refreshSources}
          onPickSource={pickSource}
          levels={hls.levels}
          currentLevel={hls.currentLevel}
          autoLevel={hls.autoLevel}
          onPickLevel={(i) => {
            const l = hls.levels.find(x => x.index === i);
            beginSwitch(i === -1 ? 'Switching to Auto…'
                                 : `Switching to ${l?.label ?? 'another quality'}…`);
            hls.pickLevel(i);
          }}
          audioTracks={menuAudioTracks}
          currentAudio={hls.currentAudio}
          onPickAudio={pickAudioByHand}
          onPickLanguage={pickLanguage} audioSources={sources}
          onPickPair={pickPairGuarded}
          onAddAudio={addAudio} playingLanguages={pairLanguages} wantLang={wantLang}
          audioSync={{
            value: audioSyncState.offset,
            onPreview: audioSyncState.preview,
            onCommit: commitAudioSync,
            padded: Boolean(pairPadding),
            deltaSeconds: pairPadding?.deltaSeconds || 0,
          }}
          subs={subtitles.subs}
          subStatus={subtitles.listStatus}
          currentSub={subtitles.currentSub}
          subLoading={subtitles.subLoading}
          fit={fit} onCycleFit={cycleFit} onSetFit={applyFit}
          onPickSub={subtitles.setCurrentSub}
          subPrefs={subtitles.prefs}
          onSubPrefs={subtitles.updatePrefs}
        />
      )}

      {busy && stream && !error && framedOnce && (
        <div className={`pbuffering${statusMessage ? ' has-msg' : ''}`} role="status" aria-live="polite">
          <div className="pspinner loader-ring" aria-hidden="true" />
          {statusMessage && <span className="pbuffer-text">{statusMessage}</span>}
          {/* Attempts, not the list index: it only goes up, and rows that
              arrive later do not grow n (loading-ux finding 5). */}
          {statusMessage && sources.length > 1 && attempts.length > 0 && (
            <span className="pbuffer-count">
              {attempts.length} of {firstListSizeRef.current || sources.length} tried
            </span>
          )}
          {/* Screen readers get the state even when it is visually SILENT.
              When there IS a visible message the aria-live region already
              announces it, so a second copy read the label twice - and made
              the overlay's own text content duplicate. */}
          {!statusMessage && <span className="sr-only">Buffering</span>}

          {/* The manual controls appear only after the automatic attempts have
              run. Offering them sooner implies we gave up without trying. */}
          {recovery.stallStage === 'stuck' && (
            <div className="pbuffer-actions">
              <button className="pbuffer-btn focusable" data-focus=""
                      onClick={() => {
                        recovery.clearStall();
                        // Prefer a source already validated during the original
                        // resolve; only re-resolve when the ladder is exhausted.
                        if (!recoverBySwitching('manual recovery')) resolve.load(true);
                      }}>
                Try another source
              </button>
              {hls.levels.length > 1 && (
                <button className="pbuffer-btn focusable" data-focus=""
                        onClick={() => {
                          // Dropping quality is often the real fix on a slow link.
                          const lowest = hls.levels[hls.levels.length - 1];
                          beginSwitch(`Switching to ${lowest.label}…`);
                          hls.pickLevel(lowest.index);
                          recovery.clearStall();
                        }}>
                  Lower quality
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {!online && !error && (
        <div className="pnetwork" role="alert" aria-live="assertive">
          <Icon name="offline" size={18} />
          <span>{OFFLINE_MESSAGE}</span>
          <button type="button" className="pnetwork-retry" onClick={retryNetwork}>Retry</button>
        </div>
      )}

      {/* From Play to the first frame: the search AND an attached stream
          with no picture yet. Mid-film switches keep .pbuffering above. */}
      {!framedOnce && !error && !embedOn && (
        <Loading view={loadView} title={title.title} logo={title.logo}
          meta={isTv ? `S${season} E${episode}${epTitle ? ` · ${epTitle}` : ''}` : null}
          onArt={Boolean(title.backdrop)}
          onClose={onClose} onRetry={retrySearch} onPick={pickFromLoading} onChooseServer={() => setSourceChooserOpen(true)} />
      )}
      {sourceChooserOpen && (
        <div className="player-loading-menu" onClick={closeSourceChooser}>
          <VideoMenu choices={videoChoices(sources)} currentId={currentSourceId} currentSource={currentSource}
            open onToggle={closeSourceChooser} onCheckSources={netmirrorSources.check} checkingSources={netmirrorSources.loading}
            refresh={refreshSources}
            onPick={choice => { closeSourceChooser(); if (choice.source) pickFromLoading(choice.source.id); }} />
        </div>
      )}
      {notice && !error && (
        <div className="toast" role="status" key={notice.id}>{notice.text}</div>
      )}
      {embedOn && vaEmbed && (
        <EmbedStage url={vaEmbed.url} tv={useNative}
                    choices={[...videoChoices(sources), vaEmbed]}
                    onPick={leaveEmbed} onClose={onClose} />
      )}
      {error && !embedOn && (
        <PlayerError error={error} embeds={embeds}
          headline={loadView.headline} detail={attempts.length ? loadView.detail : null}
          onRetry={retryAll} onClose={onClose}
          onPick={loadView.noSources ? null : () => setSourceChooserOpen(true)} />
      )}
      {ep.ended && ep.nextEp && !error && (
        <NextUp ep={ep.nextEp}
                onPlay={() => { ep.setEnded(false); onNext?.(ep.nextEp); }}
                onDismiss={() => ep.setEnded(false)} />
      )}
    </div>
  );
}
