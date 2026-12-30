@file:OptIn(UnstableApi::class)

package com.chitram.app.player

import android.app.Application
import com.chitram.app.player.PlayPolicy.SameName
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.AnnotatedString
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Timeline
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.video.MediaCodecVideoRenderer
import androidx.media3.exoplayer.video.VideoRendererEventListener
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import com.chitram.app.data.Api
import com.chitram.app.data.PlaybackReport
import com.chitram.app.App
import com.chitram.app.data.Progress
import com.chitram.app.data.Ranking
import com.chitram.app.data.anyVariantPlays
import com.chitram.app.data.SeasonInfo
import com.chitram.app.data.Source
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.StreamInterceptor
import com.chitram.app.resolve.HostHold
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.TsAudioSwap
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.yield

/** What to play. `seasons` lets the player roll on to the next episode. */
data class PlayRequest(
    val type: String,
    val id: Long,
    val title: String,
    val season: Int = 0,
    val episode: Int = 0,
    val poster: String? = null,
    val backdrop: String? = null,
    val epTitle: String? = null,
    val seasons: List<SeasonInfo> = emptyList(),
    val overview: String? = null,
    /** Start over: ignore the saved position. */
    val fromStart: Boolean = false,
    /** Subtitles are keyed by imdb id (OpenSubtitles addon). */
    val imdbId: String? = null,
    /** TMDB runtime: the episode's when known, else the title's (runtime check). */
    val runtimeMin: Int? = null,
    /** TMDB original language ("te") from the title details already loaded: a MultiMovies "Original" source takes it. */
    val originalLang: String? = null,
    /** TMDB title logo path from the same details: the player shows it in place of the title text. */
    val logo: String? = null,
    /** TMDB year, original title and countries from the same details: a same-name film is told apart when our hosts and TMDB give none. */
    val year: Int? = null,
    val originalTitle: String? = null,
    val country: List<String> = emptyList(),
)

/** [group]: a sheet sub-heading ("In this stream" / "Other servers"); rows with the same group sit under one label. */
/** [a11y]: extra words for TalkBack (a Servers row's full language list behind "+N"). */
data class MenuItem(val key: String, val label: String, val detail: String = "", val selected: Boolean = false, val dim: Boolean = false, val group: String = "", val a11y: String = "")

/** Source list row key of "Refresh sources" (MenuTap.Refresh). */
internal const val REFRESH_KEY = "refresh:sources"

internal fun streamCount(n: Int) = if (n == 1) "1 stream" else "$n streams"

/**
 * 1.2.67: the Check row of any on-device provider. With no rows the note gives the
 * real reason the resolver recorded: paused (minutes left), failed (the step error),
 * held back, no network; else "Not on <provider>".
 */
internal suspend fun <T> providerCheck(
    name: String,
    /** The resolver's Outcome and row count, for the `provider` event (events.md item 5). */
    onOutcome: ((com.chitram.app.resolve.OnDeviceResolver.Outcome, Int) -> Unit)? = null,
    resolve: suspend () -> List<T>,
): Pair<List<T>, String> {
    val out = com.chitram.app.resolve.OnDeviceResolver.Outcome()
    val label = com.chitram.app.resolve.OnDeviceResolver.displayName(name)
    return try {
        val rows = withContext(out) { resolve() }
        onOutcome?.invoke(out, rows.size)
        rows to if (rows.isNotEmpty()) "${rows.size} added" else out.note ?: "Not on $label"
    } catch (e: com.chitram.app.resolve.StepException) {
        onOutcome?.invoke(out.apply { failed = true; if (note == null) note = e.message }, 0)
        emptyList<T>() to "$label unavailable"
    }
}

/**
 * A `provider` event's outcome and note from the resolver's Outcome: a page-shape
 * drift (ShapeDrift, names only) wins the note, so the server sees what changed.
 */
internal fun providerOutcome(out: com.chitram.app.resolve.OnDeviceResolver.Outcome, rows: Int): Pair<String, String?> {
    val outcome = when { rows > 0 -> "ok"; out.skipped -> "skipped"; out.failed -> "error"; else -> "empty" }
    val note = out.drift?.let { "drift: ${it.reason} (${it.fields.joinToString(",")})" } ?: out.note?.takeIf { rows == 0 }
    return outcome to note
}

/**
 * A Play resolve's `provider` event (OnDeviceResolver.launchAll): the same outcome and
 * note as the Check path ([providerOutcome]), so a drift is "page shape changed", not
 * "empty". Null for a cancelled resolve (the viewer left): it says nothing.
 */
internal fun launchOutcome(out: com.chitram.app.resolve.OnDeviceResolver.Outcome?, result: Result<List<*>>): Pair<String, String?>? {
    val e = result.exceptionOrNull()
    if (e is kotlinx.coroutines.CancellationException) return null
    if (e != null) return "error" to (out?.drift?.let { providerOutcome(out, 0).second } ?: e.message)
    val rows = result.getOrNull()?.size ?: 0
    return if (out == null) (if (rows > 0) "ok" else "empty") to null else providerOutcome(out, rows)
}

/**
 * LoadingModel SERVICE_DOWN: the /api/health probe failed AND every on-device
 * resolver has finished with no row. While a device provider still searches, or
 * found a row, the card never claims the service is down.
 */
internal fun serviceDownNow(probeFailed: Boolean, deviceDone: Boolean, deviceRows: Int): Boolean =
    probeFailed && deviceDone && deviceRows == 0

/** `provider|host` heal hints already queued this process (PlayerVm.reportHeal). */
private val healsSent: MutableSet<String> = java.util.Collections.synchronizedSet(HashSet())

class PlayerVm(app: Application) : AndroidViewModel(app) {
    private val g = app as App

    sealed interface Phase {
        data object Resolving : Phase
        data object Playing : Phase
        data class Failed(val message: String) : Phase
    }

    var phase by mutableStateOf<Phase>(Phase.Resolving); private set
    var request by mutableStateOf<PlayRequest?>(null); private set
    var sources by mutableStateOf<List<Source>>(emptyList()); private set
    /** The request [sources] was loaded for (ThumbBorrow refuses rows of an older request). */
    var sourcesFor by mutableStateOf<PlayRequest?>(null); private set
    /** Seek-preview decoders to release before a main source or quality switch and on a main error. */
    private val previewStops = java.util.concurrent.CopyOnWriteArraySet<() -> Unit>()
    fun addPreviewStop(f: () -> Unit) { previewStops += f }
    fun removePreviewStop(f: () -> Unit) { previewStops -= f }
    private fun stopPreviews() = previewStops.forEach { runCatching { it() } }
    private fun filmKey(r: PlayRequest) = ThumbBorrow.key(r.type, r.id, r.season, r.episode)

    /**
     * Another title or episode: the old list leaves at once, so no menu tap, failover,
     * start race or row update can play the old episode while the new one resolves.
     * A reload of the same episode keeps every row (ThumbBorrow.keepsList).
     */
    private fun dropOtherList(r: PlayRequest) {
        if (ThumbBorrow.keepsList(sourcesFor?.let(::filmKey), filmKey(r))) return
        if (sources.isNotEmpty()) android.util.Log.i("Chitram", "[sources] ${sources.size} row(s) of ${sourcesFor?.let(::filmKey) ?: "?"} dropped for ${filmKey(r)}")
        sources = emptyList()
        sourcesFor = null
        current = null
    }

    /** True when [row]'s list is labelled with another request than the one playing (logged, refused). */
    private fun otherRequest(row: Source): Boolean {
        if (ThumbBorrow.playable(sourcesFor?.let(::filmKey), request?.let(::filmKey))) return false
        android.util.Log.i("Chitram", "[sources] refused ${row.provider} row of ${sourcesFor?.let(::filmKey)} while ${request?.let(::filmKey)} plays")
        return true
    }
    var current by mutableStateOf<Source?>(null); private set
    var status by mutableStateOf(""); private set
    var isPlaying by mutableStateOf(false); private set
    var buffering by mutableStateOf(false); private set
    var videoSize by mutableStateOf(VideoSize.UNKNOWN); private set
    /** Active captions, styled: italics and bold from the cue spans survive (CueStyle). */
    var cues by mutableStateOf(AnnotatedString("")); private set
    var tracks by mutableStateOf(Tracks.EMPTY); private set
    var positionMs by mutableStateOf(0L); private set
    var durationMs by mutableStateOf(0L); private set
    var bufferedMs by mutableStateOf(0L); private set
    /** Mid-play message while a source changes ("Trying another source…"); "" otherwise. */
    var notice by mutableStateOf(""); private set
    /** Set when an episode ends and another follows: the Next episode card. */
    var nextUp by mutableStateOf<PlayRequest?>(null); private set
    /** No network: playback is paused and waits for it (U8). */
    var offline by mutableStateOf(false); private set

    // ---- Loading screen (LoadingModel) ----------------------------------------
    /** One clock for the whole start: Play, a resume or an episode change. Never reset per overlay. */
    var playAt by mutableLongStateOf(0L); private set
    /** False until the first frame of this start has rendered. Mid-film switches keep it true. */
    var framed by mutableStateOf(false); private set
    /** Rows put on screen during this start, in order (k of n tried). */
    var attempts by mutableStateOf<List<LoadingModel.Attempt>>(emptyList()); private set
    /** Search-phase rows: Chitram server, Mapple (on phone), VaPlayer (on phone). */
    var checks by mutableStateOf<List<LoadingModel.Check>>(emptyList()); private set
    /** True once the first source list exists for this resolve. */
    var listReady by mutableStateOf(false); private set
    /**
     * True while a server switch the VIEWER asked for is in flight (Server menu,
     * language pick, Details row, pair pick): the loading card says "Switching
     * server…", never a slow or failed line. An automatic failover never sets it.
     * Cleared on the first frame, on any failure, and on a title or episode change.
     */
    var switching by mutableStateOf(false); private set
    private var firstListSize = 0
    /** One stable label per row id (LoadingModel.labelRows): menus, notices and Details agree. */
    var labels by mutableStateOf<Map<String, String>>(emptyMap()); private set
    private var resolveStartMs = 0L

    /** The player's base client: the shared pool, plus the castle-demux master codec fill (MasterCodecs). */
    private val playerHttp: okhttp3.OkHttpClient = com.chitram.app.resolve.PlaylistInterceptor.attach(
        g.api.client.newBuilder().addInterceptor(MasterCodecs).build(), g.playlists, ::audioWant) { audioIso() }

    /** First-play timing (fix D): master / variant / seg0 logged once per play(), first frame once per tap. Before [player]: its data sources report bytes to it. */
    private val loadMarks = LoadMarks()
    /** Loads started by the current play(): a late error of the previous row's load is not this row's (PlayLoads). */
    private val playLoads = PlayLoads()
    /** The event's period is in the current timeline (each play() makes a new one), or null without a period. */
    private fun inCurrentPlay(e: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime): Boolean? =
        e.mediaPeriodId?.periodUid?.let { player.currentTimeline.getIndexOfPeriod(it) != C.INDEX_UNSET }
    /** 1.2.55: tiny media loads in a row before the first frame (PlayPolicy.BadSegments). */
    private val badSegs = PlayPolicy.BadSegments()

    /** Start cap: a lower rendition until each play's first frame (StartCapMeter). */
    private val startMeter = StartCapMeter(androidx.media3.exoplayer.upstream.DefaultBandwidthMeter.getSingletonInstance(app)) { startHostRate() }
    /** Bytes/s the playing row's host gave for a whole playlist this session (PlaylistCache.hostRate); null before any. */
    private fun startHostRate(): Long? = current?.url?.let { u -> runCatching { java.net.URI(u).host }.getOrNull() }?.let { g.playlists.hostRate(it) }
    /** Real segment rates of the play (SegmentRates): the video quality pick trusts them over the master's BANDWIDTH. */
    private val segRates = SegmentRates()

    val player: ExoPlayer = ExoPlayer.Builder(
        app,
        ChitramRenderersFactory(app, tv = Device.isTv(app)).setEnableDecoderFallback(true),
    )
        .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(playerHttp).setTransferListener(loadMarks.bytes)))
        // Smaller buffer than the default: the 2018 stick has 1.5 GB RAM.
        .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(15_000, 40_000, 1_500, 3_000).build())
        .setBandwidthMeter(startMeter)
        .setTrackSelector(androidx.media3.exoplayer.trackselection.DefaultTrackSelector(app, RealRateSelection.Factory(segRates)))
        .setSeekBackIncrementMs(10_000)
        .setSeekForwardIncrementMs(10_000)
        .build()

    /**
     * System media session: the remote's media keys reach the player through
     * it, and Fire TV shows now-playing from the item's metadata.
     */
    private val session: MediaSession = MediaSession.Builder(app, player).setId("chitram").build()

    /**
     * Rows that FAILED for this title (web deadSources). A manual switch keeps
     * it, so auto-advance never returns to a row that already failed (U7).
     */
    private val tried = HashSet<String>()
    private var refreshedOnce = false
    /** Per play: the "Shorter version" note was shown (PlayPolicy.lengthVerdict). */
    private var shorterNoted = false
    /**
     * Per title: the server's same-name lookup (StreamsResponse sameNameFilm / sameNameState,
     * PlayPolicy.SameName). UNKNOWN until an answer; may settle with ?full=1.
     */
    private var sameName = SameName.UNKNOWN
    /** Per play: rows a shorter version was left for (PlayPolicy.shorterExit). */
    private val leftShort = HashSet<String>()
    /** Per play: one failure of one row (provider + file) is reported once (web createReportOnce). */
    private var reportedFailures = PlayPolicy.ReportOnce()
    /** Play time since this row was confirmed good, ms; -1 before. Gives refreshedOnce back (checkBudget). */
    private var okPlayedMs = -1L
    private var resolveJob: Job? = null
    private var guardJob: Job? = null
    /** On-device resolves still running after the first source started; they join late. */
    private var lateJobs: List<Job> = emptyList()
    private var deviceJobs: List<Deferred<List<Source>>> = emptyList()
    /**
     * mapple-speed-2: mapple's background search for the preferred language after
     * it returned a non-preferred front at once; [deviceLate] gets that row (or
     * nothing). Same life as [deviceJobs].
     */
    private var deviceBg: Job? = null
    private var deviceLate: Deferred<List<Source>>? = null
    /** The VM /api/streams call of this start (null when the breaker skipped it). */
    private var vmJob: Deferred<List<Source>>? = null
    /** A9: the one ?full=1 follow-up after a partial VM answer. */
    private var fullJob: Job? = null
    /** The VM answer that came after the start (joinVm): it may still start [fullJob]. */
    private var vmJoinJob: Job? = null
    /** A failover waiting for more rows (FailPolicy.failoverStep, 784572 2026-12-21). */
    private var fullWaitJob: Job? = null
    /** True while [fullWaitJob] waits: the loading card shows the finding state. */
    var waitingMore by mutableStateOf(false); private set

    /** The ?full=1 follow-up, or the late VM answer that leads to it, still runs. */
    private fun morePending(): Boolean = fullJob?.isActive == true || vmJoinJob?.isActive == true
    /** No-source cap (LoadingModel.NO_SOURCE_CAP_MS from Play): ends a search that found nothing. */
    private var capJob: Job? = null
    /** Device rows hidden behind a VM row of the same provider, by lowercase provider. */
    private var twins: Map<String, Source> = emptyMap()
    /** Device row id -> its VM twin (StartRace.deviceLeads, dropVmDupes, fullTwins): tried next when that device row fails (R11). */
    private var backups: Map<String, Source> = emptyMap()
    /** VM row id -> its device row that landed after the VM rows were on screen (StartRace.deviceLeads vmShown): opened as that row (ownView). */
    private var ownFor: Map<String, Source> = emptyMap()
    /** Providers whose VM row already fell back to the device once in this title. */
    private val twinTried = HashSet<String>()
    /** On-device providers already re-resolved once for this title. */
    private val reresolved = HashSet<String>()
    /** Rows (id) picked by hand that gave no answer and went back, with the target that was played (repickFresh). */
    private val silentPicks = HashMap<String, Source>()
    /** Rows (id) whose first-segment 404 already had its one retry in this title (FailPolicy.segmentRetryOnce). */
    private val segmentRetried = HashSet<String>()
    /** The pending vidout segment retry; 404s of the same play are ignored while it waits. */
    private var segmentRetryJob: Job? = null
    /**
     * A first frame was rendered since the last play() (direct fallback gate). A per-play
     * flag, not `framed` (once per title start, so a later switch would never fall back)
     * and not identity (recordAudio replaces `current` with a copy).
     */
    private var framedThisPlay = false
    /** The player was READY with a frame shown since the last play(): the row started (pvh s03c: one isPlaying sample was a 58 ms burst). */
    private var readyThisPlay = false
    /** Real play time of the row on screen (StallSwitch, the hand pick's way back). */
    private val playClock = PlayClock()
    /** Lines traced for this play (LoadTrace): before the first frame only, at most LoadTrace.MAX. */
    private var traced = 0
    private fun trace(event: String, detail: String) {
        if (framedThisPlay || playStartedAt == 0L || traced >= LoadTrace.MAX) return
        traced++
        android.util.Log.i("Chitram", LoadTrace.line(event, System.currentTimeMillis() - playStartedAt, detail))
    }
    private var firstFrameLogged = false
    private var directJob: Job? = null
    /** The start hedge in flight (RowRace.Hedge, RACE-SPEC-V2). A new resolve, another row on screen or leaving cancels it. */
    private var raceRun: RowRace.Hedge? = null
    /** Rows proven by this title's start race: first in failover inside their language. */
    private val raceProven = java.util.Collections.synchronizedSet(HashSet<String>())
    /** F3: rows the race refused this title: they sink in failover; the rows are not marked, so a hand pick plays them. */
    private val raceRefused = java.util.Collections.synchronizedSet(HashSet<String>())
    /** The hedge moved this title once (RACE-SPEC-V2 rule 7: at most one switch per title). */
    private var hedgeSwitched = false
    /** The row on screen finished a media segment of this play (RowRace.headHasBytes). */
    private var headBytesSeen = false
    /** Counts play() calls: a held failure answers only the play it was held for. */
    private var playSeq = 0L
    /** H13: the Telugu row merged under the playing picture, or null. */
    var pairedAudio by mutableStateOf<Source?>(null); private set
    private var pairApplied = false
    /** True when [pairedAudio] is in a server-fused master (one url), false for the on-device merge (Task 6 seam). */
    private var pairFused = false
    /** Step 2: the explicit "Add <L> audio" journey (rules in AddAudio.Journey), and its one in-flight donor check. */
    private val journey = AddAudio.Journey()
    private var addJob: Job? = null
    private var addedNotice: String? = null
    /** A subtitle file that failed before READY: READY would wipe its notice, so it is shown then. */
    private var extNotice: String? = null
    /** Start position of the pair the journey asked for (AddAudio.Effect.PlayPair). */
    private var pairAtMs: Long? = null
    private val audioDecoders: Set<String>? by lazy { HybridPair.deviceAudioDecoders() }

    /** The preferred-language audio pick is done once per source. */
    private var audioPickedFor: String? = null
    /** Row the viewer picked by hand in this title (Server menu or Details); its provider pins outright. */
    private var manualPickId: String? = null
    /** LateTelugu: the one late switch to a preferred-language row is spent for this title. */
    private var lateSwitchUsed = false
    /** LateTelugu: the viewer picked a server, language or track by hand in this title. */
    private var viewerChose = false

    /** OpenSubtitles tracks for the current request (U1): Telugu, then English. */
    private var subs: List<OpenSubs.Track> = emptyList()
    private var subsJob: Deferred<List<OpenSubs.Track>>? = null
    /** Subtitle files from outside the stream: drawn by the caption overlay, never on the media item (ExternalSubs). */
    private val extSubs = ExternalSubs()
    private var extJob: Job? = null
    /** The overlay's position loop (extFollow): runs only while playing and on screen. */
    private var extLoop: Job? = null
    private var extShown: List<CharSequence?>? = null
    private var uiVisible = true
    private val backHold = BackHold(
        pause = { player.pause() },
        // Offline, the return of the network decides (backOnline).
        play = { if (offline) resumeOnReturn = true else player.play() },
    )

    // Dead-source watchdog and report timing (U4, U6), per play().
    private var requestedAt = 0L
    private var playStartedAt = 0L
    /** Stalls of the row playing now (buffering after READY), for its `play` event. */
    private val stallMeter = StallMeter()
    private var landed = false
    /**
     * The watchdog (or a dead proxy host) judged this play dead. Kept apart
     * from [landed]: a judged row is not landed, so checkRuntime never reports
     * it ok (multimovies-slow-rca.md side finding: ok + fail pairs).
     */
    private var judged = false
    /** This play got playlists or segments (FailPolicy rowDelivered). */
    private var deliveredThisPlay = false
    private var runtimeDone = false
    /** Language and height playing when the last row landed: auto-advance keeps them (U7). */
    private var ctxLang: String? = null
    private var ctxHeight: Int? = null

    // Offline (U8).
    private var resumeOnReturn = false
    /** startMs of a resolve that could not run offline; replayed when the network returns. */
    private var pendingResolveMs: Long? = null
    /** "Every source failed" was reached while offline: the network coming back re-resolves from [failedAtMs]. */
    private var failedWhileOffline = false
    private var failedAtMs = 0L
    private val cm: ConnectivityManager? = try { app.getSystemService(ConnectivityManager::class.java) } catch (_: Exception) { null }
    private val netCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { viewModelScope.launch { if (offline) backOnline() } }
        override fun onLost(network: Network) {
            // A Wi-Fi to mobile handoff loses one network and gains another: look again shortly.
            viewModelScope.launch { delay(1_500); if (isOffline()) goOffline() }
        }
    }

    /** The phase a main-thread freeze is tagged with (FreezeMeter). */
    private val phaseTag: () -> String? = { phase.javaClass.simpleName }

    /**
     * A row's own subtitle list that landed after its start (finish.subtitles.keepLate, LateSubtitles):
     * the rows get it after the subtitles they already have, no file twice (LateSubtitles.joined), and the
     * row on screen shows it through the same path as a late OpenSubtitles list (lateSubs). The media item
     * is not touched, so playback goes on.
     */
    private val lateRowSubs: (Set<String>, List<com.chitram.app.data.SubtitleRef>) -> Unit = { urls, list ->
        viewModelScope.launch {
            val join = com.chitram.app.engine.LateSubtitles::joined
            sources = sources.map { s -> if (s.url in urls) join(s.subtitles, list)?.let { s.copy(subtitles = it) } ?: s else s }
            val c = current
            val joined = c?.takeIf { it.url in urls }?.let { join(it.subtitles, list) }
            if (c != null && joined != null) {
                val withSubs = c.copy(subtitles = joined)
                current = withSubs
                android.util.Log.i("Chitram", "[subs] ${c.provider}: ${joined.size - c.subtitles.size} row subtitle(s) landed after the start")
                if (phase == Phase.Playing) lateSubs(withSubs, subs)
            }
        }
    }

    init {
        com.chitram.app.engine.LateSubtitles.listen(lateRowSubs)
        FreezeWatch.meter.phase = phaseTag
        // Client self-heal: no path search downloads beside a playing film (review finding 4).
        g.repairRunner.playerOpened()
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
                playClock.onPlaying(playing, System.currentTimeMillis())
                if (!playing) saveProgress()
                // Back on the phone: the TV cast is over, free the LAN proxy (C5).
                if (playing && CastProxy.running) CastProxy.stop(getApplication())
                if (playing) { castJob?.cancel(); pendingRecast = null }
                if (playing) extFollow()
            }
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) { if (playWhenReady) backHold.onPlayAsked(framed) }
            override fun onPlaybackStateChanged(state: Int) {
                buffering = state == Player.STATE_BUFFERING
                val at = System.currentTimeMillis()
                when (state) {
                    Player.STATE_BUFFERING -> if (stallMeter.onBuffering(at)) segRates.onStall()
                    Player.STATE_READY -> stallMeter.onReady(at)
                    else -> stallMeter.onStopped(at)
                }
                if (state == Player.STATE_READY && framedThisPlay) readyThisPlay = true
                if (state == Player.STATE_READY) {
                    durationMs = player.duration.coerceAtLeast(0)
                    checkLengthEarly()
                    // The run's pair is playing: the add-audio run is over (web landed(), I2).
                    journey.ready(journeyScreen())
                    // "<L> audio added from <server>." is said once the pair is ready, not wiped by it.
                    if (!offline) { notice = addedNotice ?: extNotice ?: ""; addedNotice = null; extNotice = null }
                }
                if (state == Player.STATE_ENDED) onEnded()
            }
            override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                // A seek's buffering is judged from zero (StallSwitch): a seek is not a stall.
                if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) stallSwitch.reset()
                if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) { stallMeter.onSeek(); extTick() }
            }
            override fun onVideoSizeChanged(size: VideoSize) { videoSize = size }
            // The duration is known once the moov or the media playlist is read: before a frame.
            override fun onTimelineChanged(timeline: Timeline, reason: Int) { checkLengthEarly() }
            override fun onRenderedFirstFrame() {
                val firstOfPlay = !framedThisPlay
                framedThisPlay = true; directJob?.cancel(); markFramed(); HostHold.release()
                if (player.playbackState == Player.STATE_READY) readyThisPlay = true
                lateMove.landed(current?.id)
                if (firstOfPlay && extSubs.track() != null) current?.let { showExt(it) }
                raceRun?.takeIf { it.head.id == current?.id }?.headBytes()
                startMeter.capped = false
                current?.let { watchPlayed(it) }
                if (!firstFrameLogged && requestedAt > 0) {
                    firstFrameLogged = true
                    val now = System.currentTimeMillis()
                    android.util.Log.i("Chitram", firstFrameLine(now - requestedAt, current?.provider, now - playStartedAt))
                }
                readFileTags()
            }
            override fun onCues(cueGroup: CueGroup) { if (extSubs.track() == null) cues = CueStyle.fromCues(cueGroup.cues.map { it.text }) }
            override fun onTracksChanged(t: Tracks) { tracks = t; if (checkCopy(t)) return; recordAudio(t); if (pairedAudio != null && !pairFused) applyPair(t) else pickPreferredAudio(t); if (landed) current?.let { snapshotCtx(it) } }
            override fun onPlayerError(error: PlaybackException) { handleError(error) }
        })
        player.addAnalyticsListener(object : androidx.media3.exoplayer.analytics.AnalyticsListener {
            override fun onLoadError(
                eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime,
                loadEventInfo: androidx.media3.exoplayer.source.LoadEventInfo,
                mediaLoadData: androidx.media3.exoplayer.source.MediaLoadData,
                error: java.io.IOException,
                wasCanceled: Boolean,
            ) {
                trace("load-error", LoadTrace.load(mediaLoadData.dataType, mediaLoadData.trackType, mediaLoadData.trackFormat?.language, loadEventInfo.loadDurationMs, loadEventInfo.bytesLoaded, loadEventInfo.uri.toString()) +
                    " " + LoadTrace.error(error) + (if (wasCanceled) " canceled" else "") +
                    if (playLoads.ours(loadEventInfo.loadTaskId, inCurrentPlay(eventTime))) "" else " previous-row")
                if (!wasCanceled && playLoads.ours(loadEventInfo.loadTaskId, inCurrentPlay(eventTime))) onLoadFailed(loadEventInfo.uri.toString(), error, mediaLoadData.dataType, mediaLoadData.trackType)
            }
            override fun onLoadStarted(
                eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime,
                loadEventInfo: androidx.media3.exoplayer.source.LoadEventInfo,
                mediaLoadData: androidx.media3.exoplayer.source.MediaLoadData,
            ) {
                // A media segment owes the start only the buffer the player needs (StartProgress.need).
                if (mediaLoadData.dataType == C.DATA_TYPE_MEDIA && mediaLoadData.mediaStartTimeMs != C.TIME_UNSET && mediaLoadData.mediaEndTimeMs != C.TIME_UNSET)
                    loadMarks.progress.need(loadEventInfo.dataSpec.uri.toString(), PlayPolicy.firstFrameShare(mediaLoadData.mediaEndTimeMs - mediaLoadData.mediaStartTimeMs))
                playLoads.started(loadEventInfo.loadTaskId, inCurrentPlay(eventTime)); trace("load-start", LoadTrace.load(mediaLoadData.dataType, mediaLoadData.trackType, mediaLoadData.trackFormat?.language, -1, -1, loadEventInfo.uri.toString()))
            }
            override fun onLoadCanceled(
                eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime,
                loadEventInfo: androidx.media3.exoplayer.source.LoadEventInfo,
                mediaLoadData: androidx.media3.exoplayer.source.MediaLoadData,
            ) { trace("load-cancel", LoadTrace.load(mediaLoadData.dataType, mediaLoadData.trackType, mediaLoadData.trackFormat?.language, loadEventInfo.loadDurationMs, loadEventInfo.bytesLoaded, loadEventInfo.uri.toString())) }
            override fun onLoadCompleted(
                eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime,
                loadEventInfo: androidx.media3.exoplayer.source.LoadEventInfo,
                mediaLoadData: androidx.media3.exoplayer.source.MediaLoadData,
            ) {
                trace("load-done", LoadTrace.load(mediaLoadData.dataType, mediaLoadData.trackType, mediaLoadData.trackFormat?.language, loadEventInfo.loadDurationMs, loadEventInfo.bytesLoaded, loadEventInfo.uri.toString()))
                if (mediaLoadData.dataType == C.DATA_TYPE_MEDIA && !framedThisPlay && playLoads.ours(loadEventInfo.loadTaskId, inCurrentPlay(eventTime)))
                    badSegs.onMedia(loadEventInfo.bytesLoaded, text = mediaLoadData.trackType == C.TRACK_TYPE_TEXT)?.let { onBadSegments(it) }
                // RACE-SPEC-V2: a real media segment of this play (not audio only, not a tiny error image) stops the hedge.
                if (RowRace.headHasBytes(mediaLoadData.dataType, mediaLoadData.trackType, playLoads.ours(loadEventInfo.loadTaskId, inCurrentPlay(eventTime)), loadEventInfo.bytesLoaded)) {
                    headBytesSeen = true
                    raceRun?.takeIf { it.head.id == current?.id }?.headBytes()
                }
                val kind = loadMarks.mark(mediaLoadData.dataType) ?: return
                android.util.Log.i("Chitram", loadLine(kind, loadEventInfo.loadDurationMs, System.currentTimeMillis() - playStartedAt, loadEventInfo.uri.toString()))
            }
            override fun onVideoInputFormatChanged(
                eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime,
                format: androidx.media3.common.Format,
                decoderReuseEvaluation: androidx.media3.exoplayer.DecoderReuseEvaluation?,
            ) { trace("video-format", "${format.sampleMimeType} ${format.width}x${format.height}") }
            override fun onAudioInputFormatChanged(
                eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime,
                format: androidx.media3.common.Format,
                decoderReuseEvaluation: androidx.media3.exoplayer.DecoderReuseEvaluation?,
            ) { trace("audio-format", "${format.sampleMimeType} lang=${format.language}") }
            override fun onPlaybackStateChanged(eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime, state: Int) {
                trace("state", LoadTrace.state(state) + " pos=${player.currentPosition} buffered=${player.bufferedPosition}")
            }
            override fun onPositionDiscontinuity(
                eventTime: androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime,
                oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int,
            ) { trace("discontinuity", "reason=$reason ${oldPosition.positionMs}->${newPosition.positionMs}") }
        })
        viewModelScope.launch {
            var n = 0
            while (isActive) {
                delay(500)
                positionMs = player.currentPosition
                bufferedMs = player.bufferedPosition
                if (player.duration > 0) durationMs = player.duration
                if (++n % 20 == 0 && player.isPlaying) saveProgress()
                checkOfflineLatch()
                checkNotice()
                checkLengthEarly()
                checkSwitch()
                checkStall()
                checkFrozen()
                checkRuntime()
                checkBudget()
            }
        }
        try { cm?.registerDefaultNetworkCallback(netCallback) } catch (e: Exception) {
            android.util.Log.i("Chitram", "[offline] no network callback: ${e.javaClass.simpleName}")
        }
    }

    // Stall ladder (web useRecovery "switching" stage): a buffering stream whose
    // buffer has not grown for 25s is dead, so move to the next source. Mid-play
    // only: until the first frame the switch watchdog (8s/20s) judges the row. ExoPlayer
    // retries a refused connection on its own and never raises an error for it.
    private val stallSwitch = StallSwitch(STALL_SWITCH_MS)

    private fun checkStall() {
        val now = System.currentTimeMillis()
        val s = current
        // A hand pick keeps its way back until it really played, not until one frame (pvh s03c).
        if (landed && manualFallback != null && s?.id == manualPickId && playClock.ms(now) >= StallSwitch.PLAY_RESET_MS) manualFallback = null
        val stalled = landed && !offline && phase == Phase.Playing && player.playWhenReady && player.playbackState == Player.STATE_BUFFERING
        if (stallSwitch.tick(stalled, playClock.ms(now), player.bufferedPosition, now)) {
            if (s != null && backFromPick(s, FailPolicy.Action.FAILOVER, "${s.provider}: stalled", LoadingModel.Reason.STOPPED)) return
            // Bytes still come and no other row could play: a slow film beats "Every source failed".
            if (s != null && stallSwitch.grew && lastPlayable(s)) { android.util.Log.i("Chitram", "[switch] ${s.provider} stalled ${STALL_SWITCH_MS}ms, bytes still coming, no other row: kept"); return }
            failover("${s?.provider ?: "Source"}: stalled", player.currentPosition.coerceAtLeast(0), LoadingModel.Reason.STOPPED)
        }
    }

    // Offline latch self-heal (Fire TV never-recovering buffer): goOffline() can
    // latch on a brief false isOffline() reading, and then ONLY netCallback
    // onAvailable clears it. If the default network never actually dropped, that
    // event never fires and the player stays paused with the offline notice
    // forever. So while latched, re-check connectivity each tick and clear it
    // ourselves the moment we are online again, instead of waiting for the event.
    private fun checkOfflineLatch() {
        if (offline && !isOffline()) backOnline()
    }

    // A notice set while already READY (audio-menu messages, "Trying X on the
    // same source") only cleared on a fresh READY transition, so a spinner could
    // sit over a video that is in fact playing. Clear it once the picture is
    // actually advancing.
    private var noticeClearPos = -1L
    /** The notice text checkNotice last saw, and since when (the shorter-version note stays SHORTER_NOTE_MS). */
    private var noticeSeen = ""
    private var noticeSeenAt = 0L
    private fun checkNotice() {
        if (notice.isEmpty() || offline || phase != Phase.Playing) { noticeClearPos = -1; return }
        // The old stream keeps playing while donors are checked: keep "Checking …" up until the check ends.
        if (addJob?.isActive == true && notice == journey.active?.checking) { noticeClearPos = -1; return }
        val now = System.currentTimeMillis()
        if (notice != noticeSeen) { noticeSeen = notice; noticeSeenAt = now }
        val pos = player.currentPosition
        if (isPlaying && pos > noticeClearPos && noticeClearPos >= 0 && PlayPolicy.noticeMayClear(notice, now - noticeSeenAt)) { notice = ""; noticeClearPos = -1; return }
        noticeClearPos = pos
    }

    // Frozen-playback watchdog: position not advancing while we should be
    // playing. Covers the gaps checkStall misses - a 0-fps decoder freeze stays
    // STATE_READY (no buffering, no error), and a "Reconnecting..." resolve sits
    // in STATE_IDLE. Re-prepare+seek first, then failover if still stuck.
    private var frozenPos = -1L
    private var frozenSince = 0L
    private var frozenRepreparedAt = 0L
    private var frozenBuffered = 0L
    private var posStuckSince = 0L
    private var loadingLogged = false
    private fun checkFrozen() {
        val active = landed && !offline && phase == Phase.Playing &&
            player.playWhenReady && !isPlaying &&
            player.playbackState != Player.STATE_ENDED
        if (!active) { frozenSince = 0; frozenRepreparedAt = 0; return }
        val now = System.currentTimeMillis()
        val pos = player.currentPosition
        val buffering = player.playbackState == Player.STATE_BUFFERING
        val buffered = player.bufferedPosition
        if (frozenSince == 0L || PlayPolicy.frozenProgress(pos, frozenPos, buffering, buffered, frozenBuffered)) {
            if (frozenSince == 0L || pos > frozenPos + 250) { posStuckSince = now; loadingLogged = false }
            else if (!loadingLogged && now - posStuckSince >= FROZEN_REPREPARE_MS) {
                loadingLogged = true
                android.util.Log.i("Chitram", "recover: rebuffer at ${pos}ms for ${now - posStuckSince}ms still loading (buffered ${buffered}ms), no re-prepare")
            }
            frozenSince = now; frozenPos = pos; frozenBuffered = buffered; frozenRepreparedAt = 0; return
        }
        val stuckFor = now - frozenSince
        // One re-prepare+seek (cheap, keeps the source) before the heavier switch.
        if (frozenRepreparedAt == 0L && stuckFor >= FROZEN_REPREPARE_MS) {
            frozenRepreparedAt = now
            android.util.Log.i("Chitram", "recover: frozen ${stuckFor}ms at ${pos}ms, re-prepare ${current?.provider}")
            val seekTo = pos.coerceAtLeast(0)
            runCatching { player.prepare(); player.seekTo(seekTo); player.play() }
            return
        }
        if (stuckFor >= FROZEN_FAILOVER_MS) {
            frozenSince = 0; frozenRepreparedAt = 0
            failover("${current?.provider ?: "Source"}: frozen", pos.coerceAtLeast(0), LoadingModel.Reason.STOPPED)
        }
    }

    private var selectedAudioLanguage: String? = null
    private var languageTrial: String? = null
    private val discoveredAudio = HashMap<String, List<String>>()
    /** Languages of every audio track in the file, decodable or not: the play event's evidence (fileLanguages). */
    private val fileAudio = HashMap<String, List<String>>()
    /** Rows whose [discoveredAudio] is the file's PMT tags (muxed): they stay non-selectable. */
    private val muxedIds = HashSet<String>()
    /** The swap feeding the playing muxed row (TsAudioSwap.wanted); null for any other row. */
    @Volatile private var muxSwap: TsAudioSwap? = null
    private var languageFallback: Triple<Source, String?, Long>? = null
    /** 1.2.55: the row (and position) on screen before a manual `src` pick, restored when the pick sends bad segments. */
    private var manualFallback: Pair<Source, Long>? = null
    private fun desiredAudio(): String = selectedAudioLanguage ?: g.prefs.preferredAudio()
    /** Languages to try in a file, best first: [desiredAudio], then the viewer's saved order (AudioChoice.order). */
    private fun audioOrder(): List<String> = AudioChoice.order(desiredAudio(), g.prefs.langs())
    /** [audioOrder] as media3 and playlist language keys, order kept. */
    /** A copy of the chosen language picked by name for one row; null = choose by device channels. */
    private var altPick: String? = null
    private var altPickFor: String? = null
    /** Copies of this title's language already given to the player (nextCopy). */
    private val altTried = HashSet<String>()
    /** Every copy failed to decode: the row's master goes to the player whole (CopyStep.Whole). */
    private var altWhole = false
    /** The row [altTried] belongs to: copy names repeat across rows. */
    private var altRow: String? = null
    private fun altFor(row: Source) { if (altRow != row.id) { altTried.clear(); altWhole = false; altRow = row.id } }

    /**
     * Plays [name], another copy of the chosen language in the row's master (Telugu 5.1
     * beside 2.0): the row re-opens at its position and the playlist layer keeps that copy.
     */
    private fun playCopy(row: Source, name: String) {
        altFor(row)
        altPick = name; altPickFor = row.id; altTried += name; altWhole = false
        android.util.Log.i("Chitram", "[audio] ${row.provider}: copy \"$name\" of ${selectedAudioLanguage ?: desiredAudio()}")
        play(row, audioLanguage = selectedAudioLanguage)
    }

    /**
     * The copy loaded cannot be decoded here (an audio group, no supported track): the
     * other copy of the same language plays, so the language is never lost to a codec.
     */
    private fun checkCopy(t: Tracks): Boolean {
        val s = current ?: return false
        // Only a master the playlist layer trimmed to one language (oneAudioLanguage).
        if (g.playlists.trimmedLanguages(s.url) == null) return false
        altFor(s)
        val audio = t.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        val supported = audio.sumOf { g0 -> (0 until g0.length).count { g0.isTrackSupported(it) } }
        val alts = g.playlists.trimmedAlternates(s.url)
        val loaded = audio.flatMap { g0 -> (0 until g0.length).mapNotNull { g0.getTrackFormat(it).label } }
        when (val step = copyCheck(audio.size, supported, alts, altTried, g.playlists.trimmedKeptCopy(s.url), loaded, altWhole && altPickFor == s.id)) {
            is CopyStep.Copy -> {
                android.util.Log.i("Chitram", "[audio] ${s.provider}: ${loaded.joinToString("/").ifEmpty { "copy" }} cannot be decoded here, trying \"${step.name}\"")
                playCopy(s, step.name)
            }
            CopyStep.Whole -> {
                // No copy of the language decodes: the whole master, so media3 picks any track it can play (as at b2f8b37).
                android.util.Log.i("Chitram", "[audio] ${s.provider}: no copy of ${selectedAudioLanguage ?: desiredAudio()} can be decoded here, every audio rendition given to the player")
                altWhole = true; altPick = null; altPickFor = s.id
                play(s, audioLanguage = selectedAudioLanguage)
            }
            CopyStep.None -> return false
        }
        return true
    }
    /** Which audio rendition the playlist layer keeps: the device's channel limit, or a copy picked by name. */
    private fun audioWant(): MasterPlaylist.AudioWant {
        val app = getApplication<android.app.Application>()
        return MasterPlaylist.AudioWant(AudioChoice.deviceMaxChannels(app, Device.isTv(app)), altPick?.takeIf { altPickFor != null && altPickFor == current?.id },
            whole = altWhole && altPickFor != null && altPickFor == current?.id, tagsOnly = current?.audioTagsOnly == true)
    }
    /** What [checkCopy] does when the loaded copy cannot be decoded ([copyStep]). */
    sealed interface CopyStep { data class Copy(val name: String) : CopyStep; object Whole : CopyStep; object None : CopyStep }
    private fun audioIso(): List<String> = audioOrder().flatMap { isoFor(it).toList() }.distinct()

    /** The playback session id of [request] (PlaybackReport.playId); new on every [start]. */
    private var playId: String? = null

    fun start(r: PlayRequest) {
        if (request == r) return
        stopPreviews()
        saveProgress()
        dropOtherList(r)
        if (request?.id != r.id || request?.type != r.type) { selectedAudioLanguage = null; sameName = SameName.UNKNOWN }
        altPick = null; altPickFor = null; altTried.clear(); altWhole = false; altRow = null
        request = r
        // The admin's favourite servers (provider records) are read once per title: a live change never reorders what is playing.
        com.chitram.app.data.Favourites.begin()
        // A new playback session: every report of this title/episode carries this id.
        playId = com.chitram.app.data.DeviceEvents.newId()
        shorterNoted = false
        leftShort.clear()
        reportedFailures = PlayPolicy.ReportOnce()
        checkNotes.clear()
        refreshJob?.cancel()
        refreshModel = RefreshModel()
        languageTrial = null
        languageFallback = null
        runEffects(journey.drop())
        discoveredAudio.clear()
        fileAudio.clear()
        muxedIds.clear()
        tagTried.clear()
        tried.clear()
        segmentRetried.clear()
        reresolved.clear()
        twinTried.clear()
        silentPicks.clear()
        twins = emptyMap()
        backups = emptyMap()
        ownFor = emptyMap()
        refreshedOnce = false
        manualPickId = null
        manualFallback = null
        raceProven.clear()
        raceRefused.clear()
        hedgeSwitched = false
        lateHead = null
        lateJob?.cancel(); lateJob = null
        lateMove.clear()
        hedgeSeen.clear()
        g.playlists.segments.clear()
        lateSwitchUsed = false
        viewerChose = false
        nextUp = null
        notice = ""
        ctxLang = null
        ctxHeight = null
        requestedAt = System.currentTimeMillis()
        firstFrameLogged = false
        android.util.Log.i("Chitram", startLine(r.type, r.id, r.season, r.episode, requestedAt))
        resetStart()
        subs = emptyList()
        subsJob?.cancel()
        val job = viewModelScope.async { OpenSubs.fetchKept(g.api.client, r.imdbId, r.season, r.episode, r.runtimeMin) }
        subsJob = job
        // Play never waits for this list (ExternalSubs draws the files). When it lands, the
        // row on screen gets it in its menu, plus the start track unless the viewer chose;
        // playback is not touched. A list for another title is dropped (request == r).
        // Before the new title plays, current is still the old title's row: the list waits in subs for play().
        viewModelScope.launch { val t = job.await(); if (request == r) { subs = t; android.util.Log.i("Chitram", "[subs] ${t.size} tracks: ${t.joinToString { it.label }}"); if (phase == Phase.Playing) current?.let { lateSubs(it, t) } } }
        resolve(refresh = false, keepProvider = null, startMs = if (r.fromStart) 0 else g.progress.resumeMs(r.type, r.id, r.season, r.episode))
    }

    /**
     * Device-first: every on-device resolve and the VM call run together; a good
     * device row starts at once (StartRace), never waiting on the VM.
     * Once the backend answers, on-device rows get DEVICE_GRACE_MS more to join
     * the first ranking (all of their budget when the backend gave nothing); any
     * that finish later are merged into the list without interrupting playback.
     */
    private fun resolve(refresh: Boolean, keepProvider: String?, startMs: Long, reuseDevice: Boolean = false) {
        val r = request ?: return
        resolveJob?.cancel()
        raceRun?.cancel(); raceRun = null
        // Search-phase Try again re-asks the server only: on-device resolves keep running.
        val keep = reuseDevice && deviceJobs.isNotEmpty()
        if (!keep) {
            lateJobs.forEach { it.cancel() }
            deviceJobs.forEach { it.cancel() }
            deviceBg?.cancel()
            twins = emptyMap()
            backups = emptyMap()
            ownFor = emptyMap()
        }
        player.stop()
        phase = Phase.Resolving
        listReady = false
        resolveStartMs = startMs
        status = if (refresh) "Refreshing links…" else "Getting your stream ready"
        val t0 = System.currentTimeMillis()
        checks = (if (keep) checks.filter { it.id != LoadingModel.CHECK_SERVER } else emptyList()) +
            LoadingModel.Check(LoadingModel.CHECK_SERVER, "Chitram server", t0)
        // Hard cap: 0 rows NO_SOURCE_CAP_MS after Play ends the search, even if a path still hangs.
        capJob?.cancel()
        capJob = viewModelScope.launch {
            delay((playAt + LoadingModel.NO_SOURCE_CAP_MS - System.currentTimeMillis()).coerceAtLeast(0))
            if (request == r && phase == Phase.Resolving && sources.isEmpty() && !offline) endNoSources(r, null)
        }
        // mapple drops a bumper front (ENDLIST under 82% of this runtime); null keeps the old behaviour.
        g.onDevice.noteRuntime(r.type, r.id, r.season, r.episode, r.runtimeMin)
        g.onDevice.noteTitleFacts(r.type, r.id, com.chitram.app.resolve.OnDeviceResolver.ScreenFacts(r.year, r.originalTitle,
            if (r.type == "movie") r.runtimeMin else null, r.country, r.originalLang, r.imdbId))
        resolveJob = viewModelScope.launch {
            // A remembered provider leads only inside the viewer's language unless it was picked by hand (A8).
            val saved = g.lastProvider.get(r.type, r.id, r.season, r.episode)
            val pin = keepProvider ?: saved?.provider
            val manualPin = keepProvider != null || saved?.manual == true
            val preferred = g.prefs.preferredAudio()
            rankCtx = Triple(preferred, pin, manualPin)
            // Device-first (owner 2026-11-24): every provider the phone can resolve starts now, VM up or
            // down. The VM is asked only for what the phone cannot do; its breaker open means no VM call.
            val vmDown = !g.api.vmUp
            val names = g.onDevice.names()
            // prewarm.md: providers the details page already resolved. Each continues from that job.
            val (keptNames, jobNames) = if (keep) emptyList<String>() to emptyList() else g.onDevice.warmSplit(r.type, r.id, r.season, r.episode, preferred)
            val warmNames = names.filter { it in keptNames || it in jobNames }
            if (!keep) StartRace.routeLines(names, vmAsked = !vmDown).forEach { android.util.Log.i("Chitram", it) }
            // Each provider's resolver Outcome (drift, note): its `provider` event says why it has no rows.
            val outcomes = java.util.concurrent.ConcurrentHashMap<String, com.chitram.app.resolve.OnDeviceResolver.Outcome>()
            val device = if (keep) deviceJobs else {
                val bg = kotlinx.coroutines.SupervisorJob(viewModelScope.coroutineContext[Job])
                val late = kotlinx.coroutines.CompletableDeferred<List<Source>>()
                deviceBg = bg
                deviceLate = late
                g.onDevice.launchAll(viewModelScope, r.type, r.id, r.season, r.episode, g.codecs, preferred, r.title, r.originalLang,
                    late = late, lateScope = kotlinx.coroutines.CoroutineScope(viewModelScope.coroutineContext + bg + kotlinx.coroutines.Dispatchers.Default), outcomes = outcomes)
            }.also { d ->
                if (keep) return@also
                d.zip(names).forEach { (job, n) -> watchCheck(job, n, t0, outcomes[n]) }
            }
            deviceJobs = device
            val warmJobs = if (keep) emptyList() else device.zip(names).filter { (_, n) -> n in warmNames }.map { it.first }
            OnDeviceResolver.raceLines(keptNames, jobNames).forEach { android.util.Log.i("Chitram", it) }
            vmJob?.cancel()
            fullJob?.cancel(); tagJob?.cancel(); endFullWait()
            // A9: set when the VM answered partial or a provider threw; read after the answer lands.
            val wantsFull = java.util.concurrent.atomic.AtomicBoolean(false)
            // The VM call lives in the supervisor scope: its failure must not cancel the start.
            val vm = if (vmDown) null else viewModelScope.async {
                // Off Main: the StreamCache read, and building and ranking every row (SourceJoin: TV froze 3 s here).
                val resp = withContext(Dispatchers.IO) { g.api.streams(r.type, r.id, r.season, r.episode, refresh) }
                wantsFull.set(resp.wantsFull)
                noteSameName(r, PlayPolicy.sameNameOf(resp.sameNameFilm, resp.sameNameState))
                withContext(Dispatchers.Default) { Ranking.fromResponse(resp, preferred, g.codecs, pin, manual = manualPin) }
            }
            vmJob = vm
            if (vm == null) {
                android.util.Log.i("Chitram", "[vm] paused: starting from device rows only")
                noteSameName(r, SameName.STRICT, "vm paused")
            }
            // The remembered provider's job: the start waits for it at most StartRace.PIN_WAIT_MS (LastPlayed).
            val pinnedJobs = if (keep || keepProvider != null || saved == null) emptyList()
                else device.zip(names).filter { (_, n) -> n.equals(saved.provider, ignoreCase = true) }.map { it.first }
            val first = StartRace().firstMany(vm, device, preferred, warm = warmJobs, pinned = pinnedJobs)
            val backend = first.backend
            val backendError = first.backendError
            if (!first.backendPending) {
                endCheck(LoadingModel.CHECK_SERVER, backend.size)
                if (vm != null && backendError != null) {
                    android.util.Log.i("Chitram", "[route] vm unreachable, device only")
                    noteSameName(r, SameName.STRICT, "vm unreachable")
                }
                StartRace.vmRequiredLines(backend).forEach { android.util.Log.i("Chitram", it) }
            }
            // Same row from both sides (R1/R3): the device row shows, the VM row is its backup (StartRace.deviceLeads).
            val lead = StartRace.deviceLeads(backend, first.device, runtimeMin = r.runtimeMin)
            twins = lead.twins
            backups = lead.backups
            ownFor = emptyMap()
            val list = Ranking.merge(lead.vm, lead.device, preferred, pin, manualPin)
            putSources(list, loadedFor = r)
            if (firstListSize == 0) firstListSize = list.size
            // An empty first list keeps "Finding sources…": later paths may still bring rows.
            listReady = list.isNotEmpty()
            // Include jobs completing between the initial snapshot and listener setup.
            vmJoinJob = vm?.takeIf { first.backendPending }?.let { j -> viewModelScope.launch { joinVm(r, j, preferred, pin, manualPin, wantsFull) } }
            lateJobs = (deviceJobs + listOfNotNull(deviceLate)).map { d -> viewModelScope.launch { joinLate(r, d, preferred, pin, manualPin) } } +
                listOfNotNull(vmJoinJob)
            if (!first.backendPending && backendError == null && wantsFull.get()) followFull(r, preferred, pin, manualPin)
            if (sources.isEmpty() && isOffline()) {
                pendingResolveMs = startMs
                goOffline()
                status = OFFLINE_TEXT
                return@launch
            }
            // 0 rows so far: wait while any path (VM, on-device, background mapple, full follow-up)
            // still runs, up to the cap. A row landing here starts the film as usual.
            while (sources.isEmpty() && phase == Phase.Resolving &&
                !LoadingModel.noSourceEnd(System.currentTimeMillis() - playAt, 0, pathsActive = lateJobs.any { it.isActive } || fullJob?.isActive == true)) delay(200)
            if (sources.isEmpty()) {
                endNoSources(r, backendError)
                return@launch
            }
            if (!listReady) { listReady = true; if (firstListSize == 0) firstListSize = sources.size }
            if (phase == Phase.Resolving) {
                // The provider that last played this title starts first, inside the viewer's language (LastPlayed).
                val last = if (keepProvider == null) LastPlayed.startRow(sources, saved, preferred) else null
                // A known-short start row gives way to a known full-length row of its language (server durationSec).
                val startRow = PlayPolicy.preferFullLength(last ?: sources.first(), sources, r.runtimeMin.takeIf { r.type != "tv" })
                if (keepProvider == null && saved != null) android.util.Log.i("Chitram", when {
                    last != null -> LastPlayed.line(r.type, r.id, saved.provider, "hit")
                    sources.none { it.provider.equals(saved.provider, ignoreCase = true) } -> LastPlayed.notReady(r.type, r.id, saved.provider, startRow.provider)
                    else -> LastPlayed.line(r.type, r.id, saved.provider, "miss")
                })
                lastHitId = last?.id
                // C: the start row and the next rows of its language are checked at once; a refused one is skipped.
                playChecked(listOf(startRow) + sources.filter { it.id != startRow.id }, preferred, startMs, null, race = keepProvider == null)
            }
        }
    }

    /** Row id started because it was the title's last provider; a failure of it is logged `[last] .. failed`. */
    private var lastHitId: String? = null
    private var playedJob: Job? = null

    /**
     * Remembers the provider once its row, on screen since its first frame, has
     * played LastProviderStore.PLAYED_MS: a row that dies in the first seconds
     * never becomes the title's start row.
     */
    private fun watchPlayed(row: Source) {
        val r = request ?: return
        playedJob?.cancel()
        val framedAt = player.currentPosition.coerceAtLeast(0)
        val manual = row.id == manualPickId
        playedJob = viewModelScope.launch {
            while (true) {
                delay(1_000)
                val same = current?.id == row.id && request == r
                if (!same) return@launch
                if (LastPlayed.played(framedAt, player.currentPosition, same)) {
                    // 656908 (2026-12-19): a row without the preferred language is remembered
                    // only when the viewer picked it; otherwise it would lead the next start.
                    if (!LastPlayed.remembers(row, rankCtx?.first ?: g.prefs.preferredAudio(), manual)) {
                        android.util.Log.i("Chitram", LastPlayed.line(r.type, r.id, row.provider, "not saved: no preferred language"))
                        return@launch
                    }
                    g.lastProvider.put(r.type, r.id, row.provider, manual = manual, season = r.season, episode = r.episode)
                    android.util.Log.i("Chitram", LastPlayed.line(r.type, r.id, row.provider, "saved"))
                    return@launch
                }
            }
        }
    }

    /** One loading-screen check row per on-device provider, closed when its resolve ends. */
    private fun watchCheck(job: Deferred<List<Source>>, name: String, t0: Long, out: com.chitram.app.resolve.OnDeviceResolver.Outcome? = null) {
        val id = "check:$name"
        checks = checks + LoadingModel.Check(id, "${com.chitram.app.data.ProviderRecords.label(name) ?: name} (on phone)", t0)
        viewModelScope.launch {
            val res = runCatching { job.await() }
            endCheck(id, res.getOrNull()?.size ?: 0)
            reportProvider(name, t0, res, out)
        }
    }

    /** VM rows that came after the film started from a device row: join without interrupting. */
    private suspend fun joinVm(r: PlayRequest, j: Deferred<List<Source>>, preferred: String, pin: String?, manualPin: Boolean, wantsFull: java.util.concurrent.atomic.AtomicBoolean) {
        val rows = try { j.await() } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException && !j.isCancelled) throw e
            android.util.Log.i("Chitram", "[vm] late answer failed: ${e.message}")
            null
        }
        if (request != r) return
        endCheck(LoadingModel.CHECK_SERVER, rows?.size ?: 0)
        if (rows == null) {
            android.util.Log.i("Chitram", "[route] vm unreachable, device only")
            noteSameName(r, SameName.STRICT, "vm unreachable")
            return
        }
        // Device-first: a VM row that repeats a device row already shown is dropped (no duplicate).
        // Dedupe and merge run off Main (joinSources), against the newest list.
        val (kept, dropped, _, merged, lateBackups) = joinSources(r) { list ->
            StartRace.dropVmDupes(list, rows, r.runtimeMin).let { d -> Ranking.merge(d.shown, d.kept, preferred, pin, manualPin) to d }
        } ?: return
        backups = lateBackups + backups
        StartRace.vmRequiredLines(kept).forEach { android.util.Log.i("Chitram", it) }
        merged.forEach { android.util.Log.i("Chitram", StartRace.mergedLine(it)) }
        if (dropped.isNotEmpty()) android.util.Log.i("Chitram", "[route] ${dropped.size} vm row(s) dropped: same as device rows (${dropped.map { it.provider.lowercase() }.distinct().joinToString(",")})")
        android.util.Log.i("Chitram", "[vm] ${kept.size} row(s) joined late")
        lateAfterEnd(r, kept.size)
        lateSwitch(r, preferred)
        lateHedge(r, "vm")
        if (wantsFull.get()) followFull(r, preferred, pin, manualPin)
    }

    /**
     * LateTelugu: rows that joined late hold the preferred language and the row on
     * screen does not. Switch once to the best of them at the same position, in the
     * first LateTelugu.WINDOW_MS, unless the viewer chose a server, language or track.
     */
    private fun lateSwitch(r: PlayRequest, preferred: String) {
        if (request != r || phase != Phase.Playing || pairedAudio != null) return
        val playing = current ?: return
        val at = player.currentPosition.coerceAtLeast(0)
        val to = LateTelugu.target(sources, playing, at, preferred, lateSwitchUsed, viewerChose || manualPickId != null, tried) ?: return
        lateSwitchUsed = true
        android.util.Log.i("Chitram", LateTelugu.line(playing, to, at, preferred))
        play(to, at, audioLanguage = preferred)
    }

    /**
     * A9: the VM answered with only its ready rows. One ?full=1 call (60s) in the
     * background, as web/lib/backend.js does; new rows join and the list is
     * re-ranked in place. The row on screen is interrupted only by LateTelugu
     * (once, early, no hand choice). A timeout or a down VM leaves the first list
     * as it is.
     */
    private fun followFull(r: PlayRequest, preferred: String, pin: String?, manualPin: Boolean) {
        fullJob?.cancel()
        val t0 = System.currentTimeMillis()
        fullJob = viewModelScope.launch {
            // The StreamCache read (it may wait on a writer re-encoding every kept title) and the merge stay off Main.
            val more = withContext(Dispatchers.IO) { g.api.streamsFull(r.type, r.id, r.season, r.episode) }
            if (request != r) return@launch
            if (more == null) { android.util.Log.i("Chitram", "[vm] full follow-up gave nothing; first list stands"); return@launch }
            noteSameName(r, PlayPolicy.sameNameOf(more.sameNameFilm, more.sameNameState))
            val (updated, before, fullBackups) = joinSources(r) { list ->
                // A full row that is the same for the viewer as a listed device row is its backup, not a second row.
                val (skip, fb) = StartRace.fullTwins(list, more.streams.mapIndexed { i, s -> Ranking.toSource(s, i, g.codecs) })
                @Suppress("NAME_SHADOWING") val more = if (skip.isEmpty()) more else more.copy(streams = more.streams.filterIndexed { i, _ -> i !in skip })
                Ranking.mergeMoreLanguages(list, more, preferred, g.codecs, pin, manualPin, r.runtimeMin).let { (l, u) -> l to Triple(u, list.size, fb) }
            } ?: return@launch
            if (fullBackups.isNotEmpty()) backups = fullBackups + backups
            updated.forEach { android.util.Log.i("Chitram", "[lang] full follow-up languages updated on $it") }
            android.util.Log.i("Chitram", "[vm] full follow-up: ${sources.size - before} new row(s), ${updated.size} row(s) with new languages, of ${more.streams.size} in ${System.currentTimeMillis() - t0}ms")
            lateAfterEnd(r, sources.size - before)
            lateSwitch(r, preferred)
            lateHedge(r, "full")
        }
    }

    private suspend fun joinLate(r: PlayRequest, d: Deferred<List<Source>>, preferred: String, pin: String?, manualPin: Boolean) {
        val rows = d.await()
        if (request != r || rows.isEmpty()) return
        val lead = joinSources(r) { list ->
            // The VM rows are on screen and none is removed: a device row that matches one is its own
            // stream (ownFor), played when that row is opened (R3, play/ownView); every other device row shows.
            val lead = StartRace.deviceLeads(list.filter { it.onDevice == null }, rows, vmShown = true, runtimeMin = r.runtimeMin)
            Ranking.merge(list, lead.device, preferred, pin, manualPin) to lead
        } ?: return
        twins = twins + lead.twins
        ownFor = ownFor + lead.own
        android.util.Log.i("Chitram", "on-device ${rows.size} row(s) joined late")
        applyPlan()
        if (framedThisPlay) readFileTags()
        lateAfterEnd(r, rows.size)
        lateSwitch(r, preferred)
        lateHedge(r, "device")
    }

    /** (preferred, pin, manualPin) of the running resolve: a background language change re-ranks with it. */
    private var rankCtx: Triple<String, String?, Boolean>? = null
    private var tagJob: Job? = null
    /** Files whose tags this play already asked for (FileTags.fileKey). */
    private val tagTried = HashSet<String>()

    /**
     * 1.2.65 (j2-lang-latency.md APK 3-5): after the first frame, the device rows of
     * ShowsSt, CastleTV, mapple, VaPlayer, and an engine record's Original rows
     * (FileTags.wants) get their languages from their own file
     * tags (FileTags: MP4 mdhd/elng, TS PMT, fMP4 init), one row at a time, each read
     * bounded and kept per file. An untagged file leaves the row as it was (unknown
     * beats wrong). The playing row is never switched; the list re-ranks in place.
     */
    private fun readFileTags() {
        val r = request ?: return
        applyPlan()
        if (tagJob?.isActive == true) return
        tagJob = viewModelScope.launch {
            while (request == r) {
                val row = sources.firstOrNull { com.chitram.app.resolve.FileTags.wants(it) && it.id !in discoveredAudio &&
                    (com.chitram.app.resolve.FileTags.cached(it.url)?.languages?.isNotEmpty() == true || tagTried.add(com.chitram.app.resolve.FileTags.fileKey(it.url))) } ?: break
                val t0 = System.currentTimeMillis()
                val tags = withContext(Dispatchers.IO) { com.chitram.app.resolve.FileTags.read(g.api.client, row) }
                val ms = System.currentTimeMillis() - t0
                val provider = row.provider
                if (tags == null) { android.util.Log.i("Chitram", "[lang] $provider file tags unread (${ms}ms)"); continue }
                android.util.Log.i("Chitram", "[lang] $provider file tags ${tags.languages.joinToString("/").ifEmpty { "none" }} (${ms}ms)")
                if (request != r || tags.languages.isEmpty()) continue
                applyFileTags(row, tags)
            }
        }
    }

    // Review of app 1.2.110, faults 1-2: a MultiMovies header read that lands after the rows
    // relabels the rows shown at once (FileTags.applyPlan, no read); the list re-ranks in place.
    init { viewModelScope.launch { com.chitram.app.resolve.FileTags.planVersion.collect { applyPlan() } } }

    // Every list put passes SourceJoin.prepare, which applies the plan and re-ranks (rows that join later take it there).
    private fun applyPlan() {
        if (request == null) return
        if (com.chitram.app.resolve.FileTags.planRows(sources, discoveredAudio.keys) != null) putSources(sources)
    }

    private fun applyFileTags(row: Source, tags: com.chitram.app.resolve.FileTags.Tags) {
        val key = com.chitram.app.resolve.FileTags.fileKey(row.url)
        var changed = false
        val list = sources.map { s ->
            if (s.onDevice == null || s.id in discoveredAudio || com.chitram.app.resolve.FileTags.fileKey(s.url) != key) s
            else {
                // A progressive file with several audio traks is switchable in the player; a muxed TS is swapped (TsAudioSwap).
                val t = com.chitram.app.resolve.FileTags.withLanguages(s, tags.languages, tags.source)
                    .let { if (it.progressive && tags.languages.size > 1) it.copy(selectableAudio = true, audioLanguages = tags.languages) else it }
                if (t != s) changed = true
                t
            }
        }
        if (!changed) return
        val (preferred, pin, manual) = rankCtx ?: Triple(g.prefs.preferredAudio(), null, false)
        putSources(Ranking.merge(list, emptyList(), preferred, pin, manual))
    }

    /**
     * End card for a search that found nothing (owner 2026-11-24): every path ended
     * with 0 rows, or NO_SOURCE_CAP_MS passed. Once only; the spinner stops here.
     */
    private fun endNoSources(r: PlayRequest, backendError: Exception?) {
        if (request != r || phase is Phase.Failed) return
        android.util.Log.i("Chitram", "[resolve] no sources ${r.type}/${r.id} after ${System.currentTimeMillis() - playAt}ms")
        phase = Phase.Failed(backendError?.let { "Could not reach the server (${it.message ?: it.javaClass.simpleName})." } ?: "No playable source found.")
    }

    /**
     * Rows that land after the end card join the list but never start by themselves
     * (no auto-switch): the viewer taps Try again or picks a source.
     */
    private fun lateAfterEnd(r: PlayRequest, rows: Int) {
        if (request == r && phase is Phase.Failed && rows > 0) android.util.Log.i("Chitram", "[resolve] $rows late row(s) after end card ${r.type}/${r.id}: waiting for Try again")
    }

    /**
     * `pairAudio` (H13): the row lending its audio. With [fused] (Step 2) [s] is
     * already the server-fused master and plays as one url; without it the two
     * rows are merged on the device (Task 6 path).
     */
    fun play(row: Source, startMs: Long = player.currentPosition.coerceAtLeast(0), pairAudio: Source? = null, audioLanguage: String? = selectedAudioLanguage, fused: Boolean = false) {
        if (otherRequest(row)) return // every switch path: a row of another request never plays
        stopPreviews() // the preview decoder goes before the main source changes
        // R3: a VM row with its own device stream plays that stream under its own id; the VM stream is its backup (toBackup).
        val opened = row
        @Suppress("NAME_SHADOWING") val row = ownOf(opened)?.also { o ->
            backups = backups + (o.id to opened)
            android.util.Log.i("Chitram", "[route] ${opened.provider} opened on device (own stream; server row is the backup)")
        } ?: opened
        // Direct when the server's provider config allows it, else the proxied url
        // (DirectRoute). A direct failure never moves the row to its proxy.
        stopHedgeUnless(row)
        // The same row again (a retry): a failure held for the older play is dropped (play() resets judged).
        raceRun?.takeIf { it.head.id == row.id }?.release()
        // A subtitle list that landed after an earlier start of this row (LateSubtitles) joins it now.
        val s = com.chitram.app.engine.LateSubtitles.join(DirectRoute.forPlay(row))
        if (row.directUrl != null) android.util.Log.i("Chitram", DirectRoute.logLine(if (DirectRoute.isDirect(s)) "direct" else "proxy", s,
            "reason=" + when {
                DirectRoute.isDirect(s) -> "config-direct"
                else -> "config-proxy"
            }))
        framedThisPlay = false
        readyThisPlay = false
        playClock.reset(System.currentTimeMillis(), playing = false)
        // A new or reopened row never inherits the last row's buffering (a working row was cut at 418 s).
        stallSwitch.reset()
        headBytesSeen = false
        playSeq++
        stallMeter.reset()
        segRates.reset()
        startMeter.capped = true
        loadMarks.reset()
        playLoads.reset()
        badSegs.reset()
        traced = 0
        directJob?.cancel()
        segmentRetryJob?.cancel(); segmentRetryJob = null
        // Another picture replaces the run's: no late donor answer may land on it.
        if (pairAudio == null) runEffects(journey.otherPicture(s.id))
        selectedAudioLanguage = audioLanguage?.takeIf { it.isNotBlank() }
        pairedAudio = pairAudio
        pairFused = pairAudio != null && fused
        pairApplied = false
        addedNotice = null
        extNotice = null
        // A row still open here was left by a manual pick: back to waiting, not failed.
        endAttempt(LoadingModel.RowState.WAITING, null)
        attempts = attempts + LoadingModel.Attempt(s.id, System.currentTimeMillis())
        current = s
        // The device playlists of this row stay while it plays or is paused (InlinePlaylists.hold).
        com.chitram.app.engine.InlinePlaylists.hold(listOf(s.url, pairAudio?.url))
        // Checks to the host this row plays from wait for its first frame (HostHold); a proxied row's host is the VM, never held.
        if (DirectRoute.isDirect(s) || s.onDevice != null) HostHold.hold(runCatching { java.net.URI(s.url).host }.getOrNull()) else HostHold.release()
        muxSwap = null
        cues = AnnotatedString("")
        videoSize = VideoSize.UNKNOWN
        playStartedAt = System.currentTimeMillis()
        landed = false
        judged = false
        deliveredThisPlay = false
        runtimeDone = false
        okPlayedMs = -1L
        // The row's own files, by language before the cap (RowSubs: Telugu, then English,
        // a few each; no HLS playlists). With OpenSubtitles: Telugu first, then English.
        val allSubs = RowSubs.merge(subs, RowSubs.pick(s.subtitles))
        // Client-wide subtitles choice (SubsPolicy): one decision per start, every path.
        val subsStart = SubsPolicy.start(g.playerPrefs.subsOn, allSubs.size)
        if (subsStart.blockedByViewer && allSubs.isNotEmpty())
            android.util.Log.i("Chitram", SubsPolicy.logLine(request?.title ?: s.id))
        val startSub = subsStart.defaultIndex?.let { RowSubs.startIndex(allSubs, subs) }
        // Phone trace 2026-12-24: an attached file held the first frame 4.7 s (ExternalSubs).
        extJob?.cancel()
        extSubs.reset(allSubs, startSub)
        val item = MediaItem.Builder()
            .setUri(s.url)
            .apply { PlayPolicy.mimeFor(s)?.let { setMimeType(it) } }
            .setMediaMetadata(metadata(request))
            .build()
        audioPickedFor = null
        // Prefer the viewer's language inside multi-audio masters. Text is off unless the
        // viewer last turned subtitles on (SubsPolicy); off also mutes HLS DEFAULT subtitles.
        // A file from outside the stream on screen keeps the stream's own text off, as its DEFAULT flag did.
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .clearOverrides()
            .setPreferredAudioLanguages(*audioIso().toTypedArray())
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, subsStart.textDisabled || extSubs.track() != null)
            .build()
        if (pairAudio != null && !fused) {
            // H13: picture first, Telugu second. Each half keeps its own headers, token and swap.
            val audioItem = MediaItem.Builder().setUri(pairAudio.url)
                .apply { PlayPolicy.mimeFor(pairAudio)?.let { setMimeType(it) } }.build()
            android.util.Log.i("Chitram", "[hybrid] ${s.provider} video + ${pairAudio.provider} ${desiredAudio()} audio, offset ${HybridPair.OFFSET_US}us")
            player.setMediaSource(HybridPair.merge(sourceFor(s, item), sourceFor(pairAudio, audioItem)), startMs)
        } else if (s.onDevice != null || TsAudioSwap.wanted(s) || s.headers.isNotEmpty()) {
            player.setMediaSource(sourceFor(s, item), startMs)
        } else {
            // A VM row with no headers (HubCloud from the VM) needs the Flow tag too, or its read-ahead playlist bytes never count.
            player.setMediaSource(baseSource(s, item), startMs)
        }
        player.prepare()
        player.playWhenReady = true
        // A subtitle file waits for the first frame: nothing competes with the picture's loads.
        extJob?.cancel()
        phase = Phase.Playing
        status = ""
        startNoPictureGuard(s)
        if (DirectRoute.isDirect(s)) directJob = viewModelScope.launch {
            // No segment and no byte for 6 s, or no frame by 10 s: logged as stalled
            // (DirectRoute.stallReason). Checked every 500 ms from 6 s to 10 s (gap 6.3).
            // No proxy retry (owner decision 2026-12-26): the watchdogs (checkSwitch,
            // the no-picture guard) move to the next row, as for any row.
            delay(DirectRoute.FIRST_SEGMENT_MS - (System.currentTimeMillis() - playStartedAt).coerceAtLeast(0))
            while (true) {
                val t = System.currentTimeMillis()
                val at = t - playStartedAt
                val why = DirectRoute.stallReason(at, framedThisPlay, loadMarks.segmentLoaded, idleMs = t - maxOf(loadMarks.lastBytesAt, playStartedAt), progressive = s.progressive)
                if (why != null) {
                    // F6: a proven row with no frame by 10 s goes to the next row (checkSwitch), never via its proxy.
                    if (RowRace.directTimerYields(RowRace.provenNoFrameMs(s.id in raceProven, lastPlayable = lastPlayable(s)), why)) {
                        android.util.Log.i("Chitram", DirectRoute.logLine("direct-stalled", s, "reason=$why fallback=none proven=next-row"))
                        return@launch
                    }
                    android.util.Log.i("Chitram", DirectRoute.logLine("direct-stalled", s, "reason=$why fallback=none next=watchdog"))
                    return@launch
                }
                val cap = if (s.progressive) PlayPolicy.SWITCH_FLOWING_MAX_MS else DirectRoute.FIRST_FRAME_MS
                if (framedThisPlay || at >= cap) return@launch
                delay(minOf(500L, cap - at).coerceAtLeast(1))
            }
        }
    }

    /** Another row goes on screen (failover, late switch, language or viewer pick): the hedge of the head stops. */
    private fun stopHedgeUnless(row: Source) {
        val h = raceRun ?: return
        if (h.head.id == row.id) return
        h.cancel()
        raceRun = null
    }

    /**
     * RACE-SPEC-V2 rule 5: the head failed outright (error, refused, certificate) on
     * its own route while its hedge runs: callers try the vidout retry first. The best proven row plays at once; none yet, the first proof within
     * RowRace.RACE_MAX_MS of the probes; none, [rerun] runs today's handler. Media
     * bytes, a frame or a cancel meanwhile end the hold and the play is judged again
     * (watchdogs, length check, ok report). False when there is no hedge for [s].
     */
    private fun hedgeHeld(s: Source?, reason: String, why: String, rerun: () -> Unit): Boolean {
        val h = raceRun ?: return false
        if (s == null || s.id != h.head.id || framedThisPlay || hedgeSwitched) return false
        val r = request
        val pos = player.currentPosition.coerceAtLeast(0)
        val seq = playSeq
        judged = true
        val held = h.headFailed { winner, out ->
            noteRace(out.results)
            android.util.Log.i("Chitram", out.line + " head-failed")
            if (raceRun === h) raceRun = null
            // Another play started meanwhile: play() reset judged for it.
            if (!(request === r && current?.id == s.id && playSeq == seq)) return@headFailed
            if (out.headRecovered || out.cancelled || framedThisPlay) { judged = false
                // A pick that kept the failed head on screen (track, quality): today's handler runs once the pick is done.
                if (out.cancelled && !framedThisPlay) viewModelScope.launch { yield(); if (request === r && current?.id == s.id && playSeq == seq && !judged && !framedThisPlay && phase == Phase.Playing) rerun() }
                return@headFailed }
            if (winner == null) { judged = false; rerun(); return@headFailed }
            val before = attempts
            endAttempt(LoadingModel.RowState.FAILED, why)
            tried += s.id
            report(s, ok = false, reason = reason)
            dropKept(s)
            hedgeSwitched = true
            val w = RowRace.freshCopy(sources, winner)
            play(w, pos)
            notice = LoadingModel.failNotice(before, s.id, label(s), label(w), skip = false)
        }
        if (!held) judged = false
        return held
    }

    /**
     * The base client's media for [s], its requests tagged with [s]'s Flow (PlaylistInterceptor.withFlow):
     * playlist bytes read ahead or joined from an early fetch count as this row's bytes flowing.
     * Without the tag a VM HubCloud row at 78 KB/s looked silent and was cut at 8 s (pvh hubA2, 2026-12-27).
     */
    private fun baseSource(s: Source, item: MediaItem): androidx.media3.exoplayer.source.MediaSource {
        val flow = com.chitram.app.resolve.PlaylistInterceptor.Flow { if (s.id == current?.id) loadMarks.flowed(System.currentTimeMillis()) }
        return DefaultMediaSourceFactory(OkHttpDataSource.Factory(com.chitram.app.resolve.PlaylistInterceptor.withFlow(playerHttp, flow)).setTransferListener(loadMarks.bytes)).createMediaSource(item)
    }

    /**
     * Provider Referer/Origin on every request; vaplayer's token on every segment.
     * A muxed row (TsAudioSwap.wanted: CastleTV, vidrock, VM or device) gets the TS audio swap: the player keeps only the first AAC PID.
     */
    private fun sourceFor(s: Source, item: MediaItem): androidx.media3.exoplayer.source.MediaSource {
        val swap = if (TsAudioSwap.wanted(s)) TsAudioSwap(AudioChoice.firstCarried(audioOrder(), AudioChoice.languages(s)) ?: desiredAudio()) { lang ->
            android.util.Log.i("Chitram", "[audio] in-stream pick $lang on ${s.provider}")
        } else null
        if (swap != null && s.id == current?.id) muxSwap = swap
        // A backend row playing direct (DirectRoute) carries the provider's headers.
        // Playlist bytes read ahead for this row's loads count as bytes flowing (PlaylistInterceptor.Flow).
        val flow = com.chitram.app.resolve.PlaylistInterceptor.Flow { if (s.id == current?.id) loadMarks.flowed(System.currentTimeMillis()) }
        if (PlayPolicy.usesBaseClient(s, swap != null)) return baseSource(s, item)
        // A DASH row (MultiMovies sacdn MPD): its signature on every sacdn segment, its language in the MPD.
        val streamClient = StreamInterceptor.playerClient(g.api.client, s.headers, s.segmentToken, PlayPolicy.connectTimeoutMs(s),
            signedFrom = StreamInterceptor.signedFrom(s), audioLang = StreamInterceptor.audioLangOf(s), readMs = PlayPolicy.segmentTimeoutMs(s), provider = s.provider)
            .let { c -> if (swap == null) c else c.newBuilder().addInterceptor(swap).build() }
            // Innermost: kept playlists from memory, a master's first playlists in parallel (PlaylistCache).
            .let { c -> com.chitram.app.resolve.PlaylistInterceptor.attach(c, g.playlists, ::audioWant) { audioIso() } }
        if (swap != null) android.util.Log.i("Chitram", "[tsaudio] ${s.provider}: swapping in ${desiredAudio()} from ${s.languages.joinToString("/")}")
        val http = OkHttpDataSource.Factory(com.chitram.app.resolve.PlaylistInterceptor.withFlow(streamClient, flow)).setTransferListener(loadMarks.bytes)
        return DefaultMediaSourceFactory(http).createMediaSource(item)
    }

    /** H13: once both halves have tracks, pin the picture's video and the Telugu audio. */
    private fun applyPair(t: Tracks) {
        val a = pairedAudio ?: return
        if (pairApplied) return
        val (v, au) = when (val p = HybridPair.pick(t, isoFor(desiredAudio()).toList())) {
            HybridPair.Pick.Pending -> return
            is HybridPair.Pick.Pin -> p.video to p.audio
            HybridPair.Pick.NoMatch -> {
                // Task 6 ruling: no other-language track. A failed try: next donor or restore, never the donor alone.
                pairApplied = true
                val pos = player.currentPosition.coerceAtLeast(0)
                if (!pairFailed("no ${desiredAudio()} track in ${a.provider}", pos)) current?.let { play(it, pos) }
                return
            }
        }
        pairApplied = true
        audioPickedFor = current?.id
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setOverrideForType(v).setOverrideForType(au).build()
        android.util.Log.i("Chitram", "[hybrid] picked video ${v.mediaTrackGroup.id} and audio ${au.mediaTrackGroup.id} from ${a.provider}")
    }

    /** A row failed in playback: its kept rows (StreamCache) are dropped so nothing reuses them. */
    private fun dropKept(row: Source?) {
        val r = request ?: return
        // Memory drops now; the encode of every kept title runs off Main (StreamCache.background).
        if (row != null) g.onDevice.dropKept(r.type, r.id, r.season, r.episode, row, persist = com.chitram.app.resolve.StreamCache.background)
    }

    /** Fatal error policy (web/lib/player/fatalPolicy.js): stale link refreshes once, else next source. */
    private fun handleError(e: PlaybackException) {
        stopPreviews()
        val http = generateSequence<Throwable>(e) { it.cause }.filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()
        val pos = player.currentPosition.coerceAtLeast(0)
        val cur = current
        val serverReplied = http != null || e.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS
        val delivered = deliveredThisPlay || player.totalBufferedDuration > 0 || player.duration > 0
        val action = FailPolicy.onError(cur, http?.responseCode, refreshedOnce, cur?.onDevice in reresolved, offline = offline || isOffline(), twinTried = cur?.provider?.lowercase() in twinTried, languageSelection = languageTrial != null, serverReplied = serverReplied, rowDelivered = delivered)
        if (delivered && action == FailPolicy.Action.FAILOVER && FailPolicy.hasDeviceTwin(cur?.provider) && cur?.provider?.lowercase() !in twinTried) android.util.Log.i("Chitram", "[mm] ${cur?.provider}: VM row delivered bytes, no device re-resolve")
        if (serverReplied && (offline || isOffline())) android.util.Log.i("Chitram", "[offline] ${cur?.provider}: ${e.errorCodeName} http=${http?.responseCode} server replied, not offline -> $action")
        val why = LoadingModel.reasonFor(http?.responseCode, decoder = e.errorCode in 4000..4999)
        // The failure report names the HTTP status ("... http 403"): the VM counts
        // 403/404/410 toward the row's host (lib/media/deadHosts.js) and sinks the
        // next row on a host proven dead. Prod 2026-12-17..20: 10 of 36 failures
        // were a bare "ERROR_CODE_IO_BAD_HTTP_STATUS" (VidBolt segment 403).
        val errName = FailPolicy.errorName(e.errorCodeName, http?.responseCode)
        if (action == FailPolicy.Action.WAIT_ONLINE) {
            android.util.Log.i("Chitram", "[offline] ${cur?.provider}: ${e.errorCodeName} while offline, waiting")
            goOffline()
            return
        }
        // Client cache: rows that failed in playback are never reused; the re-resolve below (once) fetches fresh.
        dropKept(cur)
        // On-device merge: a donor request failed. The donor's fault, not the
        // picture's route: next donor first, the picture stays direct (m-B).
        if (!pairFused && DirectRoute.donorAtFault(http?.dataSpec?.uri?.toString(), cur, pairedAudio) && pairFailed("${e.errorCodeName}", pos)) return
        // No proxy retry of a direct row (owner decision 2026-12-26): FailPolicy decides below.
        if (cur != null && DirectRoute.isDirect(cur) && !framedThisPlay) android.util.Log.i("Chitram", DirectRoute.logLine("direct-failed", cur, "reason=${e.errorCodeName}${http?.responseCode?.let { "-$it" } ?: ""} fallback=none next=$action"))
        // Rule 5: the row failed on its own route: the hedge's proven row, if any.
        if (hedgeHeld(cur, "${cur?.provider ?: "Source"}: $errName", why) { handleError(e) }) return
        // A pair the device cannot play: the next donor, or back to what played before. Never the donor alone.
        if (pairFailed("${e.errorCodeName}", pos)) return
        // R3: a hand pick plays its own server's next row before our server's backup, if it keeps the language.
        if (cur?.onDevice != null && (action == FailPolicy.Action.RERESOLVE || action == FailPolicy.Action.FAILOVER) && toSameServer(cur, pos, "${cur.provider}: $errName", why, "did not play", beforeBackup = true)) return
        // R11: a device row that failed plays its VM backup next (StartRace.deviceLeads), once.
        if (cur?.onDevice != null && (action == FailPolicy.Action.RERESOLVE || action == FailPolicy.Action.FAILOVER) && toBackup(cur, pos, "${cur.provider}: $errName", why)) return
        if (action == FailPolicy.Action.RERESOLVE && cur?.onDevice != null) {
            reresolve(cur, pos, "${cur.provider}: $errName", why)
            return
        }
        if (cur != null && !framedThisPlay && backFromPick(cur, action, "${cur.provider}: $errName", why)) return
        if (action == FailPolicy.Action.DEVICE && cur != null) {
            toDevice(cur, pos, "${cur.provider}: $errName", why)
            return
        }
        if (action == FailPolicy.Action.REFRESH) {
            endAttempt(LoadingModel.RowState.FAILED, why)
            refreshedOnce = true
            tried.clear()
            resolve(refresh = true, keepProvider = current?.provider, startMs = pos)
            return
        }
        failover("${current?.provider ?: "Source"}: $errName", pos, why)
    }

    // ---- Add <L> audio from another server (Step 2, server-fused) ----------------
    // A thin adapter: AddAudio.Journey decides, this runs its effects.

    private fun journeyScreen(pos: Long = player.currentPosition.coerceAtLeast(0)) = AddAudio.Screen(
        current = current, pairedAudio = pairedAudio, fused = pairFused, audioLanguage = selectedAudioLanguage,
        positionMs = pos, offline = offline || isOffline(),
        loaded = player.playbackState == Player.STATE_READY || player.duration > 0,
        ready = player.playbackState == Player.STATE_READY,
    )

    private fun runEffects(effects: List<AddAudio.Effect>) {
        for (e in effects) when (e) {
            // Held for the next READY only while not READY yet; READY shows it once and clears it.
            is AddAudio.Effect.Notice -> { notice = e.text; addedNotice = if (e.untilReady && player.playbackState != Player.STATE_READY) e.text else null }
            AddAudio.Effect.CancelCheck -> { addJob?.cancel(); addJob = null }
            is AddAudio.Effect.ClearHeld -> { addedNotice = null; if (e.stale != null && notice == e.stale) notice = "" }
            is AddAudio.Effect.Check -> checkDonors(e.run, e.gen)
            // Through the reused "pair" branch of choose(): a viewer-asked switch.
            is AddAudio.Effect.PlayPair -> { pairAtMs = e.positionMs; choose("pair:${e.hit.donor.id}:${e.run.language}") }
            is AddAudio.Effect.Restore -> {
                val fb = e.fallback
                android.util.Log.i("Chitram", "[addaudio] restoring ${fb.source.provider} at ${e.positionMs}ms")
                play(fb.source, e.positionMs, pairAudio = fb.pairedAudio, audioLanguage = fb.audioLanguage, fused = fb.fused)
            }
            is AddAudio.Effect.PictureOnly -> play(e.picture, e.positionMs)
        }
    }

    /** One background job per check; a newer check or a cancel replaces it. The journey judges the result. */
    private fun checkDonors(run: AddAudio.Run, gen: Int) {
        val r = request ?: return
        addJob?.cancel()
        addJob = viewModelScope.launch {
            val hit = AddAudio.run(run,
                tryOne = { d -> g.api.pair(run.picture, d, run.language, r.id, r.type).also { o -> android.util.Log.i("Chitram", "[addaudio] ${d.provider}: ${o.javaClass.simpleName}") } },
                onTry = { d, n, total -> runEffects(journey.checking(gen, run, LoadingModel.Copy.checkingAudio(run.language, label(d), n, total), journeyScreen())) },
                accept = { ok -> AddAudio.decodes(ok, g.codecs, audioDecoders).also { if (!it) android.util.Log.i("Chitram", "[addaudio] ${ok.codecs} not decodable here") } },
                device = { d -> deviceMergeOk(run.picture, d) })
            if (request != r) return@launch
            runEffects(journey.result(gen, run, hit, journeyScreen(), ::label))
        }
    }

    /**
     * Task 6 on-device merge try for one donor: both halves decodable here, and
     * their media playlists (read with each row's own headers) within
     * HybridPair.DURATION_TOLERANCE_S. The language gate runs at the tracks
     * (applyPair): a half with no track in L fails like a playback error.
     */
    private suspend fun deviceMergeOk(picture: Source, donor: Source): Boolean {
        if (!g.codecs.anyVariantPlays(picture.videoCodec, picture.codecString, picture.levels) || !HybridPair.audioDecodes(donor.codecString, audioDecoders)) {
            android.util.Log.i("Chitram", "[addaudio] device merge ${picture.provider}+${donor.provider}: not decodable here")
            return false
        }
        val why = HybridPair.deviceGate(picture, donor) { s ->
            val c = StreamInterceptor.forRow(g.api.client, s)
            ({ url: String -> g.api.text(c, url) })
        }
        android.util.Log.i("Chitram", "[addaudio] device merge ${picture.provider}+${donor.provider}: ${why ?: "durations agree"}")
        return why == null
    }

    /**
     * The pair on screen failed on the device. True when the journey handled it:
     * the previous stream is back at once and the next donor is checked behind
     * it. Never plays the donor row alone in place of the picture.
     */
    private fun pairFailed(reason: String, pos: Long): Boolean {
        val a = pairedAudio ?: return false
        val effects = journey.deviceFailure(journeyScreen(pos))
        if (effects == null) {
            // A pair no journey run owns, or one that already reached READY (I2):
            // drop the donor, keep the picture's own failover.
            android.util.Log.w("Chitram", "[hybrid] pair failed ($reason), normal recovery, not playing ${a.provider} alone")
            pairedAudio = null; pairFused = false
            return false
        }
        if (effects.isEmpty()) { goOffline(); return true }
        android.util.Log.w("Chitram", "[addaudio] pair with ${a.provider} failed on the device: $reason")
        endAttempt(LoadingModel.RowState.FAILED, LoadingModel.Reason.STOPPED)
        runEffects(effects)
        return true
    }

    /** Recover an on-device row once: resolve it again on the device and resume at `pos`. */
    private fun reresolve(s: Source, pos: Long, reason: String, why: String) {
        val r = request ?: return
        val name = s.onDevice ?: return
        // A row whose server no longer runs on this device (record off or gone) is not re-resolved by another resolver.
        val key = OnDeviceResolver.nameFor(name) ?: return failover(reason, pos, why)
        reresolved += name
        endAttempt(LoadingModel.RowState.FAILED, why)
        android.util.Log.i("Chitram", "recover: $reason -> re-resolving ${s.provider} on device")
        notice = "Reconnecting to ${label(s)}…"
        player.stop()
        resolveJob?.cancel()
        // 1.2.54: the viewer picked this row: its re-resolve tries now, past NetMirror's own cooldown.
        val tap = s.id == manualPickId
        // R3: an own view is re-resolved as its server row's own stream (StartRace.freshOwn), read here on Main.
        val listNow = sources
        val server = StartRace.ownServer(s, ownFor, listNow)
        var own: StartRace.Companion.Fresh? = null
        resolveJob = viewModelScope.launch(if (tap) com.chitram.app.resolve.UserTap() else kotlin.coroutines.EmptyCoroutineContext) {
            val want = desiredAudio()
            val trial = languageTrial
            val dead = tried.toSet()
            // Resolver CPU work and the rank off Main (see OnDeviceResolver.launchAll).
            // A throw in the device resolve goes to the next row; it must not end the coroutine with the row stopped.
            val (rows, fresh) = try { withContext(Dispatchers.Default) { val rows = g.onDevice.resolveAll(key, r.type, r.id, r.season, r.episode, g.codecs, want, fresh = true, title = r.title, originalLang = r.originalLang); val eligible = trial?.let { AudioChoice.candidates(rows, it, dead) } ?: rows; if (server != null) { own = StartRace.freshOwn(server, rows, listNow, r.runtimeMin); rows to own?.pick?.takeIf { p -> trial == null || AudioChoice.candidates(listOf(p), trial, dead).isNotEmpty() } } else rows to (eligible.find { it.id == s.id } ?: Ranking.rank(eligible, want).firstOrNull { it.id !in dead }) } }
                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { android.util.Log.w("Chitram", "recover: re-resolve of ${s.provider} threw", e); if (request == r) failover("$reason, re-resolve failed", pos, why); return@launch }
            if (request != r) return@launch
            if (fresh == null) {
                if (FailPolicy.onResolveMiss(isOffline()) == FailPolicy.ResolveMiss.GO_OFFLINE) { resolveMissOffline(s, pos); return@launch }
                failover("$reason, re-resolve failed", pos, why); return@launch
            }
            if (FailPolicy.unchangedProxiedRetry(s, fresh)) {
                android.util.Log.i("Chitram", "[mm] mapple: re-resolve gave the same proxied row; next server instead")
                failover("$reason, same proxied row", pos, why)
                return@launch
            }
            if (why == LoadingModel.Reason.NO_ANSWER && FailPolicy.unchangedTarget(s, fresh)) {
                android.util.Log.i("Chitram", "${s.provider}: re-resolve gave the same target that never answered; next server instead")
                failover("${label(s)} did not respond", pos, why)
                return@launch
            }
            if (fresh.id != s.id) tried += s.id
            // The merge runs off Main, in join order; a new title meanwhile drops it. An own view adds only unpaired rows.
            val add = own?.add ?: rows
            joinSources(r) { list -> Ranking.merge(list, add, want, null) to Unit } ?: return@launch
            own?.let { ownFor = ownFor + it.own }
            play(fresh, pos)
            notice = ""
        }
    }

    /**
     * A second hand pick of an on-device row whose last pick got no answer (it
     * replayed the same dead URL). The device resolves it fresh first; the same target
     * again is not played, the row on screen stays. A new URL plays as a normal pick.
     */
    private fun repickFresh(row: Source, dead: Source, language: String?): Boolean {
        val r = request ?: return false
        // R3: [row] may be a server row whose own view ([dead]) gave no answer: its device side is [dead]'s.
        val name = StartRace.repickName(row, dead)
        if (name == null) { silentPicks.remove(row.id); return false } // a normal pick plays it
        val listNow = sources
        val server = StartRace.ownServer(row, ownFor, listNow)
        val stay = current
        notice = "Reconnecting to ${label(row)}…"
        android.util.Log.i("Chitram", "[switch] ${row.provider} picked again after no answer: resolving a fresh URL first")
        resolveJob?.cancel()
        resolveJob = viewModelScope.launch(com.chitram.app.resolve.UserTap()) {
            val want = desiredAudio()
            val rows = try { withContext(Dispatchers.Default) { g.onDevice.resolveAll(name, r.type, r.id, r.season, r.episode, g.codecs, want, fresh = true, title = r.title, originalLang = r.originalLang) } }
                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { android.util.Log.w("Chitram", "[switch] fresh resolve of ${row.provider} threw", e); null }
            if (request != r) return@launch
            val own = server?.let { StartRace.freshOwn(it, rows.orEmpty(), listNow, r.runtimeMin) }
            val fresh = if (server != null) own?.pick else rows?.find { it.id == row.id }
            if (fresh == null || FailPolicy.unchangedTarget(dead, fresh)) {
                if (server != null) {
                    // The own stream still gives nothing: the server's own stream is the fallback (R3, R11); a tap always plays.
                    android.util.Log.i("Chitram", "[switch] ${row.provider}: own stream ${if (fresh == null) "gone" else "same target again"}; server stream instead")
                    silentPicks.remove(row.id)
                    ownFor[server.id]?.let { tried += it.id }
                    manualPickId = server.id
                    manualFallback = if (framed) current?.let { it to player.currentPosition.coerceAtLeast(0) } else null
                    beginAskedSwitch()
                    play(server, audioLanguage = language ?: selectedAudioLanguage)
                    notice = "Switching to ${label(server)}…"
                    return@launch
                }
                android.util.Log.i("Chitram", "[switch] ${row.provider}: ${if (fresh == null) "no fresh row" else "same target again"}; staying on ${stay?.provider}")
                notice = "${label(row)} still gives no answer. Staying on ${stay?.let { label(it) } ?: "this server"}."
                return@launch
            }
            silentPicks.remove(row.id)
            joinSources(r) { list -> Ranking.merge(list, own?.add ?: rows.orEmpty(), want, null) to Unit } ?: return@launch
            own?.let { ownFor = ownFor + it.own }
            manualPickId = fresh.id
            manualFallback = if (framed) current?.let { it to player.currentPosition.coerceAtLeast(0) } else null
            beginAskedSwitch()
            play(fresh, audioLanguage = language ?: selectedAudioLanguage)
            notice = "Switching to ${label(fresh)}…"
        }
        return true
    }

    /**
     * A device row failed and has a VM backup ([backups]) not tried yet: the backup joins the
     * list and plays at the same position (R11). False when there is none, or when the
     * backup is the same file (StartRace.backupFor: no repeat through our server, R4). The device side is spent: a failed
     * backup goes to the next row, not back to the device (twinTried), and a hand pick stays a
     * hand pick (a failed backup goes back to the row before, backFromPick).
     */
    private fun toBackup(s: Source, pos: Long, reason: String, why: String): Boolean {
        val r = request ?: return false
        val b = StartRace.backupFor(s, backups, tried) { languageTrial == null || AudioChoice.candidates(listOf(it), languageTrial!!).isNotEmpty() }
        if (b == null) {
            if (backups[s.id]?.let { StartRace.sameFile(s, it) } == true) android.util.Log.i("Chitram", "recover: $reason -> vm backup is the same file, not repeated")
            return false
        }
        backups = backups - s.id
        val before = attempts
        android.util.Log.i("Chitram", "recover: $reason -> vm backup")
        endAttempt(LoadingModel.RowState.FAILED, why)
        tried += s.id
        twinTried += s.provider.lowercase()
        if (manualPickId == s.id) manualPickId = b.id
        report(s, ok = false, reason = reason)
        judged = true // play() resets it: no watchdog verdict on the failed row meanwhile
        val pref = g.prefs.preferredAudio()
        viewModelScope.launch {
            joinSources(r) { list -> Ranking.merge(list, listOf(b), pref, null) to Unit } ?: return@launch
            if (request != r || current?.id != s.id) return@launch
            play(b, pos)
            notice = LoadingModel.failNotice(before, s.id, label(s), label(b), skip = why == LoadingModel.Reason.UNSUPPORTED)
        }
        return true
    }

    /**
     * A VM row of a provider the device can resolve (CastleTV, MultiMovies)
     * failed: play its device twin, or resolve that provider on the device now,
     * at the same position. Once per provider per title; then normal failover.
     */
    private fun toDevice(s: Source, pos: Long, reason: String, why: String) {
        val r = request ?: return
        // Before endAttempt/play: play() appends the next row's attempt.
        val before = attempts
        val key = s.provider.lowercase()
        twinTried += key
        val twin = twins[key]
        if (twin != null && twin.id !in tried && (languageTrial == null || AudioChoice.candidates(listOf(twin), languageTrial!!).isNotEmpty())) {
            android.util.Log.i("Chitram", "recover: $reason -> device twin")
            endAttempt(LoadingModel.RowState.FAILED, why)
            tried += s.id
            report(s, ok = false, reason = reason)
            // The merge runs off Main, in join order; the twin plays once it is in the list.
            judged = true // play() resets it: no watchdog verdict on the failed row meanwhile
            val pref = g.prefs.preferredAudio()
            viewModelScope.launch {
                joinSources(r) { list -> Ranking.merge(list, listOf(twin), pref, null) to Unit } ?: return@launch
                if (request != r || current?.id != s.id) return@launch
                play(twin, pos)
                notice = LoadingModel.failNotice(before, s.id, label(s), label(twin), skip = why == LoadingModel.Reason.UNSUPPORTED)
            }
            return
        }
        val name = OnDeviceResolver.nameFor(s.provider) ?: return failover(reason, pos, why)
        android.util.Log.i("Chitram", "recover: $reason -> resolving ${s.provider} on device")
        notice = "Reconnecting to ${label(s)}…"
        player.stop()
        resolveJob?.cancel()
        resolveJob = viewModelScope.launch {
            val want = desiredAudio()
            val trial = languageTrial
            val dead = tried.toSet()
            val (rows, fresh) = try { withContext(Dispatchers.Default) { val rows = g.onDevice.resolveAll(name, r.type, r.id, r.season, r.episode, g.codecs, want, fresh = true, title = r.title, originalLang = r.originalLang); val eligible = trial?.let { AudioChoice.candidates(rows, it, dead) } ?: rows; rows to Ranking.rank(eligible, want).firstOrNull { it.id !in dead } } }
                catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { android.util.Log.w("Chitram", "recover: device resolve of ${s.provider} threw", e); if (request == r) failover("$reason, device resolve failed", pos, why); return@launch }
            if (request != r) return@launch
            if (fresh == null && FailPolicy.onResolveMiss(isOffline()) == FailPolicy.ResolveMiss.GO_OFFLINE) { resolveMissOffline(s, pos); return@launch }
            if (fresh == null || fresh.id in tried) { failover("$reason, device resolve failed", pos, why); return@launch }
            endAttempt(LoadingModel.RowState.FAILED, why)
            tried += s.id
            report(s, ok = false, reason = reason)
            joinSources(r) { list -> Ranking.merge(list, rows, want, null) to Unit } ?: return@launch
            play(fresh, pos)
            notice = LoadingModel.failNotice(before, s.id, label(s), label(fresh), skip = why == LoadingModel.Reason.UNSUPPORTED)
        }
    }

    /**
     * The current row failed: mark it dead, report it, and advance to the next
     * alive row in the language (and near the height) that was playing (web
     * switchFlow.advanceTarget).
     */
    private fun failover(reason: String, pos: Long, why: String = LoadingModel.Reason.STOPPED, missingLang: String? = null) {
        // The failed row's host is no longer starting: checks of the next rows go now (HostHold).
        HostHold.release()
        // Stall, freeze, no picture or runtime on a pair: the run decides, not the server list.
        if (pairFailed(reason, pos)) return
        // The row already failed and the failover waits for the full list (a watchdog on the paused row).
        if (fullWaitJob?.isActive == true && current?.id in tried) return
        // Before endAttempt/play: play() appends the next row's attempt.
        val before = attempts
        endAttempt(LoadingModel.RowState.FAILED, why)
        val failed = current
        if (failed != null && failed.id == lastHitId) {
            lastHitId = null
            request?.let { r -> android.util.Log.i("Chitram", LastPlayed.line(r.type, r.id, failed.provider, "failed")) }
        }
        if (failed != null) {
            tried += failed.id
            report(failed, ok = false, reason = reason)
        }
        // A hand pick that failed before a way back existed: its own server's next row first.
        if (failed != null && toSameServer(failed, pos, reason, why, "did not play", closed = true)) return
        // Review 1.2.110: a late move whose target fails goes back to the head it left, not down the list.
        val back = lateMove.failed(failed?.id, sources, tried, framedThisPlay, handPick = manualPickId != null || viewerChose)
        if (back != null) {
            android.util.Log.i("Chitram", "[race] late ${failed?.provider} failed: back to ${back.provider}")
            play(back, pos)
            return
        }
        advance(reason, pos, why, missingLang, before, failed)
    }

    /**
     * 784572 (2026-12-21): no alive row carries the language and the ?full=1 rows
     * are still pending. Wait for them (FailPolicy.FULL_WAIT_MS cap), then pick
     * again on the merged list. Never during a viewer's language trial.
     */
    private fun waitForFull(reason: String, pos: Long, why: String, missingLang: String?, before: List<LoadingModel.Attempt>, failed: Source?, then: (() -> Unit)? = null) {
        val r = request ?: return
        val t0 = System.currentTimeMillis()
        val lang = want(failed)
        fullWaitJob?.cancel()
        waitingMore = true
        player.pause()
        if (framed) notice = LoadingModel.Copy.FINDING
        android.util.Log.i("Chitram", "[failover] no $lang row left; waiting up to ${FailPolicy.FULL_WAIT_MS}ms for the full list")
        fullWaitJob = viewModelScope.launch {
            while (request == r && languageTrial == null && current?.id == failed?.id &&
                FailPolicy.keepWaiting(sources, tried, ctxLang, ctxHeight, lang, morePending(), System.currentTimeMillis() - t0)) delay(200)
            waitingMore = false
            if (framed && notice == LoadingModel.Copy.FINDING) notice = ""
            // A new title, a viewer pick or a language trial took over.
            if (request != r || languageTrial != null || current?.id != failed?.id) return@launch
            android.util.Log.i("Chitram", "[failover] full-list wait ended after ${System.currentTimeMillis() - t0}ms")
            if (then != null) then() else advance(reason, pos, why, missingLang, before, failed, waited = true)
        }
    }

    private fun endFullWait() {
        fullWaitJob?.cancel()
        fullWaitJob = null
        waitingMore = false
    }

    /** The language this failover must not leave (FailPolicy.wantedLanguage). */
    private fun want(failed: Source?): String = FailPolicy.wantedLanguage(selectedAudioLanguage, failed, ctxLang, desiredAudio())

    private fun advance(reason: String, pos: Long, why: String, missingLang: String?, before: List<LoadingModel.Attempt>, failed: Source?, waited: Boolean = false) {
        // 784572: no alive row in the wanted language and more rows pending: wait for them.
        val step = if (languageTrial == null) FailPolicy.failoverStep(sources, tried, ctxLang, ctxHeight, want(failed), morePending()) else null
        if (!waited && languageTrial == null && FailPolicy.keepWaiting(sources, tried, ctxLang, ctxHeight, want(failed), morePending())) {
            waitForFull(reason, pos, why, missingLang, before, failed)
            return
        }
        // A row in the wanted language leads; else the order of the language that was playing.
        val autoLang = if (FailPolicy.carries(step?.next, step?.lang)) step?.lang else null
        val pool = languageTrial?.let { AudioChoice.candidates(sources, it, tried) } ?: sources
        val next = PlayPolicy.nextAlive(pool, tried, languageTrial ?: autoLang ?: ctxLang ?: desiredAudio(), ctxHeight)
        if (next == null && languageTrial != null) {
            val language = languageTrial
            val fallback = languageFallback
            languageTrial = null
            languageFallback = null
            if (fallback != null) {
                play(fallback.first, fallback.third, audioLanguage = fallback.second)
                notice = "No playable $language stream responded. Restored previous stream."
                return
            }
        }
        if (next == null) {
            failedWhileOffline = isOffline()
            failedAtMs = pos
            // Offline, every row fails the same way: say offline, and retry when it returns.
            phase = Phase.Failed(if (failedWhileOffline) OFFLINE_TEXT else "Every source failed. Last: $reason")
            player.stop()
            if (failedWhileOffline) {
                android.util.Log.i("Chitram", "[offline] every source failed while offline, waiting to retry at ${pos}ms")
                goOffline()
            }
            return
        }
        // C: the next rows of the language are checked at once; the best one not refused plays.
        val lang = languageTrial ?: autoLang ?: ctxLang ?: desiredAudio()
        playChecked(PlayPolicy.ordered(pool, tried, lang, ctxHeight, proven = raceProven.toSet(), refused = raceRefused.toSet(), downHost = { g.api.hostDown(DirectRoute.forPlay(it).url) }), lang, pos, ctxHeight) { picked ->
            android.util.Log.i("Chitram", "failover: $reason -> ${picked.provider} (lang ${ctxLang ?: "preferred"}, ${ctxHeight ?: "-"}p)")
            notice = LoadingModel.failNotice(before, failed?.id, failed?.let { label(it) }, label(picked), skip = why == LoadingModel.Reason.UNSUPPORTED, missingLang = missingLang)
            // No row of the wanted language is left: say which language plays now, past the first frame (pvh s05b).
            val wanted = want(failed)
            if (missingLang == null && languageTrial == null && FailPolicy.languageGone(picked, wanted, sources.filter { it.id !in tried })) addedNotice = LoadingModel.Copy.noLanguageLeft(wanted, picked.languages.firstOrNull())
        }
    }

    /**
     * The head of [ordered] plays at once. With [race] (the first list of a title) a
     * hedge (RowRace.Hedge, RACE-SPEC-V2) watches it: no media bytes by
     * RowRace.HEDGE_START_MS, up to 2 more rows of its language are probed; still none
     * by RowRace.HEDGE_SWITCH_MS, the player moves once to the best proven row. Probed
     * playlists and first segments are kept, so the player asks neither again.
     * Failover plays the head of a list with proven rows first. [then] runs after play().
     */
    private fun playChecked(ordered: List<Source>, lang: String?, pos: Long, height: Int?, race: Boolean = false, then: (Source) -> Unit = {}) {
        val head = ordered.firstOrNull() ?: return
        val r = request
        raceRun?.cancel(); raceRun = null
        lateJob?.cancel(); lateJob = null
        val pick = if (race && !hedgeSwitched && r != null) RowRace.hedgeRows(ordered, head, lang, picked = manualPickId != null, dead = tried + raceRefused.toSet()) else null
        play(head, pos)
        then(head)
        if (pick == null || r == null) return
        lateHead = LateHead(head.id, System.currentTimeMillis(), lang)
        hedgeSeen.clear()
        if (pick.rows.isEmpty()) {
            android.util.Log.i("Chitram", "[race] hedge none (${pick.why}): ${head.provider} plays")
            // F2 (phone 1.2.108): a row the hedge never probes (NetMirror) may still stand in for a head with no sign of life.
            lateHedge(r, "start")
            return
        }
        startHedge(r, head, pick.rows, pos, lateHead!!.startedAt)
    }

    /** [row] as it opens (StartRace.ownView), or null when it opens as it is. */
    private fun ownOf(row: Source): Source? = StartRace.ownView(row, ownFor, tried, twinTried, request?.runtimeMin)

    /** A hedge on [head] (RowRace.Hedge): the start hedge, or a late one whose delays count from [startedAt], the head's start. */
    private fun startHedge(r: PlayRequest, head: Source, probed: List<Source>, pos: Long, startedAt: Long) {
        // The probes check the stream each row opens with (R3): its own device stream when it has one.
        val rows = probed.map { ownOf(it) ?: it }
        hedgeSeen += rows.map { it.id }
        val movie = r.type != "tv"
        var h: RowRace.Hedge? = null
        h = RowRace.Hedge(viewModelScope, head, rows, r.runtimeMin, movie, strict = PlayPolicy.strictLength(sameName == SameName.STRICT, pickedByHand = false),
            startedAt = startedAt,
            headBytesNow = { current?.id == head.id && (headBytesSeen || RowRace.mp4HasBytes(current?.progressive == true, player.totalBufferedDuration)) },
            probe = { s -> raceProbe(s) },
            onResult = { m -> if (raceRun === h) noteRace(m) },
            onSwitch = { out ->
                if (raceRun === h) raceRun = null
                noteRace(out.results)
                android.util.Log.i("Chitram", out.line)
                val w = out.winner
                // Rule 6: the head is slow, not dead: not tried, not reported, it keeps its place.
                if (w != null && request === r && current?.id == head.id && !framedThisPlay && !judged && !viewerChose && phase == Phase.Playing) {
                    hedgeSwitched = true
                    play(RowRace.freshCopy(sources, w), pos)
                }
            },
            onEnd = { out ->
                if (raceRun === h) raceRun = null
                noteRace(out.results)
                android.util.Log.i("Chitram", out.line)
            },
        )
        raceRun = h
    }

    /** The head of the first list, when it started and the language it was ranked for (late rows, RowRace.latePlan). */
    private data class LateHead(val id: String, val startedAt: Long, val lang: String?)
    private var lateHead: LateHead? = null
    private var lateJob: Job? = null
    /** The late move of this title: the head it left and the row it went to (RowRace.lateReturn). */
    private val lateMove = LateMove()
    /** Rows a hedge on this head already probed: a late plan never races them again. */
    private val hedgeSeen = HashSet<String>()

    /**
     * Any sign of life from the row on screen this play: a frame, a media segment, a byte
     * of any load, a duration, a buffer or a ready player. Main thread.
     */
    private fun headAlive(): Boolean = RowRace.signOfLife(
        frame = framedThisPlay,
        bytes = headBytesSeen || deliveredThisPlay || loadMarks.lastBytesAt > 0, // play() resets lastBytesAt
        buffered = player.totalBufferedDuration > 0, duration = player.duration > 0, ready = player.playbackState == Player.STATE_READY)

    /**
     * F2 (phone 1.2.108, 2026-12-26): a row joined after the start (or the start had no
     * hedge) while the head of the first list shows no sign of life. From the head's
     * start + RowRace.HEDGE_START_MS, [lateGo] moves to a never-probed row of the head's
     * language on another host (NetMirror: its normal play only), or races probeable
     * ones with today's hedge. Never while a hedge runs, after the one move of the
     * title, for a hand pick, a judged or framed head.
     */
    private fun lateHedge(r: PlayRequest, why: String) {
        if (!lateReady(r)) return
        val lh = lateHead ?: return
        val head = current ?: return
        val plan = RowRace.latePlan(sources, head, lh.lang, picked = false, headAlive = headAlive(), dead = tried + raceRefused.toSet(), seen = hedgeSeen)
        if (plan.direct == null && plan.probe.isEmpty()) return
        if (lateJob?.isActive == true) return // the due check reads the newest list
        val now = System.currentTimeMillis()
        val due = RowRace.lateDueAt(lh.startedAt, now)
        android.util.Log.i("Chitram", "[race] late ($why): ${plan.direct?.provider ?: plan.probe.joinToString(",") { it.provider }} beside ${head.provider}, due in ${due - now}ms")
        lateJob = viewModelScope.launch {
            delay(maxOf(0L, due - System.currentTimeMillis()))
            lateGo(r)
        }
    }

    private fun lateReady(r: PlayRequest): Boolean {
        val lh = lateHead ?: return false
        return request === r && phase == Phase.Playing && current?.id == lh.id && raceRun == null && !hedgeSwitched &&
            !judged && !framedThisPlay && !viewerChose && manualPickId == null && pairedAudio == null
    }

    /** The late plan at its due time, on the newest list; the head is checked for life again. */
    private fun lateGo(r: PlayRequest) {
        if (!lateReady(r)) return
        val lh = lateHead ?: return
        val head = current ?: return
        val alive = headAlive()
        val plan = RowRace.latePlan(sources, head, lh.lang, picked = false, headAlive = alive, dead = tried + raceRefused.toSet(), seen = hedgeSeen)
        val direct = plan.direct
        if (direct != null) {
            // Rule 6: the head is slow, not dead: not tried, not reported, it keeps its place.
            android.util.Log.i("Chitram", "[race] late ${direct.provider}: ${head.provider} shows no sign of life ${System.currentTimeMillis() - lh.startedAt}ms after its start")
            hedgeSwitched = true
            lateMove.moved(head, direct.id)
            play(RowRace.freshCopy(sources, direct), player.currentPosition.coerceAtLeast(0))
            return
        }
        if (plan.probe.isEmpty()) { android.util.Log.i("Chitram", "[race] late none (${plan.why}): ${head.provider} plays"); return }
        startHedge(r, head, plan.probe, player.currentPosition.coerceAtLeast(0), lh.startedAt)
    }

    /** Proven rows lead failover; refused rows (and a proven copy of the wrong length) sink for this title. Rows are never marked or removed. */
    private fun noteRace(results: Map<String, RowRace.Result>) {
        raceProven += RowRace.provenIds(results)
        raceRefused += RowRace.refusedIds(results)
    }

    /** One raced row by the route it would play on, through the player's own client for it. */
    private suspend fun raceProbe(s: Source): RowRace.Result {
        val f = DirectRoute.forPlay(s)
        val res = RowRace.probe(probeClient(f), f.url, s.progressive, System.currentTimeMillis() + RowRace.RACE_MAX_MS, record = g.playlists.segments.ticket())
        // Never relaxed, and no proxy retry (owner decision 2026-12-26): the race ranks it like any unproven row.
        if (res.cert && DirectRoute.isDirect(f)) android.util.Log.i("Chitram", DirectRoute.logLine("cert-failed", f, "in=race next=none"))
        return res
    }

    /** The probe's client for a row: the player's (its headers, token, kept playlists), so its playlists are memory hits for the player. */
    private fun probeClient(s: Source): okhttp3.OkHttpClient =
        if (s.onDevice == null && s.headers.isEmpty() && s.segmentToken == null) playerHttp
        else com.chitram.app.resolve.PlaylistInterceptor.attach(
            com.chitram.app.resolve.StreamInterceptor.playerClient(g.api.client, s.headers, s.segmentToken, PlayPolicy.connectTimeoutMs(s), readMs = PlayPolicy.segmentTimeoutMs(s), provider = s.provider), g.playlists) { audioIso() }

    /** A row whose bytes were refused: kept, marked, ranked lower inside its language. */
    private fun markRefused(id: String) {
        if (sources.none { it.id == id && !it.bytesRefused }) return
        putSources(PreCheck.mark(sources, setOf(id)))
    }

    /**
     * Dead-source watchdog (web switchFlow, U6) for every row put on screen: no
     * sign of life in 8s, or no frame in 20s, is dead. On-device rows still get
     * their one re-resolve first (1.1.9).
     */
    private val recoveryWatch = PlayPolicy.RecoveryWatch()
    private fun checkSwitch() {
        val s = current ?: return
        val now = System.currentTimeMillis()
        // A recovery that never played anything nor failed over: the row fails over (PlayPolicy.JUDGED_MAX_MS).
        if (recoveryWatch.tick(judged && !landed && !framedThisPlay && phase == Phase.Playing && !offline, now)) {
            android.util.Log.i("Chitram", "[switch] ${s.provider}: no next step ${PlayPolicy.JUDGED_MAX_MS}ms after the verdict, failing over")
            resolveJob?.cancel()
            failover("${s.provider}: recovery gave no next step", player.currentPosition.coerceAtLeast(0), LoadingModel.Reason.NO_ANSWER)
            return
        }
        if (landed || judged || phase != Phase.Playing) return
        // Paused before the first frame, or offline: nothing to judge; restart the clock.
        if (offline || !player.playWhenReady) { playStartedAt = now; return }
        val alive = player.totalBufferedDuration > 0 || player.duration > 0 || player.playbackState == Player.STATE_READY
        if (alive) deliveredThisPlay = true
        // RACE-SPEC-V2: an mp4 head with buffered media stops its hedge (the load event comes at the file's end).
        if (RowRace.mp4HasBytes(s.progressive, player.totalBufferedDuration)) raceRun?.takeIf { it.head.id == s.id }?.headBytes()
        val flowing = PlayPolicy.bytesFlowing(loadMarks.lastBytesAt, playStartedAt, now)
        val sinceByte = loadMarks.lastBytesAt.takeIf { it > 0 && it >= playStartedAt }?.let { now - it }
        val rate = loadMarks.progress.activeBps(now)
        // A progressive file's length is the whole film: the player never needs it all.
        val left = if (s.progressive) null else loadMarks.progress.remaining()
        // Selfheal E: a provider known slow (route table segmentTimeoutMs) gets its own no-frame limit.
        // Start race: a proven row gets RowRace.PROVEN_NO_FRAME_MS, not the slow-provider limit nor the flowing extension.
        val provenMs = RowRace.provenNoFrameMs(s.id in raceProven, lastPlayable = lastPlayable(s))
        val hardMs = provenMs ?: PlayPolicy.hardMs(s)
        val hardS = hardMs / 1000
        val elapsed = now - playStartedAt
        // Review 1.2.110: slowness alone cuts only when a better row exists (PlayPolicy.slowMayCut).
        val slowCut = rate != null && PlayPolicy.slowMayCut(lastPlayable(s), AudioChoice.candidates(sources, languageTrial ?: ctxLang ?: desiredAudio(), tried + raceRefused.toSet() + s.id).size,
            PlayPolicy.fasterElsewhere(rate, g.playlists.fastestOther(runCatching { java.net.URI(s.url).host }.getOrNull()), provenOther = raceProven.any { it != s.id && it !in tried }))
        val stallMs = PlayPolicy.stallMs(PlayPolicy.segmentTimeoutMs(s))
        // 2026-12-26: the app's own connects prove the host of the url really played (current = DirectRoute.forPlay) down: leave now.
        if (!alive && !player.isPlaying && g.api.hostDown(s.url)) {
            judgeDead(s, false, "switch: host down (no address connects)", LoadingModel.Reason.NO_ANSWER, "host-down")
            return
        }
        when (PlayPolicy.startVerdict(elapsed, alive, frames = player.isPlaying || readyThisPlay, flowing = flowing, sinceByteMs = sinceByte, activeBps = rate, remainingBytes = left, hardMs = hardMs, mayExtend = provenMs == null,
            stallMs = stallMs, slowMayCut = slowCut)) {
            PlayPolicy.Switch.LANDED -> onLanded(s, now)
            PlayPolicy.Switch.DEAD -> {
                val reason = PlayPolicy.startReason(elapsed, alive, flowing, sinceByte, rate, left, hardMs, stallMs, slowCut)
                android.util.Log.i("Chitram", "[switch] ${s.provider} start: ${elapsed}ms rate=${rate ?: "-"}B/s left=${left ?: "-"}B sinceByte=${sinceByte ?: "-"}ms slowCut=$slowCut")
                judgeDead(s, alive, reason, if (alive) LoadingModel.Reason.NO_PICTURE else LoadingModel.Reason.NO_ANSWER, if (alive) "no-frame-${hardS}s" else "no-response-8s")
            }
            PlayPolicy.Switch.WAIT -> {}
        }
    }

    /** No other row could play after [s] (it keeps today's patience: RowRace.provenNoFrameMs, FailPolicy.aliveNoFrameNext). */
    private fun lastPlayable(s: Source): Boolean =
        PlayPolicy.nextAlive(sources, tried + s.id, ctxLang ?: desiredAudio(), ctxHeight) == null

    /** The row on screen is dead before its first frame: pair, device, or the next server (no proxy retry). */
    private fun judgeDead(s: Source, alive: Boolean, reason: String, why: String, directWhy: String) {
        judged = true // play() resets it; never `landed` (checkRuntime would report ok)
        android.util.Log.i("Chitram", "[switch] ${s.provider} dead: $reason")
        // RACE-SPEC: alive, no frame: the next row now. No proxy retry, no re-resolve, no device twin.
        // Bytes came but no frame (alive or not): a re-resolve or twin of the same row only repeats the wait (phone 1.2.108, HubCloud).
        val bytesCame = FailPolicy.bytesCame(alive, deliveredThisPlay, loadMarks.lastBytesAt, playStartedAt)
        if (!isOffline() && FailPolicy.aliveNoFrameNext(bytesCame, lastPlayable(s)) && !(s.id == manualPickId && manualFallback != null)) {
            android.util.Log.i("Chitram", "[switch] ${s.provider}: alive, no frame -> next row (no repeat of this row)")
            dropKept(s)
            // R3: a hand pick plays its own server's next row before our server's backup, if it keeps the language.
            if (toSameServer(s, player.currentPosition.coerceAtLeast(0), "${s.provider}: $reason", why, "did not play", beforeBackup = true)) return
            // R11: a device row's VM backup of another file is the next row (StartRace.backupFor).
            if (toBackup(s, player.currentPosition.coerceAtLeast(0), "${s.provider}: $reason", why)) return
            failover("${s.provider}: $reason", player.currentPosition.coerceAtLeast(0), why)
            return
        }
        if (DirectRoute.isDirect(s) && !framedThisPlay) android.util.Log.i("Chitram", DirectRoute.logLine("direct-failed", s, "reason=$directWhy fallback=none"))
        if (!isOffline()) dropKept(s)
        if (!isOffline() && pairFailed(reason, player.currentPosition.coerceAtLeast(0))) return
        val action = FailPolicy.onError(s, null, refreshedOnce, s.onDevice in reresolved, offline = isOffline(), twinTried = s.provider.lowercase() in twinTried, languageSelection = languageTrial != null, rowDelivered = alive || deliveredThisPlay)
        // R3: a hand pick plays its own server's next row before our server's backup, if it keeps the language.
        if ((action == FailPolicy.Action.RERESOLVE || action == FailPolicy.Action.FAILOVER) && s.onDevice != null && toSameServer(s, player.currentPosition.coerceAtLeast(0), "${s.provider}: $reason", why, "did not play", beforeBackup = true)) return
        // R11: a device row that failed plays its VM backup next, as in handleError; never the same file again.
        if ((action == FailPolicy.Action.RERESOLVE || action == FailPolicy.Action.FAILOVER) && toBackup(s, player.currentPosition.coerceAtLeast(0), "${s.provider}: $reason", why)) return
        if (backFromPick(s, action, "${s.provider}: $reason", why)) return
        when (action) {
            FailPolicy.Action.WAIT_ONLINE -> { judged = false; goOffline() }
            FailPolicy.Action.RERESOLVE -> reresolve(s, player.currentPosition.coerceAtLeast(0), "${s.provider}: $reason", why)
            FailPolicy.Action.DEVICE -> toDevice(s, player.currentPosition.coerceAtLeast(0), "${s.provider}: $reason", why)
            else -> failover("${s.provider}: $reason", player.currentPosition.coerceAtLeast(0), why)
        }
    }

    /**
     * A load of the row on screen failed (ExoPlayer may still retry it). A mapple
     * proxy host that refused the connection before any frame is dead now, not
     * after the 8 s watchdog (multimovies-slow-rca.md fix 3).
     */
    private fun onLoadFailed(uri: String, error: java.io.IOException, dataType: Int, trackType: Int) {
        val s = current ?: return
        if (landed || judged || phase != Phase.Playing) return
        // B: a refused segment is an answer, so it is checked before the offline guard.
        val code = generateSequence<Throwable>(error) { it.cause }.filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()?.responseCode
        if (!framedThisPlay && pairedAudio == null && PlayPolicy.segmentRefused(dataType, trackType, code)) {
            // vidout: a cold segment answered 404, then 200 a minute later (one measurement,
            // 1654581). One replay of the same row after SEGMENT_RETRY_MS before failing over.
            if (segmentRetryJob?.isActive == true) return
            if (FailPolicy.segmentRetryOnce(s.provider, code, retried = s.id in segmentRetried)) {
                segmentRetried += s.id
                val pos = player.currentPosition.coerceAtLeast(0)
                android.util.Log.i("Chitram", "[bytes] ${s.provider}: first segment http $code (${DirectRoute.host(uri)}) before a frame -> retry once in ${FailPolicy.SEGMENT_RETRY_MS}ms")
                segmentRetryJob = viewModelScope.launch {
                    delay(FailPolicy.SEGMENT_RETRY_MS)
                    val now = current
                    if (now?.id != s.id || framedThisPlay || judged || phase != Phase.Playing) return@launch
                    android.util.Log.i("Chitram", "[bytes] ${s.provider}: segment retry, same row")
                    play(now, pos, pairAudio = pairedAudio, fused = pairFused)
                }
                return
            }
            // A direct 403 is not retried via the proxy (owner decision 2026-12-26): the next row.
            if (hedgeHeld(s, "${s.provider}: segment http $code", LoadingModel.reasonFor(code, decoder = false)) { onLoadFailed(uri, error, dataType, trackType) }) return
            onSegmentRefused(s, code!!, uri); return
        }
        // Certificate check failed (TV clock behind): never relaxed, no proxy retry, the next row.
        if (!framedThisPlay && pairedAudio == null && subs.none { it.url == uri } && RowRace.isCertError(error)) { onCertError(s, uri, error); return }
        if (offline || isOffline()) return
        val replied = generateSequence<Throwable>(error) { it.cause }.any { it is HttpDataSource.InvalidResponseCodeException }
        if (!PlayPolicy.proxyHostDead(s, uri, httpReplied = replied, framed = framedThisPlay)) return
        android.util.Log.i("Chitram", "[mm] ${s.provider}: proxy host ${DirectRoute.host(uri)} failed (${error.javaClass.simpleName}) before a frame")
        judgeDead(s, alive = false, reason = "proxy host failed", why = LoadingModel.Reason.NO_ANSWER, directWhy = "proxy-host-failed")
    }

    /**
     * The row failed its certificate check before a frame (Fire TV clock 17 days
     * behind, 2026-12-24). Never relaxed, never retried via the proxy (owner
     * decision 2026-12-26): the row fails over like any other failed row.
     */
    private fun onCertError(s: Source, uri: String, error: Throwable) {
        android.util.Log.i("Chitram", DirectRoute.logLine("cert-failed", s, "error=${error.javaClass.simpleName} host=${DirectRoute.host(uri)} next=failover"))
        judged = true
        val next = { judged = true; dropKept(s); failover("${s.provider}: certificate check failed", player.currentPosition.coerceAtLeast(0), LoadingModel.Reason.NO_ANSWER) }
        if (hedgeHeld(s, "${s.provider}: certificate check failed", LoadingModel.Reason.NO_ANSWER, next)) return
        next()
    }

    /**
     * 1322273 (2026-12-29): a row picked by hand failed before its frame (refused segments, bad
     * segments, any failure that would go back or down the list): the picked server's own next
     * live row plays at the same position (PlayPolicy.sameServerNext), and stays a hand pick, so
     * the way back to the row before ([manualFallback]) is kept. [closed]: the attempt is already
     * ended, marked tried and reported (failover). [beforeBackup]: asked before our server's
     * backup or the re-resolve after a failure that is not a refusal; the row plays only when it
     * keeps the wanted language (PlayPolicy.sameServerBeforeBackup). False when the server has no such row.
     */
    private fun toSameServer(s: Source, pos: Long, reason: String, why: String, verb: String, closed: Boolean = false, beforeBackup: Boolean = false): Boolean {
        if (s.id != manualPickId || framedThisPlay || pairedAudio != null || languageTrial != null) return false
        val lang = want(s)
        val next = PlayPolicy.sameServerNext(s, sources, tried + s.id, lang, ctxHeight) ?: return false
        if (beforeBackup && !PlayPolicy.sameServerBeforeBackup(s, next, lang, segmentsRefused = false)) return false
        if (!closed) {
            endAttempt(LoadingModel.RowState.FAILED, why)
            tried += s.id
            report(s, ok = false, reason = reason)
        }
        android.util.Log.i("Chitram", "[switch] ${s.provider} picked by hand failed ($reason); same server next: ${next.provider}")
        manualPickId = next.id
        play(next, pos)
        notice = "${label(s)} $verb. Trying ${label(next)}…"
        return true
    }

    /**
     * 1.2.83 (FailPolicy.backToPrevious): a row picked by hand that failed before its
     * frame goes back to the row that was playing, at its position, with a notice.
     * 1.2.82 sent a generic error or a no-frame verdict of a pick into REFRESH, the
     * device twin or the list, which could take 30 s or land on another row.
     */
    private fun backFromPick(s: Source, action: FailPolicy.Action, reason: String, why: String): Boolean {
        val back = manualFallback?.takeIf { s.id == manualPickId && it.first.id != s.id && pairedAudio == null }
        if (back == null || !FailPolicy.backToPrevious(action, pickedByHand = s.id == manualPickId, hasPrevious = true)) return false
        if (toSameServer(s, player.currentPosition.coerceAtLeast(0), reason, why, "did not play")) return true
        // No answer at all: a second pick of this row asks the device for a fresh URL first (repickFresh).
        if (why == LoadingModel.Reason.NO_ANSWER && s.onDevice != null) silentPicks[s.id] = s
        manualFallback = null
        endAttempt(LoadingModel.RowState.FAILED, why)
        tried += s.id
        report(s, ok = false, reason = reason)
        android.util.Log.i("Chitram", "[switch] ${s.provider} picked by hand failed ($reason, would $action); back to ${back.first.provider}")
        play(back.first, back.second)
        notice = "${label(s)} did not play. Back to ${label(back.first)}."
        return true
    }

    /**
     * B: the row on screen got 403/404/410 on a media segment before its first frame
     * (O.M 1384528 VidBolt: 32.1 s from the pick to HubCloud on 1.2.81). No 10 s
     * wait for a frame, no proxy retry, no refresh of every provider, no device twin:
     * the next row now (FailPolicy.onSegmentRefused). The row is kept and marked. A
     * manual pick goes back to the row that was playing, as for bad segments.
     */
    private fun onSegmentRefused(s: Source, code: Int, uri: String) {
        judged = true
        directJob?.cancel()
        val pos = player.currentPosition.coerceAtLeast(0)
        val reason = "${s.provider}: segment http $code"
        val why = LoadingModel.reasonFor(code, decoder = false)
        val action = FailPolicy.onSegmentRefused(s, s.onDevice in reresolved)
        android.util.Log.i("Chitram", "[bytes] ${s.provider}: first segment http $code (${DirectRoute.host(uri)}) before a frame -> $action, no proxy retry, no refresh")
        if (action == FailPolicy.Action.RERESOLVE) { reresolve(s, pos, reason, why); return }
        markRefused(s.id)
        dropKept(s)
        // R3: a hand pick plays its own server's next row before our server's backup.
        if (toSameServer(s, pos, reason, why, "refused to play")) return
        // R11: a device row's VM backup of another file plays next; the same file is refused the same way.
        if (pairedAudio == null && toBackup(s, pos, reason, why)) return
        val back = manualFallback?.takeIf { s.id == manualPickId && it.first.id != s.id }
        manualFallback = null
        if (back != null && pairedAudio == null) {
            endAttempt(LoadingModel.RowState.FAILED, why)
            tried += s.id
            report(s, ok = false, reason = reason)
            android.util.Log.i("Chitram", "[switch] ${s.provider} picked by hand refused its segments; back to ${back.first.provider}")
            play(back.first, back.second)
            notice = "${label(s)} refused to play. Back to ${label(back.first)}."
            return
        }
        failover(reason, pos, why)
    }

    /**
     * 1.2.55: the row on screen sent [PlayPolicy.BAD_SEGMENT_COUNT] tiny media
     * segments in a row before a frame (ShowsSt's 70 B PNG placeholders). The
     * bytes are the same through the proxy, so no proxy retry and no re-resolve:
     * report it and move on. A manual pick goes back to the row that was playing.
     */
    private fun onBadSegments(label: String) {
        val s = current ?: return
        if (landed || judged || framedThisPlay || phase != Phase.Playing) return
        judged = true
        directJob?.cancel()
        android.util.Log.i("Chitram", "[switch] ${s.provider} bad segments $label, failing over")
        dropKept(s)
        val reason = "${s.provider}: bad segments $label"
        val pos = player.currentPosition.coerceAtLeast(0)
        if (toSameServer(s, pos, reason, LoadingModel.Reason.NO_PICTURE, "sent no video")) return
        val back = manualFallback?.takeIf { s.id == manualPickId && it.first.id != s.id }
        manualFallback = null
        if (back != null && pairedAudio == null) {
            endAttempt(LoadingModel.RowState.FAILED, LoadingModel.Reason.NO_PICTURE)
            tried += s.id
            report(s, ok = false, reason = reason)
            android.util.Log.i("Chitram", "[switch] ${s.provider} picked by hand sent no video; back to ${back.first.provider}")
            play(back.first, back.second)
            notice = "${label(s)} sent no video. Back to ${label(back.first)}."
            return
        }
        failover(reason, pos, LoadingModel.Reason.NO_PICTURE)
    }

    private fun onLanded(s: Source, now: Long) {
        landed = true
        markFramed()
        snapshotCtx(s)
        android.util.Log.i("Chitram", "[switch] ${s.provider} landed in ${now - playStartedAt}ms")
        checkRuntime()
    }

    /** What is playing now, for auto-advance: the selected audio language and the picture height. */
    private fun snapshotCtx(s: Source) {
        val audio = groups(C.TRACK_TYPE_AUDIO).flatMap { gr -> (0 until gr.length).filter { gr.isTrackSelected(it) }.map { gr.getTrackFormat(it) } }.firstOrNull()
        ctxLang = audio?.let { Ranking.trackLanguage(it.language, if (s.audioTagsOnly) null else it.label) } ?: s.languages.firstOrNull() ?: if (s.audioTagsOnly) null else ctxLang
        if (languageTrial != null && Ranking.sameLanguage(ctxLang, languageTrial)) { languageTrial = null; languageFallback = null }
        ctxHeight = videoSize.height.takeIf { it > 0 } ?: Ranking.height(s).takeIf { it > 0 } ?: ctxHeight
    }

    /**
     * Runtime check (web runtimeCheck, U5). Films have two levels
     * (PlayPolicy.lengthVerdict): under 0.6 of the TMDB runtime or under 40 min is
     * the wrong title or a broken file: fail over when another row is left, else
     * keep playing rather than dead-end. 0.6 to 0.82 is a shorter version: it plays
     * on with a note (Leo 949229: every Telugu copy 107 of 163 min). Episodes keep
     * one level. A play is reported good only once the check passes (never while
     * it is unknown).
     */
    private fun checkRuntime() {
        val s = current ?: return
        val r = request ?: return
        if (!landed || judged || runtimeDone || phase != Phase.Playing) return
        val d = player.duration
        // UNKNOWN also while no answer has settled the same-name lookup: a shorter copy waits
        // here, with no note and no confirmation, and is judged on the next tick after it.
        when (judgeNow(s, r, d)) {
            PlayPolicy.Runtime.UNKNOWN -> if ((r.runtimeMin ?: 0) <= 0) {
                // TMDB has no runtime, so the check can never pass: a row that has
                // played PLAYED_MS since landing is reported good (events.md item 2).
                val pos = player.currentPosition
                val mark = unknownMark?.takeIf { it.first == playStartedAt && it.second == s.id }
                    ?: Triple(playStartedAt, s.id, pos).also { unknownMark = it }
                if (pos - mark.third >= com.chitram.app.data.LastProviderStore.PLAYED_MS) {
                    runtimeDone = true
                    confirmOk(s)
                }
            }
            PlayPolicy.Runtime.OK -> {
                runtimeDone = true
                confirmOk(s)
            }
            PlayPolicy.Runtime.SHORTER -> {
                runtimeDone = true
                if (!leaveShorter(s, r, d)) playShorter(s, r.runtimeMin!!, d)
            }
            PlayPolicy.Runtime.MISMATCH -> {
                runtimeDone = true
                rejectShort(s, r, d)
            }
        }
    }

    /**
     * Leo 949229 (1.2.97, 2026-12-24): the length is judged as soon as the player
     * knows it, with no wait: a mismatch never shows or sounds and the loading card
     * stays. Only a mismatch acts here; an ok play or a shorter version is handled
     * after the frame ([checkRuntime]). A live or growing playlist (dynamic) and an
     * unknown duration wait for [checkRuntime], as before.
     */
    private fun checkLengthEarly() {
        val s = current ?: return
        val r = request ?: return
        if (landed || judged || runtimeDone || framedThisPlay || phase != Phase.Playing) return
        val d = player.duration
        if (!PlayPolicy.judgeBeforeFrame(d, player.isCurrentMediaItemDynamic)) return
        val v = judgeNow(s, r, d)
        // A shorter version with a known full-length row of its language leaves before it shows,
        // also while the same-name lookup is unanswered (v UNKNOWN): the full row is right either way.
        // leaveShorter starts the next row (play() resets its checks): nothing is written after it.
        if (v == PlayPolicy.Runtime.SHORTER || (v == PlayPolicy.Runtime.UNKNOWN &&
                PlayPolicy.lengthVerdict(r.runtimeMin, d, movie = r.type != "tv") == PlayPolicy.Runtime.SHORTER)) { leaveShorter(s, r, d); return }
        if (v != PlayPolicy.Runtime.MISMATCH) return
        runtimeDone = true
        android.util.Log.i("Chitram", "[runtime] ${s.provider}: judged before the first frame, ${System.currentTimeMillis() - playStartedAt}ms after play")
        rejectShort(s, r, d)
    }

    /** The length verdict under the title's same-name state, except on the row the viewer picked by hand. */
    private fun judgeNow(s: Source, r: PlayRequest, d: Long) =
        PlayPolicy.judgeLength(r.runtimeMin, d, movie = r.type != "tv", sameName = sameName, pickedByHand = s.id == manualPickId)

    /**
     * An answer (or no answer: [why]) about another film with this name. STRICT from now on:
     * a shorter row already accepted is judged again, unless the viewer picked it, and is
     * rejected and reported as a runtime mismatch, as before. A shorter row still waiting
     * (UNKNOWN) is judged by [checkRuntime] on its next tick, under the new state.
     */
    private fun noteSameName(r: PlayRequest, answer: SameName?, why: String? = null) {
        if (request != r) return
        val before = sameName
        sameName = PlayPolicy.nextSameName(before, answer)
        if (sameName == before) return
        android.util.Log.i("Chitram", "[runtime] same-name ${before.name.lowercase()} -> ${sameName.name.lowercase()}${why?.let { " ($it)" } ?: ""}: " +
            "${if (sameName == SameName.STRICT) "strict" else "two-level"} length rule for ${r.type}/${r.id}")
        if (sameName != SameName.STRICT) return
        val s = current ?: return
        if (!runtimeDone || phase != Phase.Playing || s.id == manualPickId) return
        val d = player.duration
        if (PlayPolicy.lengthVerdict(r.runtimeMin, d, movie = r.type != "tv") != PlayPolicy.Runtime.SHORTER) return
        rejectShort(s, r, d)
    }

    /**
     * A shorter version leaves only for an untried row of its language whose server
     * durationSec is full length (PlayPolicy.shorterExit). Not a failure: no report, and
     * the row is not marked tried, so it stays the fallback if the full row dies.
     */
    private fun leaveShorter(s: Source, r: PlayRequest, d: Long): Boolean {
        if (s.id == manualPickId) return false
        val exit = PlayPolicy.shorterExit(sources, s, r.runtimeMin, tried, leftShort) ?: return false
        leftShort += exit.id
        android.util.Log.i("Chitram", "[runtime] ${s.provider}: ${PlayPolicy.shorterNote(r.runtimeMin ?: 0, d)}; leaving for ${exit.provider} (full length ${Math.round((exit.durationSec ?: 0.0) / 60)} min)")
        play(exit, player.currentPosition.coerceAtLeast(0))
        return true
    }

    /** The wrong title or a broken file: the next row, else the full-list wait, else it plays on. */
    private fun rejectShort(s: Source, r: PlayRequest, d: Long) {
        // A valid HLS file can still be the wrong cut. Evict it just like
        // a transport failure, so the next Play cannot reuse this kept row.
        dropKept(s)
        val reason = "runtime mismatch (${d / 60_000}m vs ${r.runtimeMin}m)"
        android.util.Log.i("Chitram", "[runtime] ${s.provider}: $reason")
        val pos = player.currentPosition.coerceAtLeast(0)
        if (PlayPolicy.nextAlive(sources, tried + s.id, ctxLang, ctxHeight) != null) failover(reason, pos, LoadingModel.Reason.NOT_FOUND)
        else {
            report(s, ok = false, reason = reason)
            tried += s.id
            // No row left but the full list is pending: wait for it (paused, capped) first.
            if (languageTrial == null && FailPolicy.keepWaiting(sources, tried, ctxLang, ctxHeight, want(s), morePending()))
                waitForFull(reason, pos, LoadingModel.Reason.NOT_FOUND, null, attempts, s) { afterShortWait(s, reason) }
        }
    }

    /**
     * A shorter version of a film plays on, with one note per play. No report: it is
     * not a failure (no play_fails) and not a confirmation, so it never outranks a
     * full-length row of its language (apiServer.js learnedFacts ranks confirmed rows
     * first). The refresh budget still comes back after real play ([checkBudget]).
     */
    private fun playShorter(s: Source, runtimeMin: Int, d: Long) {
        val note = PlayPolicy.shorterNote(runtimeMin, d)
        android.util.Log.i("Chitram", "[runtime] ${s.provider}: $note, plays on")
        okPlayedMs = 0L
        // F4: a shorter row that stays is steady playback too: the kept segments go.
        freeKeptSegments()
        if (!shorterNoted) { shorterNoted = true; notice = note }
    }

    /** Playback is steady: the race's kept segments (losers too) are freed. */
    private fun freeKeptSegments() {
        g.playlists.segments.clear().takeIf { it > 0 }?.let { android.util.Log.i("Chitram", "[race] freed ${it}B of kept segments") }
    }

    /** The runtime check passed: report the play good. */
    private fun confirmOk(s: Source) {
        okPlayedMs = 0L
        freeKeptSegments()
        report(s, ok = true, reason = null)
    }

    /** The full-list wait after a too-short row ended: a new row plays, else this row plays on. */
    private fun afterShortWait(s: Source, reason: String) {
        val pos = player.currentPosition.coerceAtLeast(0)
        if (PlayPolicy.nextAlive(sources, tried, ctxLang, ctxHeight) != null) { advance(reason, pos, LoadingModel.Reason.NOT_FOUND, null, attempts, s, waited = true); return }
        if (current?.id == s.id && phase == Phase.Playing) player.play()
    }

    /**
     * After [LastProviderStore.PLAYED_MS] of play confirmed good, the automatic
     * refresh comes back (FailPolicy.realPlay), so a link that expires late in the
     * film refreshes again. Counted in play time, so seeks do not count.
     */
    private fun checkBudget() {
        if (okPlayedMs < 0 || !player.isPlaying) return
        okPlayedMs += 500
        if (!FailPolicy.realPlay(okPlayedMs, confirmed = true)) return
        if (refreshedOnce) android.util.Log.i("Chitram", "[failover] ${current?.provider} played ${okPlayedMs / 1000}s confirmed; automatic refresh available again")
        refreshedOnce = false
        okPlayedMs = -1L
    }

    /** (playStartedAt, row id, position) when a row with no TMDB runtime was first seen playing. */
    private var unknownMark: Triple<Long, String, Long>? = null

    /**
     * A `play` event, queued on disk and sent to POST /api/events (docs/api/events.md).
     * The audio evidence is what the tracks or the PMT said ([discoveredAudio]), not the
     * language asked for: langOk is null when no track was read. Never blocks.
     */
    private fun report(s: Source, ok: Boolean, reason: String?) {
        val r = request ?: return
        val now = System.currentTimeMillis()
        val want = languageTrial ?: desiredAudio()
        val heard = fileAudio[s.id]?.takeIf { it.isNotEmpty() } ?: discoveredAudio[s.id].orEmpty()
        // Counts belong to the row playing now; a report for another row has none.
        val stalls = if (current?.id == s.id) stallMeter.snapshot(now) else StallMeter.Counts(0, 0, 0)
        // Main-thread freezes since Play (FreezeWatch); none adds nothing to the event.
        val freeze = FreezeWatch.meter.since(if (requestedAt > 0) requestedAt else now)
        val rep = PlaybackReport(
            type = if (r.type == "tv") "tv" else "movie", tmdbId = r.id, season = r.season, episode = r.episode,
            provider = s.provider, ok = ok,
            // A direct failure before the frame is not host evidence for other viewers (DirectRoute.reportReason).
            reason = DirectRoute.reportReason(reason, DirectRoute.isDirect(s), framed = current?.id != s.id || framedThisPlay)?.take(60),
            startupMs = if (playStartedAt > 0) now - playStartedAt else 0,
            waitMs = if (requestedAt > 0) now - requestedAt else 0,
            stallCount = stalls.stalls, stallMs = stalls.stallMs, recoveryCount = stalls.recoveries,
            mediaUrl = DirectRoute.proxyOf(s).url,
            device = if (Device.isTv(getApplication<Application>())) "tv" else "mobile",
            wantLang = want, heardLangs = heard, langOk = com.chitram.app.data.DeviceEvents.langOk(want, heard),
            connection = connectionKind(),
            resolvePath = if (s.onDevice != null) "device" else "server",
            playId = playId,
            freezes = freeze.count, freezeMs = freeze.worstMs, freezeAt = freeze.where,
        )
        if (ok) {
            g.api.reportPlayback(rep)
            if (s.onDevice != null) reportHeal(s, r)
            reportRepair(s, r)
            return
        }
        // A row from a repaired resolve failed: it counts only as evidence about the paths (RepairBook.playFailureCounts).
        g.repairs.playFailed(s, reason, framed = current?.id != s.id || framedThisPlay, requestedAt = requestedAt)
        sendFailure(rep)
    }

    /** Every failure report goes through here: one row (provider + file) is reported once per play. */
    private fun sendFailure(rep: PlaybackReport) {
        if (reportedFailures.first(PlayPolicy.failureKey(rep.provider, rep.mediaUrl))) g.api.reportPlayback(rep)
    }


    /** `wifi`, `cellular`, `ethernet`, or null when unknown. */
    private fun connectionKind(): String? = try {
        val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
        when {
            caps == null -> null
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            else -> null
        }
    } catch (_: Exception) { null }

    /**
     * One `provider` event per on-device resolve (events.md item 5): rows found and time
     * spent. A cancelled resolve (the viewer left) says nothing about the provider.
     */
    private fun reportProvider(name: String, t0: Long, result: Result<List<Source>>, out: com.chitram.app.resolve.OnDeviceResolver.Outcome? = null) {
        val r = request ?: return
        val (outcome, note) = launchOutcome(out, result) ?: return
        val rows = result.getOrNull()?.size ?: 0
        g.api.queueEvent(com.chitram.app.data.DeviceEvents.provider(
            name, outcome, ms = System.currentTimeMillis() - t0, rows = rows, note = note,
            type = r.type, tmdb = r.id, id = com.chitram.app.data.DeviceEvents.newId(), at = System.currentTimeMillis(),
            drops = com.chitram.app.resolve.DropBook.take(name),
            fail = out?.fail,
        ))
    }

    /** A viewer-tapped provider check: its `provider` event, with the resolver's own reason or drift. */
    private fun reportOutcome(name: String, t0: Long, out: com.chitram.app.resolve.OnDeviceResolver.Outcome, rows: Int, r: PlayRequest) {
        val (outcome, note) = providerOutcome(out, rows)
        g.api.queueEvent(com.chitram.app.data.DeviceEvents.provider(
            name, outcome, ms = System.currentTimeMillis() - t0, rows = rows, note = note,
            type = r.type, tmdb = r.id, id = com.chitram.app.data.DeviceEvents.newId(), at = System.currentTimeMillis(),
            drops = com.chitram.app.resolve.DropBook.take(name),
            fail = out.fail,
        ))
    }

    /**
     * A host heal hint after a good on-device play (events.md `heal`): the host the engine healed
     * this row's record to on this device (OnDeviceResolver.healedHost). Sent once per host per
     * process; the server adopts it only after its own title proof.
     */
    private fun reportHeal(s: Source, r: PlayRequest) {
        val provider = s.provider.lowercase()
        val host = g.onDevice.healedHost(provider) ?: return
        if (!healsSent.add("$provider|$host")) return
        g.api.queueEvent(com.chitram.app.data.DeviceEvents.heal(provider, host, proofTitle = r.id, id = com.chitram.app.data.DeviceEvents.newId(), at = System.currentTimeMillis()))
    }

    /**
     * Client self-heal spec 2.5: a confirmed play of a row resolved with a local path repair
     * proves it; the first proof queues the spec 3.1 `heal` event (once per install).
     */
    private fun reportRepair(s: Source, r: PlayRequest) {
        if (s.repairId == null) return
        val report = g.resolveConfig.current().deviceRepair.report
        g.repairs.playOk(s, r.id, report, com.chitram.app.data.DeviceEvents.newId(), System.currentTimeMillis())?.let { g.api.queueEvent(it) }
    }

    // ---- Offline (U8, web Player.jsx offline banner) -------------------------

    private fun isOffline(): Boolean = NetState.offline(cm)

    private fun goOffline() {
        if (offline) return
        offline = true
        // No donor check offline: every try would fail and blame the servers.
        runEffects(journey.offline())
        resumeOnReturn = player.playWhenReady
        player.pause()
        if (!framed) switching = false
        notice = OFFLINE_TEXT
        android.util.Log.i("Chitram", "[offline] paused ${current?.provider ?: "resolve"}")
    }

    /** A device re-resolve found nothing because the device is offline: wait, do not fail over. */
    private fun resolveMissOffline(s: Source, pos: Long) {
        android.util.Log.i("Chitram", "[offline] ${s.provider}: re-resolve found nothing while offline, waiting")
        pendingResolveMs = pos
        goOffline()
    }

    private fun backOnline() {
        offline = false
        notice = ""
        android.util.Log.i("Chitram", "[offline] back online")
        pendingResolveMs?.let { ms -> pendingResolveMs = null; resolve(refresh = false, keepProvider = null, startMs = ms); return }
        val phaseName = when (phase) { Phase.Playing -> "playing"; is Phase.Failed -> "failed"; else -> "other" }
        if (!FailPolicy.backOnlineRetries(phaseName, failedWhileOffline)) return
        if (phase is Phase.Failed) {
            // Reached "Every source failed" offline: nothing was the servers' fault. Fresh start, same spot.
            failedWhileOffline = false
            android.util.Log.i("Chitram", "[offline] back online after offline failure, re-resolving at ${failedAtMs}ms")
            tried.clear()
            refreshedOnce = false
            resetStart()
            resolve(refresh = LoadingModel.retryPlan(failed = true).refresh, keepProvider = null, startMs = failedAtMs)
            return
        }
        stallSwitch.reset()
        playStartedAt = System.currentTimeMillis()
        if (player.playerError != null || player.playbackState == Player.STATE_IDLE) player.prepare()
        if (resumeOnReturn) player.play()
    }

    /**
     * Telugu first: a master lists many audio renditions (mapple: 14, castle-demux: 5).
     * If the player did not land on the preferred language, select it once. Backend
     * rows too (A8): the VM lists Hindi first on Castle.
     */
    private fun pickPreferredAudio(t: Tracks) {
        val s = current ?: return
        if (audioPickedFor == s.id) return
        val audio = t.groups.filter { it.type == C.TRACK_TYPE_AUDIO }
        if (audio.isEmpty()) return
        audioPickedFor = s.id
        val tagsOnly = current?.audioTagsOnly == true
        // Every supported track; the first language of the viewer's order that any
        // track is in wins (2026-12-20: te,ta,hi on a hi+ta row played the Hindi
        // DEFAULT). Within it the most channels the device plays (AudioChoice.best).
        val all = audio.flatMapIndexed { gi, gr ->
            (0 until gr.length).filter { gr.isTrackSupported(it) }.map { gi to it }
        }
        val tracks = AudioChoice.firstInOrder(audioOrder(), all) { (gi, i), want ->
            val f = audio[gi].getTrackFormat(i)
            Ranking.trackMatches(f.language, if (tagsOnly) null else f.label, want)
        }.map { (gi, i) -> AudioChoice.Track(gi, i, audio[gi].getTrackFormat(i).channelCount, audio[gi].isTrackSelected(i)) }
        if (tracks.isEmpty()) return
        val app = getApplication<Application>()
        val best = AudioChoice.best(tracks, AudioChoice.deviceMaxChannels(app, Device.isTv(app))) ?: return
        if (best.selected) return
        val gr = audio[best.group]
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setOverrideForType(TrackSelectionOverride(gr.mediaTrackGroup, best.index)).build()
        android.util.Log.i("Chitram", "audio: picked ${gr.getTrackFormat(best.index).language} ${best.channels}ch on ${s.provider}")
    }

    /**
     * "Audio but no picture" guard (web useNoPictureGuard): if the clock moves 3s
     * for 6s while no video frame has rendered, the device cannot show this
     * stream, so move to the next one.
     */
    private fun startNoPictureGuard(s: Source) {
        guardJob?.cancel()
        guardJob = viewModelScope.launch {
            var basePos = -1L
            var movingSince = 0L
            var lastFrames = -1
            while (isActive) {
                delay(1000)
                if (current !== s) return@launch
                if (!player.isPlaying) { movingSince = 0; continue }
                val counters = player.videoDecoderCounters?.also { it.ensureUpdated() }
                val frames = counters?.renderedOutputBufferCount ?: 0
                // A picture is playing once frames keep coming. One forced first frame
                // followed by none (Fire TV 1.2.19: decoder flushed, 0 fps) is still no picture.
                if (frames >= PICTURE_FRAMES) return@launch
                if (frames != lastFrames) { lastFrames = frames; basePos = -1; movingSince = 0; continue }
                val p = player.currentPosition
                if (basePos < 0) { basePos = p; continue }
                if (p - basePos <= 500) { movingSince = 0; continue }
                if (movingSince == 0L) movingSince = System.currentTimeMillis()
                if (p - basePos >= 3000 && System.currentTimeMillis() - movingSince >= 6000) {
                    failover("no picture", p, LoadingModel.Reason.UNSUPPORTED)
                    return@launch
                }
            }
        }
    }

    /** The following episode, crossing into the next season; null for a film or the last one. */
    val nextEpisode: PlayRequest?
        get() {
            val r = request ?: return null
            if (r.type != "tv" || r.season == 0) return null
            val count = r.seasons.firstOrNull { it.number == r.season }?.episodes ?: 0
            return when {
                // Runtime unknown for the next episode: no runtime check (web treats unknown the same).
                count == 0 || r.episode < count -> r.copy(episode = r.episode + 1, epTitle = null, fromStart = false, runtimeMin = null)
                r.seasons.any { it.number == r.season + 1 } -> r.copy(season = r.season + 1, episode = 1, epTitle = null, fromStart = false, runtimeMin = null)
                else -> null
            }
        }

    /** End of an episode: offer the next one with a countdown (web NextUp). */
    private fun onEnded() {
        saveProgress()
        nextUp = nextEpisode
    }

    fun dismissNext() { nextUp = null }

    fun saveProgress() {
        val r = request ?: return
        val d = player.duration
        if (d <= 0 || current == null) return
        g.progress.save(Progress(r.type, r.id, r.season, r.episode, player.currentPosition, d, title = r.title, poster = r.poster, backdrop = r.backdrop, epTitle = r.epTitle, overview = r.overview))
    }

    /** Leaving the player: keep progress, free the decoders (the stick has few). */
    fun leave() {
        saveProgress()
        HostHold.release()
        runEffects(journey.drop())
        resolveJob?.cancel()
        raceRun?.cancel(); raceRun = null
        g.playlists.segments.clear()
        lateJobs.forEach { it.cancel() }
        deviceJobs.forEach { it.cancel() }
        deviceBg?.cancel()
        vmJob?.cancel()
        fullJob?.cancel(); tagJob?.cancel(); endFullWait()
        capJob?.cancel()
        guardJob?.cancel()
        subsJob?.cancel()
        extJob?.cancel()
        refreshJob?.cancel()
        refreshModel = RefreshModel()
        pendingResolveMs = null
        failedWhileOffline = false
        offline = false
        switching = false
        player.stop()
        player.clearMediaItems()
        com.chitram.app.engine.InlinePlaylists.hold(emptyList())
        request = null
        current = null
        sources = emptyList()
        sourcesFor = null
        nextUp = null
        notice = ""
        clearLoading()
        // The next card's clock and health start clean: no "Still finding" or service-down from this play.
        healthJob?.cancel()
        healthFailed = false
        playAt = System.currentTimeMillis()
        phase = Phase.Resolving
    }

    /**
     * Search phase: re-ask the server without refresh and keep the on-device
     * resolves running. End card: a fresh start with a full refresh.
     */
    fun retry() {
        val r = request ?: return
        val plan = LoadingModel.retryPlan(failed = phase is Phase.Failed)
        if (plan.keepDevice && phase == Phase.Resolving) {
            resolve(refresh = plan.refresh, keepProvider = null, startMs = resolveStartMs, reuseDevice = true)
            return
        }
        tried.clear()
        refreshedOnce = false
        resetStart()
        resolve(refresh = plan.refresh, keepProvider = null, startMs = g.progress.resumeMs(r.type, r.id, r.season, r.episode))
    }

    // ---- Loading screen state ------------------------------------------------

    /** The last /api/health probe of this play failed (LoadingModel SERVICE_DOWN). */
    private var healthFailed by mutableStateOf(false)
    private var healthJob: Job? = null

    /**
     * web useResolve SERVICE_PROBE: SERVICE_PROBE_AFTER_MS after Play with no list yet,
     * ask /api/health; while it fails, ask again every SERVICE_PROBE_EVERY_MS. Stops
     * once the list is ready, the probe passes, or another play starts.
     */
    private fun startHealthProbe() {
        healthJob?.cancel()
        healthFailed = false
        val r = request
        healthJob = viewModelScope.launch {
            delay(LoadingModel.SERVICE_PROBE_AFTER_MS)
            while (request == r && !listReady && phase !is Phase.Failed) {
                val up = g.api.health()
                if (request != r) return@launch
                if (healthFailed != !up) android.util.Log.i("Chitram", "[health] /api/health ${if (up) "ok" else "failed"} ${System.currentTimeMillis() - playAt}ms after Play")
                healthFailed = !up
                if (up) return@launch
                delay(LoadingModel.SERVICE_PROBE_EVERY_MS)
            }
        }
    }

    private fun resetStart() {
        startHealthProbe()
        playAt = System.currentTimeMillis()
        clearLoading()
    }

    /**
     * The loading card's state from the last play. Fire TV 1.2.98: PlayerScreen draws the
     * card once before start() runs, and leave() kept these, so a new play first read
     * "VidBolt 1 didn't start. Trying CastleTV. 3 of 3 tried" from the play before.
     */
    private fun clearLoading() {
        framed = false
        switching = false
        attempts = emptyList()
        checks = emptyList()
        listReady = false
        firstListSize = 0
        labels = emptyMap()
    }

    /** [Ranking.sharedTeluguMasters] lines already logged this screen. */
    private val sharedLogged = HashSet<String>()

    /**
     * [loadedFor]: the request a newly loaded list belongs to, captured when its job
     * started. Null = the list on screen re-applied (tags, audio, a refused mark): its
     * label is kept. A job of an older request writes nothing (ThumbBorrow.write).
     */
    private fun putSources(list: List<Source>, loadedFor: PlayRequest? = null) =
        applyPrepared(SourceJoin.prepare(list, snap()), loadedFor)

    private fun snap() = SourceJoin.Snap(sources, labels, HashMap(discoveredAudio), HashSet(muxedIds), rankCtx ?: Triple(g.prefs.preferredAudio(), null, false))

    private fun applyPrepared(p: SourceJoin.Prepared, loadedFor: PlayRequest? = null) {
        val w = ThumbBorrow.write(sourcesFor, loadedFor, request)
        if (!w.ok) return
        sources = p.sources
        sourcesFor = w.stamp
        // Gap 9.10: two providers calling one master "Telugu" is logged for review; no tag changes.
        p.sharedLines.filter { sharedLogged.add(it) }.forEach { android.util.Log.i("Chitram", it) }
        labels = p.labels
    }

    /** Joins in arrival order, ranked off Main (SourceJoin; TV froze 5.3 s on the ?full=1 merge). */
    private val joins = SourceJoin.Ordered<SourceJoin.Snap>()

    /**
     * Rows joining the list: [change] (merge, rank) and putSources' labelling run on
     * Dispatchers.Default from the newest list; Main only assigns the result. Null when
     * the request ended meanwhile (Back, another title): nothing is applied.
     */
    private suspend fun <T> joinSources(r: PlayRequest, change: (List<Source>) -> Pair<List<Source>, T>): T? =
        joins.run(read = ::snap, same = SourceJoin::same, alive = { request == r },
            compute = { s -> val (list, extra) = change(s.sources); SourceJoin.prepare(list, s) to extra },
            apply = { applyPrepared(it.first, loadedFor = r) })?.second

    private fun recordAudio(t: Tracks) {
        if (pairedAudio != null) return
        val source = current ?: return
        // A muxed row: the player sees one AAC slot (the swapped-in track), so the file's
        // PMT tags name its languages. Not read yet: leave the row as the server gave it.
        if (TsAudioSwap.wanted(source)) {
            val file = muxSwap?.languages ?: return
            discoveredAudio[source.id] = file
            fileAudio[source.id] = file
            muxedIds += source.id
            current = source.copy(languages = file)
            putSources(sources)
            val wanted = languageTrial
            if (wanted != null && file.none { Ranking.sameLanguage(it, wanted) }) viewModelScope.launch {
                if (current?.id == source.id && languageTrial == wanted) failover("$wanted audio missing", player.currentPosition.coerceAtLeast(0), missingLang = wanted)
            }
            return
        }
        // One-language master (oneAudioLanguage): the file's languages are the master's, not the one loaded.
        val master = inMaster(source)
        // A muxed row lists two or more languages (TsAudioSwap.wanted), so it never reaches this guard.
        if (loneTagUnproven(source.languages, master, t.groups, languageTrial ?: desiredAudio())) { fileAudio.remove(source.id); return }
        fileAudio[source.id] = fileLanguages(t.groups, tagsOnly = current?.audioTagsOnly == true).plus(master).distinctBy { Ranking.canonLang(it) ?: it.lowercase() }
        val loaded = t.groups.filter { it.type == C.TRACK_TYPE_AUDIO }.flatMap { group ->
            (0 until group.length).filter { group.isTrackSupported(it) }.mapNotNull { i ->
                val f = group.getTrackFormat(i)
                Ranking.trackLanguage(f.language, if (current?.audioTagsOnly == true) null else f.label)
            }
        }.filter(AudioChoice::knownLanguage).distinctBy { it.lowercase() }
        val known = if (master.isEmpty()) loaded else (loaded + master).filter(AudioChoice::knownLanguage).distinctBy { Ranking.canonLang(it) ?: it.lowercase() }
        if (known.isEmpty()) return
        discoveredAudio[source.id] = known
        current = source.copy(languages = known, audioLanguages = known, selectableAudio = known.size > 1)
        putSources(sources)
        val wanted = languageTrial
        if (wanted != null && known.none { Ranking.sameLanguage(it, wanted) }) viewModelScope.launch {
            if (current?.id == source.id && languageTrial == wanted) failover("$wanted audio missing", player.currentPosition.coerceAtLeast(0), missingLang = wanted)
        }
    }

    private fun label(s: Source): String = labels[s.id] ?: LoadingModel.displayName(s)

    /** Close the open attempt, if any. A frame or a failure ends a viewer-asked switch. */
    private fun endAttempt(state: LoadingModel.RowState, reason: String?) {
        if (state == LoadingModel.RowState.PLAYING || state == LoadingModel.RowState.FAILED) switching = false
        val last = attempts.lastOrNull() ?: return
        if (last.endedAt != null) return
        attempts = attempts.dropLast(1) + last.copy(endedAt = System.currentTimeMillis(), state = state, reason = reason)
    }

    private fun markFramed() {
        if (phase != Phase.Playing) return
        endAttempt(LoadingModel.RowState.PLAYING, null)
        framed = true
    }

    private fun endCheck(id: String, found: Int) {
        checks = checks.map { if (it.id == id && it.endedAt == null) it.copy(endedAt = System.currentTimeMillis(), found = found) else it }
    }

    fun loadingView(now: Long): LoadingModel.View = LoadingModel.view(LoadingModel.Input(
        now = now, playAt = playAt, title = request?.title ?: "", preferred = g.prefs.preferredAudio(),
        sources = if (listReady || phase is Phase.Failed) sources else null, labels = labels, firstListSize = firstListSize,
        attempts = attempts, checks = checks, framed = framed, failed = phase is Phase.Failed,
        failMessage = (phase as? Phase.Failed)?.message ?: "",
        switching = switching,
        waitingMore = waitingMore,
        serviceDown = serviceDownNow(
            healthFailed,
            deviceDone = (deviceJobs + listOfNotNull(deviceLate)).all { it.isCompleted },
            deviceRows = sources.count { it.onDevice != null },
        ),
    ))

    /** A viewer pick: the open row was left, not failed, and the switch is in flight. */
    private fun beginAskedSwitch() {
        endAttempt(LoadingModel.RowState.LEFT, null)
        switching = true
    }

    /** A Details row: play that source now (same path as the Server menu). */
    fun playSource(id: String) = choose("src:$id")

    /**
     * Cast to TV: pauses here and returns what to hand Web Video Caster, or null
     * when nothing is playing. WVC takes no start position, so the TV starts at 0.
     *
     * P23 (owner 2026-11-22: no manual step): after the launch a watch follows
     * what the receiver fetches. A refused stream re-casts the next source on
     * its own (CastWatch.Chain: H.264 first after an HEVC refusal, then Telugu,
     * then the listed order), at most 3 rows per tap.
     */
    suspend fun castSpec(): WvcCast.Spec? {
        // Never the donor alone: a fused pair casts its fused master (current); an
        // on-device merge (Task 6) casts the picture row, since the TV cannot merge.
        val playing = current ?: return null
        val r = request ?: return null
        player.pause()
        saveProgress()
        castJob?.cancel()
        // A device row with a VM backup casts the backup: cast-ready, no headers, no phone in the path (StartRace.castRows).
        val (castList, castNow) = StartRace.castRows(sources, playing, backups)
        if (castNow.id != playing.id) android.util.Log.i("Chitram", "[cast] ${playing.provider}: casting its vm backup ${castNow.id}")
        val chain = CastWatch.Chain(castList, castMemory)
        val s = chain.first(castNow)
        if (s.id != castNow.id) android.util.Log.i("Chitram", "[cast] receiver ${castMemory.lastReceiver} refused HEVC before: casting ${s.provider} ${s.id} in place of ${castNow.provider}")
        val first = prepareCast(s, r) ?: return null
        startCastWatch(chain, r, first)
        return first.spec
    }

    /** One cast launch: what WVC gets, the route, and how to read what the receiver fetched. */
    private class CastLaunch(val row: Source, val spec: WvcCast.Spec, val via: String, val seen: (suspend () -> CastWatch.Seen?)?)

    private val castMemory by lazy { CastWatch.Memory(com.chitram.app.data.PrefsKeyValue(getApplication(), "cast")) }
    private var castJob: Job? = null
    /** A re-cast launched while the app was in the background (Android may block that start): sent again on resume. */
    @Volatile private var pendingRecast: WvcCast.Spec? = null

    private suspend fun prepareCast(s: Source, r: PlayRequest): CastLaunch? = withContext(Dispatchers.IO) {
        val app = getApplication<Application>()
        val token = java.security.SecureRandom().let { rnd -> ByteArray(10).also(rnd::nextBytes) }.joinToString("") { "%02x".format(it) }
        // P23: a MultiMovies DASH row casts HLS (the VM route, else the phone's LAN pages).
        val route = DashCast.route(s, Api.VM, g.api.vmUp, token) { url -> castProbe(url) }
        when (route) {
            is DashCast.Route.Vm -> {
                CastProxy.stop(app)
                val watchUrl = "${Api.VM}/mm/hls/cast/$token"
                return@withContext CastLaunch(s, WvcCast.spec(s, r, castUrl = route.url), "vm") { vmSeen(watchUrl) }
            }
            DashCast.Route.Lan -> {
                val url = try { CastProxy.startDash(app, s, g.api.client) } catch (e: Exception) {
                    android.util.Log.w("Chitram", "[lanproxy] dash start failed: ${e.javaClass.simpleName}: ${e.message}"); null
                }
                if (url != null) return@withContext CastLaunch(s, WvcCast.spec(s, r, castUrl = url), "lan") { CastProxy.seen }
                // No Wi-Fi address or MPD unreadable: the VM route anyway (WVC cannot open a DASH type).
                DashCast.vmMasterUrl(Api.VM, s.url, DashCast.rowLanguage(s), token)?.let { url ->
                    return@withContext CastLaunch(s, WvcCast.spec(s, r, castUrl = url), "vm") { vmSeen("${Api.VM}/mm/hls/cast/$token") }
                }
            }
            null -> Unit
        }
        // C5: an on-device row goes through the phone's LAN proxy (headers + token added here).
        val lan = if (s.onDevice == null) null else try { CastProxy.start(app, s, g.api.client,
            AudioChoice.firstCarried(AudioChoice.order(g.prefs.preferredAudio(), g.prefs.langs()), AudioChoice.languages(s)) ?: g.prefs.preferredAudio()) } catch (e: Exception) {
            android.util.Log.w("Chitram", "[lanproxy] start failed: ${e.javaClass.simpleName}: ${e.message}"); null
        }
        if (s.onDevice == null) CastProxy.stop(app)
        val spec = WvcCast.spec(s, r, lan)
        // A device playlist opens only inside this app: with no LAN route there is no cast (as a DASH row with no route).
        if (!WvcCast.sendable(spec)) {
            android.util.Log.w("Chitram", "[lanproxy] no Wi-Fi address, cannot cast ${s.provider}: its playlist is on this phone only")
            return@withContext null
        }
        CastLaunch(s, spec, if (lan != null) "lan" else "direct", if (lan != null) ({ CastProxy.seen }) else null)
    }

    /** The VM route's master answers 200 (it also warms the VM's MPD and init cache). */
    private fun castProbe(url: String): Boolean {
        val c = g.api.client.newBuilder().callTimeout(DashCast.PROBE_TIMEOUT_MS, java.util.concurrent.TimeUnit.MILLISECONDS).build()
        return c.newCall(okhttp3.Request.Builder().url(url).build()).execute().use { it.isSuccessful }
    }

    private fun vmSeen(url: String): CastWatch.Seen? = try {
        g.api.client.newCall(okhttp3.Request.Builder().url(url).header("Cache-Control", "no-store").build()).execute().use { res ->
            if (!res.isSuccessful) return null
            val o = kotlinx.serialization.json.Json.parseToJsonElement(res.body?.string().orEmpty()) as? kotlinx.serialization.json.JsonObject ?: return null
            fun long(k: String) = (o[k] as? kotlinx.serialization.json.JsonPrimitive)?.content?.toLongOrNull()
            CastWatch.Seen(long("master"), long("video"), (o["receiver"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content)
        }
    } catch (_: Exception) { null }

    private fun startCastWatch(chain: CastWatch.Chain, r: PlayRequest, first: CastLaunch) {
        val app = getApplication<Application>()
        pendingRecast = null
        if (first.seen == null) {
            // Backend VM rows (m3u8-proxy) and direct casts: nothing to observe.
            android.util.Log.i("Chitram", CastWatch.logLine(first.row, first.via, CastWatch.Verdict.UNKNOWN))
            return
        }
        CastProxy.beginWatch(app)
        CastProxy.onStopped = { castJob?.cancel() }
        castJob = viewModelScope.launch {
            try {
                var cur = first
                while (isActive) {
                    val started = System.currentTimeMillis()
                    var seen = CastWatch.Seen()
                    var v = CastWatch.Verdict.PENDING
                    while (isActive && v == CastWatch.Verdict.PENDING) {
                        delay(CastWatch.POLL_MS)
                        seen = withContext(Dispatchers.IO) { cur.seen?.invoke() } ?: seen
                        v = CastWatch.verdict(seen, started, System.currentTimeMillis())
                        // The receiver has the re-cast: nothing to send again on resume.
                        if (seen.master != null) pendingRecast = null
                    }
                    android.util.Log.i("Chitram", CastWatch.logLine(cur.row, cur.via, v))
                    if (v == CastWatch.Verdict.OK) { pendingRecast = null; castMemory.saw(seen.receiver) }
                    if (v != CastWatch.Verdict.FAIL) return@launch
                    val next = chain.onFail(cur.row, seen.receiver) ?: run {
                        android.util.Log.i("Chitram", "[cast] no next source to re-cast after ${cur.row.provider}")
                        return@launch
                    }
                    cur = prepareCast(next, r) ?: return@launch
                    if (cur.seen == null) {
                        android.util.Log.i("Chitram", CastWatch.logLine(cur.row, cur.via, CastWatch.Verdict.UNKNOWN))
                    }
                    android.util.Log.i("Chitram", "[cast] re-cast ${next.provider} ${next.id} via=${cur.via}")
                    pendingRecast = cur.spec
                    WvcCast.open(app, cur.spec)
                    if (cur.seen == null) return@launch
                }
            } finally {
                CastProxy.endWatch(app)
            }
        }
    }

    /**
     * The player screen is back in front. Android may block a re-cast started
     * from the background; if one is still unconfirmed, send it again now.
     */
    fun onUiResumed() {
        val spec = pendingRecast ?: return
        pendingRecast = null
        android.util.Log.i("Chitram", "[cast] re-cast sent again on resume")
        WvcCast.open(getApplication(), spec)
    }

    fun play() { if (player.playbackState == Player.STATE_ENDED) player.seekTo(0); player.play() }
    fun pause() { player.pause() }
    fun togglePlay() { if (player.isPlaying) pause() else play() }
    /**
     * The playing row's media for the seek-preview decoder (FrameGrabber): the same
     * headers, token and timeouts as [sourceFor], but no TS audio swap, no playlist
     * cache and no transfer listener, so preview bytes never count as the main
     * play's progress. Its master has no audio or subtitle renditions (PreviewMaster).
     * Only for rows SeekPreviewRules.grabbable allows (direct).
     */
    fun previewSourceFor(s: Source): androidx.media3.exoplayer.source.MediaSource {
        val item = MediaItem.Builder().setUri(s.url).apply { PlayPolicy.mimeFor(s)?.let { setMimeType(it) } }.build()
        val client = StreamInterceptor.playerClient(g.api.client, s.headers, s.segmentToken, PlayPolicy.connectTimeoutMs(s),
            signedFrom = StreamInterceptor.signedFrom(s), readMs = PlayPolicy.segmentTimeoutMs(s), provider = s.provider)
            // Outermost, so it sees the master as the row's interceptors return it: video only (PreviewMaster).
            .newBuilder().apply { interceptors().add(0, PreviewMaster.interceptor(s.url)) }.build()
        return DefaultMediaSourceFactory(OkHttpDataSource.Factory(client)).createMediaSource(item)
    }

    /** The main play's HLS segment length (target duration), 0 when unknown. */
    fun segmentMs(): Long = runCatching {
        (player.currentManifest as? androidx.media3.exoplayer.hls.HlsManifest)?.mediaPlaylist?.targetDurationUs?.div(1000) ?: 0L
    }.getOrDefault(0L)

    fun seekTo(ms: Long) { player.seekTo(ms.coerceIn(0, if (player.duration > 0) player.duration else Long.MAX_VALUE)); positionMs = player.currentPosition }
    fun seekBy(ms: Long) { player.seekTo((player.currentPosition + ms).coerceIn(0, if (player.duration > 0) player.duration else Long.MAX_VALUE)); positionMs = player.currentPosition }

    // ---- Menus ---------------------------------------------------------------

    fun serverItems(provider: String? = null, now: Long = System.currentTimeMillis()): List<MenuItem> {
        // While refreshing, the old rows stay in place, dimmed, until the new list replaces them in one update.
        val dim = refreshModel.running
        // Three language names, then "+N" (LanguageSummary); TalkBack gets every language (a11y).
        val lead = audioLabel()
        val preferred = g.prefs.preferredAudio()
        val order = AudioChoice.order(null, g.prefs.langs())
        fun summary(languages: List<String>) = LanguageSummary.of(languages, lead, preferred, order)
        if (provider == null) return listOf(refreshItem(now)) + MenuPresentation.providers(sources).map { rows ->
            val name = com.chitram.app.data.ProviderFamilies.group(rows.first())
            val langs = summary(MenuPresentation.summaryLanguages(rows))
            MenuItem("group:$name", name, listOf(streamCount(rows.size), langs.displayText).filter { it.isNotEmpty() }.joinToString(" · "), rows.any { it.id == current?.id }, dim = dim, a11y = langs.label)
        } + if (com.chitram.app.data.ProviderRecords.on("netmirror") && sources.none { it.provider.equals("netmirror", true) }) listOf(MenuItem("group:NetMirror", com.chitram.app.data.ProviderRecords.label("netmirror") ?: "NetMirror", "Check streams on demand")) else emptyList()
        val rows = Ranking.menuOrder(sources.filter { com.chitram.app.data.ProviderFamilies.group(it).equals(provider, true) })
        // Owner: nested rows of one provider are told apart by a short host tag (ServerTag).
        val tags = ServerTag.tags(rows)
        // Said once, as the list's header, not on every row: the long row wrapped (Leo, 2026-12-24).
        val pending = if (rows.any { it.incomplete }) "More streams pending" else ""
        return rows.map { source ->
            val langs = summary(MenuPresentation.languages(listOf(source)))
            val languages = langs.displayText.ifEmpty { "Unknown audio" }
            val quality = Ranking.height(source).takeIf { it > 0 }?.let { "${it}p" } ?: source.quality
            val detail = listOfNotNull(source.netmirrorCatalog, quality, languages, tags[source.id],
                if (source.unsupported) "Not supported here" else null).joinToString(" · ")
            MenuItem("src:${source.id}", com.chitram.app.data.ProviderFamilies.label(source) ?: label(source), detail, source.id == current?.id, source.unsupported || dim,
                group = pending, a11y = langs.label)
        }
    }

    /** On-device provider name whose Check is running, or null. */
    var checking by mutableStateOf<String?>(null); private set
    /** Result of the last Check per on-device provider name, shown on its Check row. */
    val checkNotes = androidx.compose.runtime.mutableStateMapOf<String, String>()
    val netmirrorNote: String? get() = checkNotes[com.chitram.app.resolve.OnDeviceResolver.NETMIRROR]
    fun checkNetmirror() = checkProvider(com.chitram.app.resolve.OnDeviceResolver.NETMIRROR)
    /** 1.2.67: Check for any on-device provider (a row group or its name); the note says the real reason. */
    fun checkProvider(provider: String) {
        val r = request ?: return
        val name = com.chitram.app.resolve.OnDeviceResolver.nameFor(provider) ?: return
        if (checking != null) return
        checking = name
        checkNotes.remove(name)
        viewModelScope.launch {
            val t0 = System.currentTimeMillis()
            try {
                val (rows, note) = providerCheck(name, onOutcome = { out, n -> reportOutcome(name, t0, out, n, r) }) { withContext(com.chitram.app.resolve.UserTap() + Dispatchers.Default) { g.onDevice.resolveAll(name, r.type, r.id, r.season, r.episode, g.codecs, desiredAudio(), fresh = true, title = r.title) } }
                android.util.Log.i("Chitram", "[$name] check: ${rows.size} rows, note=$note")
                if (request == r) putSources(Ranking.merge(sources, rows, desiredAudio(), null), loadedFor = r)
                // A cached answer comes back in ~100ms; keep "Checking sources…" up long enough to read.
                delay((600 - (System.currentTimeMillis() - t0)).coerceAtLeast(0))
                if (request == r) checkNotes[name] = note
            } finally { checking = null }
        }
    }

    // ---- Refresh sources (RefreshModel) -----------------------------------------

    /** The "Refresh sources" control: source list top row and the failure card. */
    var refreshModel by mutableStateOf(RefreshModel()); private set
    private var refreshJob: Job? = null

    /**
     * On demand: every kept row of this title is dropped, every provider and the
     * VM (refresh=1) asked anew, and the new rows replace the list in one update.
     * What plays keeps playing; only a source that already failed (failure card)
     * gives way to the best new row. One per title per 30 s.
     */
    fun refreshSources() {
        val r = request ?: return
        if (refreshModel.running) return
        val now = System.currentTimeMillis()
        val readyAt = g.refresh.readyAt(r.type, r.id, r.season, r.episode)
        if (readyAt > now) { refreshModel = refreshModel.blocked(now, readyAt); return }
        refreshModel = refreshModel.start(now, now + com.chitram.app.resolve.SourceRefresh.COOLDOWN_MS)
        val before = sources.map { it.url }.toSet()
        val preferred = g.prefs.preferredAudio()
        refreshJob = viewModelScope.launch {
            val res = try {
                g.refresh.run(r.type, r.id, r.season, r.episode, g.codecs, preferred, r.title, r.originalLang,
                    also = sources.mapNotNull { it.onDevice }, onProvider = { n, c -> if (request == r) refreshModel = refreshModel.answered(n, c) })
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                null
            }
            if (request != r) return@launch
            val t = System.currentTimeMillis()
            when (res) {
                is com.chitram.app.resolve.SourceRefresh.Throttled -> refreshModel = refreshModel.blocked(t, res.readyAt)
                null -> refreshModel = refreshModel.finish(t, RefreshModel.Copy.FAILED)
                is com.chitram.app.resolve.SourceRefresh.Done -> applyRefresh(r, res, before, preferred)
            }
        }
    }

    private fun applyRefresh(r: PlayRequest, res: com.chitram.app.resolve.SourceRefresh.Done, before: Set<String>, preferred: String) {
        val t = System.currentTimeMillis()
        val saved = g.lastProvider.get(r.type, r.id, r.season, r.episode)
        val pin = saved?.provider
        val manual = saved?.manual == true
        val vmRows = res.vm?.let { Ranking.fromResponse(it, preferred, g.codecs, pin, manual = manual) }.orEmpty()
        val lead = StartRace.deviceLeads(vmRows, res.device, runtimeMin = r.runtimeMin)
        val errored = phase is Phase.Failed
        // The playing row stays in the list (selected) even when the new answer lacks it; nothing switches.
        val plan = RefreshModel.apply(Ranking.merge(lead.vm, lead.device, preferred, pin, manual), res.failed, current, errored) { l, cur -> Ranking.merge(l, listOf(cur), preferred, pin, manual) }
        val list = plan.list
        if (list == null) {
            // Nothing came back: the old list stays as it is.
            refreshModel = refreshModel.finish(t, RefreshModel.outcome(before, emptyList(), res.failed, preferred))
            return
        }
        // Rows still joining from the start would bring old urls back.
        lateJobs.forEach { it.cancel() }
        fullJob?.cancel(); tagJob?.cancel(); endFullWait()
        twins = lead.twins
        backups = lead.backups
        ownFor = emptyMap()
        putSources(list, loadedFor = r)
        listReady = true
        refreshModel = refreshModel.finish(t, RefreshModel.outcome(before, list, false, preferred))
        android.util.Log.i("Chitram", "[refresh] list replaced: ${list.size} row(s); playing ${if (errored) "none (failed)" else current?.provider ?: "none"}")
        plan.start?.let { first ->
            tried.clear()
            reresolved.clear()
            refreshedOnce = false
            attempts = emptyList()
            resetStart()
            notice = ""
            play(sources.firstOrNull { it.id == first.id } ?: first, g.progress.resumeMs(r.type, r.id, r.season, r.episode))
        }
    }

    /** The source list's first row: "Refresh sources", its state, and what it found. */
    fun refreshItem(now: Long): MenuItem {
        val m = refreshModel
        val detail = m.noteAt(now) ?: if (m.running) m.chips().ifEmpty { RefreshModel.Copy.PLAYBACK_CONTINUES } else RefreshModel.Copy.PLAYBACK_CONTINUES
        return MenuItem(REFRESH_KEY, m.label(now), detail)
    }

    private fun groups(type: Int) = tracks.groups.filter { it.type == type }

    /** [audioItems] for its last inputs: the top chip asks on every recomposition (AudioMenuMemo). */
    private val audioMemo = AudioMenuMemo()

    fun audioItems(): List<MenuItem> {
        val cur = current
        val unnamed = cur?.let { LoadingModel.langOf(it, desiredAudio()) }
        val curLang = cur?.let { LoadingModel.langOf(it, g.prefs.preferredAudio()) }
        return audioMemo.get(tracks, sources, cur, unnamed, curLang) { audioMenu(groups(C.TRACK_TYPE_AUDIO), sources, cur, unnamed, curLang, inMaster(), cur?.let { g.playlists.trimmedAlternates(it.url) } ?: emptyList()) }
    }

    /** Every audio language of the row's master when the player got one language only (MasterPlaylist.oneAudioLanguage). */
    private fun inMaster(row: Source? = current): List<String> = row?.let { g.playlists.trimmedLanguages(it.url) } ?: emptyList()

    /** The playing file has [language]: a muxed row's PMT tag, or a master rendition not loaded (picked by re-opening this row). */
    private fun fileCarries(language: String): Boolean =
        muxedCarries(current, language) || inMaster().any { Ranking.sameLanguage(it, language) }

    /** Top-chip language: what plays, else the viewer's pick ([desiredAudio]), else the row's. */
    fun audioLabel(): String? = current?.let { audioLabel(audioItems(), it, desiredAudio()) }

    fun qualityItems(): List<MenuItem> {
        val video = groups(C.TRACK_TYPE_VIDEO)
        val overridden = player.trackSelectionParameters.overrides.keys.any { it.type == C.TRACK_TYPE_VIDEO }
        val out = arrayListOf(MenuItem("q:auto", "Auto", "adapts to your connection", !overridden))
        video.forEachIndexed { gi, gr ->
            (0 until gr.length).filter { gr.isTrackSupported(it) }
                .sortedByDescending { gr.getTrackFormat(it).height }
                .forEach { i ->
                    val f = gr.getTrackFormat(i)
                    if (f.height > 0) out += MenuItem("q:$gi:$i", com.chitram.app.ui.common.qualityName(f.width, f.height), if (f.bitrate > 0) "${f.bitrate / 1000} kbps" else "", overridden && gr.isTrackSelected(i))
                }
        }
        return out
    }

    /**
     * The title's subtitle list landed after [s] started. Same merge and start rule as
     * play(); only the text side changes (stream text off while a file is on screen),
     * never the media item, so no rebuffer. A viewer choice in this play stays.
     */
    private fun lateSubs(s: Source, t: List<OpenSubs.Track>) {
        val all = RowSubs.merge(t, RowSubs.pick(s.subtitles))
        val start = SubsPolicy.start(g.playerPrefs.subsOn, all.size).defaultIndex?.let { RowSubs.startIndex(all, t) }
        if (!extSubs.relist(all, start)) return
        extJob?.cancel()
        cues = AnnotatedString("")
        if (extSubs.track() == null) return
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
        // Before the first frame the file waits for it (onRenderedFirstFrame shows it).
        if (framedThisPlay) showExt(s)
    }

    fun subtitleItems(): List<MenuItem> =
        subtitleMenu(groups(C.TRACK_TYPE_TEXT), C.TRACK_TYPE_TEXT in player.trackSelectionParameters.disabledTrackTypes,
            extSubs.tracks.map { it.label }, extSubs.selected)

    /**
     * The chosen file from outside the stream (ExternalSubs): fetched off the main
     * thread, then its lines follow the player's position. Nothing waits on it: no
     * lines until it lands, none if it fails (as an attached file that failed).
     */
    private fun showExt(s: Source) {
        extJob?.cancel()
        val t = extSubs.track() ?: return
        extJob = viewModelScope.launch {
            if (!extSubs.has(t.url)) {
                val at = System.currentTimeMillis()
                // As the player fetched them: catalogue files on the plain client, a row's own with the row's headers.
                val client = if (subs.any { it.url == t.url } || PlayPolicy.usesBaseClient(s, false)) g.api.client else StreamInterceptor.forRow(g.api.client, s)
                val lines = try { ExternalSubs.load(client, t) }
                    catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        android.util.Log.i("Chitram", "[subs] ${t.label} failed in ${System.currentTimeMillis() - at}ms: ${e.javaClass.simpleName} ${e.message?.take(60)}")
                        // Not ticked any more, and said once; playback goes on.
                        if (extSubs.failed(t.url)) { notice = ExternalSubs.FAILED_NOTICE; if (player.playbackState != Player.STATE_READY) extNotice = notice }
                        return@launch
                    }
                extSubs.put(t.url, lines)
                android.util.Log.i("Chitram", "[subs] ${t.label} ${lines.size} lines in ${System.currentTimeMillis() - at}ms")
            }
            extShown = null
            extFollow()
        }
    }

    /** The chosen file's lines now; false while none is chosen or it has not landed. */
    private fun extTick(): Boolean {
        val now = extSubs.textsAt(player.currentPosition * 1000L) ?: return false
        if (now != extShown) { extShown = now; cues = CueStyle.fromCues(now) }
        return true
    }

    /** Follows the position only while playing and on screen; paused or in the back, one update and no loop. */
    private fun extFollow() {
        if (extLoop?.isActive == true) return
        if (!player.isPlaying || !uiVisible) { extTick(); return }
        extLoop = viewModelScope.launch { while (player.isPlaying && uiVisible && extTick()) delay(ExternalSubs.TICK_MS) }
    }

    /** The player screen went to the back (ON_STOP) or came back (ON_START). */
    fun onUiVisible(visible: Boolean) {
        uiVisible = visible
        if (visible) { backHold.onShown(); extFollow() }
        else { saveProgress(); backHold.onHidden(player.playWhenReady, framed) }
    }

    fun choose(key: String) {
        stopPreviews() // any source, language, audio or quality pick
        val p = key.split(":")
        // A viewer pick (source, language, audio, track, quality) cancels the start race; its late results are ignored.
        if (p[0] in setOf("add", "lang", "src", "pair", "trk", "q", "alt")) { raceRun?.cancel(); raceRun = null }
        if (p[0] in setOf("add", "lang", "src", "pair", "trk", "alt")) viewerChose = true
        when (p[0]) {
            "add" -> runEffects(journey.tap(key.removePrefix("add:"), sources, journeyScreen()))
            // alt:<id>:<NAME>: another copy of the playing language in this row's master (playCopy).
            "alt" -> current?.takeIf { it.id == p.getOrNull(1) }?.let { row -> playCopy(row, key.removePrefix("alt:${row.id}:")) }
            "lang" -> {
                runEffects(journey.pick())
                val language = key.removePrefix("lang:")
                val all = AudioChoice.candidates(sources, language)
                if (all.isEmpty()) { notice = "No playable $language stream found yet."; return }
                if (AudioChoice.candidates(sources, language, tried).isEmpty()) all.forEach { tried.remove(it.id) }
                // A1: the playing source with no track in this language cannot
                // switch anything; go to another server or say there is none.
                val inFile = fileCarries(language)
                val next = nextForLanguage(AudioChoice.candidates(sources, language, tried), all, current?.id, inFile || carries(groups(C.TRACK_TYPE_AUDIO), language, current?.audioTagsOnly == true))
                if (next == null) { notice = "No other $language stream found"; return }
                // Before the first frame there is nothing to restore: a failed pick moves on (web snapshot()).
                languageFallback = if (framed) current?.let { Triple(it, selectedAudioLanguage ?: ctxLang, player.currentPosition.coerceAtLeast(0)) } else null
                languageTrial = language
                selectedAudioLanguage = language
                audioPickedFor = null
                if (next.id == current?.id && reopenForLanguage(language, muxedCarries(current, language), inMaster(), current?.let { g.playlists.trimmedKept(it.url) }, groups(C.TRACK_TYPE_AUDIO), current?.audioTagsOnly == true)) {
                    // The viewer's pick inside a muxed file: same row, same position, that track swapped in.
                    play(next, audioLanguage = language)
                } else if (next.id == current?.id) {
                    player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_AUDIO).setPreferredAudioLanguages(*isoFor(language)).build()
                    pickPreferredAudio(tracks)
                } else { beginAskedSwitch(); play(next, audioLanguage = language) }
                notice = "Trying $language on ${label(next)}…"
            }
            // src:<id> from the video sheet, or src:<id>:<lang> from the audio
            // sheet. Provider ids carry no colon (provider-N), so p[1] is the id.
            "src" -> AudioChoice.source(key, sources)?.let { (source, language) ->
                runEffects(journey.pick())
                languageTrial = null; languageFallback = null
                if (source.id == current?.id && language == null) return
                if (source.id == current?.id && language != null &&
                    reopenForLanguage(language, muxedCarries(current, language), inMaster(), current?.let { g.playlists.trimmedKept(it.url) }, groups(C.TRACK_TYPE_AUDIO), current?.audioTagsOnly == true)) {
                    // A muxed file's other language: re-open this row with that track swapped in.
                    play(source, audioLanguage = language)
                } else if (source.id == current?.id) {
                    selectedAudioLanguage = language
                    audioPickedFor = null
                    player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
                        .clearOverridesOfType(C.TRACK_TYPE_AUDIO).setPreferredAudioLanguages(*audioIso().toTypedArray()).build()
                    pickPreferredAudio(tracks)
                } else {
                    // 1.2.83: a row already refused is not played again (O.M gdmirror VidBolt, 20:48).
                    val pick = PlayPolicy.manualPick(source, current, framed, sources, tried, language ?: ctxLang ?: desiredAudio(), ctxHeight)
                    if (pick == PlayPolicy.Pick.KeepCurrent) {
                        android.util.Log.i("Chitram", "[switch] ${source.provider} picked by hand is refused; staying on ${current?.provider}")
                        notice = "${label(source)} refused to play. Staying on ${current?.let { label(it) } ?: "this server"}."
                        return
                    }
                    val row = (pick as? PlayPolicy.Pick.Instead)?.row ?: source
                    silentPicks[row.id]?.let { dead -> if (repickFresh(row, dead, language)) return }
                    if (row.id != source.id) android.util.Log.i("Chitram", "[switch] ${source.provider} picked by hand is refused; playing ${row.provider}")
                    manualPickId = row.id
                    manualFallback = if (framed) current?.let { it to player.currentPosition.coerceAtLeast(0) } else null
                    beginAskedSwitch()
                    play(row, audioLanguage = language ?: selectedAudioLanguage)
                    notice = if (row.id != source.id) "${label(source)} refused to play. Trying ${label(row)}…" else "Switching to ${label(source)}…"
                }
            }
            // pair:<donorId>:<L>: the journey's accepted donor in L, as the server-fused master
            // or (Task 6) the picture row merged on the device with the donor's audio.
            "pair" -> journey.onScreen?.let { run ->
                val hit = run.hit?.takeIf { it.donor.id == p.getOrNull(1) } ?: return
                val language = p.getOrNull(2)?.takeIf { it.isNotBlank() } ?: run.language
                beginAskedSwitch()
                // The run's saved position, never a not-yet-loaded restored stream's 0.
                val at = pairAtMs ?: AddAudio.positionFor(journeyScreen(), run)
                pairAtMs = null
                play(AddAudio.pairSource(run.picture, hit, language), at, pairAudio = hit.donor, audioLanguage = language, fused = hit.ok != null)
            }
            "trk" -> {
                // An in-stream pick: stop a donor check, keep a pair already on screen.
                runEffects(journey.pick())
                languageTrial = null; languageFallback = null
                val gi = p[1].toInt(); val ti = p[2].toInt()
                val format = groups(C.TRACK_TYPE_AUDIO).getOrNull(gi)?.getTrackFormat(ti)
                selectedAudioLanguage = Ranking.trackLanguage(format?.language, if (current?.audioTagsOnly == true) null else format?.label) ?: if (current?.audioTagsOnly == true) null else format?.label ?: selectedAudioLanguage
                audioPickedFor = current?.id
                override(C.TRACK_TYPE_AUDIO, gi, ti)
            }
            "q" -> if (p[1] == "auto") player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_VIDEO).build()
                   else override(C.TRACK_TYPE_VIDEO, p[1].toInt(), p[2].toInt())
            "sub" -> if (p[1] == "off") {
                SubsPolicy.picked(g.playerPrefs, on = false)
                extSubs.pick(null); extJob?.cancel()
                player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
                cues = AnnotatedString("")
            } else {
                SubsPolicy.picked(g.playerPrefs, on = true)
                cues = AnnotatedString("")
                if (p[1] == "x") {
                    // sub:x:<i>: a file from outside the stream, drawn by the overlay; the stream's own text goes off.
                    player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
                    extSubs.pick(p[2].toInt())
                    current?.let { showExt(it) }
                } else {
                    extSubs.pick(null); extJob?.cancel()
                    player.trackSelectionParameters = player.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).build()
                    override(C.TRACK_TYPE_TEXT, p[1].toInt(), p[2].toInt())
                }
            }
        }
    }

    private fun override(type: Int, gi: Int, i: Int) {
        val gr = groups(type).getOrNull(gi) ?: return
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setOverrideForType(TrackSelectionOverride(gr.mediaTrackGroup, i)).build()
    }

    override fun onCleared() {
        if (FreezeWatch.meter.phase === phaseTag) FreezeWatch.meter.phase = null
        // Client self-heal: an armed path search runs only with no player open (review finding 4).
        g.repairRunner.playerClosed()
        saveProgress()
        try { cm?.unregisterNetworkCallback(netCallback) } catch (_: Exception) {}
        session.release()
        player.release()
        com.chitram.app.engine.LateSubtitles.unlisten(lateRowSubs)
        com.chitram.app.engine.InlinePlaylists.hold(emptyList())
    }

    companion object {
        /** Web useRecovery STAGES.switching. */
        const val STALL_SWITCH_MS = 25_000L

        /**
         * Frozen-playback watchdog (Fire TV never-recovering buffer). When the
         * position has not advanced while we should be playing: re-prepare+seek
         * after FROZEN_REPREPARE_MS, failover after FROZEN_FAILOVER_MS. This is
         * separate from checkStall (which needs STATE_BUFFERING): a 0-fps decoder
         * freeze stays STATE_READY and raises no error, so only position proves it.
         */
        const val FROZEN_REPREPARE_MS = 12_000L
        const val FROZEN_FAILOVER_MS = 22_000L

        const val OFFLINE_TEXT = "You're offline. Playback will resume when the connection returns."

        /** After the backend answers, how long on-device rows may still join the first ranking. */
        /** Fix D log lines. Greppable prefixes: `play: start`, `play: master`, `play: variant`, `play: seg0`, `play: first-frame total=`. */
        internal fun startLine(type: String, id: Long, season: Int, episode: Int, atMs: Long): String =
            "play: start $type/$id" + (if (type == "tv") " s${season}e$episode" else "") + " at=$atMs"
        internal fun loadLine(kind: String, loadMs: Long, sincePlayMs: Long, uri: String): String =
            "play: $kind ${loadMs}ms (+${sincePlayMs}ms since play) ${DirectRoute.host(uri)}${uri.substringAfter("://").substringAfter('/', "").substringBefore('?').let { if (it.isEmpty()) "" else "/" + it.takeLast(48) }}"
        internal fun firstFrameLine(totalMs: Long, provider: String?, sincePlayMs: Long): String =
            "play: first-frame total=${totalMs}ms provider=${provider ?: "?"} sincePlay=${sincePlayMs}ms"

        /** VM-down-only names ([down] minus [up]) not yet started ([running]), in [down] order. */

        const val DEVICE_GRACE_MS = 3_000L
        /** When the backend gave nothing: wait for on-device rows up to their own budgets. */
        const val DEVICE_WAIT_MS = 30_000L

        /** Now-playing info: show or film title, episode line, backdrop art. */
        fun metadata(r: PlayRequest?): MediaMetadata {
            if (r == null) return MediaMetadata.EMPTY
            val ep = if (r.type == "tv" && r.season > 0) "S${r.season} E${r.episode}" + (r.epTitle?.let { " · $it" } ?: "") else null
            return MediaMetadata.Builder()
                .setTitle(r.title)
                .setDisplayTitle(r.title)
                .setSubtitle(ep)
                .setArtist(ep)
                .setDescription(r.overview)
                .setArtworkUri((Api.image(r.backdrop, "w780") ?: Api.image(r.poster, "w342"))?.let(Uri::parse))
                .setMediaType(if (r.type == "tv") MediaMetadata.MEDIA_TYPE_TV_SHOW else MediaMetadata.MEDIA_TYPE_MOVIE)
                .build()
        }

        const val IN_STREAM = "In this stream"

        /**
         * The copy to try when the loaded one cannot be decoded: an audio group is there
         * ([audioGroups] > 0) and none of its tracks is supported. The first of [alternates]
         * not in [tried]; null when the copy decodes, tracks are unknown, or none is left.
         */
        internal fun nextCopy(audioGroups: Int, supported: Int, alternates: List<String>, tried: Set<String>): String? =
            if (audioGroups == 0 || supported > 0) null else alternates.firstOrNull { it !in tried }

        /**
         * Review of 1.2.110: the loaded copy cannot be decoded. The next copy not [tried];
         * when none is left (or there was one copy only), the whole master once
         * ([wholeTried]), never a loop between two copies; then nothing.
         */
        /**
         * [checkCopy]'s decision. Review 1.2.110: the copy loaded ([kept]) joins [tried] for good,
         * so 5.1 -> 2.0 never goes back to 5.1; [loaded] (track labels) counts for this check only.
         */
        internal fun copyCheck(audioGroups: Int, supported: Int, alternates: List<String>, tried: MutableSet<String>, kept: String?, loaded: List<String>, wholeTried: Boolean): CopyStep {
            if (kept != null) tried += kept
            return copyStep(audioGroups, supported, alternates, tried + loaded, wholeTried)
        }

        internal fun copyStep(audioGroups: Int, supported: Int, alternates: List<String>, tried: Set<String>, wholeTried: Boolean): CopyStep {
            if (audioGroups == 0 || supported > 0) return CopyStep.None
            nextCopy(audioGroups, supported, alternates, tried)?.let { return CopyStep.Copy(it) }
            return if (wholeTried) CopyStep.None else CopyStep.Whole
        }

        /**
         * Review of 1.2.110: the playing row must re-open for [language]. A trimmed master
         * ([master]: every language it lists, [kept]: the one the player got) re-opens for
         * any other language, tracks known or not: [carries] says true while tracks are
         * unknown, so the pick did nothing. A muxed file ([muxed]) re-opens when the loaded
         * tracks do not carry it (TsAudioSwap), as before.
         */
        internal fun reopenForLanguage(language: String, muxed: Boolean, master: List<String>, kept: String?, audio: List<Tracks.Group>, tagsOnly: Boolean = false): Boolean = when {
            master.any { Ranking.sameLanguage(it, language) } -> kept == null || !Ranking.sameLanguage(kept, language)
            muxed -> !carries(audio, language, tagsOnly)
            else -> false
        }
        const val OTHER_SERVERS = "Other servers"

        /**
         * Languages of every audio track in the file, decodable here or not (review-2
         * finding 1): a Telugu EAC3 track on a TV without that decoder is still Telugu
         * in the file, and the play event's heardLangs says what the file carries.
         */
        internal fun fileLanguages(audio: List<Tracks.Group>, tagsOnly: Boolean): List<String> =
            audio.filter { it.type == C.TRACK_TYPE_AUDIO }.flatMap { group -> (0 until group.length).mapNotNull { i ->
                val f = group.getTrackFormat(i); Ranking.trackLanguage(f.language, if (tagsOnly) null else f.label) } }
                .filter(AudioChoice::knownLanguage).distinctBy { it.lowercase() }

        /**
         * One file tag alone is no proof of another language (VidBolt 1322273: a lone "eng" tag on
         * Telugu speech). True when the row lists no language, the master names none, the file has
         * exactly one audio track and its tag is not [want]: the row stays as listed (Unknown, as on
         * the web, whose useHls lists no muxed track under two) and the play sends no langOk.
         * A lone tag that is [want] still counts.
         */
        internal fun loneTagUnproven(listed: List<String>, master: List<String>, audio: List<Tracks.Group>, want: String?): Boolean {
            if (listed.isNotEmpty() || master.isNotEmpty()) return false
            if (audio.filter { it.type == C.TRACK_TYPE_AUDIO }.sumOf { it.length } != 1) return false
            val tag = fileLanguages(audio, tagsOnly = false).singleOrNull() ?: return false
            return !Ranking.sameLanguage(tag, want)
        }

        /** True when the tracks are not known yet, or a supported track is in [language]. */
        internal fun carries(audio: List<Tracks.Group>, language: String, tagsOnly: Boolean = false): Boolean {
            if (audio.isEmpty()) return true
            return audio.any { gr -> (0 until gr.length).any { i -> gr.isTrackSupported(i) && gr.getTrackFormat(i).let { f -> Ranking.trackMatches(f.language, if (tagsOnly) null else f.label, language) } } }
        }

        /** True when [current] is a muxed row whose file tags [language] (TsAudioSwap swaps it in). */
        internal fun muxedCarries(current: Source?, language: String): Boolean =
            current != null && TsAudioSwap.wanted(current) && AudioChoice.languages(current).any { Ranking.sameLanguage(it, language) }

        /** Next source for a language pick. The playing source only when it [currentCarries] the language (A1). */
        internal fun nextForLanguage(pool: List<Source>, all: List<Source>, currentId: String?, currentCarries: Boolean): Source? {
            val first = pool.firstOrNull()
            if (first != null && (first.id != currentId || currentCarries)) return first
            return pool.firstOrNull { it.id != currentId } ?: all.firstOrNull { it.id != currentId && !it.unsupported }
        }

        /**
         * Audio sheet. [unnamed] names a track with no language (the row's language);
         * [curLang] is the row shown while tracks are not known yet. A language
         * whose only server is the playing one is left out once its tracks are
         * known: picking it could change nothing (A1).
         */
        internal fun audioMenu(audio: List<Tracks.Group>, sources: List<Source>, current: Source?, unnamed: String?, curLang: String?, inMaster: List<String> = emptyList(), alternates: List<String> = emptyList()): List<MenuItem> {
            val out = ArrayList<MenuItem>()
            val names = HashSet<String>()
            audio.forEachIndexed { gi, gr ->
                for (i in 0 until gr.length) {
                    if (!gr.isTrackSupported(i)) continue
                    val f = gr.getTrackFormat(i)
                    // HLS renditions are often named just "Audio"; prefer a language.
                    // Tag first, then a language in the label ('Telugu 5.1' -> Telugu), then the raw label.
                    val name = Ranking.trackLanguage(f.language, if (current?.audioTagsOnly == true) null else f.label) ?: f.label?.takeUnless { it.equals("audio", true) || it.isBlank() } ?: unnamed ?: "Default"
                    val verified = current?.audioTagsOnly != true || Ranking.tagLanguage(f.language) != null
                    if (verified && !names.add(name.lowercase())) {
                        // Same language again (HubCloud ships 5.1 and stereo of each): when this copy
                        // is the one playing, the kept row is checked, so the language is never lost.
                        if (gr.isTrackSelected(i)) {
                            val at = out.indexOfFirst { it.group == IN_STREAM && it.label.equals(name, true) }
                            if (at >= 0) out[at] = out[at].copy(selected = true)
                        }
                        continue
                    }
                    val count = AudioChoice.candidates(sources, name).size
                    out += MenuItem("trk:$gi:$i", name, if (!verified) "Language untagged" else if (count > 1) "$count streams" else "", gr.isTrackSelected(i), group = IN_STREAM)
                }
            }
            // Tracks not known yet: name the language that will play, not the row's first (A8).
            if (out.isEmpty()) curLang?.let { names += it.lowercase(); out += MenuItem("cur", it, "this server", true, group = IN_STREAM) }
            // A muxed file (TsAudioSwap): its other PMT-tagged languages, picked inside this stream.
            if (current != null && TsAudioSwap.wanted(current)) for (lang in AudioChoice.languages(current)) {
                if (names.any { Ranking.sameLanguage(it, lang) } || !names.add(lang.lowercase())) continue
                out += MenuItem("src:${current.id}:$lang", lang, "", false, group = IN_STREAM)
            }
            // A master the player got in one language (oneAudioLanguage): its other languages stay listed, picked by re-opening this row.
            if (current != null) for (lang in inMaster) {
                if (names.any { Ranking.sameLanguage(it, lang) } || !names.add(lang.lowercase())) continue
                out += MenuItem("src:${current.id}:$lang", lang, "", false, group = IN_STREAM)
            }
            // The other copies of the loaded language (Telugu 5.1 beside 2.0): listed by name, picked by re-opening this row.
            if (current != null) for (name in alternates.distinct()) out += MenuItem("alt:${current.id}:$name", name, "", false, group = IN_STREAM)
            // Key per language, not per source: one selectable-audio source (a Castle
            // demux row) offers several languages, so a bare src:<id> key repeats and
            // the audio LazyColumn throws "Key already used". (Kubera, 2026-11-21.)
            val known = audio.isNotEmpty()
            for ((lang, rows) in AudioChoice.index(sources)) {
                // Already in this stream: the pick is the in-stream track above, never another server.
                if (lang.lowercase() in names || names.any { Ranking.sameLanguage(it, lang) }) continue
                val n = rows.count { !it.unsupported && (!known || it.id != current?.id) }
                if (n == 0) continue
                out += MenuItem("lang:$lang", lang, if (n == 1) "1 stream" else "$n streams", group = OTHER_SERVERS)
            }
            // Step 2: one "Add <L> audio from another server" row per language this
            // stream lacks and a pairable server carries (Telugu first). The sheet is
            // a scrolling Column of focusable rows (PlayerScreen MenuPanel), so a long list stays D-pad reachable on TV.
            for ((lang, _) in AddAudio.offers(sources, current, names, onDevicePath = true)) {
                out += MenuItem("add:$lang", LoadingModel.Copy.addAudio(lang), group = LoadingModel.Copy.ADD_AUDIO_GROUP)
            }
            return MenuPresentation.audioRows(out)
        }

        /**
         * The language for the top chip: the checked Audio row, else the language the
         * viewer asked for (or the row's first) via [LoadingModel.langOf]. "Default" is not
         * a language. Uses the pick, never only the saved preference (bug 2026-12-21).
         */
        fun audioLabel(items: List<MenuItem>, current: Source, desired: String): String? =
            items.firstOrNull { it.selected }?.label?.takeUnless { it == "Default" } ?: LoadingModel.langOf(current, desired)

        /** Subtitle sheet: unsupported tracks are left out, like audio and quality (A3). */
        internal fun subtitleMenu(text: List<Tracks.Group>, disabled: Boolean, ext: List<String> = emptyList(), extOn: Int? = null): List<MenuItem> {
            val out = arrayListOf(MenuItem("sub:off", "Off", "", disabled && extOn == null))
            text.forEachIndexed { gi, gr ->
                for (i in 0 until gr.length) {
                    if (!gr.isTrackSupported(i)) continue
                    val f = gr.getTrackFormat(i)
                    out += MenuItem("sub:$gi:$i", f.label ?: langName(f.language) ?: "Subtitles", "", !disabled && gr.isTrackSelected(i))
                }
            }
            // Files from outside the stream, after the stream's own (as media3 listed them when attached).
            ext.forEachIndexed { i, label -> out += MenuItem("sub:x:$i", label, "", extOn == i) }
            return out
        }

        private val ISO = mapOf("telugu" to "te", "tamil" to "ta", "hindi" to "hi", "malayalam" to "ml", "kannada" to "kn", "english" to "en")
        fun isoFor(label: String): Array<String> = (ISO[label.lowercase()] ?: Ranking.languageCode(label))?.let { arrayOf(it, label) } ?: arrayOf(label)
        fun langName(code: String?): String? = Ranking.languageLabel(code)
    }
}

/** Rendered frames that prove a picture (about 2 s of video); the no-picture guard stops there. */
private const val PICTURE_FRAMES = 50

/**
 * Phone and TV: repeated frame times are repaired (FrameTimes).
 * TV only ([tv]): media3 flushes the video decoder and skips to the next keyframe when
 * an output frame is over 500 ms late (MediaCodecVideoRenderer.maybeDropBuffersToKeyframe).
 * On the Fire TV Stick 4K (API 25 MediaTek AVC) each flush leaves the next output
 * late again, so the decoder flushes about 20 times a second and renders 0 fps
 * while audio plays (1.2.19, CastleTV Telugu). Late frames are still dropped one
 * by one (shouldDropOutputBuffer), so the picture catches up without a flush.
 */
private class ChitramRenderersFactory(context: android.content.Context, private val tv: Boolean) : DefaultRenderersFactory(context) {
    override fun buildVideoRenderers(
        context: android.content.Context, extensionRendererMode: Int, mediaCodecSelector: MediaCodecSelector,
        enableDecoderFallback: Boolean, eventHandler: android.os.Handler, eventListener: VideoRendererEventListener,
        allowedVideoJoiningTimeMs: Long, out: ArrayList<Renderer>,
    ) {
        val start = out.size
        super.buildVideoRenderers(context, extensionRendererMode, mediaCodecSelector, enableDecoderFallback, eventHandler, eventListener, allowedVideoJoiningTimeMs, out)
        val i = (start until out.size).firstOrNull { out[it] is MediaCodecVideoRenderer } ?: return
        out[i] = ChitramVideoRenderer(tv, context, codecAdapterFactory, mediaCodecSelector, allowedVideoJoiningTimeMs, enableDecoderFallback, eventHandler, eventListener)
    }
}

private class ChitramVideoRenderer(
    private val tv: Boolean,
    context: android.content.Context, factory: androidx.media3.exoplayer.mediacodec.MediaCodecAdapter.Factory,
    selector: MediaCodecSelector, joiningMs: Long, fallback: Boolean, handler: android.os.Handler, listener: VideoRendererEventListener,
) : MediaCodecVideoRenderer(context, factory, selector, joiningMs, fallback, handler, listener, DefaultRenderersFactory.MAX_DROPPED_VIDEO_FRAME_COUNT_TO_NOTIFY) {
    public override fun shouldDropBuffersToKeyframe(earlyUs: Long, elapsedRealtimeUs: Long, isLastBuffer: Boolean): Boolean =
        !tv && super.shouldDropBuffersToKeyframe(earlyUs, elapsedRealtimeUs, isLastBuffer)

    private val frameTimes = FrameTimes()

    override fun onPositionReset(positionUs: Long, joining: Boolean) {
        frameTimes.reset()
        super.onPositionReset(positionUs, joining)
    }

    override fun processOutputBuffer(
        positionUs: Long, elapsedRealtimeUs: Long, codec: androidx.media3.exoplayer.mediacodec.MediaCodecAdapter?, buffer: java.nio.ByteBuffer?,
        bufferIndex: Int, bufferFlags: Int, sampleCount: Int, bufferPresentationTimeUs: Long,
        isDecodeOnlyBuffer: Boolean, isLastBuffer: Boolean, format: androidx.media3.common.Format,
    ): Boolean {
        val done = super.processOutputBuffer(
            positionUs, elapsedRealtimeUs, codec, buffer, bufferIndex, bufferFlags, sampleCount,
            frameTimes.peek(bufferPresentationTimeUs), isDecodeOnlyBuffer, isLastBuffer, format,
        )
        if (done) frameTimes.commit(bufferPresentationTimeUs)
        return done
    }
}

/**
 * The loads one play() started, by ExoPlayer load task id. A switch leaves the old
 * row's loads in flight; their late errors arrive after the new play() (RRR 579974,
 * 2026-12-24: two proxy.vidbolt.xyz 403s of multimovies sent insertunit to the proxy
 * and then failed it over, and sent hubcloud to the proxy). Only [ours] count.
 */
internal class PlayLoads(private val newId: () -> Long = { androidx.media3.exoplayer.source.LoadEventInfo.getNewId() }) {
    private val ids = HashSet<Long>()
    /**
     * F8: load task ids come from one rising counter (LoadEventInfo.getNewId). An id
     * at or below the floor taken at [reset] belongs to a loadable made before this
     * play, so a period-less start (an HLS playlist) with such an id is not ours.
     */
    private var floor = Long.MIN_VALUE
    fun reset() { ids.clear(); floor = newId() }
    /**
     * [inCurrent]: the event's period is in the player's current timeline, or null when
     * the event has no period (HLS playlist loads). Media3 1.5.1 posts load events to the
     * main looper and stamps eventTime when they run there, so a start queued before
     * play() arrives after [reset] with a later time; its period is the old one.
     */
    fun started(taskId: Long, inCurrent: Boolean?) { if (inCurrent == true || (inCurrent == null && taskId > floor)) ids += taskId }
    fun ours(taskId: Long, inCurrent: Boolean?): Boolean = inCurrent ?: (taskId in ids)
}

/**
 * Fix D: names the first loads of one play(). HLS: the first manifest is the
 * master, the second a variant (or audio) playlist; the first media or init
 * load is seg0. Each name is given once until [reset].
 */
/**
 * Bodies in flight for one play. [activeBps] counts only time with a body arriving
 * (response headers to body end), so a slow first byte is not read as a slow link.
 */
internal class StartProgress {
    private class T(val total: Long?, val uri: String?, var done: Long = 0)
    private val live = HashMap<Any, T>()
    /** Media load uri -> share of its body the first frame needs (PlayPolicy.firstFrameShare); a load not listed is owed whole. */
    private val shares = HashMap<String, Double>()
    private var activeMs = 0L
    private var activeFrom = 0L
    private var bytes = 0L
    @Synchronized fun reset() { live.clear(); shares.clear(); activeMs = 0; activeFrom = 0; bytes = 0 }
    /** Review 1.2.110: a 6 MB segment of 10 s owes 0.9 MB before the first frame, not 6 MB. */
    @Synchronized fun need(uri: String, share: Double) { shares[uri] = share.coerceIn(0.0, 1.0) }
    @Synchronized fun start(key: Any, total: Long?, now: Long, uri: String? = null) { if (live.isEmpty()) activeFrom = now; live[key] = T(total, uri) }
    @Synchronized fun bytes(key: Any, n: Long, now: Long) { live[key]?.let { it.done += n }; bytes += n }
    @Synchronized fun end(key: Any, now: Long) { if (live.remove(key) != null && live.isEmpty() && activeFrom > 0) { activeMs += now - activeFrom; activeFrom = 0 } }
    @Synchronized fun activeBps(now: Long): Long? {
        val ms = activeMs + if (live.isNotEmpty() && activeFrom > 0) now - activeFrom else 0
        return if (ms < PlayPolicy.ACTIVE_MIN_MS) null else bytes * 1000 / ms
    }
    /** Bytes the loads in flight still owe; null when any has no known length. */
    @Synchronized fun remaining(): Long? = if (live.values.any { it.total == null }) null else live.values.sumOf { t ->
        val owed = Math.ceil(t.total!! * (t.uri?.let { shares[it] } ?: 1.0)).toLong()
        (owed - t.done).coerceAtLeast(0)
    }
}

internal class LoadMarks {
    private var manifests = 0
    private var seg0 = false
    /** A media or init segment finished loading since [reset] (DirectRoute.stallReason). */
    val segmentLoaded: Boolean get() = seg0
    /** When the last stream byte arrived (gap 6.3); 0 before any. */
    @Volatile var lastBytesAt = 0L
        private set
    /** Body arrival of this play: rate while a body arrives, bytes still due (PlayPolicy.startVerdict). */
    val progress = StartProgress()
    /** Every stream data source reports its bytes here. */
    val bytes = object : androidx.media3.datasource.TransferListener {
        override fun onTransferInitializing(source: androidx.media3.datasource.DataSource, dataSpec: androidx.media3.datasource.DataSpec, isNetwork: Boolean) = Unit
        override fun onTransferStart(source: androidx.media3.datasource.DataSource, dataSpec: androidx.media3.datasource.DataSpec, isNetwork: Boolean) {
            if (!isNetwork) return
            val h = runCatching { source.responseHeaders }.getOrNull().orEmpty()
            started(source, dataSpec.length, h, dataSpec.uri.toString(), System.currentTimeMillis())
        }
        override fun onBytesTransferred(source: androidx.media3.datasource.DataSource, dataSpec: androidx.media3.datasource.DataSpec, isNetwork: Boolean, bytesTransferred: Int) {
            if (isNetwork && bytesTransferred > 0) { lastBytesAt = System.currentTimeMillis(); progress.bytes(source, bytesTransferred.toLong(), lastBytesAt) }
        }
        override fun onTransferEnd(source: androidx.media3.datasource.DataSource, dataSpec: androidx.media3.datasource.DataSpec, isNetwork: Boolean) { if (isNetwork) progress.end(source, System.currentTimeMillis()) }
    }
    /**
     * A network body starts ([bytes] onTransferStart). Keyed by [uri] as onLoadStarted keys
     * StartProgress.need, so a media segment owes only the share the first frame needs.
     */
    fun started(source: Any, specLength: Long, headers: Map<String, List<String>>, uri: String, now: Long) {
        val len = if (specLength > 0) specLength else headers.entries.firstOrNull { it.key.equals("Content-Length", true) }?.value?.firstOrNull()?.toLongOrNull()
        progress.start(source, len?.takeIf { headers.keys.none { k -> k.equals(PlaylistInterceptor.LOCAL_HEADER, true) } }, now, uri)
    }
    /** Bytes of a playlist this play's load waits for, read ahead before media3 sees them (PlaylistInterceptor.Flow). */
    fun flowed(now: Long) { lastBytesAt = now }
    fun reset() { manifests = 0; seg0 = false; lastBytesAt = 0L; progress.reset() }
    fun mark(dataType: Int): String? = when (dataType) {
        androidx.media3.common.C.DATA_TYPE_MANIFEST -> when (++manifests) { 1 -> "master"; 2 -> "variant"; else -> null }
        androidx.media3.common.C.DATA_TYPE_MEDIA, androidx.media3.common.C.DATA_TYPE_MEDIA_INITIALIZATION ->
            if (seg0) null else { seg0 = true; "seg0" }
        else -> null
    }
}

/**
 * Before-first-frame trace (`play: trace +<ms> <event> <detail>`): every load
 * start, finish, cancel and error, the renderer formats and the state changes,
 * so a slow start shows which request or step the time went to.
 */
internal object LoadTrace {
    const val MAX = 60
    fun line(event: String, sincePlayMs: Long, detail: String): String = "play: trace +${sincePlayMs}ms $event $detail"
    fun load(dataType: Int, trackType: Int, lang: String?, loadMs: Long, bytes: Long, uri: String): String {
        val data = when (dataType) {
            androidx.media3.common.C.DATA_TYPE_MANIFEST -> "manifest"
            androidx.media3.common.C.DATA_TYPE_MEDIA -> "media"
            androidx.media3.common.C.DATA_TYPE_MEDIA_INITIALIZATION -> "init"
            else -> "data$dataType"
        }
        val track = when (trackType) {
            androidx.media3.common.C.TRACK_TYPE_VIDEO -> "video"
            androidx.media3.common.C.TRACK_TYPE_AUDIO -> "audio"
            androidx.media3.common.C.TRACK_TYPE_TEXT -> "text"
            androidx.media3.common.C.TRACK_TYPE_DEFAULT -> "muxed"
            else -> "t$trackType"
        }
        val tail = uri.substringAfter("://").substringAfter('/', "").substringBefore('?').takeLast(40)
        return "$data/$track" + (lang?.let { " lang=$it" } ?: "") +
            (if (loadMs >= 0) " ${loadMs}ms" else "") + (if (bytes >= 0) " ${bytes}B" else "") + " ${DirectRoute.host(uri)}/$tail"
    }
    fun error(e: Throwable): String {
        val code = generateSequence(e) { it.cause }.filterIsInstance<androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException>().firstOrNull()?.responseCode
        return (code?.let { "http=$it " } ?: "") + e.javaClass.simpleName
    }
    fun state(s: Int): String = when (s) {
        Player.STATE_IDLE -> "IDLE"; Player.STATE_BUFFERING -> "BUFFERING"; Player.STATE_READY -> "READY"; Player.STATE_ENDED -> "ENDED"; else -> "S$s"
    }
}
