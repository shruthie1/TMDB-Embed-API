package com.chitram.app.resolve

import com.chitram.app.data.KeyValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import com.chitram.app.data.UdpDns
import okhttp3.Dns
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/** An IMDb title id: `tt` and 7 to 9 digits. */
internal object ImdbId {
    private val RE = Regex("^tt\\d{7,9}$")
    fun valid(id: String?): Boolean = id != null && RE.matches(id)
}

/**
 * TMDB `/3/{movie|tv}/{id}/external_ids` from the phone, for the IMDb id when our
 * server is down (2026-12-19). A v3 key goes in `api_key`, a v4 token in the
 * Authorization header. Never logs the key or the url.
 *
 * [directDns] (public resolvers over UDP) is asked first: Jio's resolver answers
 * api.themoviedb.org with a sinkhole (49.44.79.236, connect hangs), while 1.1.1.1
 * gives the real CloudFront addresses (measured 2026-12-19 from the dev Mac,
 * emulator run 1 timed out at 3004 ms). The client's own DNS is the fallback.
 */
class TmdbClient(
    client: OkHttpClient,
    private val base: String = BASE,
    timeoutMs: Long = TIMEOUT_MS,
    directDns: Dns? = UdpDns(timeoutMs = DNS_TIMEOUT_MS),
) {
    private val http = client.newBuilder().callTimeout(timeoutMs, TimeUnit.MILLISECONDS)
        .apply {
            if (directDns != null) {
                val fallback = client.dns
                dns(object : Dns { override fun lookup(hostname: String): List<java.net.InetAddress> = hostname.let { host -> runCatching { directDns.lookup(host) }.getOrNull()?.takeIf { it.isNotEmpty() } ?: fallback.lookup(host) } })
            }
        }.build()

    /** The IMDb id, or null (no id, bad id, HTTP error). Throws on a network failure. */
    suspend fun imdbId(type: String, id: Long, key: String): String? {
        val kind = if (type == "tv" || type == "series") "tv" else "movie"
        val v4 = key.startsWith("eyJ")
        val url = "$base/3/$kind/$id/external_ids" + if (v4) "" else "?api_key=$key"
        val req = Request.Builder().url(url).header("Accept", "application/json")
            .apply { if (v4) header("Authorization", "Bearer $key") }.build()
        val r = http.fetch(req)
        if (!r.ok) throw StepException("tmdb", r.code, "HTTP ${r.code}")
        val o = runCatching { json.parseToJsonElement(r.body) as? JsonObject }.getOrNull() ?: return null
        return (o["imdb_id"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { ImdbId.valid(it) }
    }

    /**
     * `/3/{movie|tv}/{id}`, a film with `alternative_titles` (the server's getDetails
     * request, utils/tmdb.js, without credits). Null on an HTTP error or a bad body;
     * throws on a network failure.
     */
    suspend fun details(type: String, id: Long, key: String): JsonObject? {
        val tv = type == "tv" || type == "series"
        val v4 = key.startsWith("eyJ")
        val q = listOfNotNull(if (tv) null else "append_to_response=alternative_titles", if (v4) null else "api_key=$key")
        val url = "$base/3/${if (tv) "tv" else "movie"}/$id" + if (q.isEmpty()) "" else "?" + q.joinToString("&")
        val req = Request.Builder().url(url).header("Accept", "application/json")
            .apply { if (v4) header("Authorization", "Bearer $key") }.build()
        val r = http.fetch(req)
        if (!r.ok) return null
        return runCatching { json.parseToJsonElement(r.body) as? JsonObject }.getOrNull()
    }

    /**
     * `/3/search/{movie|tv}?query=` with the year filter, the first page (the server's
     * cross-check search, utils/tmdbTitleToImdb.js). Null on an HTTP error or a bad body;
     * throws on a network failure. Rows carry only what TMDB sent: no year stays null.
     */
    suspend fun search(type: String, query: String, year: Int?, key: String): List<com.chitram.app.data.Title>? {
        val tv = type == "tv" || type == "series"
        val v4 = key.startsWith("eyJ")
        val url = "$base/3/search/${if (tv) "tv" else "movie"}".toHttpUrlOrNull()?.newBuilder()
            ?.addQueryParameter("query", query)?.addQueryParameter("page", "1")
            ?.apply { if (year != null) addQueryParameter(if (tv) "first_air_date_year" else "year", year.toString()) }
            ?.apply { if (!v4) addQueryParameter("api_key", key) }?.build() ?: return null
        val req = Request.Builder().url(url).header("Accept", "application/json")
            .apply { if (v4) header("Authorization", "Bearer $key") }.build()
        val r = http.fetch(req)
        if (!r.ok) return null
        val o = runCatching { json.parseToJsonElement(r.body) as? JsonObject }.getOrNull() ?: return null
        val results = o["results"] as? JsonArray ?: return null
        return results.take(10).mapNotNull { e ->
            val m = e as? JsonObject ?: return@mapNotNull null
            val id = (m["id"] as? JsonPrimitive)?.longOrNull ?: return@mapNotNull null
            val name = ((m["title"] ?: m["name"]) as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
            val date = ((m["release_date"] ?: m["first_air_date"]) as? JsonPrimitive)?.contentOrNull.orEmpty()
            com.chitram.app.data.Title(tmdbId = id, mediaType = if (tv) "tv" else "movie", title = name, year = date.take(4).toIntOrNull())
        }
    }

    companion object {
        const val BASE = "https://api.themoviedb.org"
        const val TIMEOUT_MS = 3_000L
        const val DNS_TIMEOUT_MS = 1_200
        private val json = Json { ignoreUnknownKeys = true }
    }
}

/**
 * tmdb -> IMDb ids kept on the device: 30 days, at most [cap] entries (oldest
 * dropped first). One KeyValue entry; [kv] null keeps them in memory only.
 */
class ImdbIdCache(
    private val kv: KeyValue? = null,
    private val now: () -> Long = System::currentTimeMillis,
    private val ttlMs: Long = TTL_MS,
    private val cap: Int = CAP,
) {
    private var map: LinkedHashMap<String, Pair<String, Long>>? = null

    private fun load(): LinkedHashMap<String, Pair<String, Long>> = map ?: LinkedHashMap<String, Pair<String, Long>>().also { m ->
        kv?.get(KEY)?.let { raw ->
            runCatching {
                (Json.parseToJsonElement(raw) as JsonObject).forEach { (k, v) ->
                    val a = v as? JsonArray ?: return@forEach
                    val id = (a.getOrNull(0) as? JsonPrimitive)?.contentOrNull
                    val at = (a.getOrNull(1) as? JsonPrimitive)?.longOrNull
                    if (ImdbId.valid(id) && at != null) m[k] = id!! to at
                }
            }
        }
        map = m
    }

    private fun key(type: String, id: Long) = "${if (type == "tv" || type == "series") "tv" else "movie"}:$id"

    @Synchronized fun get(type: String, id: Long): String? {
        val e = load()[key(type, id)] ?: return null
        val age = now() - e.second
        return if (age in 0 until ttlMs) e.first else null
    }

    @Synchronized fun put(type: String, id: Long, imdb: String) {
        if (!ImdbId.valid(imdb)) return
        val m = load()
        val k = key(type, id)
        m.remove(k)
        m[k] = imdb to now()
        val t = now()
        m.entries.removeAll { t - it.value.second !in 0 until ttlMs }
        while (m.size > cap) m.remove(m.keys.first())
        kv?.put(KEY, buildJsonObject {
            m.forEach { (k2, v) -> put(k2, buildJsonArray { add(JsonPrimitive(v.first)); add(JsonPrimitive(v.second)) }) }
        }.toString())
    }

    @Synchronized fun size(): Int = load().size

    companion object {
        const val KEY = "imdb.ids"
        const val TTL_MS = 30L * 86400 * 1000
        const val CAP = 2000
    }
}

/**
 * IMDb id for a TMDB title (2026-12-19): the device cache, then our server
 * (capped at [serverWaitMs]), then TMDB direct when the config carries a key and
 * the server failed, timed out or had no id. Every good id is cached. Never
 * throws except on cancellation; null means no source had an id.
 */
class ImdbLookup(
    private val server: suspend (type: String, id: Long) -> String?,
    private val tmdb: TmdbClient?,
    private val key: () -> String?,
    private val cache: ImdbIdCache = ImdbIdCache(),
    private val serverWaitMs: Long = SERVER_WAIT_MS,
    private val tmdbWaitMs: Long = TmdbClient.TIMEOUT_MS,
) {
    suspend fun lookup(type: String, id: Long): String? {
        cache.get(type, id)?.let { return it }
        var why = "no id"
        val fromServer = try {
            var done = false
            withTimeoutOrNull(serverWaitMs) { server(type, id).also { done = true } }.also { if (!done) why = "no answer in ${serverWaitMs}ms" }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            why = e.javaClass.simpleName; null
        }
        if (ImdbId.valid(fromServer)) return fromServer!!.also { cache.put(type, id, it) }
        if (fromServer != null) why = "bad id"
        val k = key()?.takeIf { it.isNotBlank() }
        if (tmdb == null || k == null) {
            android.util.Log.i("Chitram", "[imdb] $type/$id: server $why; no TMDB key")
            return null
        }
        val started = System.currentTimeMillis()
        var answered = false
        val fromTmdb = try {
            withTimeoutOrNull(tmdbWaitMs) { tmdb.imdbId(type, id, k).also { answered = true } }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            android.util.Log.i("Chitram", "[imdb] $type/$id: server $why; TMDB failed ${e.javaClass.simpleName}")
            return null
        }
        android.util.Log.i("Chitram", "[imdb] $type/$id: server $why; TMDB ${if (fromTmdb != null) "gave $fromTmdb" else if (answered) "no id" else "no answer in ${tmdbWaitMs}ms"} in ${System.currentTimeMillis() - started}ms")
        return fromTmdb?.also { cache.put(type, id, it) }
    }

    companion object {
        /** The server's share of the wait; TMDB gets the rest of [OnDeviceResolver] IMDB_WAIT_MS. */
        const val SERVER_WAIT_MS = 2_500L
    }
}
