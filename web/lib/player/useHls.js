'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PREFERRED_LANGUAGE } from '../backend';
import { getPrefs, PREF_LANGS } from '../prefs';
import { languageName } from '../subtitles';
import { withoutHlsSubtitles, muteHlsSubtitles, ourTrack } from './strayTracks';
import { videoKey } from './videoSubs';
import { probeTsAudio, swapPids } from './tsAudio';
import { repairFrameTimes } from './tsFrameTimes';
import { planPlayUrl, isEarlyFailure, clientRoute, logRoute, directReferrerPolicy, DIRECT_FIRST_FRAME_MS, DIRECT_NO_BYTES_MS } from './directRoute';
import { cachedPlaylistLoader } from './playlistCache';
import { cachedSegmentLoader, clearSegments, SEGMENT_STEADY_MS } from './segmentCache';
import { badSegmentCounter, audioSegmentFailCounter, segmentRefusalGuard } from './fatalPolicy';
import { qualityName } from './qualityName';
import { RACE_MIN_SEGMENT_BYTES } from './startRace';
import { LINK_RECHECK_MS } from './linkCheck';

/**
 * HLS allows every audio rendition to be marked DEFAULT=NO. That is valid
 * when a player is expected to make a language choice, but it is a bad
 * playback default when the manifest exposes only one rendition: hls.js can
 * leave audioTrack at -1 and the video then plays silently. Keep an explicit
 * default when the provider supplied one; otherwise choose the first track.
 */
/**
 * How many audio channels this browser's output can play, read once from
 * AudioContext.destination.maxChannelCount (2 on laptop speakers, 6 or 8 on
 * an HDMI or AVR output). 2 when it cannot be read.
 */
let outputChannelsCache = null;
export function outputChannels() {
  if (outputChannelsCache != null) return outputChannelsCache;
  outputChannelsCache = 2;
  try {
    const Ctx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (Ctx) {
      const ctx = new Ctx();
      const n = Number(ctx.destination?.maxChannelCount) || 2;
      outputChannelsCache = Math.max(2, n);
      ctx.close?.().catch?.(() => {});
    }
  } catch { /* no Web Audio: stereo */ }
  return outputChannelsCache;
}
/** hls.js `channels` ("6", "2", "16/JOC") as a number; 2 when unstated. */
function channelsOf(t) {
  const n = parseInt(String(t?.channels ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 2;
}

/**
 * The audio languages to try, best first: a language the viewer picked in the
 * player, then their saved languages in their order. With none saved, the
 * build default (Telugu) first, then every supported Indian language.
 */
export function audioLanguageOrder(pick = null, langs = []) {
  const label = (code) => PREF_LANGS.find(l => l.code === code)?.label || code;
  // English counts only when it is the one saved language. With any Indian
  // language saved it is left out wherever it sits: the Languages screen saves
  // tap order, so English can land before a re-added Tamil, and a Tamil film
  // with Tamil and English tracks must still start in Tamil. English films keep
  // today's start: a Telugu dub first, else the manifest default (2026-12-25).
  const audible = (list) => (list.length > 1 ? list.filter(c => c !== 'en') : list);
  const indian = PREF_LANGS.filter(l => l.code !== 'en').map(l => l.label);
  const base = langs?.length ? audible(langs).map(label) : [PREFERRED_LANGUAGE, ...indian];
  const out = [];
  for (const l of [pick, ...base]) {
    if (l && !out.some(o => String(o).toLowerCase() === String(l).toLowerCase())) out.push(l);
  }
  return out;
}

export function initialAudioTrack(tracks = [], preferredLanguage = PREFERRED_LANGUAGE, maxChannels = null) {
  if (!tracks.length) return -1;
  // The viewer's language wins over the manifest's DEFAULT flag.
  //
  // This backend republishes CastleTV's muxed TS as one rendition per language
  // and marks the FIRST one DEFAULT=YES - on a five-language Indian title that
  // is Hindi. Honouring DEFAULT alone therefore started every such title in
  // Hindi and made the viewer open the Audio menu on every single play, even
  // though a Telugu rendition was sitting right there.
  //
  // Matched on the language NAME as well as the ISO code because the two
  // sources disagree: the manifest carries LANGUAGE="tel" while the API's
  // `languages` array carries "Telugu".
  // An ordered list (the viewer's languages) is walked in order: the first
  // language with any rendition wins. Seen 2026-12-20 on vidout (hi DEFAULT,
  // ta) with langs te,ta,hi: matching only the first language played Hindi.
  // Only when nothing in the order matches does the DEFAULT flag decide.
  const order = (Array.isArray(preferredLanguage) ? preferredLanguage : [preferredLanguage]).filter(Boolean);
  for (const preferred of order) {
    const want = String(preferred).trim().toLowerCase();
    const matches = (t) => {
      const code = String(t.lang || '').trim().toLowerCase();
      const name = String(languageName(t.lang) || t.name || '').trim().toLowerCase();
      // Exact name ("telugu"), exact code ("tel"), or the 3-letter prefix that
      // ISO codes use. Nothing fuzzier: a substring match would make "tel"
      // select a hypothetical "Telugu (Dubbed)" over the real thing.
      return name === want || code === want || code === want.slice(0, 3);
    };
    // Telugu 5.1 and 2.0 in one master (owner 2026-12-19): the most channels
    // the output can play; on a stereo output the 2.0 (no downmix, fewer
    // bytes). Equal channels keep manifest order.
    const idx = tracks.map((t, i) => i).filter((i) => matches(tracks[i]));
    if (idx.length) {
      const max = maxChannels ?? (idx.length > 1 ? outputChannels() : 2);
      const fits = idx.filter((i) => channelsOf(tracks[i]) <= max);
      const pool = fits.length ? fits : [idx.reduce((a, b) => (channelsOf(tracks[b]) < channelsOf(tracks[a]) ? b : a))];
      return pool.reduce((a, b) => (channelsOf(tracks[b]) > channelsOf(tracks[a]) ? b : a));
    }
  }
  const preferred = tracks.findIndex(t => t.default === true || t.default === 'YES');
  return preferred >= 0 ? preferred : 0;
}

/**
 * A fragment loader that exposes the audio tracks muxed inside MPEG-TS
 * segments and plays the chosen one. See tsAudio.js for why: hls.js plays only
 * the first AAC PID of a TS and offers no way to reach the others, which hid
 * Telugu on every CastleTV title in production.
 *
 * `muxed` is per-attach state: tracks (null = not probed yet), the PID hls.js
 * reads (`slot`) and the PID the viewer wants (`pid`).
 */
export function muxedAudioLoader(Base, muxed) {
  return class MuxedAudioLoader extends Base {
    load(context, config, callbacks) {
      // Byte probe for the direct-route stall check (P6): XhrLoader keeps
      // stats.loaded current from onprogress while a fragment downloads.
      try { muxed.loaders?.add(this); } catch { /* probe is optional */ }
      const onSuccess = callbacks.onSuccess;
      super.load(context, config, {
        ...callbacks,
        onSuccess: (response, stats, ctx, details) => {
          // Never let this break playback: on any surprise the fragment goes
          // through untouched and plays its default track, as before.
          try { muxed.transform(response, ctx); } catch { /* play as-is */ }
          onSuccess(response, stats, ctx, details);
        },
      });
    }
  };
}

/**
 * Owns attaching hls.js and everything it reports: the quality ladder, the
 * active level and the audio tracks. Nothing else writes them.
 *
 * Quality belongs to the SOURCE, so the ladder is cleared on every attach —
 * carrying it across a source switch offered rungs the new provider does not
 * have.
 */
/**
 * RACE-SPEC-V2.md: "media bytes" for the start hedge. A real media segment:
 * a main fragment, not the init segment, not an audio rendition, and not a
 * tiny stand-in (vidrock and showsst answer 70-72 byte images with HTTP 200).
 */
export function isMediaSegment(data) {
  const frag = data?.frag;
  if (!frag || frag.type !== 'main' || frag.sn === 'initSegment') return false;
  const bytes = Number(data?.payload?.byteLength ?? frag?.stats?.loaded);
  return Number.isFinite(bytes) && bytes >= RACE_MIN_SEGMENT_BYTES;
}
/** Decoded media is buffered in the element (mp4 and native HLS rows). */
export function hasBufferedMedia(video) {
  const b = video?.buffered;
  try { return Boolean(b && b.length > 0 && b.end(b.length - 1) > b.start(0)); } catch { return false; }
}
/** Bytes but no frame: this many media segments in, nothing buffered (a stub pulled 113 MB in 10 s). */
export const NO_FRAME_SEGMENTS = 6;

export function useHls({ videoRef, stream, onFatal, onHlsReady, onAliveNoFrame, onMediaBytes, config = {}, preferredLanguage, onLanguage, audioTagsOnly = false, linkUp = null, onLinkBack = null }) {
  const hlsRef = useRef(null);
  // The language the VIEWER last chose, which outranks the build-time default.
  //
  // Switching server used to drop the choice: onPickSource carries only the
  // picture, so the new file fell back to initialAudioTrack's static
  // PREFERRED_LANGUAGE and then to the manifest's DEFAULT flag - which on
  // these Indian titles is Hindi. Measured 2026-09-22 on 1408162: picking
  // Telugu, then switching to VaPlayer, came back in Hindi every time.
  //
  // A ref, not a dep: this must be readable inside the hls.js event handlers
  // WITHOUT re-running the attach effect, which would tear down and rebuild
  // the player on every language pick.
  // Read at each decision, so a Languages save applies without a reload.
  const wantLangRef = useRef(null);
  wantLangRef.current = audioLanguageOrder(preferredLanguage, getPrefs().langs);
  // Callbacks and config are new object identities on every render. Depending
  // on them re-ran this effect in a loop, destroying and rebuilding hls.js
  // until the tab ran out of memory. Only `stream` may trigger a re-attach.
  const cbRef = useRef({ onFatal, onHlsReady, onAliveNoFrame, onMediaBytes, config, audioTagsOnly, linkUp, onLinkBack });
  cbRef.current = { onFatal, onHlsReady, onAliveNoFrame, onMediaBytes, config, audioTagsOnly, linkUp, onLinkBack };
  const [levels, setLevels] = useState([]);
  const [currentLevel, setCurrentLevel] = useState(-1);   // -1 = auto
  const [autoLevel, setAutoLevel] = useState(null);       // what ABR chose
  const [audioTracks, setAudioTracks] = useState([]);
  const [currentAudio, setCurrentAudio] = useState(null);
  // The video's own subtitle tracks (videoSubs.js). Listed for the menu,
  // loaded only once the viewer picks one. `videoSubsReady` says the list for
  // THIS source is known, so a picked track missing from it can fall back.
  const [videoSubs, setVideoSubs] = useState([]);
  const [videoSubsReady, setVideoSubsReady] = useState(false);
  const [videoSubTrack, setVideoSubTrack] = useState(null);   // TextTrack the overlay reads
  const wantedSubRef = useRef(null);                          // key the viewer picked | null
  const nativeSubsRef = useRef(null);                         // () => TextTrack[] on native HLS
  const muxedRef = useRef(null);
  // 'direct' | 'proxy' for the attempt running now (Player's switch checker).
  const routeRef = useRef(null);

  useEffect(() => {
    // No stale route from the previous stream (re-review m-D).
    routeRef.current = null;
    if (!stream?.masterUrl) return;
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;

    // A new source means a new ladder. Stale rungs would offer qualities this
    // provider does not carry.
    setLevels([]); setCurrentLevel(-1); setAutoLevel(null);
    setAudioTracks([]); setCurrentAudio(null);
    setVideoSubs([]); setVideoSubsReady(false); setVideoSubTrack(null);
    nativeSubsRef.current = null;
    let dropNativeSubs = () => {};

    // Direct vs proxy (directRoute.js): a row the server's provider config
    // marks web-direct plays from its upstream url only. A failure before the
    // first frame goes to onFatal (the next server), never to the proxied
    // masterUrl of the same row (owner decision 2026-12-26).
    const plan = planPlayUrl(stream);
    logRoute(plan.mode, stream, `reason=${plan.reason}`);
    let firstFrame = false;
    let frameTimer = null;
    // A no-status fatal held for the viewer's link (lostNetFatal): the recheck
    // timer and the 'online' listener. One per attach; dropped on teardown.
    let linkTimer = null;
    let onLinkOnline = null;
    const dropLinkHold = () => {
      clearTimeout(linkTimer); linkTimer = null;
      if (onLinkOnline) window.removeEventListener('online', onLinkOnline);
      onLinkOnline = null;
    };
    // P6: a direct row with NO bytes for DIRECT_NO_BYTES_MS (4 s) before the
    // first frame is logged as stalled. Bytes are playlist responses, fragment
    // progress and <video> 'progress'.
    let byteTimer = null;
    let lastBytesAt = 0;
    let byteCount = 0;
    let sawBytes = false;
    // Any byte of this stream, playlists included: the late plan's sign of life (startRace.js signOfLife).
    let bytesTold = false;
    const tellBytes = () => {
      if (bytesTold || cancelled) return;
      bytesTold = true;
      try { cbRef.current.onAnyBytes?.(stream); } catch { /* never breaks play */ }
    };
    const noteBytes = () => { lastBytesAt = Date.now(); tellBytes(); };
    // Media bytes (fragments, <video> progress), not playlists: "alive".
    const noteMedia = () => { lastBytesAt = Date.now(); sawBytes = true; tellBytes(); };
    const fragBytes = () => {
      let n = 0;
      for (const l of muxedRef.current?.loaders || []) n += Number(l?.stats?.loaded) || 0;
      return n;
    };
    const stopByteWatch = () => { clearInterval(byteTimer); byteTimer = null; video.removeEventListener('progress', noteMedia); };
    let fellBack = false;
    let steadyTimer = null;
    const onFirstFrame = () => {
      firstFrame = true; clearTimeout(frameTimer); stopByteWatch();
      try { muxedRef.current?.loaders?.clear(); } catch { /* probe is optional */ }
      // Playback is steady: the start hedge's kept segments are not needed.
      if (!steadyTimer) steadyTimer = setTimeout(clearSegments, SEGMENT_STEADY_MS);
    };
    video.addEventListener('loadeddata', onFirstFrame);
    // The start hedge's question (RACE-SPEC-V2.md): has this row real media
    // yet? Told once per stream.
    let mediaTold = false;
    const tellMedia = () => {
      if (mediaTold || cancelled) return;
      mediaTold = true;
      try { cbRef.current.onMediaBytes?.(stream); } catch { /* never breaks play */ }
    };
    // mp4 and native HLS rows: data in video.buffered.
    const onBuffered = () => { if (hasBufferedMedia(video)) tellMedia(); };
    const watchBuffered = () => { video.addEventListener('progress', onBuffered); video.addEventListener('loadeddata', onBuffered); };
    let onNativeError = null;
    const dropNativeWatch = () => {
      if (onNativeError) video.removeEventListener('error', onNativeError);
      onNativeError = null;
    };
    let start = null; // defined below
    // The direct attempt stopped before its first frame. No proxy retry of
    // the same row: a fatal error goes to onFatal (the player's failover,
    // which keeps position, audio language and subtitle choice); a stall
    // (no bytes, no frame) is left to the startup and switch clocks, which
    // judge every row the same way.
    let stallTold = false;
    const directStopped = (why, fatal = null) => {
      if (cancelled || firstFrame) return;
      if (!fatal) {
        // A stall: stop the byte check, keep the 10 s frame check (alive, no
        // frame) and the error path running on this same attempt.
        clearInterval(byteTimer); byteTimer = null;
        if (stallTold) return;
        stallTold = true;
        logRoute('direct-stalled', stream, `reason=${why} fallback=none next=switch-clock`);
        return;
      }
      // Already left (bad segments, audio segments, alive no frame): told once.
      if (fellBack) return;
      fellBack = true;
      clearTimeout(frameTimer);
      stopByteWatch();
      dropNativeWatch();
      logRoute('direct-failed', stream, `reason=${why} fallback=none next=failover`);
      cbRef.current.onFatal?.(fatal, hlsRef.current, stream);
    };
    const armDirect = (mode, native) => {
      if (mode !== 'direct') return;
      frameTimer = setTimeout(() => {
        // RACE-SPEC.md: bytes arrived but no frame is "alive, no frame". The
        // player goes to the next row at once. It returns false for the last
        // playable row, which keeps today's patience (the startup clock).
        if (sawBytes && !firstFrame && !fellBack && !cancelled) {
          let handled = false;
          try { handled = cbRef.current.onAliveNoFrame?.(stream) === true; } catch { handled = false; }
          if (handled) {
            stopByteWatch();
            logRoute('alive-no-frame', stream, 'next-row');
            return;
          }
        }
        directStopped('no-first-frame-10s');
      }, DIRECT_FIRST_FRAME_MS);
      lastBytesAt = Date.now();
      sawBytes = false;
      byteCount = 0;
      video.addEventListener('progress', noteMedia);
      byteTimer = setInterval(() => {
        if (firstFrame || fellBack || cancelled) { stopByteWatch(); return; }
        const n = fragBytes();
        if (n > byteCount) { byteCount = n; noteMedia(); }
        if (Date.now() - lastBytesAt >= DIRECT_NO_BYTES_MS) directStopped('no-bytes-4s');
      }, 250);
      if (native) {
        onNativeError = () => directStopped('media-error', { fatal: true, type: 'mediaError', details: 'nativeMediaError', message: `${stream?.provider || 'This server'} did not play.` });
        video.addEventListener('error', onNativeError);
      }
    };

    start = async (url, mode) => {
      routeRef.current = mode;
      // The MANIFEST goes through the resolver proxy, because a browser cannot
      // set the `Referer` these CDNs require on a playlist. Segments are left
      // absolute and stream direct.
      //
      // Not because of `Origin`: re-measured 2026-08-31, every CDN in use
      // returns 200/206 with an Origin header. The browser-side constraint is
      // credentialed CORS, handled by withCredentials:false in hlsConfig.
      // A PROGRESSIVE source (netmirror's primary path) is a plain .mp4, not a
      // playlist. hls.js cannot play it and would report a fatal manifest
      // error, so it goes straight to the video element. It still needs the
      // proxy, because the CDN checks Referer - but /api/seg, which streams
      // bytes and honours Range, not /api/m3u8, which rewrites a playlist.
      //
      // No ladder and no #EXT-X-MEDIA graph here: one muxed file, so the
      // quality and audio menus correctly stay empty for this source.
      if (stream.progressive) {
        // planPlayUrl already sends a progressive file that needs a Referer
        // to the proxy: <video src> has no per-request referrer policy.
        video.src = url;
        watchBuffered();
        armDirect(mode, true);
        return;
      }

      const hlsModule = await import('hls.js');
      const Hls = hlsModule.default;
      if (cancelled) return;
      // A client that cannot send the Referer a direct CDN needs (Safari's
      // native HLS, or no FetchLoader) plays this row through its proxy from
      // the first request (directRoute.clientRoute). Not a retry.
      const needsReferrer = Boolean(directReferrerPolicy(stream, mode));
      const route = needsReferrer
        ? clientRoute(stream, mode, { native: !Hls.isSupported(), fetchLoader: Boolean(hlsModule.FetchLoader) })
        : mode;
      if (route !== mode) {
        logRoute('proxy', stream, `reason=client-cannot-send-referrer`);
        start(stream.masterUrl, 'proxy');
        return;
      }
      // A proxy row's url is already the backend's /m3u8-proxy or /ts-proxy
      // address (proxy/proxyServer.js), so both modes load it as it is.
      const src = url;
      // A direct CDN that needs a Referer (row webReferrer 'origin'): XHR
      // cannot set a referrer policy, so these requests go through hls.js's
      // FetchLoader with referrerPolicy 'origin'. The browser then sends OUR
      // origin as Referer, overriding the site's no-referrer meta for these
      // requests only. Measured 2026-12-20: vidout/cineverse 200 this way,
      // fatal manifest CORS error without it (web-slow.md section 5).
      const referrerPolicy = directReferrerPolicy(stream, mode);
      const FetchLoader = referrerPolicy ? hlsModule.FetchLoader : null;

      // Chrome answers "maybe" to canPlayType for HLS without really playing
      // it, and the native path exposes no level API — which is why the menu
      // used to read "Single quality". Prefer hls.js; native only for Safari.
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl') !== '') {
          video.src = src; watchBuffered(); armDirect(mode, true);
          // Safari lists the master's renditions as text tracks: the same
          // menu entries, and the same rule (strayTracks.js keeps them off).
          const tl = video.textTracks;
          const native = () => [...(tl || [])].filter((t) => (t.kind === 'subtitles' || t.kind === 'captions') && t !== ourTrack(video));
          nativeSubsRef.current = native;
          const sync = () => {
            setVideoSubs(native().map((t) => ({ key: videoKey(t.language, t.label), name: t.label || languageName(t.language) || 'Subtitles', lang: t.language || '' })));
            const want = wantedSubRef.current;
            setVideoSubTrack(want ? native().find((t) => videoKey(t.language, t.label) === want) || null : null);
          };
          const ready = () => { sync(); setVideoSubsReady(true); };
          tl?.addEventListener?.('addtrack', sync);
          tl?.addEventListener?.('removetrack', sync);
          video.addEventListener('loadedmetadata', ready);
          dropNativeSubs = () => {
            tl?.removeEventListener?.('addtrack', sync);
            tl?.removeEventListener?.('removetrack', sync);
            video.removeEventListener('loadedmetadata', ready);
          };
        }
        else cbRef.current.onFatal?.({ message: 'This browser cannot play HLS video.' });
        return;
      }

      // A read-only handle on the running version, so a deploy can be checked
      // from the console instead of by grepping bundles.
      try { window.__hlsVersion = Hls.version; } catch { /* SSR */ }
      // Language tracks hidden inside the TS segments. Probed from the first
      // MAIN fragments; only used when the manifest declares no renditions of
      // its own, so a real #EXT-X-MEDIA graph always wins.
      let hls = null;
      const muxed = {
        tracks: null, slot: -1, pid: -1, probes: 0, framesMoved: 0, loaders: new Set(),
        active() { return Array.isArray(this.tracks) && this.tracks.length > 1; },
        transform(response, ctx) {
          if (ctx?.frag?.type !== 'main' || !(response?.data instanceof ArrayBuffer)) return;
          const u8 = new Uint8Array(response.data);
          if (this.tracks === null && this.probes < 3) {
            this.probes += 1;
            const found = probeTsAudio(u8);
            if (found && (hls?.audioTracks || []).length) this.tracks = [];
            else if (found) {
              this.tracks = found;
              if (this.active()) {
                const first = initialAudioTrack(found.map(t => ({ ...t, tagged: Boolean(cbRef.current.audioTagsOnly) })), wantLangRef.current);
                this.slot = found[0].pid;
                this.pid = found[first].pid;
                if (!cancelled) {
                  setAudioTracks(found.map((t, i) => ({
                    id: i, tagged: Boolean(cbRef.current.audioTagsOnly), name: languageName(t.lang) || `Track ${i + 1}`, lang: t.lang,
                  })));
                  setCurrentAudio(first);
                }
              }
            }
          }
          if (this.active() && this.pid !== this.slot) swapPids(u8, this.slot, this.pid);
          // Repeated frame times (CastleTV Vikram): Chrome dropped 1 frame in 3.
          // Changes frame times only; a clean segment is untouched.
          const moved = repairFrameTimes(u8);
          if (moved && !this.framesMoved) console.info(`[frames] repeated frame times repaired (${moved} in sn ${ctx.frag.sn})`);
          this.framesMoved += moved;
        },
      };
      muxedRef.current = muxed;
      const referrerCfg = FetchLoader ? {
        loader: FetchLoader,
        fetchSetup: (context, init) => new self.Request(context.url, { ...init, referrerPolicy }),
      } : null;
      const base = FetchLoader || cbRef.current.config?.fLoader || Hls.DefaultConfig?.loader;
      // P3: playlists of kept rows come from memory (playlistCache.js).
      const pBase = FetchLoader || cbRef.current.config?.pLoader || Hls.DefaultConfig?.loader;
      // Subtitles come from our menu only (strayTracks.js): hls.js must not
      // select, fetch or show a master's own SUBTITLES rendition.
      const hlsCfg = withoutHlsSubtitles(cbRef.current.config);
      hls = new Hls(base
        ? { ...hlsCfg, ...referrerCfg, fLoader: muxedAudioLoader(cachedSegmentLoader(base), muxed),
          ...(pBase ? { pLoader: cachedPlaylistLoader(pBase) } : {}) }
        : hlsCfg);
      // Index of the track the viewer picked, in this source's list; -1 = none.
      const wantedIndex = () => {
        const want = wantedSubRef.current;
        if (!want) return -1;
        return (hls.subtitleTracks || []).findIndex((t) => videoKey(t.lang, t.name) === want);
      };
      muteHlsSubtitles(hls, Hls.Events, wantedIndex);
      const subTrackNow = () => {
        const i = hls.subtitleTrack;
        const t = wantedSubRef.current && i >= 0 ? hls.subtitleTracks?.[i]?.trackNode?.track : null;
        setVideoSubTrack(t || null);
      };
      const syncSubs = (ready) => {
        setVideoSubs((hls.subtitleTracks || []).map((t) => ({
          key: videoKey(t.lang, t.name), name: t.name || languageName(t.lang) || 'Subtitles', lang: t.lang || '' })));
        if (ready) setVideoSubsReady(true);
        const i = wantedIndex();
        if (i >= 0 && hls.subtitleTrack !== i) hls.subtitleTrack = i;
        subTrackNow();
      };
      if (Hls.Events.SUBTITLE_TRACKS_UPDATED) hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => syncSubs(false));
      // The first level playlist is in: any SUBTITLES group is known by now.
      if (Hls.Events.LEVEL_LOADED) hls.on(Hls.Events.LEVEL_LOADED, () => syncSubs(true));
      if (Hls.Events.SUBTITLE_TRACK_SWITCH) hls.on(Hls.Events.SUBTITLE_TRACK_SWITCH, subTrackNow);
      if (Hls.Events.SUBTITLE_TRACK_LOADED) hls.on(Hls.Events.SUBTITLE_TRACK_LOADED, subTrackNow);
      hlsRef.current = hls;
      cbRef.current.onHlsReady?.(hls);

      // A rung with neither RESOLUTION nor BANDWIDTH used to render "0k":
      // `Math.round(undefined/1000)` is NaN and `0/1000` is 0, so the label was
      // meaningless either way. Measured on movie/1440735, whose master
      // advertises rungs without RESOLUTION - the quality button read "0k" and
      // the menu offered "Auto 0k" and "0k". Fall back to a positional name,
      // which at least distinguishes the rungs and never lies about pixels.
      const describeLevel = (l, i, all = []) => {
        const kbps = Number(l.bitrate) > 0 ? Math.round(l.bitrate / 1000) : 0;
        // A single unlabelled level means a MEDIA playlist: nothing is
        // selectable, but the decoded picture height is still the truth and
        // beats showing "Auto" next to a stream we know is 720p.
        const decoded = all.length === 1 ? (videoRef.current?.videoHeight || 0) : 0;
        const label = l.height ? qualityName(l.width, l.height)
          : kbps ? `${kbps}k`
          : all.length > 1 ? `Track ${i + 1}`
          : decoded > 0 ? qualityName(videoRef.current?.videoWidth, decoded)
          : 'Auto';
        return {
          index: i,
          label,
          bitrate: Number(l.bitrate) > 0 ? `${(l.bitrate / 1e6).toFixed(1)} Mbps` : '',
          height: l.height || 0,
        };
      };

      // Register BEFORE loadSource: MANIFEST_PARSED fires during the load, so
      // subscribing afterwards misses it and the menu stays empty.
      // Audio renditions arrive in the EVENT DATA, and `hls.audioTracks` is not
      // populated until AUDIO_TRACKS_UPDATED fires - which is after this. Reading
      // the property here returned [] even for a manifest carrying six
      // #EXT-X-MEDIA:TYPE=AUDIO renditions (verified against Shaka's Angel One),
      // so the Audio menu never appeared. Take the data, and listen for the
      // later event too since a track list can be updated mid-stream.
      const applyAudio = (tracks) => {
        const list = tracks || [];
        // An empty rendition list says nothing about tracks inside the TS.
        if (!list.length && muxed.active()) return;
        setAudioTracks(list.map((t, i) => ({
          id: i, tagged: Boolean(cbRef.current.audioTagsOnly), name: languageName(t.lang) || t.name || `Track ${i + 1}`,
          lang: t.lang || null,
        })));
        // A provider can publish one track as DEFAULT=NO (the supplied
        // MobieRulz/streamvin manifest does exactly that for Telugu). In that
        // case hls.js may retain -1, which means no audio rendition is loaded.
        // Select only when hls.js has not already selected a valid track, so
        // an intentional player/user choice is never overwritten.
        if (list.length && hls.audioTrack < 0) {
          hls.audioTrack = initialAudioTrack(list.map(t => ({ ...t, tagged: Boolean(cbRef.current.audioTagsOnly) })), wantLangRef.current);
        }
      };
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        setLevels(hls.levels.map((l, i, all) => describeLevel(l, i, all)).sort((a, b) => b.height - a.height));
        applyAudio(data?.audioTracks);
        if (!muxed.active()) setCurrentAudio(hls.audioTrack >= 0 ? hls.audioTrack : initialAudioTrack(data?.audioTracks || [], wantLangRef.current));
        // A first fragment at the advertised top bitrate can take 10–15s on
        // the connections this catalogue sees. Start with the smallest rung
        // so the first frame arrives quickly; hls.js measures throughput from
        // that fragment and ABR can climb immediately afterward.
        // Also correct a CONFIGURED start level (HLS_CONFIG_HYBRID pins 0) when
        // the master arrived unsorted and index 0 is not actually the cheapest
        // rung. Pinning the wrong index on a hybrid is the difference between
        // a fast first frame and starting on a 20 Mbit/s 2160p variant.
        const lowestOf = () => hls.levels.reduce((best, level, index) =>
          (level.bitrate || Infinity) < (hls.levels[best]?.bitrate || Infinity) ? index : best, 0);
        if (hls.levels.length > 1 && hls.startLevel >= 0
            && hls.startLevel !== lowestOf() && cbRef.current.config?.startLevel === 0) {
          hls.startLevel = lowestOf();
        }
        if (hls.levels.length > 1 && hls.startLevel === -1) {
          const lowest = hls.levels.reduce((best, level, index) =>
            (level.bitrate || Infinity) < (hls.levels[best]?.bitrate || Infinity) ? index : best, 0);
          hls.startLevel = lowest;
        }
      });
      for (const ev of [Hls.Events.MANIFEST_LOADED, Hls.Events.LEVEL_LOADED,
        Hls.Events.AUDIO_TRACK_LOADED]) {
        if (ev) hls.on(ev, noteBytes);
      }
      if (Hls.Events.FRAG_LOADED) hls.on(Hls.Events.FRAG_LOADED, noteMedia);
      // Real media segments for the hedge, and "bytes but no frame": with
      // NO_FRAME_SEGMENTS media segments in and nothing buffered the row is
      // left at once, by the same path as the 10 s rule (onAliveNoFrame).
      // "Buffered" is the VIDEO SourceBuffer alone (BUFFER_APPENDED), not
      // video.buffered: that is the overlap of audio and video, and stays
      // empty while a separate audio rendition is slow (vidrift audio took
      // 1.5-3 s on a phone). Only video that never appends counts.
      // With no other row (false) nothing changes here: the row keeps the
      // patience it had before (the startup clock, the stall ladder).
      let mediaSegs = 0;
      let noFrameTold = false;
      let videoIn = false;
      if (Hls.Events.BUFFER_APPENDED) {
        hls.on(Hls.Events.BUFFER_APPENDED, (_e, data) => {
          const t = data?.type;
          if ((t === 'video' || t === 'audiovideo') && data?.timeRanges?.[t]?.length > 0) videoIn = true;
        });
      }
      const checkNoFrame = () => {
        if (noFrameTold || firstFrame || cancelled || hlsRef.current !== hls) return;
        if (mediaSegs < NO_FRAME_SEGMENTS || videoIn || hasBufferedMedia(video)) return;
        noFrameTold = true;
        let handled = false;
        try { handled = cbRef.current.onAliveNoFrame?.(stream) === true; } catch { handled = false; }
        logRoute('alive-no-frame', stream, `segments=${mediaSegs} video=0 ${handled ? 'next-row' : 'last-row'}`);
        if (!handled) return;
        fellBack = true;
        clearTimeout(frameTimer);
        stopByteWatch();
      };
      hls.on(Hls.Events.FRAG_LOADED, (_e, data) => {
        if (hlsRef.current !== hls || cancelled || !isMediaSegment(data)) return;
        mediaSegs += 1;
        tellMedia();
        checkNoFrame();
      });
      if (Hls.Events.FRAG_BUFFERED) hls.on(Hls.Events.FRAG_BUFFERED, checkNoFrame);
      // Bad segment guard (fatalPolicy.badSegmentCounter): tiny fragments before
      // the first frame fail the row at once: straight to onFatal (failover).
      const badSegs = badSegmentCounter();
      hls.on(Hls.Events.FRAG_LOADED, (_e, data) => {
        if (hlsRef.current !== hls || firstFrame) return;
        const frag = data?.frag;
        const bytes = Number(frag?.stats?.loaded ?? data?.payload?.byteLength);
        const label = badSegs.onFragment(bytes, frag?.type);
        if (!label) return;
        console.info(`[switch] ${stream?.provider || 'source'} bad segments ${label}, failing over`);
        fellBack = true; // the row is left: no later direct verdict
        clearTimeout(frameTimer);
        stopByteWatch();
        try { hls.stopLoad(); } catch { /* torn down */ }
        cbRef.current.onFatal?.({ fatal: true, type: 'networkError', details: 'badSegments', reason: `bad segments ${label}` }, hls, stream);
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_e, data) => {
        applyAudio(data?.audioTracks);
        if (!muxed.active()) setCurrentAudio(hls.audioTrack >= 0 ? hls.audioTrack : initialAudioTrack(data?.audioTracks || [], wantLangRef.current));
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_e, data) => {
        if (typeof data?.id === 'number') setCurrentAudio(data.id);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => {
        const l = hls.levels[d.level];
        if (!l) return;
        // A MEDIA playlist (no #EXT-X-STREAM-INF) makes hls.js synthesise a
        // single level with height 0 AND bitrate 0 - CastleTV's per-language
        // files are exactly this. Math.round(0/1000) then rendered the badge
        // as a meaningless "0k". describeLevel already guards this for the
        // menu; the badge reads autoLevel and needs the same guard.
        if (l.height) { setAutoLevel(qualityName(l.width, l.height)); return; }
        if (Number(l.bitrate) > 0) { setAutoLevel(`${Math.round(l.bitrate / 1000)}k`); return; }
        // Fall back to what the decoder actually produced. videoHeight is the
        // true picture size and is populated once frames flow, which is the
        // honest answer when the manifest declares nothing.
        const vh = videoRef.current?.videoHeight;
        setAutoLevel(vh > 0 ? qualityName(videoRef.current?.videoWidth, vh) : 'Auto');
      });
      // A manifest that cannot be fetched is reported by hls.js as a series of
      // NON-fatal networkErrors first: it retries with backoff and only turns
      // fatal after its retry budget runs out, which can take far longer than
      // a viewer will wait. Measured 2026-09-22 on showsst, whose CDN is behind
      // a TLS-intercepting firewall so the proxy answers 500 - four
      // manifestLoadError retries spanning 54.3s -> 61.9s, no fatal event, and
      // the player sat on a frozen frame saying nothing for ~18s.
      //
      // Escalate a repeatedly failing MANIFEST ourselves. Segment errors are
      // left alone: those are recoverable mid-playback and hls.js handles them.
      let manifestFails = 0;
      // Audio segment guard (fatalPolicy.audioSegmentFailCounter): the same
      // audio fragment failing three times in a row leaves the row, before or
      // after the first frame. hls.js keeps those errors non-fatal.
      const audioFails = audioSegmentFailCounter();
      const refusals = segmentRefusalGuard();
      hls.on(Hls.Events.FRAG_LOADED, (_e, data) => { audioFails.onLoaded(data?.frag); });
      // A fatal with no HTTP status after the first frame: the host, or the
      // viewer's own link? With a link check given (Player: linkCheck.js), the
      // server is blamed only when our origin answers. Link down: no failover;
      // the stall ladder holds and resumes this server when the link is back.
      // hls.js stops loading after a fatal, and with film still buffered no
      // stall has started the ladder. So the hold resumes loading itself: it
      // asks the link every LINK_RECHECK_MS (and at once on 'online'), then
      // calls startLoad on this same server and tells the ladder to forget the
      // failures from before the link came back (onLinkBack).
      const askLink = () => Promise.resolve().then(cbRef.current.linkUp).catch(() => false);
      const live = () => !cancelled && hlsRef.current === hls;
      const linkBack = () => {
        dropLinkHold();
        console.info(`[switch] ${stream?.provider || 'source'} link back: loading again on the same server`);
        cbRef.current.onLinkBack?.(stream);
        try { hls.startLoad(); } catch { /* torn down */ }
      };
      const holdForLink = () => {
        clearTimeout(linkTimer);
        linkTimer = setTimeout(() => {
          linkTimer = null;
          askLink().then((up) => { if (live()) { if (up) linkBack(); else holdForLink(); } });
        }, LINK_RECHECK_MS);
        if (!onLinkOnline) {
          onLinkOnline = () => askLink().then((up) => { if (live() && up && onLinkOnline) linkBack(); });
          window.addEventListener('online', onLinkOnline);
        }
      };
      const lostNetFatal = (lost, data) => {
        const check = cbRef.current.linkUp;
        // Network errors only: a media or parsing error is the stream's own.
        if (!lost || data?.type !== 'networkError' || typeof check !== 'function') { cbRef.current.onFatal?.(data, hls, stream); return; }
        askLink().then((up) => {
          if (!live()) return;
          if (up) { cbRef.current.onFatal?.(data, hls, stream); return; }
          console.info(`[switch] ${stream?.provider || 'source'} ${data?.details || 'error'} with no HTTP status and no link: holding`);
          holdForLink();
        });
      };
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (hlsRef.current !== hls) return;
        // A lost connection (no HTTP status) during play is not the source's fault.
        const lostNet = firstFrame && !(Number(data?.response?.code) >= 400);
        const audioLabel = lostNet ? null : audioFails.onError(data);
        if (audioLabel) {
          console.info(`[switch] ${stream?.provider || 'source'} audio segments failing ${audioLabel}, failing over`);
          fellBack = true; // the row is left: no later direct verdict
          clearTimeout(frameTimer);
          stopByteWatch();
          try { hls.stopLoad(); } catch { /* torn down */ }
          cbRef.current.onFatal?.({ fatal: true, type: 'networkError', details: 'audioSegments', reason: `audio segments failing ${audioLabel}` }, hls, stream);
          return;
        }
        // A media segment refused before the first frame (fatalPolicy.segmentRefusalGuard): the
        // row ends now, not at the fatal, the stale refresh or the 20 s switch limit.
        const refused = refusals.onError(data, {
          framed: firstFrame, levels: hls.levels?.length || 1, audioTracks: hls.audioTracks || [],
          audioTrack: hls.audioTrack, want: wantLangRef.current,
        });
        if (refused?.audioTrack != null) {
          // The playing track refused its segments: the next track of the wanted language now.
          console.info(`[switch] ${stream?.provider || 'source'} audio track ${hls.audioTrack} refused before a frame, trying track ${refused.audioTrack}`);
          try { hls.audioTrack = refused.audioTrack; } catch { /* torn down */ }
          return;
        }
        if (refused?.end) {
          console.info(`[switch] ${stream?.provider || 'source'} segments refused ${refused.end} before a frame, failing over`);
          fellBack = true; // the row is left: no later direct verdict
          clearTimeout(frameTimer);
          stopByteWatch();
          try { hls.stopLoad(); } catch { /* torn down */ }
          cbRef.current.onFatal?.({ fatal: true, type: 'networkError', details: 'segmentsRefused', reason: `segments refused ${refused.end}` }, hls, stream);
          return;
        }
        if (mode === 'direct' && isEarlyFailure(data, firstFrame)) {
          directStopped(`hls-${data?.details || 'error'}${data?.response?.code ? `-${data.response.code}` : ''}`, data);
          return;
        }
        if (data.fatal) { lostNetFatal(lostNet, data); return; }
        const d = data?.details;
        if (d === 'manifestLoadError' || d === 'manifestLoadTimeOut'
            || d === 'manifestParsingError') {
          const code = Number(data?.response?.code) || 0;
          // A RATE LIMIT must not be retried at all: retrying is what deepens
          // it. Measured 2026-09-22 on showsst - api.whysosigmabro.fun 302s to
          // d.whysosigmabro.fun, which answered `upstream 427` and `upstream
          // blocked` (427 = rate limited), and the api log showed NINE hits on
          // that one url while hls.js worked through its retry budget. The
          // provider was not down; we were hammering a provider that had asked
          // us to stop.
          const rateLimited = code === 429 || code === 427 || code === 503;
          manifestFails += rateLimited ? 2 : 1;
          // Two failures is enough to distinguish a dead origin from a blip,
          // and lands the message in ~3s instead of ~18s. A rate limit counts
          // double so it gives up on the FIRST response.
          if (manifestFails >= 2) {
            // stopLoad() before reporting: onFatal may leave this instance
            // alive (the 403 path re-loads rather than tearing down), and
            // without it hls.js keeps working through its own retry budget
            // underneath us against a url we have already declared dead.
            try { hls?.stopLoad(); } catch { /* torn down */ }
            const escalated = { ...data, fatal: true };
            if (mode === 'direct' && isEarlyFailure(escalated, firstFrame)) {
              directStopped(`hls-${d}${code ? `-${code}` : ''}`, escalated);
              return;
            }
            lostNetFatal(lostNet, escalated);
          }
        }
      });

      hls.loadSource(src);
      hls.attachMedia(video);
      armDirect(mode, false);
    };
    start(plan.url, plan.mode);

    return () => {
      cancelled = true;
      dropLinkHold();
      clearTimeout(frameTimer);
      stopByteWatch();
      dropNativeWatch();
      dropNativeSubs();
      nativeSubsRef.current = null;
      video.removeEventListener('loadeddata', onFirstFrame);
      clearTimeout(steadyTimer);
      video.removeEventListener('progress', onBuffered);
      video.removeEventListener('loadeddata', onBuffered);
      // Detach the old MediaSource from the element before the next provider
      // is attached. `destroy()` normally does this, but browsers can retain
      // the previous MediaSource during a same-element source switch; the UI
      // then says the new provider is selected while the old stream keeps
      // playing (especially on TV Chromium builds).
      const oldHls = hlsRef.current;
      hlsRef.current = null;
      muxedRef.current = null;
      try { oldHls?.detachMedia(); } catch { /* already detached */ }
      try { oldHls?.destroy(); } catch { /* already destroyed */ }
      try {
        if (video.src) {
          video.pause();
          video.removeAttribute('src');
          video.load();
        }
      } catch { /* element was removed during teardown */ }
    };
  }, [stream, videoRef]);

  /**
   * Choose a quality rung, or -1 for auto.
   *
   * `currentLevel` alone forces an immediate switch that hls.js declines while
   * it is still buffering — the assignment silently reverted to -1 and the
   * picked rung never took effect. Setting the cap makes the choice STICK, and
   * `nextLevel` applies it from the next fragment without discarding what is
   * already buffered.
   */
  const pickLevel = useCallback((index) => {
    setCurrentLevel(index);
    const hls = hlsRef.current;
    if (!hls) return;
    if (index === -1) {
      hls.autoLevelCapping = -1;
      hls.currentLevel = -1;               // hand control back to ABR
      return;
    }
    hls.autoLevelCapping = index;          // ABR may not climb above it
    hls.nextLevel = index;                 // applies from the next fragment
  }, []);

  // `id` is an index into hls.audioTracks. It comes from a menu that ALSO
  // lists languages living in other sources, so an out-of-range value is
  // normal, not a programming error: measured 2026-09-22, picking Hindi on
  // Devara threw "Cannot read properties of undefined (reading 'details')"
  // from AudioTrackController.setAudioTrack and left the label switched while
  // the audio never changed. hls.js does not bounds-check, so we do, and the
  // caller falls through to pairing/substitution when we refuse.
  const pickAudio = useCallback((id) => {
    const hls = hlsRef.current;
    const idx = Number(id);
    // Tracks muxed inside the TS: point the loader at the new PID and refetch
    // from the playhead. currentLevel's setter is hls.js's own flush-and-
    // reload; assigning manualLevel back keeps the viewer's quality mode
    // (-1 stays auto). The position is kept - the buffer, not the clock, is
    // what gets thrown away.
    const muxed = muxedRef.current;
    if (hls && muxed?.active()) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= muxed.tracks.length) return false;
      setCurrentAudio(idx);
      const next = muxed.tracks[idx].pid;
      if (next !== muxed.pid) {
        muxed.pid = next;
        hls.currentLevel = hls.manualLevel;
      }
      const label = languageName(muxed.tracks[idx].lang);
      if (label) onLanguage?.(label);
      return true;
    }
    const list = hls?.audioTracks || [];
    if (!hls || !Number.isInteger(idx) || idx < 0 || idx >= list.length) return false;
    setCurrentAudio(idx);
    hls.audioTrack = idx;
    // Remember it as the standing preference, so the NEXT source switch opens
    // in this language instead of reverting to the manifest's DEFAULT.
    const picked = list[idx];
    const label = languageName(picked?.lang) || picked?.name || null;
    if (label) onLanguage?.(label);
    return true;
  }, [onLanguage]);

  /**
   * Show one of the video's own subtitle tracks (key from `videoSubs`), or
   * none. Only this loads a rendition: hls.js selects nothing by itself.
   */
  const pickVideoSub = useCallback((key) => {
    wantedSubRef.current = key || null;
    const hls = hlsRef.current;
    if (hls) {
      const i = key ? (hls.subtitleTracks || []).findIndex((t) => videoKey(t.lang, t.name) === key) : -1;
      if (hls.subtitleTrack !== i) hls.subtitleTrack = i;
      const t = i >= 0 ? hls.subtitleTracks?.[i]?.trackNode?.track : null;
      setVideoSubTrack(t || null);
      return;
    }
    const native = nativeSubsRef.current;
    setVideoSubTrack(key && native ? native().find((t) => videoKey(t.language, t.label) === key) || null : null);
  }, []);

  return { hlsRef, routeRef, levels, currentLevel, autoLevel, audioTracks, currentAudio,
           pickLevel, pickAudio, videoSubs, videoSubsReady, videoSubTrack, pickVideoSub };
}
