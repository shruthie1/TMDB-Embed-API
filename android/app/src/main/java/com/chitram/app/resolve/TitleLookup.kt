package com.chitram.app.resolve

import com.chitram.app.data.Title
import com.chitram.app.data.TitleFull
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/** A title's facts as TMDB states them. A fact TMDB does not send stays null or empty: never guessed. */
data class TmdbFacts(
    val title: String,
    val year: Int?,
    val originalTitle: String?,
    val runtimeMin: Int?,
    /** production_countries names, the first two (as /api/title/:type/:id/full `country`). */
    val countries: List<String>,
    val originalLang: String?,
)

/**
 * Title facts for finding streams (owner rule 2026-12-29: once the app has settings, finding
 * streams needs none of our hosts). Our host first, as before; when it fails (error, refused,
 * no answer in [serverWaitMs]) TMDB direct with the config's key, and for [DOWN_MS] after a failure
 * TMDB direct with no wait on our host, the way ImdbLookup already
 * finds the IMDb id. An answer from our host is used as is (TMDB is not asked).
 *
 * - [title]: title, year, original title (/full, else TMDB `/3/{movie|tv}/{id}`).
 * - [want]: runtime, countries, original language: /full from the HTTP cache (no request), else
 *   the TMDB answer [title] kept, else TMDB once our host was seen failing.
 * - [tmdbId]: OneTouchTV's cross-check: /api/search, else TMDB search with the year filter
 *   (the server's own route, utils/tmdbTitleToImdb.js).
 *
 * Never throws except on cancellation. Never logs the key.
 */
class TitleLookup(
    private val server: (suspend (type: String, id: Long) -> TitleFull)?,
    private val serverCached: (suspend (type: String, id: Long) -> TitleFull?)?,
    private val search: (suspend (query: String) -> List<Title>)?,
    private val tmdb: TmdbClient?,
    private val key: () -> String?,
    private val serverWaitMs: Long = SERVER_WAIT_MS,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** TMDB answers by `kind:id`, kept for the process (at most [CAP]); a failure is not kept. */
    private val kept = object : LinkedHashMap<String, TmdbFacts>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, TmdbFacts>?) = size > CAP
    }
    /** Until when our host counts as down after a failed title ask (a success clears it). */
    @Volatile private var serverDownUntil = 0L

    suspend fun title(type: String, id: Long): Triple<String, Int?, String?>? {
        val kind = kind(type)
        val s = server
        // Our host failed within DOWN_MS: TMDB is asked at once, not after another SERVER_WAIT_MS on a silent host.
        if (s != null && now() < serverDownUntil) {
            val f = fromTmdb(kind, id)
            android.util.Log.i("Chitram", "[title] $kind/$id: our host down; TMDB ${if (f != null) "gave the title" else "none"}")
            return f?.let { Triple(it.title, it.year, it.originalTitle) }
        }
        if (s != null) {
            val why = try {
                val r = withTimeoutOrNull(serverWaitMs) { s(kind, id) }
                if (r != null) { serverDownUntil = 0L; return Triple(r.title, r.year, r.originalTitle) }
                "no answer in ${serverWaitMs}ms"
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                e.javaClass.simpleName
            }
            serverDownUntil = now() + DOWN_MS
            val f = fromTmdb(kind, id)
            android.util.Log.i("Chitram", "[title] $kind/$id: our host $why; TMDB ${if (f != null) "gave the title" else "none"}")
            return f?.let { Triple(it.title, it.year, it.originalTitle) }
        }
        return null
    }

    suspend fun want(type: String, id: Long): FilmIdentity.Want? {
        val kind = kind(type)
        val cached = try { serverCached?.invoke(kind, id) } catch (e: Exception) { if (e is CancellationException) throw e; null }
        if (cached != null) return FilmIdentity.Want(cached.runtimeMin, cached.country, cached.originalLang)
        val f = synchronized(kept) { kept["$kind:$id"] } ?: if (now() < serverDownUntil) fromTmdb(kind, id) else null
        return f?.let { FilmIdentity.Want(it.runtimeMin, it.countries, it.originalLang) }
    }

    suspend fun tmdbId(title: String, year: Int?, series: Boolean): Long? {
        val s = search ?: return null
        val rows = try { s(title) } catch (e: Exception) {
            if (e is CancellationException) throw e
            val k = key()?.takeIf { it.isNotBlank() } ?: return null
            val c = tmdb ?: return null
            try { withTimeoutOrNull(TmdbClient.TIMEOUT_MS) { c.search(if (series) "tv" else "movie", title, year, k) } } catch (e2: Exception) {
                if (e2 is CancellationException) throw e2
                null
            } ?: return null
        }
        return pick(rows, title, year, series)
    }

    private fun pick(rows: List<Title>, title: String, year: Int?, series: Boolean): Long? =
        rows.filter { (it.mediaType == "tv") == series }.let { r ->
            val same = if (year == null) r else r.filter { it.year == null || it.year == year }
            TitleMatch.find(same.ifEmpty { r }, title) { it.title }?.tmdbId
        }

    private suspend fun fromTmdb(kind: String, id: Long): TmdbFacts? {
        synchronized(kept) { kept["$kind:$id"] }?.let { return it }
        val k = key()?.takeIf { it.isNotBlank() } ?: return null
        val c = tmdb ?: return null
        val o = try { withTimeoutOrNull(TmdbClient.TIMEOUT_MS) { c.details(kind, id, k) } } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        } ?: return null
        val f = parse(o) ?: return null
        synchronized(kept) { kept["$kind:$id"] = f }
        return f
    }

    private fun kind(type: String) = if (type == "tv") "tv" else "movie"

    companion object {
        /** Our host's share of the caller's title wait (OnDeviceResolver TITLE_WAIT_MS 4 s), as ImdbLookup. */
        const val SERVER_WAIT_MS = 2_500L
        const val DOWN_MS = 60_000L
        const val CAP = 200

        /** TMDB `/3/{movie|tv}/{id}` to facts, as web/lib/catalog.js getTitleFull reads it. No title: null. */
        fun parse(o: JsonObject): TmdbFacts? {
            fun str(k: String) = (o[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
            val title = str("title") ?: str("name") ?: return null
            val date = str("release_date") ?: str("first_air_date")
            val runtime = (o["runtime"] as? JsonPrimitive)?.intOrNull
                ?: ((o["episode_run_time"] as? JsonArray)?.firstOrNull() as? JsonPrimitive)?.intOrNull
            val countries = (o["production_countries"] as? JsonArray).orEmpty()
                .mapNotNull { ((it as? JsonObject)?.get("name") as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { n -> n.isNotEmpty() } }.take(2)
            return TmdbFacts(
                title = title,
                year = date?.take(4)?.toIntOrNull(),
                originalTitle = str("original_title") ?: str("original_name"),
                runtimeMin = runtime?.takeIf { it > 0 },
                countries = countries,
                originalLang = str("original_language"),
            )
        }
    }
}
