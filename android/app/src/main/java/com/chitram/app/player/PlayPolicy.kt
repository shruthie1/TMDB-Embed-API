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

    enum class Runtime { UNKNOWN, OK, MISMATCH }

    /** Shorter than this share of the TMDB runtime: wrong title or truncated file. */
    const val RUNTIME_MIN_RATIO = 0.82

    /**
     * UNKNOWN while the runtime or the duration is missing. A play is never
     * confirmed good in that state: a truncated file confirmed early ranked
     * first forever on the web.
     */
    fun runtimeVerdict(runtimeMin: Int?, durationMs: Long, agreedSec: Double? = null): Runtime {
        if (runtimeMin == null || runtimeMin <= 0 || durationMs <= 0) return Runtime.UNKNOWN
        if (durationMs / 60_000.0 >= runtimeMin * RUNTIME_MIN_RATIO) return Runtime.OK
        // An agreed shorter length (below): a file within the tolerance of it passes.
        return if (agreedSec != null && agreedSec > 0 && kotlin.math.abs(durationMs / 1000.0 - agreedSec) <= AGREE_TOLERANCE_SEC) Runtime.OK else Runtime.MISMATCH
    }

    // ---- Agreed shorter length (web agreedLength.js, films only) ---------------
    //
    // movie/1793054 "Naa Wife Missing": TMDB says 138 min, every source is the same
    // 99.4 min cut (CastleTV 5965.8 s, MultiMovies 5965.76 s, measured 2026-12-24).
    // When every row has failed and two independent sources agree on one shorter
    // length, that length plays. Independent: they share neither provider nor origin
    // domain. AGREE_FLOOR_MIN keeps the NetMirror 600 s rate-limit clip out.

    /** Copies of one cut differ by seconds; two cuts differ by whole scenes. */
    const val AGREE_TOLERANCE_SEC = 60.0
    /** Below 0.6 of the runtime a file misses 2 of every 5 minutes: broken, not a re-cut. */
    const val AGREE_MIN_RATIO = 0.6
    /** The shortest feature film (AMPAS, BFI). */
    const val AGREE_FLOOR_MIN = 40

    /** True when a too-short length may still be agreed on. */
    fun shortCandidate(runtimeMin: Int?, durationSec: Double): Boolean {
        if (durationSec.isNaN() || runtimeVerdict(runtimeMin, (durationSec * 1000).toLong()) != Runtime.MISMATCH) return false
        val min = durationSec / 60
        return min >= AGREE_FLOOR_MIN && min >= runtimeMin!! * AGREE_MIN_RATIO
    }

    private val LOCAL_HOST = Regex("^(localhost|127\\.|0\\.0\\.0\\.0|\\[::1]|local\\.invalid$)")
    /** Our own API and VM hosts: a url served there with no inner url names no origin. */
    private val OWN_HOSTS: Set<String> = listOf(com.chitram.app.data.Api.BASE, com.chitram.app.data.Api.VM)
        .mapNotNullTo(HashSet()) { it.toHttpUrlOrNull()?.host?.lowercase() }
    private val SLD = setOf("co", "com", "net", "org", "gov", "edu", "ac")

    private fun registrable(host: String): String {
        if (Regex("^[\\d.]+$").matches(host) || host.contains(':')) return host
        val p = host.split('.')
        val n = if (p.size > 2 && p.last().length == 2 && p[p.size - 2] in SLD) 3 else 2
        return p.takeLast(n).joinToString(".")
    }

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

    /** The origin domain of a stream url, or "" when it is served by our own server. */
    fun originOf(url: String?): String {
        val host = innermost(url)?.host?.lowercase() ?: return ""
        return if (host.isEmpty() || host in OWN_HOSTS || LOCAL_HOST.containsMatchIn(host)) "" else registrable(host)
    }

    /** One too-short row: [key] is its [rowKey], [mediaUrl] the url reported. */
    data class ShortRow(val key: String, val provider: String, val mediaUrl: String?, val durationSec: Double)

    data class Agreed(val sec: Double, val keys: List<String>)

    /**
     * The best agreed length, or null: most independent groups win, then the longer length.
     * Only rows with a known origin count as a source (castle-demux on our server plus
     * vidrock on fcxmb is one origin's cut); an origin-less row near the length still
     * plays once two counted rows agree.
     */
    fun findAgreement(entries: List<ShortRow>): Agreed? {
        val parent = HashMap<String, String>()
        fun find(x: String): String { var y = x; while (parent[y] != y) y = parent[y]!!; return y }
        fun join(a: String, b: String) { parent[find(a)] = find(b) }
        val groupOf = HashMap<ShortRow, String>()
        for (e in entries) {
            val p = "p:${e.provider.lowercase()}"
            parent.putIfAbsent(p, p)
            val o = originOf(e.mediaUrl)
            if (o.isNotEmpty()) { val h = "h:$o"; parent.putIfAbsent(h, h); join(p, h) }
            groupOf[e] = p
        }
        var best: Triple<Double, Int, List<String>>? = null
        for (anchor in entries) {
            val near = entries.filter { kotlin.math.abs(it.durationSec - anchor.durationSec) <= AGREE_TOLERANCE_SEC }
            val groups = near.filter { originOf(it.mediaUrl).isNotEmpty() }.map { find(groupOf.getValue(it)) }.toSet().size
            if (groups < 2) continue
            if (best == null || groups > best.second || (groups == best.second && anchor.durationSec > best.first)) best = Triple(anchor.durationSec, groups, near.map { it.key })
        }
        return best?.let { Agreed(it.first, it.third) }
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

    /**
     * A row's identity for the agreement: provider plus file ([failureKey] of the url it
     * is reported with). Row ids are not stable: a VM row is "<provider>-<index>" in the
     * answer (a link refresh re-numbers them) and a device row "device-<provider>" (a
     * re-resolve reuses it for a new file).
     */
    fun rowKey(s: Source): String = failureKey(s.provider, DirectRoute.proxyOf(s).url)

    /** A too-short row for [Agreement.hold], keyed by [rowKey]. */
    fun shortRow(s: Source, durationSec: Double): ShortRow = ShortRow(rowKey(s), s.provider, DirectRoute.proxyOf(s).url, durationSec)

    /** first(key) is true only the first time a row fails in this play (web createReportOnce). */
    class ReportOnce {
        private val seen = HashSet<String>()
        fun first(key: String): Boolean = seen.add(key)
    }

    data class Deal<R>(val sec: Double, val keys: List<String>, val flush: List<R>)

    /**
     * One play's too-short rows and their held failure reports (web createAgreement).
     *   hold     true: the row is a candidate and its report is held. Nothing is held
     *            once a length is accepted or a full-length row played.
     *   accept   the deal or null; sets [acceptedSec]. `flush`: held reports of rows
     *            that do not agree: send them. Again: the agreed rows not dropped.
     *   drop     an agreed row failed for real after acceptance.
     *   settle   a full-length row played: every held report, hold nothing more.
     *   flush    the play ended without agreement: every held report.
     */
    class Agreement<R>(private val movie: Boolean, private val keyOf: (R) -> String) {
        private val entries = LinkedHashMap<String, ShortRow>()
        private val held = LinkedHashMap<String, Pair<String, R>>()
        private val dropped = HashSet<String>()
        private var settled = false
        var acceptedSec: Double? = null
            private set

        private fun take(pred: (String) -> Boolean): List<R> {
            val out = ArrayList<R>()
            val it = held.entries.iterator()
            while (it.hasNext()) { val e = it.next(); if (pred(e.value.first)) { out += e.value.second; it.remove() } }
            return out
        }

        fun hold(row: ShortRow, runtimeMin: Int?, report: R): Boolean {
            if (settled || acceptedSec != null || !movie || !shortCandidate(runtimeMin, row.durationSec)) return false
            entries[row.key] = row
            dropped.remove(row.key)
            held[keyOf(report)] = row.key to report
            return true
        }

        /** The agreement [accept] would make, changing nothing: choose a playable row first. */
        fun peek(): Agreed? {
            if (settled) return null
            val alive = entries.values.filter { it.key !in dropped }
            acceptedSec?.let { sec ->
                val keys = alive.filter { kotlin.math.abs(it.durationSec - sec) <= AGREE_TOLERANCE_SEC }.map { it.key }
                return if (keys.isEmpty()) null else Agreed(sec, keys)
            }
            return findAgreement(alive)
        }

        fun accept(): Deal<R>? {
            val a = peek() ?: return null
            if (acceptedSec != null) return Deal(a.sec, a.keys, emptyList())
            acceptedSec = a.sec
            val agreed = a.keys.toSet()
            take { it in agreed }
            return Deal(a.sec, a.keys, take { true })
        }

        fun drop(key: String) { if (acceptedSec != null) dropped += key }
        fun settle(): List<R> { settled = true; return take { true } }
        fun flush(): List<R> = take { true }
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
        val inner = com.chitram.app.resolve.MultiMoviesResolver.unwrap(url)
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
     * pre-check or an earlier play) is not played again: with a picture on screen
     * that picture stays; with none, the best row not refused in [lang] plays. When
     * every other row is refused too, the pick plays as asked.
     */
    fun manualPick(picked: Source, current: Source?, framed: Boolean, sources: List<Source>, tried: Set<String>, lang: String?, height: Int?): Pick {
        if (!picked.bytesRefused) return Pick.Play(picked)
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

    /**
     * Every row not in [dead], in [nextAlive]'s order (PreCheck probes the first of them).
     * A row with the same file as a dead row comes after the others, but before any row that
     * declares only another language.
     */
    fun ordered(sources: List<Source>, dead: Set<String>, lang: String?, height: Int?): List<Source> {
        val h = height?.takeIf { it > 0 }
        fun langRank(s: Source): Int = langRank(s, lang)
        fun dist(s: Source): Int {
            if (h == null) return 0
            val sh = Ranking.height(s)
            return if (sh <= 0) Int.MAX_VALUE else kotlin.math.abs(sh - h)
        }
        val deadFiles = sources.filter { it.id in dead }.mapNotNullTo(HashSet()) { fileKey(it) }
        return sources.withIndex()
            .filter { (_, s) -> s.id !in dead }
            .sortedWith(
                compareBy<IndexedValue<Source>> { if (it.value.unsupported) 1 else 0 }
                    .thenBy { if (langRank(it.value) == 2) 1 else 0 }
                    .thenBy { if (deadFiles.isNotEmpty() && fileKey(it.value) in deadFiles) 1 else 0 }
                    .thenBy { langRank(it.value) }
                    // Inside rank 1: untagged-ok, then the failed guess, then plain untagged.
                    .thenBy { if (langRank(it.value) == 1) Ranking.langRankOrder(it.value) else 0 }
                    // Refused bytes sink inside the language, never below another language.
                    .thenBy { if (it.value.bytesRefused) 1 else 0 }
                    .thenBy { dist(it.value) }
                    .thenBy { it.index },
            )
            .map { it.value }
    }
}
