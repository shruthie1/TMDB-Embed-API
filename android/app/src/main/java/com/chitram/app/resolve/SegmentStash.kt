package com.chitram.app.resolve

/**
 * First media segments fetched by the start race (player/RowRace), kept so the
 * player does not download them twice (RACE-SPEC "Reuse").
 *
 * The race asks a row's first segment through the player's own client, tagged
 * with a [Record] from [ticket]. PlaylistInterceptor (innermost, so these are the raw network bytes,
 * before StreamInterceptor or TsAudioSwap touch them) keeps a whole body of at
 * most [MAX_ENTRY_BYTES]. The player's first plain GET of that exact url takes
 * it once ([take]); later asks go to the network.
 *
 * Fire TV memory: at most [MAX_ENTRY_BYTES] per row and [MAX_BYTES] in all (the
 * race reads at most 3 rows). Entries live [TTL_MS]. The player calls [clear]
 * once playback is steady, so the losers' bytes go then.
 *
 * F4: [clear] ends a generation. A probe still in flight holds the ticket of the
 * generation it started in, and its late [put] is refused, so a clear is final.
 */
class SegmentStash(private val now: () -> Long = System::currentTimeMillis) {
    class Entry(val body: ByteArray, val type: String?, val at: Long)

    /** Request tag: keep this response's body, if [gen] is still current. */
    class Record(val gen: Long)

    private val map = LinkedHashMap<String, Entry>()
    private var bytes = 0L
    private var gen = 0L

    /** A tag for this generation's probes. */
    fun ticket(): Record = synchronized(this) { Record(gen) }

    fun put(url: String, body: ByteArray, type: String?, ticket: Record): Boolean = synchronized(this) {
        if (ticket.gen != gen) return false
        if (body.size > MAX_ENTRY_BYTES) return false
        drop(url)
        while (map.isNotEmpty() && bytes + body.size > MAX_BYTES) drop(map.keys.first())
        map[url] = Entry(body, type, now())
        bytes += body.size
        true
    }

    /** The kept body for [url], once; null when none or expired. */
    fun take(url: String): Entry? = synchronized(this) {
        val e = map[url] ?: return null
        drop(url)
        e.takeIf { now() - it.at <= TTL_MS }
    }

    fun has(url: String): Boolean = synchronized(this) { map[url]?.let { now() - it.at <= TTL_MS } == true }

    /** Frees every kept segment; returns the bytes freed. */
    fun clear(): Long = synchronized(this) { val b = bytes; map.clear(); bytes = 0; gen++; b }

    fun size(): Long = synchronized(this) { bytes }

    private fun drop(url: String) { map.remove(url)?.let { bytes -= it.body.size } }

    companion object {
        /** One raced segment (RowRace.SEGMENT_READ_CAP): a larger one is judged, not kept. */
        const val MAX_ENTRY_BYTES = 8 * 1024 * 1024
        /** Three raced rows. */
        const val MAX_BYTES = 3L * MAX_ENTRY_BYTES
        const val TTL_MS = 120_000L
    }
}
