package com.chitram.app.engine

import com.chitram.app.data.Source
import com.chitram.app.data.SubtitleRef
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import java.util.concurrent.CopyOnWriteArrayList

/**
 * finish.subtitles.keepLate on the app (twin of the server's lib/media/languagesLater.subtitlesWithin):
 * a subtitle answer that lands after finish.subtitles.waitMs is not dropped. The rows never wait
 * longer than waitMs. When the answer lands it is kept by row url, and every listener (the player)
 * gets it, so the row on screen shows it with no restart. A later play of the same row takes it at
 * once ([join]). A late list joins after the subtitles a row already has, no file twice. Kept 30 minutes, at most [MAX_ROWS] row urls. Generic: any record may opt in.
 */
object LateSubtitles {
    private const val KEEP_MS = 30 * 60 * 1000L
    private const val MAX_ROWS = 200

    private class Kept(val subs: List<SubtitleRef>, val until: Long)
    private val byUrl = LinkedHashMap<String, Kept>()
    private val listeners = CopyOnWriteArrayList<(Set<String>, List<SubtitleRef>) -> Unit>()

    /** Clock; tests replace it. */
    @Volatile var now: () -> Long = System::currentTimeMillis

    /** Where a late subtitle ask runs: not the title's scope, so the rows return at waitMs. */
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun listen(l: (Set<String>, List<SubtitleRef>) -> Unit) { listeners += l }
    fun unlisten(l: (Set<String>, List<SubtitleRef>) -> Unit) { listeners -= l }

    /** A late answer for the rows at [urls]: kept, then handed to every listener. An empty list does nothing. */
    fun landed(urls: Collection<String>, subs: List<SubtitleRef>) {
        if (urls.isEmpty() || subs.isEmpty()) return
        synchronized(byUrl) {
            val until = now() + KEEP_MS
            for (u in urls) { byUrl.remove(u); byUrl[u] = Kept(subs, until) }
            while (byUrl.size > MAX_ROWS) byUrl.remove(byUrl.keys.first())
        }
        for (l in listeners) runCatching { l(urls.toSet(), subs) }
    }

    /** The late list kept for a row url, or null. */
    fun forUrl(url: String): List<SubtitleRef>? = synchronized(byUrl) {
        byUrl[url]?.takeIf { it.until > now() }?.subs
    }

    /** [row] with its kept late list joined after its own subtitles ([joined]); else [row] itself. */
    fun join(row: Source): Source =
        forUrl(row.url)?.let { joined(row.subtitles, it) }?.let { row.copy(subtitles = it) } ?: row

    /**
     * A row's [own] subtitles, then the [more] files it does not have (same url once), Telugu, English, then the
     * rest, each in its order. Null when [more] adds nothing: the row keeps its list as it is. Twin of the server's
     * languagesLater.lateSubsFor and jsonSourceFind.subtitlesFinish (streamSchema's subtitle order).
     */
    fun joined(own: List<SubtitleRef>, more: List<SubtitleRef>): List<SubtitleRef>? {
        val have = own.mapTo(HashSet()) { it.url }
        val add = more.filter { it.url !in have }
        if (add.isEmpty()) return null
        return (own + add).sortedBy { rank(it) }
    }

    private fun rank(s: SubtitleRef): Int = when (s.lang) { "Telugu" -> 0; "English" -> 1; else -> 2 }

    /** Tests only. */
    internal fun clear() { synchronized(byUrl) { byUrl.clear() }; listeners.clear() }
}
