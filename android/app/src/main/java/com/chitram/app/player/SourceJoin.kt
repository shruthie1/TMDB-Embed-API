package com.chitram.app.player

import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlin.coroutines.CoroutineContext

/**
 * Rows that join the list after the start (VM answer, ?full=1 follow-up, late device
 * rows), ranked and labelled off Main (2026-12-24, tv-freeze).
 *
 * Fire TV Stick 4K, 1.2.97, 21:33:52 and 21:33:58: Main blocked 2964 ms and 5317 ms.
 * The 5317 ms block ended 3 ms after `[vm] full follow-up ... of 64 in 5425ms`: the
 * follow-up's merge (Ranking.mergeMoreLanguages, 64 rows) ran in one Main message.
 * The same work costs 89 ms cold on a Mac JVM; the stick ran it interpreted (JIT code
 * cache full at 21:33:56) on 4 slow cores at load 6.8.
 *
 * Every row and every language stays: this moves where the work runs, never what it keeps.
 */
object SourceJoin {
    /** What a list update reads: the list, its labels, and the languages the player found. */
    data class Snap(val sources: List<Source>, val labels: Map<String, String>, val audio: Map<String, List<String>>, val muxed: Set<String>)

    /** A list ready to put on screen, with its labels and the shared-master log lines. */
    data class Prepared(val sources: List<Source>, val labels: Map<String, String>, val sharedLines: List<String>)

    /** Nothing changed the list, its labels or the found languages since [a] was read. */
    fun same(a: Snap, b: Snap): Boolean = a.sources === b.sources && a.labels === b.labels && a.audio == b.audio && a.muxed == b.muxed

    /** PlayerVm.putSources' pure part: found languages over the rows, then labels and the review lines. */
    fun prepare(list: List<Source>, s: Snap): Prepared {
        val rows = list.map { source -> s.audio[source.id]?.let {
            if (source.id in s.muxed) source.copy(languages = it)
            else source.copy(languages = it, audioLanguages = it, selectableAudio = it.size > 1)
        } ?: source }
        // Gap 9.10: two providers calling one master "Telugu" is logged for review; no tag changes.
        return Prepared(rows, com.chitram.app.player.LoadingModel.labelRows(s.labels, rows), Ranking.sharedTeluguMasters(rows))
    }

    /**
     * Updates applied one at a time, in the order they ask (Mutex is fair), each computed on
     * [work] from the newest state. The caller's thread (Main) only reads and assigns. A result
     * whose state changed meanwhile (another writer on Main) is computed again from the new
     * state; after [maxStale] tries it is computed on the caller, so no update is ever lost.
     * A result for a request that ended (Back, a new title) is dropped.
     */
    class Ordered<S>(private val work: CoroutineContext = Dispatchers.Default, private val maxStale: Int = 2) {
        private val mutex = Mutex()
        /** Updates applied (tests). */
        @Volatile var applied = 0; private set

        suspend fun <R> run(read: () -> S, same: (S, S) -> Boolean, alive: () -> Boolean, compute: (S) -> R, apply: (R) -> Unit): R? =
            mutex.withLock { attempt(read, same, alive, compute, apply) }

        private suspend fun <R> attempt(read: () -> S, same: (S, S) -> Boolean, alive: () -> Boolean, compute: (S) -> R, apply: (R) -> Unit): R? {
            var stale = 0
            while (true) {
                if (!alive()) return null
                val base = read()
                val out = if (stale < maxStale) withContext(work) { compute(base) } else compute(base)
                if (!alive()) return null
                if (same(read(), base)) { apply(out); applied++; return out }
                stale++
            }
        }
    }
}
