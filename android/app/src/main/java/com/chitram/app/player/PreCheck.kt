package com.chitram.app.player

import com.chitram.app.data.Source
import com.chitram.app.resolve.FirstSegment
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Bounded parallel pre-check (owner 2026-12-19: "start multiple links to make it
 * faster"). On Play and on each failover the first media segment of the next
 * [MAX_PROBES] rows is asked at once (FirstSegment, Range bytes=0-15, [CAP_MS]
 * each), and the highest-ranked row not refused plays.
 *
 * Rules:
 *  - It only skips dead rows; it never reorders live ones. A row with no verdict
 *    (timeout, network error, not probed) counts as live.
 *  - The window holds only rows of the first row's language rank
 *    (PlayPolicy.langRank): a faster row in a later language never beats one in
 *    the viewer's language. Telugu first stays absolute.
 *  - At most [MAX_PROBES] probes; no extra player.
 *  - A refused row is kept, marked bytesRefused ([mark]: it sinks inside its
 *    language) and logged. No row or language is dropped.
 *  - Every probe refused: null, and the caller plays as before (serial).
 */
object PreCheck {
    const val MAX_PROBES = 3
    const val CAP_MS = 1_500L

    /**
     * Rows whose first segment is worth asking: HLS rows only. A progressive file
     * or a DASH row has no media playlist; NetMirror is never probed (its CDN and
     * newtv throttle bursts, CLAUDE.md rule 5).
     */
    fun probeable(s: Source): Boolean =
        !s.progressive && !s.dash && !s.unsupported && !s.bytesRefused &&
            !s.provider.equals("netmirror", true) && !(s.onDevice?.equals("netmirror", true) ?: false)

    /** The rows raced: up to [MAX_PROBES] from the top, all of the first row's language rank. */
    fun window(ordered: List<Source>, lang: String?): List<Source> {
        val head = ordered.firstOrNull() ?: return emptyList()
        val rank = PlayPolicy.langRank(head, lang)
        return ordered.take(MAX_PROBES).takeWhile { !it.unsupported && PlayPolicy.langRank(it, lang) == rank }
    }

    /**
     * The row to play from [ordered] (already ranked, best first). Probes run in
     * [scope]: the ones still running when a row is picked go on to their cap and
     * still report through [onVerdict], so the next failover knows them.
     * A window of one row is not probed (nothing to skip to inside the language).
     */
    suspend fun choose(
        scope: CoroutineScope,
        ordered: List<Source>,
        lang: String?,
        capMs: Long = CAP_MS,
        onVerdict: (Source, FirstSegment.Result) -> Unit = { _, _ -> },
        probe: suspend (Source) -> FirstSegment.Result,
    ): Source? {
        val head = ordered.firstOrNull() ?: return null
        val win = window(ordered, lang)
        if (win.size < 2) return head
        val known = FirstSegment.Result(FirstSegment.Verdict.REFUSED, null, "known")
        val none = FirstSegment.Result(FirstSegment.Verdict.UNKNOWN, null, "not probed")
        val jobs: List<Deferred<FirstSegment.Result>> = win.map { s ->
            scope.async {
                val r = when {
                    s.bytesRefused -> known
                    !probeable(s) -> none
                    else -> try {
                        withTimeoutOrNull(capMs) { probe(s) } ?: FirstSegment.Result(FirstSegment.Verdict.UNKNOWN, null, "timeout ${capMs}ms")
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        FirstSegment.Result(FirstSegment.Verdict.UNKNOWN, null, e.javaClass.simpleName)
                    }
                }
                if (r !== known && r !== none) onVerdict(s, r)
                r
            }
        }
        for ((i, s) in win.withIndex()) {
            if (jobs[i].await().verdict != FirstSegment.Verdict.REFUSED) return s
        }
        return null
    }

    /**
     * 1.2.83: the failover candidates after the head (which plays at once, never
     * probed): up to [MAX_PROBES] probeable rows of the head's language rank, not in
     * [skip] (already probed for this title).
     */
    fun candidates(ordered: List<Source>, lang: String?, skip: Set<String>): List<Source> {
        val head = ordered.firstOrNull() ?: return emptyList()
        val rank = PlayPolicy.langRank(head, lang)
        return ordered.drop(1).takeWhile { !it.unsupported && PlayPolicy.langRank(it, lang) == rank }
            .filter { probeable(it) && it.id !in skip }.take(MAX_PROBES)
    }

    /**
     * Background check of [candidates] while the head plays (1.2.83: the Play
     * pre-check cost 1.37 s on a healthy head). Each verdict goes to [onVerdict];
     * a timeout or error reports UNKNOWN, which never marks a row.
     */
    suspend fun scout(ordered: List<Source>, lang: String?, skip: Set<String>, capMs: Long = CAP_MS,
                      onVerdict: (Source, FirstSegment.Result) -> Unit = { _, _ -> }, probe: suspend (Source) -> FirstSegment.Result) {
        val rows = candidates(ordered, lang, skip)
        kotlinx.coroutines.coroutineScope {
            rows.map { s ->
                async {
                    val r = try {
                        withTimeoutOrNull(capMs) { probe(s) } ?: FirstSegment.Result(FirstSegment.Verdict.UNKNOWN, null, "timeout ${capMs}ms")
                    } catch (e: Exception) {
                        if (e is kotlinx.coroutines.CancellationException) throw e
                        FirstSegment.Result(FirstSegment.Verdict.UNKNOWN, null, e.javaClass.simpleName)
                    }
                    onVerdict(s, r)
                }
            }.forEach { it.await() }
        }
    }

    /** [rows] with [ids] marked bytesRefused: same rows, same order, same languages. */
    fun mark(rows: List<Source>, ids: Set<String>): List<Source> =
        if (ids.isEmpty()) rows else rows.map { if (it.id in ids && !it.bytesRefused) it.copy(bytesRefused = true) else it }

    fun line(picked: Source?, head: Source, probed: Int, ms: Long, refused: List<String>): String =
        "[precheck] ${if (picked == null) "all refused, serial from ${head.provider}" else "play ${picked.provider}"} " +
            "probed=$probed in ${ms}ms" + if (refused.isEmpty()) "" else " refused=${refused.joinToString(",")}"
}
