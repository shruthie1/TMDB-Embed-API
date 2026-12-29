package com.chitram.app.engine.parts

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine part for `sources.sourceCoolDown` (Node steps/asksBook.js gate, bookItem, hostPaused): per record,
 * an item with [streak] asks in a row without an answer is not asked for [coolMs], then one probe at a time;
 * an item's own 429 pauses it [pause429Ms]; the plain ask's 429 pauses every item but the plain one
 * [hostPause429Ms]. Items in [never] are never cooled. Kept in memory per record id. No server names here.
 */
class AskCoolDown(
    val streak: Int,
    val coolMs: Long,
    val never: Set<String>,
    val pause429Ms: Long?,
    val hostPause429Ms: Long?,
    private val now: () -> Long = System::currentTimeMillis,
) {
    enum class Gate { ASK, PAUSED, COOLED }
    private class Health(var streak: Int = 0, var until: Long = 0L, var probing: Boolean = false)
    private val health = HashMap<String, Health>()
    private val paused = HashMap<String, Long>()
    @Volatile private var hostUntil = 0L

    /** True while the plain ask's 429 pause runs: only the plain ask (and items this call read) go out. */
    fun hostPaused(): Boolean = hostPause429Ms != null && hostUntil > now()
    fun endHostPause() { if (hostPause429Ms != null) hostUntil = 0L }

    /** Whether item [id] is asked now; a probe marks it probing until its outcome is booked. */
    fun gate(id: String): Gate = synchronized(this) {
        val t = now()
        if (pause429Ms != null && (paused[id] ?: 0L) > t) return Gate.PAUSED
        if (id in never) return Gate.ASK
        val h = health[id] ?: return Gate.ASK
        if (h.streak < streak) return Gate.ASK
        if (t < h.until || h.probing) return Gate.COOLED
        h.probing = true
        Gate.ASK
    }

    /** Clears item [id]'s probe mark with no outcome booked: its call was cancelled before it booked. */
    fun release(id: String) = synchronized(this) { health[id]?.probing = false }

    /** Books one ask's outcome. [status] the HTTP status of a failed ask (null = no status); [plain] the plain ask. */
    fun book(id: String, ok: Boolean, status: Int?, plain: Boolean) = synchronized(this) {
        val t = now()
        if (!ok && status == 429) {
            if (plain) { if (hostPause429Ms != null) hostUntil = t + hostPause429Ms } else if (pause429Ms != null) paused[id] = t + pause429Ms
            health[id]?.probing = false
            return@synchronized
        }
        if (plain) return@synchronized
        val h = health.getOrPut(id) { Health() }
        h.probing = false
        if (ok) { h.streak = 0; h.until = 0L; return@synchronized }
        h.streak += 1
        if (h.streak >= streak && id !in never) h.until = t + coolMs
    }

    /** Tests: one item's streak. */
    internal fun streakOf(id: String): Int = synchronized(this) { health[id]?.streak ?: 0 }

    companion object {
        private val books = HashMap<String, Pair<String, AskCoolDown>>()

        /** The record's book, kept while its sourceCoolDown block is unchanged; null when the record writes none. */
        fun of(recordId: String, set: JsonObject?, now: () -> Long = System::currentTimeMillis): AskCoolDown? {
            set ?: return null
            val text = set.toString()
            synchronized(books) {
                books[recordId]?.takeIf { it.first == text }?.let { return it.second }
                fun n(k: String) = (set[k] as? JsonPrimitive)?.content?.toDoubleOrNull()?.toLong()
                val book = AskCoolDown(n("streak")?.toInt() ?: 3, n("coolMs") ?: 3_600_000L,
                    (set["never"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.content }.toSet(),
                    n("pause429Ms"), n("hostPause429Ms"), now)
                books[recordId] = text to book
                return book
            }
        }

        /** Tests: forget every book. */
        fun clear() = synchronized(books) { books.clear() }
    }
}
