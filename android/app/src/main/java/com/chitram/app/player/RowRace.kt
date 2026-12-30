package com.chitram.app.player

import com.chitram.app.data.Source
import com.chitram.app.resolve.Hls
import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.SegmentStash
import com.chitram.app.resolve.StartCap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Start race (RACE-SPEC.md, 2026-12-24; same contract and constants as the web's
 * web/lib/player/startRace.js). Replaces the 1.2.83 background scout.
 *
 * Why: TMDB 1402181 on a Fire TV took 61.4 s to the first frame; about 46 s went
 * to dead rows tried one at a time, one Vidrift row given the 20 s no-frame limit
 * twice. When the first list is ready, up to [RACE_ROWS] rows of the head's
 * language rank are fetched at once, each by the route the player would use
 * (DirectRoute.forPlay, through the player's own client): master, start playlist,
 * first segment (mp4: the first [RACE_MP4_BYTES] by Range). A row is PROVEN when
 * its first segment arrives whole and looks like real media. The first proven
 * row plays, after waiting up to [RACE_GRACE_MS] for a higher-ranked row still
 * in flight. Nobody proven by [RACE_MAX_MS]: the head plays as before.
 *
 * Reuse: the playlists land in PlaylistCache and the first segment in
 * SegmentStash, so the player asks neither again. Rows are never removed: a
 * refused row sinks for this play (PlayPolicy.ordered `refused`; never the server's
 * bytesRefused, so a hand pick still plays it), a proven loser goes first in
 * failover inside its language (PlayPolicy.ordered `proven`).
 *
 * v2, hedged start (RACE-SPEC-V2.md, 2026-12-24): racing BEFORE play slowed healthy
 * heads on the web (Leo 1.06 to 2.24 s, RRR 1.02 to 3.00 s). Now the head plays at
 * once and is never probed ([Hedge]). Only when it has no media bytes at
 * [HEDGE_START_MS] are up to RACE_ROWS - 1 rows of its language probed; from
 * [HEDGE_SWITCH_MS] the player moves once, to a proven row.
 */
/**
 * The one late move of a title (RowRace.latePlan): the head it left and the row it went to.
 * Web twin: m.ctx lateFrom/lateTo, which lives only for the switch.
 */
class LateMove {
    var move: Pair<Source, String>? = null
        private set
    fun moved(head: Source, to: String) { move = head to to }
    /** 1.2.110 gap 3: the target showed a frame, so the move is over (the web drops m.ctx after the switch). */
    fun landed(id: String?) { if (id != null && move?.second == id) move = null }
    fun clear() { move = null }
    /** A row failed: the head to play again ([RowRace.lateReturn]) or null. The move ends either way. */
    fun failed(failedId: String?, list: List<Source>, tried: Set<String>, framed: Boolean, handPick: Boolean): Source? {
        val m = move
        move = null
        return RowRace.lateReturn(failedId, m?.second, m?.first?.let { RowRace.freshCopy(list, it) }, tried, framed, handPick)
    }
}

object RowRace {
    const val RACE_ROWS = 3
    const val RACE_GRACE_MS = 300L
    const val RACE_MAX_MS = 4_000L
    /** A proven row with no frame this long after it starts playing is left. */
    const val PROVEN_NO_FRAME_MS = 10_000L
    /** mp4 rows: one Range read of the head of the file (256 KiB; digits only, web/test/raceGuard.test.js reads them). */
    const val RACE_MP4_BYTES = 262_144
    /**
     * APK hedge timings (RACE-SPEC-V2.md). PROVISIONAL: no phone or TV timing exists.
     * Basis: the APK route from a Mac, 48% of healthy rows without bytes at 2000 ms,
     * 16% at 4000 ms. The web uses 800 / 2500 (its own measurements). Revisit after
     * 1.2.98 with first-frame times from real devices.
     */
    const val HEDGE_START_MS = 1_500L
    const val HEDGE_SWITCH_MS = 4_000L
    /** Under this a "segment" is a placeholder (server segmentVerify MIN_SEGMENT_BYTES). */
    const val RACE_MIN_SEGMENT_BYTES = 1024
    /**
     * APK: one raced segment is read to at most this (Fire TV memory). A larger
     * segment that is still media after this many bytes is proven, not kept.
     */
    const val SEGMENT_READ_CAP = SegmentStash.MAX_ENTRY_BYTES

    enum class Verdict { PENDING, PROVEN, REFUSED, UNKNOWN, SLOW }
    enum class Length { UNKNOWN, OK, SHORTER, MISMATCH }

    data class Result(
        val verdict: Verdict,
        val reason: String? = null,
        /** ms from the race start. */
        val atMs: Long = -1,
        val durationSec: Double? = null,
        val length: Length = Length.UNKNOWN,
        val requests: Int = 0,
        val bytes: Long = 0,
        /** The first segment is kept for the player (SegmentStash). */
        val kept: Boolean = false,
        /** The direct route failed its certificate check (DirectRoute.certFailed). */
        val cert: Boolean = false,
    )

    data class Pick(val rows: List<Source>, val why: String?)

    // ---- Which rows race -------------------------------------------------------

    /** newtv is never fetched from here (CLAUDE.md rule 5). */
    private val NEWTV = Regex("newtv", RegexOption.IGNORE_CASE)
    private val ID_SPLIT = Regex("[^a-z0-9]+")

    /** A name part has a record with `client.race == false` (web twin rowNeverRaced). */
    private fun recordNeverRaced(name: String?): Boolean =
        name.orEmpty().lowercase().split(ID_SPLIT).any { it.isNotEmpty() && com.chitram.app.data.ProviderRecords.get(it)?.race == false }

    fun neverRaced(s: Source): Boolean =
        recordNeverRaced(s.provider) || recordNeverRaced(s.onDevice) || NEWTV.containsMatchIn(s.provider) || NEWTV.containsMatchIn(s.onDevice.orEmpty()) ||
            s.netmirrorCatalog != null || s.id.startsWith("netmirror-", ignoreCase = true) || s.segmentToken != null

    /** Host the bytes really come from: the direct url, or the upstream inside a proxy wrapper. */
    fun rowHost(s: Source): String? {
        val u = s.directUrl ?: DirectRoute.unwrap(s.url)?.first ?: s.url
        return DirectRoute.host(u).takeIf { it != "?" }?.lowercase()
    }

    /**
     * The language the head stands for (web headLanguage): the viewer's language when it
     * carries it, else its first tag, else none (an unlabelled head).
     */
    fun headLanguage(head: Source, lang: String?): String? {
        val langs = head.languages.filter { it.isNotBlank() }
        if (!lang.isNullOrBlank() && langs.any { com.chitram.app.data.Ranking.sameLanguage(it, lang) }) return lang
        return langs.firstOrNull()
    }

    /** [s] carries [want] (a failed Telugu guess does not), or, for an unlabelled head, has no tag either. */
    fun inGroup(s: Source, want: String?): Boolean {
        val langs = s.languages.filter { it.isNotBlank() }
        if (want == null) return langs.isEmpty()
        return langs.any { com.chitram.app.data.Ranking.sameLanguage(it, want) } && s.langRank != com.chitram.app.data.Ranking.GUESS_FAILED
    }

    /**
     * The rows probed beside [head] (web hedgeRows), in list order, or none with the
     * reason. The head is never probed. Up to RACE_ROWS - 1 rows of the head's own
     * language (F1, 2026-12-24 review: v1 took "any other language" as one group),
     * each from another provider and host than the head and each other. [dead]: rows
     * already failed or refused this play.
     */
    fun hedgeRows(ordered: List<Source>, head: Source, lang: String?, picked: Boolean, dead: Set<String> = emptySet()): Pick {
        if (picked) return Pick(emptyList(), "viewer-pick")
        if (head.langRank == com.chitram.app.data.Ranking.GUESS_FAILED) return Pick(emptyList(), "head-guess-failed")
        val want = headLanguage(head, lang)
        val group = ordered.filter { s ->
            s.id != head.id && inGroup(s, want) && !neverRaced(s) && !s.unsupported && !s.dash && !s.bytesRefused && s.id !in dead
        }
        val allSuspect = group.isNotEmpty() && group.all { it.lengthSuspect }
        val rows = ArrayList<Source>()
        val providers = hashSetOf(head.provider.lowercase())
        val hosts = HashSet<String>()
        rowHost(head)?.let { hosts += it }
        for (s in group) {
            if (rows.size >= RACE_ROWS - 1) break
            if (s.lengthSuspect && !allSuspect) continue
            val p = s.provider.lowercase()
            val h = rowHost(s)
            if (p in providers || (h != null && h in hosts)) continue
            providers += p
            if (h != null) hosts += h
            rows += s
        }
        return if (rows.isEmpty()) Pick(emptyList(), "one-row") else Pick(rows, null)
    }

    /**
     * Late rows (phone 1.2.108, FINDINGS F2, 2026-12-26; web startRace.js latePlan). [direct]: a row
     * that is never probed (NetMirror) and goes on screen as it would in failover, with no
     * extra request. [probe]: rows for a hedge on the head, today's limits.
     */
    data class LatePlan(val direct: Source?, val probe: List<Source>, val why: String?)

    /**
     * What a row that joined after the start may do for a head that shows no sign of life
     * ([headAlive]: no response, no bytes, no frame). Rows of the head's language only
     * (Telugu ahead of any other: a lower language never replaces it), each on another
     * provider and host than the head and each other: checks to the head's host wait for
     * its frame (HostHold), so a row there could never prove in time. The first such row
     * decides: never probed ([neverRaced]) goes [LatePlan.direct]; else up to RACE_ROWS - 1
     * probeable rows race. [dead]: failed or refused this play. [seen]: already raced this play.
     */
    fun latePlan(ordered: List<Source>, head: Source, lang: String?, picked: Boolean, headAlive: Boolean,
                 dead: Set<String> = emptySet(), seen: Set<String> = emptySet()): LatePlan {
        if (picked) return LatePlan(null, emptyList(), "viewer-pick")
        if (headAlive) return LatePlan(null, emptyList(), "head-alive")
        if (head.langRank == com.chitram.app.data.Ranking.GUESS_FAILED) return LatePlan(null, emptyList(), "head-guess-failed")
        val want = headLanguage(head, lang)
        val providers = hashSetOf(head.provider.lowercase())
        val hosts = HashSet<String>()
        rowHost(head)?.let { hosts += it }
        val picks = ArrayList<Source>()
        for (s in ordered) {
            if (picks.size >= RACE_ROWS - 1) break
            if (s.id == head.id || !inGroup(s, want) || s.unsupported || s.dash || s.bytesRefused || s.lengthSuspect) continue
            if (s.id in dead || s.id in seen) continue
            val p = s.provider.lowercase()
            val h = rowHost(s)
            if (p in providers || (h != null && h in hosts)) continue
            providers += p
            if (h != null) hosts += h
            picks += s
        }
        val first = picks.firstOrNull() ?: return LatePlan(null, emptyList(), "no-late-row")
        if (neverRaced(first)) return LatePlan(first, emptyList(), null)
        return LatePlan(null, picks.filterNot { neverRaced(it) }, null)
    }

    /** When a late plan acts: today's HEDGE_START_MS after the head started, or now if that has passed. */
    /**
     * Review of 1.2.110: the head's sign of life for [latePlan], the same on web
     * (startRace.js signOfLife): a frame, any byte of this play (a playlist counts), a
     * buffer, a duration or a ready player. The web read buffer and duration only.
     */
    fun signOfLife(frame: Boolean, bytes: Boolean, buffered: Boolean, duration: Boolean, ready: Boolean): Boolean =
        frame || bytes || buffered || duration || ready

    /**
     * Review of 1.2.110: the late move went blind to a never-probed row. When that row
     * ([lateTo]) fails before a frame, the head it left plays again, unless the viewer
     * picked by hand or the head itself failed this play ([tried]). Web: startRace.js lateReturn.
     */
    fun lateReturn(failedId: String?, lateTo: String?, head: Source?, tried: Set<String>, framed: Boolean, handPick: Boolean): Source? =
        if (failedId == null || failedId != lateTo || head == null || framed || handPick || head.id in tried) null else head

    fun lateDueAt(headStartedAt: Long, now: Long, startMs: Long = HEDGE_START_MS): Long = maxOf(now, headStartedAt + startMs)

    /** The newest copy of [row] in [list] (a join may have changed its languages meanwhile), else [row]. */
    fun freshCopy(list: List<Source>, row: Source): Source = list.firstOrNull { it.id == row.id } ?: row

    /**
     * The head has media bytes (HLS): a finished media load of this play, not an init
     * segment, not audio only or text, and not a tiny placeholder (some providers answer
     * HTTP 200 with a 70 to 72 byte image). LoadMarks.segmentLoaded is not enough: init
     * segments and late loads of an old row set it.
     */
    fun headHasBytes(dataType: Int, trackType: Int, ours: Boolean, bytesLoaded: Long): Boolean =
        ours && dataType == androidx.media3.common.C.DATA_TYPE_MEDIA &&
            trackType != androidx.media3.common.C.TRACK_TYPE_AUDIO && trackType != androidx.media3.common.C.TRACK_TYPE_TEXT &&
            bytesLoaded >= RACE_MIN_SEGMENT_BYTES

    /** mp4: media3 reports the load only at the end of the file, so buffered data is the signal. */
    fun mp4HasBytes(progressive: Boolean, bufferedMs: Long): Boolean = progressive && bufferedMs > 0

    // ---- Media bytes (web judgeMedia) -----------------------------------------

    private fun ascii(b: ByteArray, n: Int, max: Int = 512): String = String(b, 0, minOf(n, max), Charsets.ISO_8859_1)

    private fun looksLikeHtml(b: ByteArray, n: Int): Boolean {
        val h = ascii(b, n).trimStart().lowercase()
        return h.startsWith("<!doctype") || h.startsWith("<html") || h.contains("<html") ||
            h.startsWith("<?xml") || h.startsWith("<head") || h.startsWith("<body")
    }

    private fun looksLikeText(b: ByteArray, n: Int): Boolean {
        val m = minOf(n, 512)
        if (m == 0) return false
        var p = 0
        for (i in 0 until m) { val c = b[i].toInt() and 0xff; if (c == 9 || c == 10 || c == 13 || c in 32..126) p++ }
        return p.toDouble() / m > 0.97
    }

    /** MPEG-TS: 0x47 every 188 bytes. CastleTV wraps segments in a fake image header, so it is searched. */
    private fun hasTsSync(b: ByteArray, n: Int): Boolean {
        var i = 0
        while (i + 188 * 2 < n && i < 2048) {
            if (b[i] == 0x47.toByte() && b[i + 188] == 0x47.toByte() && b[i + 376] == 0x47.toByte()) return true
            i++
        }
        return false
    }

    private fun indexOfAscii(b: ByteArray, n: Int, word: String, limit: Int = 4096): Int {
        val end = minOf(n, limit) - word.length
        var i = 0
        outer@ while (i <= end) {
            for (j in word.indices) if (b[i + j] != word[j].code.toByte()) { i++; continue@outer }
            return i
        }
        return -1
    }

    private fun containerOf(b: ByteArray, n: Int): String? = when {
        hasTsSync(b, n) -> "ts"
        listOf("ftyp", "styp", "moof", "moov", "sidx", "mdat").any { indexOfAscii(b, n, it) >= 0 } -> "mp4"
        n >= 4 && b[0] == 0x1a.toByte() && b[1] == 0x45.toByte() && b[2] == 0xdf.toByte() && b[3] == 0xa3.toByte() -> "mkv"
        else -> null
    }

    private fun isImage(b: ByteArray, n: Int): Boolean = n >= 4 && (
        (b[0] == 0x89.toByte() && b[1] == 0x50.toByte()) || (b[0] == 0xff.toByte() && b[1] == 0xd8.toByte()) ||
            (b[0] == 0x47.toByte() && b[1] == 0x49.toByte() && b[2] == 0x46.toByte()) ||
            (indexOfAscii(b, n, "RIFF", 4) == 0 && indexOfAscii(b, n, "WEBP", 16) == 8))

    /**
     * One verdict on fetched bytes ([head] holds the first bytes, [total] the whole
     * length read): PROVEN real media, REFUSED (an error, a page, a placeholder) or
     * UNKNOWN (binary we cannot read: not proof of death).
     */
    fun judgeMedia(head: ByteArray, headLen: Int, total: Long, status: Int = 200, contentType: String? = null, encrypted: Boolean = false): Pair<Verdict, String?> {
        val ct = contentType.orEmpty().lowercase()
        if (status !in 200..299) return Verdict.REFUSED to "http $status"
        if (looksLikeHtml(head, headLen)) return Verdict.REFUSED to "html"
        if (total < RACE_MIN_SEGMENT_BYTES) return Verdict.REFUSED to "short ${total}b"
        if (containerOf(head, headLen) != null) return Verdict.PROVEN to null
        if (ct.contains("text/html")) return Verdict.REFUSED to "html"
        if (looksLikeText(head, headLen)) return Verdict.REFUSED to "text"
        // AES-128 bytes look random: a whole, non-text segment is the proof we can have.
        if (encrypted) return Verdict.PROVEN to "encrypted"
        if (isImage(head, headLen)) return Verdict.REFUSED to "image"
        return Verdict.UNKNOWN to "container-unknown"
    }

    /** File length from an mp4 `mvhd` box in the bytes read, or null. */
    fun mp4DurationSec(b: ByteArray, n: Int): Double? {
        val i = indexOfAscii(b, n, "mvhd", n)
        if (i < 4 || i + 36 > n) return null
        fun u32(at: Int): Long = ((b[at].toLong() and 0xff) shl 24) or ((b[at + 1].toLong() and 0xff) shl 16) or ((b[at + 2].toLong() and 0xff) shl 8) or (b[at + 3].toLong() and 0xff)
        val v1 = b[i + 4].toInt() == 1
        val scale = if (v1) u32(i + 24) else u32(i + 16)
        val dur = if (v1) u32(i + 28) * 4294967296L + u32(i + 32) else u32(i + 20)
        if (scale <= 0 || dur <= 0) return null
        return Math.round(dur.toDouble() / scale * 10) / 10.0
    }

    // ---- The decision (web pickWinner) -----------------------------------------

    data class Decision(val decided: Boolean, val winner: Source? = null, val waitUntil: Long = 0)

    private fun lengthRank(r: Result?): Int = if (r?.length == Length.SHORTER) 1 else 0

    /**
     * Pure. A proven row of length MISMATCH never wins; SHORTER ranks after every
     * full or unknown length. [startedAt]/[now] in ms.
     */
    fun pickWinner(rows: List<Source>, results: Map<String, Result>, startedAt: Long, now: Long,
                   graceMs: Long = RACE_GRACE_MS, maxMs: Long = RACE_MAX_MS): Decision {
        val deadline = startedAt + maxMs
        fun key(i: Int, r: Result?) = lengthRank(r) * 1000 + i
        var best: Triple<Source, Result, Int>? = null
        rows.forEachIndexed { i, row ->
            val r = results[row.id]
            if (r?.verdict != Verdict.PROVEN || r.length == Length.MISMATCH) return@forEachIndexed
            val k = key(i, r)
            if (best == null || k < best!!.third) best = Triple(row, r, k)
        }
        val pending = rows.indices.filter { results[rows[it].id].let { r -> r == null || r.verdict == Verdict.PENDING } }
        val b = best
        if (b == null) {
            if (pending.isEmpty() || now >= deadline) return Decision(true, null)
            return Decision(false, waitUntil = deadline)
        }
        if (pending.none { key(it, null) < b.third }) return Decision(true, b.first)
        val until = minOf(startedAt + maxOf(0L, b.second.atMs) + graceMs, deadline)
        if (now >= until) return Decision(true, b.first)
        return Decision(false, waitUntil = until)
    }

    fun lengthOf(durationSec: Double?, runtimeMin: Int?, movie: Boolean, strict: Boolean): Length {
        if (!movie || durationSec == null || durationSec <= 0) return Length.UNKNOWN
        return when (PlayPolicy.lengthVerdict(runtimeMin, (durationSec * 1000).toLong(), movie = true, strict = strict)) {
            PlayPolicy.Runtime.OK -> Length.OK
            PlayPolicy.Runtime.SHORTER -> Length.SHORTER
            PlayPolicy.Runtime.MISMATCH -> Length.MISMATCH
            else -> Length.UNKNOWN
        }
    }

    /** One line per hedge: providers and reasons only, never urls (web raceLine). */
    fun line(head: Source?, probesAtMs: Long?, rows: List<Source>, results: Map<String, Result>, winner: Source?, decidedMs: Long, note: String? = null, reusedBytes: Long = -1): String {
        var req = 0
        var bytes = 0L
        val parts = rows.map { row ->
            val r = results[row.id] ?: Result(Verdict.PENDING)
            req += r.requests; bytes += r.bytes
            val len = if (r.length == Length.SHORTER || r.length == Length.MISMATCH) ",${r.length.name.lowercase()}" else ""
            when (r.verdict) {
                Verdict.PROVEN -> "${row.provider}:proven@${r.atMs}ms$len"
                Verdict.PENDING -> "${row.provider}:pending"
                else -> "${row.provider}:${r.verdict.name.lowercase()}(${r.reason ?: "?"})" + if (r.atMs >= 0) "@${r.atMs}ms" else ""
            }
        }
        val pre = if (head == null) "[race]" else "[race] hedge head=${head.provider} " + if (probesAtMs != null) "probes@${probesAtMs}ms" else "probes=none"
        return "$pre rows=${rows.size} ${parts.joinToString(" ")} winner=${winner?.provider ?: "none(${note ?: "head plays"})"} decided=${decidedMs}ms req=$req bytes=$bytes" +
            if (reusedBytes >= 0) " kept=${reusedBytes}B" else ""
    }

    /** Proven-first and refused marks for this play: same rows, same order. */
    fun refusedIds(results: Map<String, Result>): Set<String> =
        results.filterValues { it.verdict == Verdict.REFUSED || (it.verdict == Verdict.PROVEN && it.length == Length.MISMATCH) }.keys

    fun provenIds(results: Map<String, Result>): Set<String> =
        results.filterValues { it.verdict == Verdict.PROVEN && it.length != Length.MISMATCH }.keys

    // ---- No repeats on the same dead row ---------------------------------------

    /**
     * The no-frame limit for the row on screen: a row proven in the race gets
     * [PROVEN_NO_FRAME_MS], unless it is the last playable row (today's patience).
     * Null: today's limits (PlayPolicy.hardMs and the flowing extension).
     */
    fun provenNoFrameMs(proven: Boolean, lastPlayable: Boolean): Long? = if (proven && !lastPlayable) PROVEN_NO_FRAME_MS else null

    /**
     * F6 (2026-12-24 review): a proven row playing direct met two limits at 10 s, the
     * proven no-frame limit (next row) and the direct timer (then: same row via the proxy),
     * and the first to run won. The order is now fixed: with the proven limit in force
     * ([provenNoFrameMs] non-null), "no frame by 10 s" yields to it, so the row is left
     * for the next one and never repeated via its proxy (RACE-SPEC "No repeats").
     * Since 2026-12-26 the direct timer only logs a stall (no proxy retry), so either
     * way the watchdogs move to the next row.
     */
    fun directTimerYields(provenNoFrameMs: Long?, why: String?): Boolean =
        provenNoFrameMs != null && why == "no-first-frame-10s"

    // ---- The hedge (web runHedge) ----------------------------------------------

    /** What the hedge decided: the row to move to (or none), every verdict, and its log line. */
    data class Outcome(val winner: Source?, val results: Map<String, Result>, val line: String,
                       /** A held failure ended because the head got media bytes (or a frame): the head plays on. */
                       val headRecovered: Boolean = false,
                       /** A held failure ended because the hedge was cancelled (another row, Back, a new title). */
                       val cancelled: Boolean = false)

    /**
     * RACE-SPEC-V2.md. Starts when [head] is handed to the player; the head is never
     * probed. At [startMs] with no head bytes ([headBytesNow], or [headBytes] from the
     * load event) [rows] are probed in parallel. From [switchMs], still without head
     * bytes, the best proven row goes to [onSwitch] once; a row proven later goes on
     * its proof, until [maxMs] after the probes began; then [onEnd] (the head plays on).
     * [headFailed]: the head failed outright; its continuation gets the best proven row
     * at once, or the first proof, or null at [maxMs] (normal failover).
     *
     * Every callback and every state change runs in [scope] (Main in the player); the
     * probes do their blocking work on IO inside [probe]. A shorter proven copy is never
     * moved to while the head is known full length; a wrong length never wins.
     */
    class Hedge(
        private val scope: CoroutineScope,
        val head: Source,
        val rows: List<Source>,
        private val runtimeMin: Int?,
        private val movie: Boolean,
        private val strict: Boolean,
        private val startMs: Long = HEDGE_START_MS,
        private val switchMs: Long = HEDGE_SWITCH_MS,
        private val maxMs: Long = RACE_MAX_MS,
        private val graceMs: Long = RACE_GRACE_MS,
        private val now: () -> Long = System::currentTimeMillis,
        /** When the head started (a late hedge: its delays count from the head, not the join). */
        startedAt: Long? = null,
        private val headBytesNow: () -> Boolean = { false },
        private val probe: suspend (Source) -> Result,
        private val onResult: (Map<String, Result>) -> Unit = {},
        private val onSwitch: (Outcome) -> Unit,
        private val onEnd: (Outcome) -> Unit,
    ) {
        enum class State { WAITING, PROBING, OVER }

        var state = State.WAITING; private set
        private val t0 = startedAt ?: now()
        private var probesAt = -1L
        private val results = LinkedHashMap<String, Result>()
        private val jobs = HashMap<String, Job>()
        private var timer: Job? = null
        private var failCont: ((Source?, Outcome) -> Unit)? = null
        private val headLength = lengthOf(head.durationSec, runtimeMin, movie, strict)

        /** Verdicts so far (copy). */
        fun results(): Map<String, Result> = LinkedHashMap(results)

        init {
            if (rows.isEmpty()) state = State.OVER
            else timer = scope.launch {
                delay(maxOf(0L, t0 + startMs - now()))
                if (headBytesNow()) headBytes() else startProbes()
            }
        }

        /**
         * The head got media bytes: stop the probes, keep the facts, the head plays on.
         * A held failure ([headFailed]) is answered with [Outcome.headRecovered], so the
         * caller judges the play normally again.
         */
        fun headBytes() {
            if (state == State.OVER) return
            dropPending(asSlow = false)
            val at = now() - t0
            val cont = failCont
            over()
            val out = outcome(null, "head bytes@${at}ms")
            if (cont != null) cont(null, out.copy(headRecovered = true)) else onEnd(out)
        }

        /**
         * The head failed outright (on its own route: the caller tries its retry first;
         * no proxy retry follows, owner decision 2026-12-26). False when the hedge is over (the caller fails over as before);
         * else [cont] runs exactly once: with the row to go to, or null with no proof,
         * or null with [Outcome.headRecovered] or [Outcome.cancelled]. The newest failure
         * owns the hold: a continuation it replaces is never called (review 2026-12-25:
         * the old one was kept and the new one dropped, so the proxy's failure hung).
         */
        fun headFailed(cont: (Source?, Outcome) -> Unit): Boolean {
            if (state == State.OVER) return false
            failCont = cont
            if (state == State.WAITING) { timer?.cancel(); startProbes() } else evaluate()
            return true
        }

        /** The head plays again (a retry of the same route): a failure held for the older play is dropped, unanswered. */
        fun release() {
            if (state == State.OVER || failCont == null) return
            failCont = null
            evaluate()
        }

        /** A new title, a viewer pick, another row on screen or Back: every fetch and callback stops. */
        fun cancel() {
            if (state == State.OVER) return
            val cont = failCont
            over()
            jobs.values.forEach { it.cancel() }
            if (cont != null) cont(null, outcome(null, "cancelled").copy(cancelled = true))
        }

        private fun over() { state = State.OVER; timer?.cancel(); timer = null }

        private fun outcome(winner: Source?, note: String? = null) =
            Outcome(winner, LinkedHashMap(results), line(head, if (probesAt < 0) null else probesAt - t0, if (probesAt < 0) emptyList() else rows, results, winner, now() - t0, note))

        private fun dropPending(asSlow: Boolean) {
            for (row in rows) {
                if (results[row.id]?.verdict != Verdict.PENDING) continue
                jobs[row.id]?.cancel()
                if (asSlow) results[row.id] = Result(Verdict.SLOW, "cut ${maxMs}ms", atMs = maxMs) else results.remove(row.id)
            }
        }

        /** The proven rows the player may be moved to: a shorter copy never replaces a full-length head. */
        private fun usable(): Map<String, Result> {
            if (headLength != Length.OK) return results
            return results.mapValues { (_, r) -> if (r.verdict == Verdict.PROVEN && r.length == Length.SHORTER) r.copy(verdict = Verdict.REFUSED, reason = "shorter than head") else r }
        }

        private fun bestProven(m: Map<String, Result>): Source? {
            var best: Pair<Source, Int>? = null
            rows.forEachIndexed { i, row ->
                val r = m[row.id]
                if (r?.verdict != Verdict.PROVEN || r.length == Length.MISMATCH) return@forEachIndexed
                val k = lengthRank(r) * 1000 + i
                if (best == null || k < best!!.second) best = row to k
            }
            return best?.first
        }

        private fun finish(winner: Source?) {
            val cont = failCont
            over()
            dropPending(asSlow = false)
            // Rule 6: a head left for no bytes is slow, not dead: it keeps its place.
            if (winner != null && cont == null) results[head.id] = Result(Verdict.SLOW, "no bytes", atMs = now() - t0)
            val out = outcome(winner)
            when {
                cont != null -> cont(winner, out)
                winner != null -> onSwitch(out)
                else -> onEnd(out)
            }
        }

        private fun evaluate() {
            if (state != State.PROBING) return
            val t = now()
            val deadline = probesAt + maxMs
            if (t >= deadline) dropPending(asSlow = true)
            val pending = results.values.any { it.verdict == Verdict.PENDING }
            var wake = deadline
            if (failCont != null) {
                val w = bestProven(usable())
                if (w != null || !pending || t >= deadline) { finish(w); return }
            } else if (t - t0 >= switchMs) {
                // The load event may have been missed (mp4 reports at the end of the file).
                if (headBytesNow()) { headBytes(); return }
                val p = pickWinner(rows, usable(), probesAt, t, graceMs, maxMs)
                if (p.decided) { finish(p.winner); return }
                wake = minOf(wake, p.waitUntil)
            } else wake = minOf(wake, t0 + switchMs)
            timer?.cancel()
            timer = scope.launch { delay(maxOf(1L, wake - now())); evaluate() }
        }

        private fun startProbes() {
            if (state != State.WAITING) return
            state = State.PROBING
            probesAt = now()
            for (row in rows) {
                results[row.id] = Result(Verdict.PENDING)
                jobs[row.id] = scope.launch {
                    val r = withTimeoutOrNull(maxOf(1L, probesAt + maxMs - now())) {
                        try { probe(row) } catch (e: Exception) {
                            if (e is kotlinx.coroutines.CancellationException) throw e
                            Result(Verdict.UNKNOWN, e.javaClass.simpleName)
                        }
                    } ?: Result(Verdict.SLOW, "cut ${maxMs}ms")
                    if (state != State.PROBING || results[row.id]?.verdict != Verdict.PENDING) return@launch
                    val len = if (r.verdict == Verdict.PROVEN) lengthOf(r.durationSec, runtimeMin, movie, strict) else Length.UNKNOWN
                    results[row.id] = r.copy(atMs = if (r.verdict == Verdict.SLOW) maxMs else now() - probesAt, length = len)
                    onResult(LinkedHashMap(results))
                    evaluate()
                }
            }
            evaluate()
        }
    }

    // ---- One row over HTTP -------------------------------------------------------

    /** The certificate check failed (TV clock 17 days behind: "Chain validation failed", "Trust anchor"). */
    fun isCertError(e: Throwable?): Boolean = generateSequence(e) { it.cause }.take(8).any { t ->
        t is java.security.cert.CertificateException || t is java.security.cert.CertPathValidatorException ||
            t is javax.net.ssl.SSLPeerUnverifiedException ||
            (t is javax.net.ssl.SSLHandshakeException && (t.message.orEmpty().contains("Chain validation failed", true) ||
                t.message.orEmpty().contains("Trust anchor", true) || t.message.orEmpty().contains("certificate", true) || t.cause is java.security.cert.CertificateException))
    }

    private class Read(val head: ByteArray, val headLen: Int, val total: Long, val code: Int, val type: String?, val capped: Boolean)

    private fun read(client: OkHttpClient, url: String, deadlineMs: Long, range: String? = null, record: SegmentStash.Record? = null, max: Long = SEGMENT_READ_CAP.toLong()): Read {
        val b = Request.Builder().url(url)
        if (range != null) b.header("Range", range)
        if (record != null) b.tag(SegmentStash.Record::class.java, record)
        val c = com.chitram.app.resolve.FirstSegment.bounded(client.newCall(b.build()), deadlineMs)
        try {
            c.execute().use { r ->
                val head = ByteArray(4096)
                var headLen = 0
                var total = 0L
                val src = r.body?.source()
                val buf = ByteArray(64 * 1024)
                if (r.isSuccessful && src != null) {
                    while (total < max) {
                        val n = src.read(buf, 0, minOf(buf.size.toLong(), max - total).toInt())
                        if (n < 0) break
                        if (headLen < head.size) { val k = minOf(n, head.size - headLen); System.arraycopy(buf, 0, head, headLen, k); headLen += k }
                        total += n
                    }
                } else if (src != null) {
                    val n = src.read(head, 0, head.size); if (n > 0) headLen = n
                    total = headLen.toLong()
                }
                return Read(head, headLen, total, r.code, r.header("Content-Type"), total >= max)
            }
        } finally { c.cancel() }
    }

    /** A playlist read: status, text (null when not 2xx or over [PlaylistCache.MAX_BODY]), the url after redirects (F2). */
    private class Text(val code: Int, val text: String?, val finalUrl: String, val tooLarge: Boolean = false)

    /**
     * F7: at most PlaylistCache.MAX_BODY (the largest kept playlist; RRR's vidrift ones are
     * 1.6 MB) is read. F2: the base for the playlist's uris is the url after redirects, as
     * media3 takes it (OkHttpDataSource.getUri is response.request.url).
     */
    private fun readText(client: OkHttpClient, url: String, deadlineMs: Long): Text {
        val c = com.chitram.app.resolve.FirstSegment.bounded(client.newCall(Request.Builder().url(url).build()), deadlineMs)
        try {
            c.execute().use { r ->
                val final = r.request.url.toString()
                if (!r.isSuccessful) return Text(r.code, null, final)
                val src = r.body?.source() ?: return Text(r.code, "", final)
                val cap = com.chitram.app.resolve.PlaylistCache.MAX_BODY.toLong()
                if (src.request(cap + 1)) return Text(r.code, null, final, tooLarge = true)
                return Text(r.code, src.readUtf8(), final)
            }
        } finally { c.cancel() }
    }

    /** First segment of a media playlist, its key method, byte range and the playlist's length (ENDLIST only). */
    internal data class Media(val segment: String?, val encrypted: Boolean, val byteRange: String?, val durationSec: Double?)

    internal fun media(text: String, base: String): Media {
        var seg: String? = null
        var enc = false
        var range: String? = null
        var sum = 0.0
        for (raw in text.lineSequence()) {
            val l = raw.trim()
            when {
                l.startsWith("#EXT-X-KEY", true) && seg == null -> enc = !l.contains("METHOD=NONE", true)
                l.startsWith("#EXT-X-BYTERANGE:", true) && seg == null -> range = l.substringAfter(':').trim()
                l.startsWith("#EXTINF:", true) -> sum += l.substringAfter(':').substringBefore(',').trim().toDoubleOrNull() ?: 0.0
                l.isNotEmpty() && !l.startsWith("#") && seg == null -> seg = Hls.resolve(l, base)
            }
        }
        val ended = text.contains("#EXT-X-ENDLIST")
        return Media(seg, enc, range, if (ended && sum > 0) sum else null)
    }

    private fun rangeHeader(byteRange: String?): String? {
        val m = byteRange?.split('@') ?: return null
        val len = m[0].trim().toLongOrNull() ?: return null
        val off = m.getOrNull(1)?.trim()?.toLongOrNull() ?: 0L
        return "bytes=$off-${off + len - 1}"
    }

    /**
     * Blocking: one row, one fetch each, no retries. [url] is the url the player
     * would open, [client] the player's client for it (its headers, token, kept
     * playlists). A certificate failure is UNKNOWN with [Result.cert] set.
     * Verdicts as the web's probeRow (F7): any non-2xx answer, a page in place of a
     * playlist, a master with no variant or a playlist with no segment is REFUSED; a
     * network error is UNKNOWN; the deadline is SLOW. [record]: the stash ticket the
     * first segment is kept under (VOD only: a live playlist's segment is not kept).
     */
    fun fetchRow(client: OkHttpClient, url: String, progressive: Boolean, deadlineMs: Long, record: SegmentStash.Record? = null): Result {
        var req = 0
        var bytes = 0L
        try {
            if (progressive) {
                val r = read(client, url, deadlineMs, range = "bytes=0-${RACE_MP4_BYTES - 1}", max = RACE_MP4_BYTES.toLong())
                req++; bytes += r.total
                val (v, why) = judgeMedia(r.head, r.headLen, r.total, if (r.code == 206) 200 else r.code, r.type)
                return Result(v, why, durationSec = mp4DurationSec(r.head, r.headLen), requests = req, bytes = bytes)
            }
            val m = readText(client, url, deadlineMs)
            req++; bytes += m.text?.length ?: 0
            if (m.tooLarge) return Result(Verdict.UNKNOWN, "playlist too large", requests = req, bytes = bytes)
            val master = m.text ?: return Result(Verdict.REFUSED, "master http ${m.code}", requests = req, bytes = bytes)
            if (!PlaylistInterceptor.isPlaylistText(master)) return Result(Verdict.REFUSED, if (looksLikeHtml(master.toByteArray(Charsets.ISO_8859_1), minOf(master.length, 512))) "master html" else "master not hls", requests = req, bytes = bytes)
            val mediaText: String
            val mediaUrl: String
            if (MasterPlaylist.isMaster(master)) {
                val vs = MasterPlaylist.variants(master)
                val v = MasterPlaylist.startVariant(vs, StartCap.START_BPS)
                    ?: return Result(Verdict.REFUSED, "no variants", requests = req, bytes = bytes)
                val t = readText(client, Hls.resolve(v.uri, m.finalUrl), deadlineMs)
                req++; bytes += t.text?.length ?: 0
                if (t.tooLarge) return Result(Verdict.UNKNOWN, "playlist too large", requests = req, bytes = bytes)
                mediaText = t.text ?: return Result(Verdict.REFUSED, "playlist http ${t.code}", requests = req, bytes = bytes)
                if (!PlaylistInterceptor.isPlaylistText(mediaText)) return Result(Verdict.REFUSED, "playlist not hls", requests = req, bytes = bytes)
                mediaUrl = t.finalUrl
            } else { mediaText = master; mediaUrl = m.finalUrl }
            val md = media(mediaText, mediaUrl)
            val seg = md.segment ?: return Result(Verdict.REFUSED, "no segments", requests = req, bytes = bytes)
            val range = rangeHeader(md.byteRange)
            val vod = mediaText.contains("#EXT-X-ENDLIST")
            val keep = if (range == null && vod) record else null
            val r = read(client, seg, deadlineMs, range = range, record = keep)
            req++; bytes += r.total
            val (v, why) = judgeMedia(r.head, r.headLen, r.total, if (r.code == 206) 200 else r.code, r.type, md.encrypted)
            return Result(v, why, durationSec = md.durationSec, requests = req, bytes = bytes, kept = keep != null && !r.capped)
        } catch (e: Exception) {
            if (isCertError(e)) return Result(Verdict.UNKNOWN, "cert", requests = req, bytes = bytes, cert = true)
            if (e is java.io.InterruptedIOException) return Result(Verdict.SLOW, "timeout", requests = req, bytes = bytes)
            return Result(Verdict.UNKNOWN, e.javaClass.simpleName, requests = req, bytes = bytes)
        }
    }

    /** [fetchRow] on IO, cancellable. */
    suspend fun probe(client: OkHttpClient, url: String, progressive: Boolean, deadlineMs: Long, record: SegmentStash.Record? = null): Result =
        runInterruptible(Dispatchers.IO) { fetchRow(client, url, progressive, deadlineMs, record) }
}
