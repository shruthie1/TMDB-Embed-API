package com.chitram.app.resolve

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * A title's TMDB names, as the server searches by them (2026-12-26, phone audit F5):
 * [title] is TMDB's title, the server's main title (providers/castletv.js and
 * onetouchtv.js read `details.title`); [others] is utils/titleMatch.js otherNames.
 *
 * The phone's catalog title can be another name: /api/title/:type/:id/full takes
 * Cinemeta's ("Ramayana" for 656908, where TMDB says "Ramayana: Rise of a Legend"),
 * so the phone rejected the rows the server found.
 */
data class TmdbNames(val title: String, val others: List<String>)

/**
 * TMDB names from the phone, one request per title, kept in memory for the process
 * (at most [cap] titles). Concurrent asks share the request. A failure, an HTTP error
 * or no key gives null and is not kept, so the next play asks again. Never throws
 * except on cancellation. Asked only after a title search found nothing, so it
 * never delays the first search.
 */
class TmdbNamesLookup(
    private val tmdb: TmdbClient?,
    private val key: () -> String?,
    private val cap: Int = CAP,
) {
    private val kept = object : LinkedHashMap<String, CompletableDeferred<TmdbNames?>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CompletableDeferred<TmdbNames?>>?) = size > cap
    }

    suspend fun lookup(type: String, id: Long): TmdbNames? {
        val k = key()?.takeIf { it.isNotBlank() } ?: return null
        val client = tmdb ?: return null
        val kind = if (type == "tv" || type == "series") "tv" else "movie"
        val slot = "$kind:$id"
        var mine = false
        val d = synchronized(kept) {
            kept[slot] ?: CompletableDeferred<TmdbNames?>().also { kept[slot] = it; mine = true }
        }
        if (!mine) return d.await()
        val got = try {
            client.details(kind, id, k)?.let { o ->
                val title = ((o["title"] ?: o["name"]) as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                if (title.isEmpty()) null else TmdbNames(title, if (kind == "movie") TitleMatch.otherNames(o) else emptyList())
            }
        } catch (e: Exception) {
            if (e is CancellationException) { synchronized(kept) { kept.remove(slot) }; d.complete(null); throw e }
            null
        }
        if (got == null) synchronized(kept) { kept.remove(slot) }
        d.complete(got)
        android.util.Log.i("Chitram", "[names] $slot: ${got?.let { "\"${it.title}\" + ${it.others.size} other" } ?: "none"}")
        return got
    }

    companion object { const val CAP = 200 }
}
