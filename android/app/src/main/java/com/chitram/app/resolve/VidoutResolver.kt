package com.chitram.app.resolve

import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * VIDOUT (vidout.pages.dev), MultiMovies' server, resolved on the device (port
 * of providers/vidout.js). VM down or failed only, like Vidrift.
 *
 * Its player reads a public GitHub catalogue keyed on the TMDB id:
 * movie/<tmdb> is one line (the master url); tv/<tmdb>/S<n>.json maps episode
 * to url. 404 = not in the catalogue: no rows. The master and its playlists
 * answer only with Referer vidout.pages.dev (404 without); segments are
 * MPEG-TS named .woff2. Language only from the master ([TaggedHls]).
 */
class VidoutResolver(
    client: OkHttpClient,
    private val catalogue: String = CATALOGUE,
    private val stepMs: Long = STEP_MS,
) {
    private val http = client.newBuilder()
        .connectTimeout(com.chitram.app.data.Api.DEVICE_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .callTimeout(BUDGET_MS, TimeUnit.MILLISECONDS).build()

    private fun capped(ms: Long) = http.newBuilder().callTimeout(ms.coerceAtLeast(1), TimeUnit.MILLISECONDS).build()

    suspend fun resolveAll(type: String, tmdbId: Long, season: Int, episode: Int, budgetMs: Long = BUDGET_MS, cfg: VidoutConfig? = null): List<Resolved> {
        if (cfg?.enabled == false) return emptyList()
        val catalogue = cfg?.catalogue ?: this.catalogue
        val agent = cfg?.userAgent ?: UA
        val limit = minOf(budgetMs, cfg?.budgetMs ?: budgetMs)
        val stepMs = cfg?.stepTimeoutMs ?: this.stepMs
        val headers = cfg?.let { mapOf("User-Agent" to agent, "Referer" to "${it.base}/", "Origin" to java.net.URI(it.base).let { uri -> "${uri.scheme}://${uri.rawAuthority}" }) } ?: HEADERS
        val t0 = System.currentTimeMillis()
        val tv = type == "tv" || type == "series"
        if (tv && (season <= 0 || episode <= 0)) return emptyList()
        fun step() = minOf(stepMs, limit - (System.currentTimeMillis() - t0))
        val cat = get(if (tv) "$catalogue/tv/$tmdbId/S$season.json" else "$catalogue/movie/$tmdbId", mapOf("User-Agent" to agent), step())
        if (cat.code == 404) {
            android.util.Log.i("Chitram", "[vidout] not-in-catalogue hls/ $type $tmdbId - trying ${EXTRA_FOLDERS.joinToString()}")
            return fromExtraFolders(catalogue, agent, tv, tmdbId, season, episode, ::step, t0)
        }
        if (!cat.ok) throw StepException("vidout catalogue", cat.code, "HTTP ${cat.code} for $tmdbId")
        val value = entryOf(cat.body, tv, episode)
        val master = usableLink(value)
        if (master == null) {
            android.util.Log.i("Chitram", "[vidout] no direct master in hls/ for $type $tmdbId - trying ${EXTRA_FOLDERS.joinToString()}")
            return fromExtraFolders(catalogue, agent, tv, tmdbId, season, episode, ::step, t0)
        }
        val m = get(master, headers, step())
        if (!m.ok) throw StepException("vidout master", m.code, "HTTP ${m.code} for $tmdbId")
        val row = TaggedHls.row(m.body, master, "vidout", "VIDOUT", headers)
            ?: throw StepException("vidout master", 0, "no variants for $tmdbId")
        android.util.Log.i("Chitram", "[vidout] ok $tmdbId in ${System.currentTimeMillis() - t0}ms rows=1 langs=[${TaggedHls.langsOf(row)}]")
        return listOf(row)
    }

    /**
     * hls/ has no usable link: orion, bigbang, kisskh in that order (the order
     * vidout.pages.dev plays them). Catalogue reads run in parallel. Rows carry
     * only a User-Agent: orion playlists 403 any Referer or foreign Origin,
     * bigbang masters 404 a foreign Origin (live, 2026-12-23). With no row, any
     * failed read or dead master is an outage (throw), never "not listed".
     */
    private suspend fun fromExtraFolders(catalogue: String, agent: String, tv: Boolean, tmdbId: Long, season: Int, episode: Int, step: () -> Long, t0: Long): List<Resolved> {
        val folders = EXTRA_FOLDERS.mapNotNull { f -> folderBase(catalogue, f)?.let { f to it } }
        val ua = mapOf("User-Agent" to agent)
        val reads = coroutineScope {
            folders.map { (_, b) ->
                async { runCatching { get(if (tv) "$b/tv/$tmdbId/S$season.json" else "$b/movie/$tmdbId", ua, step()) } }
            }.awaitAll()
        }
        val failures = mutableListOf<String>()
        var lastCode = 0
        // A link that is there but not playable is a drop (DropBook, server
        // dropAccount): no row then reads dropped-all, not "not in catalogue".
        val tally = DropBook.Tally("vidout")
        for ((i, pair) in folders.withIndex()) {
            val folder = pair.first
            val cat = reads[i].getOrElse { if (it is kotlinx.coroutines.CancellationException) throw it; failures.add("$folder catalogue ${it.message}"); null } ?: continue
            if (cat.code == 404) continue
            if (!cat.ok) { failures.add("$folder catalogue HTTP ${cat.code}"); lastCode = cat.code; continue }
            val value = entryOf(cat.body, tv, episode)
            if (value.isNullOrBlank()) continue
            tally.found()
            val why = extraDropReason(value)
            if (why != null) {
                android.util.Log.i("Chitram", "[vidout] $folder link not playable for $tmdbId ($why) - dropped")
                tally.drop(why)
                continue
            }
            val master = usableLink(value)!!
            val m = runCatching { get(master, ua, step()) }.getOrElse { if (it is kotlinx.coroutines.CancellationException) throw it; failures.add("$folder master ${it.message}"); tally.drop("network"); null } ?: continue
            if (!m.ok) { failures.add("$folder master HTTP ${m.code}"); lastCode = m.code; tally.drop("master-http"); continue }
            val row = TaggedHls.row(m.body, master, "vidout", "VIDOUT", ua)
            if (row == null) { failures.add("$folder master without variants"); tally.drop("no-variants"); continue }
            tally.finish(1)
            android.util.Log.i("Chitram", "[vidout] ok $tmdbId via $folder in ${System.currentTimeMillis() - t0}ms rows=1 langs=[${TaggedHls.langsOf(row)}]")
            return listOf(row)
        }
        val account = tally.finish(0)
        if (failures.isNotEmpty()) throw StepException("vidout extra", lastCode, "no hls/ link and ${failures.joinToString("; ")} for $tmdbId")
        if (account.found > 0) return emptyList()
        android.util.Log.i("Chitram", "[vidout] not-in-catalogue $tmdbId (hls, ${folders.joinToString { it.first }})")
        return emptyList()
    }

    private suspend fun get(url: String, headers: Map<String, String>, ms: Long): Reply {
        if (ms <= 0) throw StepException("vidout", 0, "budget spent")
        return try {
            withTimeoutOrNull(ms) { capped(ms).fetch(Request.Builder().url(url).apply { headers.forEach { (k, v) -> header(k, v) } }.build()) }
                ?: throw StepException("vidout", 0, "no answer in ${ms}ms")
        } catch (x: java.io.InterruptedIOException) {
            throw StepException("vidout", 0, "no answer in ${ms}ms")
        }
    }

    companion object {
        const val CATALOGUE = "https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/hls"
        const val ORIGIN = "https://vidout.pages.dev"
        const val UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        val HEADERS = mapOf("User-Agent" to UA, "Referer" to "$ORIGIN/", "Origin" to ORIGIN)
        const val BUDGET_MS = 12_000L
        const val STEP_MS = 6_000L
        private val DIRECT = Regex("""^https?://\S+$""")
        private val PLAYER = Regex("""/(e|v|embed)/[a-z0-9]+$""", RegexOption.IGNORE_CASE)

        /** The catalogue's other stream folders, in vidout.pages.dev's order (server EXTRA_FOLDERS). */
        val EXTRA_FOLDERS = listOf("orion", "bigbang", "kisskh")
        private val HLS_BASE = Regex("/hls/?$")
        private val API_KEY = Regex("(^|&)api_key=", RegexOption.IGNORE_CASE)

        /** The folder next to hls/, or null when the base is not .../hls (server folderBase). */
        fun folderBase(catalogue: String, folder: String): String? =
            if (HLS_BASE.containsMatchIn(catalogue)) catalogue.replace(HLS_BASE, "/$folder") else null

        /**
         * An extra folder's value if it is an HLS master we can play (server
         * extraLink). api_key links (orion movies) are skipped: every child
         * playlist is 403 without the key and nothing re-appends it. .mp4 is not a master.
         */
        fun extraLink(value: String?): String? = if (extraDropReason(value) == null) usableLink(value) else null

        /** Why an extra link is not used, or null when playable (server extraDropReason). */
        fun extraDropReason(value: String?): String? {
            val link = usableLink(value) ?: return "shape"
            val uri = runCatching { java.net.URI(link) }.getOrNull() ?: return "shape"
            if (uri.rawQuery?.let { API_KEY.containsMatchIn(it) } == true) return "policy"
            if (!(uri.rawPath ?: "").endsWith(".m3u8", ignoreCase = true)) return "unsupported-kind"
            return null
        }

        internal fun entryOf(body: String, tv: Boolean, episode: Int): String? = if (!tv) body else runCatching {
            ((Json.parseToJsonElement(body) as? JsonObject)?.get(episode.toString()) as? JsonPrimitive)?.contentOrNull
        }.getOrNull()

        /** The catalogue value if it is a direct master url, else null (server usableLink). */
        fun usableLink(value: String?): String? {
            val link = value?.trim().orEmpty()
            if (!DIRECT.matches(link) || link.contains('#') || PLAYER.containsMatchIn(link)) return null
            return link
        }
    }
}
