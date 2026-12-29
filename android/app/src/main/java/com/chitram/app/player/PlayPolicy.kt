package com.chitram.app.player

import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Pure playback rules ported from the website so the APK behaves the same:
 * web/lib/player/runtimeCheck.js, switchFlow.js and deadSources.js.
 */
object PlayPolicy {
    // ---- Runtime check (runtimeCheck.js) -------------------------------------

    enum class Runtime { UNKNOWN, OK, SHORTER, MISMATCH }

    /** Shorter than this share of the TMDB runtime: wrong title or truncated file. */
    const val RUNTIME_MIN_RATIO = 0.82

    /**
     * UNKNOWN while the runtime or the duration is missing. A play is never
     * confirmed good in that state: a truncated file confirmed early ranked
     * first forever on the web.
     */
    fun runtimeVerdict(runtimeMin: Int?, durationMs: Long): Runtime {
        if (runtimeMin == null || runtimeMin <= 0 || durationMs <= 0) return Runtime.UNKNOWN
        return if (durationMs / 60_000.0 >= runtimeMin * RUNTIME_MIN_RATIO) Runtime.OK else Runtime.MISMATCH
    }

    // ---- Shorter version (web runtimeCheck.lengthVerdict, films only) ----------
    //
    // A film between these and 0.82 of its runtime is a shorter version: it plays
    // at once, with a note. Leo 949229 (2026-12-24): every Telugu copy is 6407 s
    // against 163 min (0.66); the walk rejected eight of them and the play dead-ended.
    // Naa Wife Missing 1793054: every copy 99.4 of 138 min (0.72).

    /** Below 0.6 of the runtime a file misses 2 of every 5 minutes: broken, not a re-cut. */
    const val SHORTER_MIN_RATIO = 0.6
    /** The shortest feature film (AMPAS, BFI): keeps the NetMirror 600 s clip out. For a film under 40 min, 0.6 x runtime. */
    const val SHORTER_FLOOR_MIN = 40

    /**
     * [runtimeVerdict], with [Runtime.SHORTER] for a film's shorter version. Episodes keep one level.
     * [strict] ([strictLength]): another film has this name, so one level, as for episodes.
     */
    fun lengthVerdict(runtimeMin: Int?, durationMs: Long, movie: Boolean, strict: Boolean = false): Runtime {
        val v = runtimeVerdict(runtimeMin, durationMs)
        if (v != Runtime.MISMATCH || !movie || strict) return v
        val min = durationMs / 60_000.0
        // The floor is min(40 min, 0.6 x runtime): a film under 40 min keeps its own
        // shorter version (server rowLength.lengthTiers, web runtimeCheck.lengthVerdict).
        val floor = minOf(SHORTER_FLOOR_MIN.toDouble(), runtimeMin!! * SHORTER_MIN_RATIO)
        return if (min >= floor && min >= runtimeMin * SHORTER_MIN_RATIO) Runtime.SHORTER else Runtime.MISMATCH
    }

    /**
     * A resolver drops a completed file only when no rule would play it: [lengthVerdict]
     * MISMATCH, never strict. A film from 0.6 to 0.82 is a shorter version and reaches the
     * list with its length; the player applies the strict 0.82 when sameNameFilm is known.
     */
    fun resolverDrops(runtimeMin: Int?, durationMs: Long, movie: Boolean): Boolean =
        lengthVerdict(runtimeMin, durationMs, movie) == Runtime.MISMATCH

    // ---- Server length facts (web lib/player/lengthFacts.js) -------------------
    //
    // answer sameNameFilm: another film with this name within a year; a shorter copy
    // may be that film (Leo 949229: the 6407 s copy is Netflix's animated Leo, 2023).
    // row durationSec: measured length. row lengthSuspect: sinks (Ranking.rank).
    // Unknown lengths change nothing.

    /** The strict one-level rule applies: sameNameFilm, and not the viewer's own pick. */
    fun strictLength(sameNameFilm: Boolean, pickedByHand: Boolean): Boolean = sameNameFilm && !pickedByHand

    // ---- Same-name lookup state (server sameNameState, 2026-12-26) --------------
    //
    // A shorter copy (0.6 to 0.82) plays as a shorter version only once an answer says
    // no film with this name exists ("none"). "found", "pending" and "failed" are strict.
    // Before any answer the title is UNKNOWN: a shorter verdict waits, with no note and no
    // confirmation, until an answer settles it. No answer from the VM counts as failed.

    enum class SameName { UNKNOWN, NONE, STRICT }

    /** One answer's information: STRICT, NONE, or null (tv, or an answer without the state). */
    fun sameNameOf(sameNameFilm: Boolean, state: String?): SameName? = when {
        sameNameFilm || state == "found" || state == "pending" || state == "failed" -> SameName.STRICT
        state == "none" -> SameName.NONE
        else -> null
    }

    /** The title's state after an answer (web lengthFacts.nextSameNameFilm). An answer without the state reads as before: NONE. */
    fun nextSameName(prev: SameName, answer: SameName?): SameName =
        answer ?: if (prev == SameName.UNKNOWN) SameName.NONE else prev

    /**
     * [lengthVerdict] under the title's state. UNKNOWN: a shorter copy waits ([Runtime.UNKNOWN]).
     * The viewer's own pick is never held or judged strictly.
     */
    fun judgeLength(runtimeMin: Int?, durationMs: Long, movie: Boolean, sameName: SameName, pickedByHand: Boolean): Runtime {
        val v = lengthVerdict(runtimeMin, durationMs, movie, strict = strictLength(sameName == SameName.STRICT, pickedByHand))
        return if (v == Runtime.SHORTER && sameName == SameName.UNKNOWN && !pickedByHand) Runtime.UNKNOWN else v
    }

    /** The row's durationSec reaches 0.82 of the runtime. */
    fun fullLengthKnown(s: Source, runtimeMin: Int?): Boolean {
        val d = s.durationSec ?: return false
        val r = runtimeMin?.takeIf { it > 0 } ?: return false
        return d / 60.0 >= r * RUNTIME_MIN_RATIO
    }

    /** The row's durationSec is under 0.82 of the runtime. */
    fun knownShort(s: Source, runtimeMin: Int?): Boolean {
        val d = s.durationSec ?: return false
        val r = runtimeMin?.takeIf { it > 0 } ?: return false
        return d / 60.0 < r * RUNTIME_MIN_RATIO
    }

    /** Both rows name a common language. An untagged row has no known language. */
    fun shareLanguage(a: Source, b: Source): Boolean =
        a.languages.any { x -> x.isNotBlank() && b.languages.any { y -> Ranking.sameLanguage(x, y) } }

    private fun usable(s: Source) = !s.lengthSuspect && !s.unsupported

    /**
     * The row a shorter version leaves for, or null: an untried row of the same language
     * whose durationSec is known full length. [left]: rows already left for, per title.
     */
    fun shorterExit(sources: List<Source>, playing: Source, runtimeMin: Int?, tried: Set<String>, left: Set<String>): Source? =
        sources.firstOrNull { usable(it) && it.id != playing.id && it.id !in tried && it.id !in left &&
            shareLanguage(playing, it) && fullLengthKnown(it, runtimeMin) }

    /** First pick: a known-short [start] gives way to the first same-language row known full length. */
    fun preferFullLength(start: Source, sources: List<Source>, runtimeMin: Int?): Source {
        if (!knownShort(start, runtimeMin)) return start
        return sources.firstOrNull { it.id != start.id && usable(it) && shareLanguage(start, it) && fullLengthKnown(it, runtimeMin) } ?: start
    }

    /** "Shorter version: 107 of 163 min". */
    fun shorterNote(runtimeMin: Int, durationMs: Long): String =
        "Shorter version: ${Math.round(durationMs / 60_000.0)} of $runtimeMin min"

    /** How long the shorter-version note stays (web lib/player/notice.js NOTICE_MS). */
    const val SHORTER_NOTE_MS = 4_000L

    /**
     * checkNotice clears a notice once the picture moves. The shorter-version note is
     * information, not a wait: it stays [SHORTER_NOTE_MS] first. Others clear as before.
     */
    fun noticeMayClear(notice: String, shownMs: Long): Boolean =
        !(notice.startsWith("Shorter version:") || LoadingModel.Copy.isNoLanguageLeft(notice)) || shownMs >= SHORTER_NOTE_MS

    /**
     * May the length be judged before the first frame (web runtimeCheck.judgeBeforeFrame)?
     * Leo 949229 (1.2.97, 2026-12-24): a 106 min copy against 163 min was seen and
     * heard before it was rejected. A final length is judged as soon as it is known.
     * [dynamic]: a live or not yet ended HLS playlist reports only the length so far;
     * it is judged after the first frame, as before. Unknown (C.TIME_UNSET): later.
     */
    fun judgeBeforeFrame(durationMs: Long, dynamic: Boolean): Boolean = durationMs > 0 && !dynamic

    /** The innermost url (up to 3 `?url=` wrappers), parsed; relative urls on local.invalid. */
    private fun innermost(url: String?): okhttp3.HttpUrl? {
        var cur = url
        for (i in 0 until 3) {
            if (cur.isNullOrBlank()) return null
            val abs = if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(cur)) cur
                else "http://local.invalid" + (if (cur.startsWith("/")) cur else "/$cur")
            val u = abs.toHttpUrlOrNull() ?: return null
            val inner = u.queryParameter("url")
            if (inner != null && Regex("^https?:", RegexOption.IGNORE_CASE).containsMatchIn(inner)) { cur = inner; continue }
            return u
        }
        return null
    }

    /** One row's identity for failure reports: provider and file (innermost host + path, no query). */
    fun failureKey(provider: String?, mediaUrl: String?): String {
        val u = innermost(mediaUrl)
        val file = when {
            mediaUrl.isNullOrBlank() -> ""
            u == null -> mediaUrl
            else -> (if (u.host == "local.invalid") "" else u.host.lowercase()) + u.encodedPath
        }
        return "${provider ?: ""}|$file"
    }

    /** first(key) is true only the first time a row fails in this play (web createReportOnce). */
    class ReportOnce {
        private val seen = HashSet<String>()
        fun first(key: String): Boolean = seen.add(key)
    }

    // ---- Dead-source verdict (switchFlow.js) ----------------------------------

    enum class Switch { WAIT, LANDED, DEAD }

    /** Attached, but no manifest, no buffer, no duration: the origin is not answering. */
    const val SWITCH_NO_LIFE_MS = 8_000L
    /** Something arrived but no frame: a live-but-slow server gets this long, no longer. */
    const val SWITCH_HARD_MS = 20_000L

    /**
     * One look at a stream that has not shown a frame yet. `alive`: any buffer,
     * a known duration or a ready player. `frames`: it is playing.
     */
    fun switchVerdict(elapsedMs: Long, alive: Boolean, frames: Boolean, flowing: Boolean = false, hardMs: Long = SWITCH_HARD_MS): Switch = when {
        frames -> Switch.LANDED
        elapsedMs >= (if (flowing) maxOf(SWITCH_FLOWING_MAX_MS, hardMs) else hardMs) -> Switch.DEAD
        elapsedMs >= SWITCH_NO_LIFE_MS && !alive && !flowing -> Switch.DEAD
        else -> Switch.WAIT
    }

    /**
     * 1.2.54: bytes still arriving are life. A progressive mp4 with a large moov
     * (NetMirror bcdnxw, measured 7.3 MB at the front) has no duration and no
     * buffer until all of it is in. While a byte came within [SWITCH_FLOW_GAP_MS]
     * the row waits up to [SWITCH_FLOWING_MAX_MS]; once bytes stop, the old cuts apply.
     */
    const val SWITCH_FLOW_GAP_MS = 3_000L
    const val SWITCH_FLOWING_MAX_MS = 45_000L

    /**
     * 1.2.56: progress for the frozen watchdog. The position moved, or, while
     * buffering, the buffer grew: a slow rebuffer after a seek is loading, not
     * frozen (checkStall owns it). Phone 1.2.54 re-prepared one at 12 s, which
     * restarts the segment in flight. In READY only the position counts (0-fps freeze).
     */
    fun frozenProgress(pos: Long, lastPos: Long, buffering: Boolean, buffered: Long, lastBuffered: Long): Boolean =
        pos > lastPos + 250 || (buffering && buffered > lastBuffered + 250)

    /**
     * Start verdict with real progress (phone 1.2.108, HubCloud 656908, 2026-12-26:
     * 45 s on "bytes flowing" at 78 KB/s, then a repeat of the same row).
     *
     * [activeBps]: bytes per second while at least one body was arriving (response
     * headers to body end), so a slow first byte does not count as slowness; null until
     * [ACTIVE_MIN_MS] of such time. [remainingBytes]: what the loads in flight still
     * have to send (Content-Length), null when unknown (gzip, chunked, a progressive file).
     *
     * Numbers: the first frame of the HubCloud row needs about 1.4 MB (video playlist
     * 491813 B, one audio playlist about 450 KB, the first 480p segment about 450 KB).
     * 45 s carries 1.4 MB only above 31 KB/s; below [RATE_FLOOR_BPS] (16 KB/s, 128 kbps)
     * even a small row (two 100 KB playlists and a 300 KB segment) cannot start inside
     * the cap, so the row is cut at [SWITCH_NO_LIFE_MS]. A 2 KB/s host goes at 8 s. A row at
     * or above the floor, still receiving, whose loads in flight end before [START_CAP_MS],
     * may pass [SWITCH_HARD_MS]; one with no byte for [STALL_MS] goes. [STALL_MS] is 10 s
     * because the phone log shows first-byte waits up to 7.1 s on that host. Nothing
     * passes [START_CAP_MS] (45 s, the 1.2.54 large-moov limit kept as the one total cap).
     *
     * Review of 1.2.110 (2026-12-26): [stallMs] is the provider's own no-byte limit (OneTouchTV's
     * first segment byte comes at 30 s; its segmentTimeoutMs is 35 s). [slowMayCut] false
     * ([slowMayCut]: the last playable row, the only row in the language, or nothing faster
     * seen) turns off every cut on slowness alone: the rate floor, the bytes-owed forecast
     * and the rate test of the flowing extension. A 14 KB/s link then plays at 36 s as at
     * b2f8b37. [remainingBytes] counts what the first frame needs (StartProgress.need).
     */
    fun startVerdict(
        elapsedMs: Long, alive: Boolean, frames: Boolean, flowing: Boolean, sinceByteMs: Long?,
        activeBps: Long?, remainingBytes: Long?, hardMs: Long = SWITCH_HARD_MS, mayExtend: Boolean = true,
        stallMs: Long = STALL_MS, slowMayCut: Boolean = true,
    ): Switch = when {
        frames -> Switch.LANDED
        elapsedMs >= START_CAP_MS -> Switch.DEAD
        elapsedMs < SWITCH_NO_LIFE_MS -> Switch.WAIT
        !alive && !flowing && (sinceByteMs == null || sinceByteMs >= SWITCH_FLOW_GAP_MS) -> Switch.DEAD
        slowMayCut && activeBps != null && activeBps < RATE_FLOOR_BPS -> Switch.DEAD
        sinceByteMs != null && sinceByteMs >= stallMs -> Switch.DEAD
        slowMayCut && activeBps != null && activeBps > 0 && remainingBytes != null && elapsedMs + remainingBytes * 1000 / activeBps > START_CAP_MS -> Switch.DEAD
        elapsedMs >= hardMs && !(mayExtend && flowing && (!slowMayCut || activeBps == null || activeBps >= RATE_FLOOR_BPS)) -> Switch.DEAD
        else -> Switch.WAIT
    }

    /** Why [startVerdict] said DEAD, for the log and the play report. */
    fun startReason(elapsedMs: Long, alive: Boolean, flowing: Boolean, sinceByteMs: Long?, activeBps: Long?, remainingBytes: Long?, hardMs: Long,
                    stallMs: Long = STALL_MS, slowMayCut: Boolean = true): String = when {
        elapsedMs >= START_CAP_MS -> "switch: no frame in ${START_CAP_MS / 1000}s"
        !alive && !flowing && (sinceByteMs == null || sinceByteMs >= SWITCH_FLOW_GAP_MS) -> "switch: no response in 8s"
        slowMayCut && activeBps != null && activeBps < RATE_FLOOR_BPS -> "switch: too slow (${activeBps / 1000} KB/s) at ${elapsedMs / 1000}s"
        sinceByteMs != null && sinceByteMs >= stallMs -> "switch: no byte for ${sinceByteMs / 1000}s"
        slowMayCut && activeBps != null && activeBps > 0 && remainingBytes != null && elapsedMs + remainingBytes * 1000 / activeBps > START_CAP_MS ->
            "switch: cannot start in ${START_CAP_MS / 1000}s (${remainingBytes / 1000} KB left at ${activeBps / 1000} KB/s)"
        alive -> "switch: no frame in ${hardMs / 1000}s"
        else -> "switch: no frame in ${hardMs / 1000}s, bytes flowing"
    }

    const val START_CAP_MS = SWITCH_FLOWING_MAX_MS

    /** The no-byte cut for a provider: [STALL_MS], or its own segmentTimeoutMs when longer (selfheal E). */
    fun stallMs(segmentTimeoutMs: Long?): Long = maxOf(STALL_MS, segmentTimeoutMs ?: 0L)

    /**
     * Slowness alone may cut a row only when a better row exists: not the last playable
     * row, another row in the wanted language, and proof that something is faster
     * ([fasterElsewhere]). With a slow link every row is slow: nothing faster is ever
     * seen, so rows are not cut in turn.
     */
    fun slowMayCut(lastPlayable: Boolean, othersInLanguage: Int, fasterElsewhere: Boolean): Boolean =
        !lastPlayable && othersInLanguage > 0 && fasterElsewhere

    /**
     * Proof that the link carries more than this row gives: a row the start race proved
     * this play, or another host measured (PlaylistCache.fastestOther) above the floor
     * and at least twice this row's rate.
     */
    fun fasterElsewhere(currentBps: Long?, otherHostBps: Long?, provenOther: Boolean): Boolean =
        provenOther || (otherHostBps != null && otherHostBps >= RATE_FLOOR_BPS && (currentBps == null || otherHostBps >= 2 * currentBps))

    /** Buffer the player needs before it plays (DefaultLoadControl bufferForPlaybackMs in PlayerVm). */
    const val FIRST_FRAME_BUFFER_MS = 1_500L

    /** Share of a media segment of [durationMs] the start needs: [FIRST_FRAME_BUFFER_MS] of it, all when unknown or short. */
    fun firstFrameShare(durationMs: Long): Double =
        if (durationMs <= FIRST_FRAME_BUFFER_MS) 1.0 else FIRST_FRAME_BUFFER_MS.toDouble() / durationMs
    const val RATE_FLOOR_BPS = 16_000L
    const val STALL_MS = 10_000L
    const val ACTIVE_MIN_MS = 4_000L

    /**
     * A recovery step (re-resolve, device twin, hedge hold, full-list wait) that never
     * played anything or failed over leaves the row judged and the screen waiting. Past
     * this the row fails over. Above every such step's own bound (resolve budget 20 s,
     * FailPolicy.FULL_WAIT_MS 20 s, RowRace.RACE_MAX_MS).
     */
    const val JUDGED_MAX_MS = 30_000L

    /** Counts [JUDGED_MAX_MS] of a stuck recovery; true once when it is spent, then counts again. */
    class RecoveryWatch {
        private var since = 0L
        fun tick(stuck: Boolean, now: Long): Boolean {
            if (!stuck) { since = 0; return false }
            if (since == 0L) { since = now; return false }
            if (now - since < JUDGED_MAX_MS) return false
            since = 0
            return true
        }
    }

    fun bytesFlowing(lastBytesAt: Long, playStartedAt: Long, now: Long): Boolean =
        lastBytesAt > 0 && lastBytesAt >= playStartedAt && now - lastBytesAt < SWITCH_FLOW_GAP_MS

    /**
     * 1.2.55: a media segment under this many bytes carries no picture. ShowsSt
     * on p16-sg.tiktokcdn.com (2026-11-24, movie/1359490) serves a 70 B 1x1 PNG
     * for every one of its 1034 segments, HTTP 200, direct and via /ts-proxy.
     */
    const val BAD_SEGMENT_BYTES = 1024L
    const val BAD_SEGMENT_COUNT = 3

    /**
     * Counts tiny media loads in a row before the first frame. [onMedia] returns
     * the log label ("3x70B") once the run reaches [count], then null until [reset].
     * Captions (text) and loads of unknown size do not count; a real segment ends the run.
     */
    class BadSegments(private val count: Int = BAD_SEGMENT_COUNT) {
        private var run = 0
        private var largest = 0L
        private var fired = false

        fun reset() { run = 0; largest = 0L; fired = false }

        fun onMedia(bytes: Long, text: Boolean): String? {
            if (text || bytes < 0 || fired) return null
            if (bytes >= BAD_SEGMENT_BYTES) { run = 0; largest = 0L; return null }
            run++
            largest = maxOf(largest, bytes)
            if (run < count) return null
            fired = true
            return "${run}x${largest}B"
        }
    }

    /**
     * multimovies-slow-rca.md fix 3: a mapple row whose own (proxy) host refused
     * the connection before any frame is dead now. ExoPlayer retries a refused
     * connection silently, so without this the 8 s watchdog decides. An HTTP
     * reply, a frame, or another host (captions) keeps the normal path.
     */
    fun proxyHostDead(row: Source?, failedUri: String?, httpReplied: Boolean, framed: Boolean): Boolean {
        if (row == null || failedUri == null || httpReplied || framed) return false
        if (!row.provider.equals("mapple", true)) return false
        val h = DirectRoute.host(failedUri)
        return h != "?" && h == DirectRoute.host(row.url)
    }

    // ---- Provider captions ------------------------------------------------------

    /**
     * Player connect timeout for a row (review I1/I2): 3 s only for a VM row
     * playing direct (it falls back to the proxied url); 8 s for an on-device
     * row (no fallback); null keeps the base client for VM-proxied rows.
     */
    fun connectTimeoutMs(s: Source): Long? = when {
        DirectRoute.isDirect(s) -> com.chitram.app.data.Api.DIRECT_CONNECT_TIMEOUT_MS
        s.onDevice != null -> com.chitram.app.data.Api.DEVICE_CONNECT_TIMEOUT_MS
        else -> null
    }

    /**
     * True when the player can use the shared base client as is: a VM row
     * with no headers, token or TS swap AND no connect override. A VM row
     * playing direct has no headers when the provider needs none, but still
     * needs its short connect timeout (review R2-M6): before, that row took
     * the base 15 s client.
     */
    /** The MediaItem mime type for a row: MPD for a DASH row, HLS otherwise, null for a progressive file (media3 sniffs it). */
    fun mimeFor(s: Source): String? = when {
        s.dash -> androidx.media3.common.MimeTypes.APPLICATION_MPD
        s.progressive -> null
        else -> androidx.media3.common.MimeTypes.APPLICATION_M3U8
    }

    fun usesBaseClient(s: Source, tsSwap: Boolean): Boolean =
        s.onDevice == null && !tsSwap && !s.dash && s.headers.isEmpty() && s.segmentToken == null && connectTimeoutMs(s) == null &&
            segmentTimeoutMs(s) == null

    /**
     * Selfheal E (2026-12-19): the provider's segment read timeout from the route
     * table (lib/routing/providerRoutes.js segmentTimeoutMs), or null for the base
     * client's. OneTouchTV: 35 s, its uncached segments take about 30 s.
     */
    fun segmentTimeoutMs(s: Source): Long? = runCatching { DirectRoute.table().segmentTimeoutMs(s.provider) }.getOrNull()

    /** The no-frame limit for a row: SWITCH_HARD_MS, or longer when the provider is known slow. */
    fun hardMs(s: Source): Long = maxOf(SWITCH_HARD_MS, segmentTimeoutMs(s) ?: 0L)

    /** True when the url's target (after any `?url=` wrapper) is an HLS playlist path. */
    private fun hlsTarget(url: String): Boolean {
        val inner = com.chitram.app.resolve.shared.SourceKey.unwrap(url)
        val path = runCatching { java.net.URI(inner).path }.getOrNull() ?: inner.substringBefore('?')
        return path.endsWith(".m3u8", ignoreCase = true)
    }

    /**
     * Captions the player may sideload as one file. An HLS subtitle playlist
     * is not a VTT file: sideloaded, it never parses, and its direct fetch held
     * up the first frame (multimovies-slow-rca.md fix 1). The master's own
     * SUBTITLES rendition still reaches the player through the HLS source.
     */
    fun sideloadable(subs: List<com.chitram.app.data.SubtitleRef>): List<com.chitram.app.data.SubtitleRef> =
        subs.filter { it.url.isNotBlank() && !hlsTarget(it.url) }

    /**
     * A media segment of the film (video, audio or muxed; never a caption file or a
     * playlist) answered 403, 404 or 410: its origin refuses the bytes. The proxy
     * fetches the same origin (VM ts-proxy also gave 403 on O.M 1384528), a refresh
     * returns the same master, so the row fails over at once (FailPolicy.onSegmentRefused).
     * A playlist 403 stays a stale link (REFRESH); no reply (network, TLS) or a 5xx/429
     * is not a refusal.
     */
    fun segmentRefused(dataType: Int, trackType: Int, httpCode: Int?): Boolean =
        dataType == androidx.media3.common.C.DATA_TYPE_MEDIA && trackType != androidx.media3.common.C.TRACK_TYPE_TEXT &&
            httpCode in com.chitram.app.resolve.FirstSegment.REFUSED_CODES

    // ---- Auto-advance (switchFlow.advanceTarget, deadSources.nextAlive) --------

    /**
     * The next row to try after a failure: rows this device can decode first,
     * then the language that was playing (rows with no language tag rank
     * between a match and a mismatch), then the nearest height to the one
     * playing, then list order. `lang` null: list order (the caller passes
     * the preferred language when nothing was playing yet).
     */
    fun nextAlive(sources: List<Source>, dead: Set<String>, lang: String?, height: Int?): Source? =
        ordered(sources, dead, lang, height).firstOrNull()

    /** What a hand pick from the Server menu does (1.2.83). */
    sealed interface Pick {
        data class Play(val row: Source) : Pick
        data class Instead(val row: Source) : Pick
        object KeepCurrent : Pick
    }

    /**
     * A live row plays. A row whose bytes were already refused (server byteCheck,
     * pre-check or an earlier play) is not played again: the picked server's next live
     * row plays when it has one ([sameServerNext]); else with a picture on screen
     * that picture stays; with none, the best row not refused in [lang] plays. When
     * every other row is refused too, the pick plays as asked.
     */
    fun manualPick(picked: Source, current: Source?, framed: Boolean, sources: List<Source>, tried: Set<String>, lang: String?, height: Int?): Pick {
        if (!picked.bytesRefused) return Pick.Play(picked)
        // 1322273 (2026-12-29): the picked server's own next live row first (sameServerNext).
        sameServerNext(picked, sources, tried, lang, height)?.let { return if (it.id == current?.id) Pick.KeepCurrent else Pick.Instead(it) }
        if (current != null && framed && current.id != picked.id) return Pick.KeepCurrent
        val other = ordered(sources, tried + picked.id, lang, height).firstOrNull { !it.bytesRefused && !it.unsupported }
        return when {
            other == null -> Pick.Play(picked)
            // The best other row is the one already starting: let it go on.
            other.id == current?.id -> Pick.KeepCurrent
            else -> Pick.Instead(other)
        }
    }

    /**
     * A hand pick of [picked] was refused, or failed before its frame: the picked server's own
     * next row (same menu group, ProviderFamilies.group), not in [dead], not refused, not
     * unsupported, not the same file, in [lang] or with no language tag (never another
     * language). Null when there is none. 1322273 (2026-12-29): VidBolt and GD mirror Telugu
     * rows refused every segment while the same server's untagged 2160p row played.
     * Web twin: switchFlow.sameServerNext.
     */
    fun sameServerNext(picked: Source, sources: List<Source>, dead: Set<String>, lang: String?, height: Int?): Source? {
        val group = com.chitram.app.data.ProviderFamilies.group(picked)
        val file = fileKey(picked)
        val pool = sources.filter { it.id != picked.id && com.chitram.app.data.ProviderFamilies.group(it).equals(group, true) && (file == null || fileKey(it) != file) }
        return ordered(pool, dead + picked.id, lang, height).firstOrNull { !it.bytesRefused && !it.unsupported && langRank(it, lang) < 2 }
    }

    /**
     * A hand pick failed before its frame: does the picked server's [next] row ([sameServerNext])
     * play before our server's backup copy and the re-resolve of [picked]? Refused segments
     * ([segmentsRefused]): yes, the backup has the same origin and the same refusal. Any other
     * failure (expired link, timeout, host blocked for this phone) is no proof the row is dead,
     * so the wanted language is kept: yes only when [next] carries [lang] or [picked] did not
     * carry it either. No [next]: no, the backup runs (R3, R11).
     */
    fun sameServerBeforeBackup(picked: Source, next: Source?, lang: String?, segmentsRefused: Boolean): Boolean {
        if (next == null) return false
        if (segmentsRefused) return true
        return langRank(next, lang) == 0 || langRank(picked, lang) != 0
    }

    /**
     * 0: the row carries [lang]; 1: no language tag; 2: another language. [lang] blank: 0.
     * A guess of [lang] that failed twice on this title (server langRank "guess-failed")
     * is not counted as carrying it: 1, with the untagged rows (web deadSources.nextAlive).
     */
    fun langRank(s: Source, lang: String?): Int {
        if (lang?.trim().isNullOrEmpty()) return 0
        val langs = s.languages.filter { it.isNotBlank() }
        if (langs.any { Ranking.sameLanguage(it, lang) }) return if (s.langRank == Ranking.GUESS_FAILED) 1 else 0
        return if (langs.isEmpty()) 1 else 2
    }

    private val FILE_PATH = Regex("\\.(m3u8|mp4|mkv|mpd|txt)$", RegexOption.IGNORE_CASE)

    /**
     * The file behind a row plus what it claims to be, or null when unknown: host and path
     * of the innermost url (the query holds signatures), languages and quality. Two servers
     * of one provider can list the same file (1737773, 2026-12-22: 4 MultiMovies rows,
     * 2 files). A demux url names its file in the query, so it has no key. Same rule as
     * web deadSources.fileKey.
     */
    fun fileKey(s: Source): String? {
        val file = com.chitram.app.data.DeviceEvents.identity(s.url) ?: return null
        if (file.contains("demux", true) || !FILE_PATH.containsMatchIn(file)) return null
        val langs = s.languages.filter { it.isNotBlank() }.map { Ranking.canonLang(it) ?: it.lowercase() }.sorted()
        return "$file|${langs.joinToString(",")}|${s.quality}"
    }

    /** True when every row has the same device lift (Ranking.deviceLift): the ranked list is today's order. */
    internal fun sameLift(sources: List<Source>): Boolean {
        if (sources.size < 2) return true
        val w = com.chitram.app.data.Lift.weights
        val fav = com.chitram.app.data.Favourites.active
        val first = Ranking.deviceLift(sources[0], w, fav)
        return sources.all { Ranking.deviceLift(it, w, fav) == first }
    }

    /** One row's sort keys for [ordered], worked out once per row (Fire TV 1.2.98: per comparison froze Main 1.2 s). */
    private class Keys(val index: Int, val s: Source, val suspect: Int, val unsupported: Int, val otherLang: Int, val deadFile: Int,
                       val lang: Int, val guess: Int, val bytesRefused: Int, val refused: Int, val down: Int, val proven: Int, val dist: Int)

    private val KEYS_ORDER: Comparator<Keys> =
        // A lengthSuspect row (server) comes after every other row, any language.
        compareBy<Keys> { it.suspect }
            .thenBy { it.unsupported }
            .thenBy { it.otherLang }
            // A row with the same file as a dead row, before any row of another language.
            .thenBy { it.deadFile }
            .thenBy { it.lang }
            // Inside rank 1: untagged-ok, then the failed guess, then plain untagged.
            .thenBy { it.guess }
            // Refused bytes sink inside the language, never below another language.
            .thenBy { it.bytesRefused }
            // F3: rows the start race refused this play sink the same way; the row itself is not marked.
            .thenBy { it.refused }
            // 2026-12-26: a host the app's own connects prove down (ConnectBook.hostDown) sinks the same way: never dropped.
            .thenBy { it.down }
            // Start race: rows proven this play go first inside their language (RowRace).
            .thenBy { it.proven }
            .thenBy { it.dist }
            .thenBy { it.index }

    /**
     * Every row not in [dead], in [nextAlive]'s order (PreCheck probes the first of them).
     * A row with the same file as a dead row comes after the others, but before any row that
     * declares only another language. Each key is worked out once per row: [fileKeyOf] parses
     * a url, and a comparator calls its keys about 2 n log n times.
     */
    fun ordered(sources: List<Source>, dead: Set<String>, lang: String?, height: Int?, proven: Set<String> = emptySet(), refused: Set<String> = emptySet(),
                fileKeyOf: (Source) -> String? = ::fileKey, downHost: (Source) -> Boolean = { false }): List<Source> {
        // The weighted order (favourite, direct here) moved rows in the ranked list: then the
        // failover walks that list, with no re-sort by picture height. With every lift equal
        // the height match stays as before (docs/provider-architecture.md section 6).
        val h = height?.takeIf { it > 0 }?.takeIf { sameLift(sources) }
        fun dist(s: Source): Int {
            if (h == null) return 0
            val sh = Ranking.height(s)
            return if (sh <= 0) Int.MAX_VALUE else kotlin.math.abs(sh - h)
        }
        val deadFiles = sources.filter { it.id in dead }.mapNotNullTo(HashSet()) { fileKeyOf(it) }
        return sources.withIndex()
            .filter { (_, s) -> s.id !in dead }
            .map { (i, s) ->
                val rank = langRank(s, lang)
                Keys(
                    index = i, s = s,
                    suspect = if (s.lengthSuspect) 1 else 0,
                    unsupported = if (s.unsupported) 1 else 0,
                    otherLang = if (rank == 2) 1 else 0,
                    deadFile = if (deadFiles.isNotEmpty() && fileKeyOf(s) in deadFiles) 1 else 0,
                    lang = rank,
                    guess = if (rank == 1) Ranking.langRankOrder(s) else 0,
                    bytesRefused = if (s.bytesRefused) 1 else 0,
                    refused = if (refused.isNotEmpty() && s.id in refused) 1 else 0,
                    down = if (downHost(s)) 1 else 0,
                    proven = if (proven.isNotEmpty() && s.id in proven) 0 else 1,
                    dist = dist(s),
                )
            }
            .sortedWith(KEYS_ORDER)
            .map { it.s }
    }
}
