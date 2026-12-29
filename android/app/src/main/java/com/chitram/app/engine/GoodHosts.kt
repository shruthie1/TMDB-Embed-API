package com.chitram.app.engine

import com.chitram.app.data.KeyValue
import com.chitram.app.data.MemoryKeyValue

/**
 * The host that last gave rows for an engine record, when it is not the record's first host: one book for
 * every engine run (PhasedRun, CatalogueRun, JsonSourceEngine walk and move, StepPartsRun, HandOverRun).
 *
 * - The heal hint after a good play reads it ([healed], PlayerVm.reportHeal through OnDeviceResolver.healedHost).
 * - It outlives an app start ([use] gives the app's PrefsKeyValue) for [TTL_MS], as HostBook did for the
 *   compiled resolvers. Only two kinds are kept: a host the record lists ([How.LISTED], used again only while
 *   the record still lists it) and a proven move ([How.MOVED], used again only while the record still starts
 *   on the host it moved from). A win on the record's first host forgets the entry.
 */
object GoodHosts {
    enum class How { LISTED, MOVED }

    /** One kept host: where it was proven from ([from]: the first host for a move) and when. */
    data class Entry(val host: String, val how: How, val from: String?, val at: Long)

    /** HostBook's time: a healed host wins for 7 days, then the record's own order again. */
    const val TTL_MS = 7L * 24 * 60 * 60 * 1000
    private const val PREFIX = "engine.goodHost."
    private val ORIGIN = Regex("^https://[A-Za-z0-9.-]+(:\\d{1,5})?$")

    /** Null until [use]: nothing is kept (engines built in tests share no host). */
    @Volatile private var kv: KeyValue? = null
    @Volatile internal var now: () -> Long = System::currentTimeMillis

    /** The app's store (App.onCreate); a test gives a MemoryKeyValue. */
    fun use(store: KeyValue?) { kv = store }

    /**
     * [host] gave rows for record [id]. [first]: the record's first host this run; a win there forgets the entry.
     * [how] LISTED for a host the record lists, MOVED for a proven move (then [first] is where it moved from).
     */
    fun remember(id: String, host: String, first: String?, how: How) {
        val h = host.trimEnd('/')
        if (!ORIGIN.matches(h)) return
        if (h == first?.trimEnd('/')) { forget(id); return }
        kv?.put(PREFIX + id, listOf(h, how.name, first?.trimEnd('/').orEmpty(), now().toString()).joinToString("|"))
    }

    fun forget(id: String) { kv?.put(PREFIX + id, null) }

    /** The fresh entry for [id], or null. */
    fun entry(id: String): Entry? {
        val p = kv?.get(PREFIX + id)?.split('|') ?: return null
        if (p.size != 4) return null
        val how = runCatching { How.valueOf(p[1]) }.getOrNull() ?: return null
        val at = p[3].toLongOrNull() ?: return null
        if (!ORIGIN.matches(p[0]) || now() - at !in 0 until TTL_MS) return null
        return Entry(p[0], how, p[2].ifEmpty { null }, at)
    }

    /** The healed host of [id] for the heal hint: any fresh entry. */
    fun healed(id: String): String? = entry(id)?.host

    /** A listed host to try first: the entry while [list] still names it (a move proven from [list]'s first host also counts). */
    fun firstOf(id: String, list: List<String>): String? {
        val e = entry(id) ?: return null
        return when (e.how) {
            How.LISTED -> e.host.takeIf { it in list }
            How.MOVED -> e.host.takeIf { e.from != null && e.from == list.firstOrNull() }
        }
    }

    /** A proven move of [id] away from [from], or null. */
    fun movedFrom(id: String, from: String?): String? {
        val e = entry(id) ?: return null
        return e.host.takeIf { e.how == How.MOVED && from != null && e.from == from.trimEnd('/') }
    }

    /** Tests: forget every entry (a fresh memory store when one was in use). */
    internal fun clear() { if (kv != null) kv = MemoryKeyValue() }
}
