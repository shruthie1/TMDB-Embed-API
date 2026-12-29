package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.VidoutResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import java.io.File
import java.util.Base64
import java.util.zip.GZIPInputStream

/**
 * Wave 1 old-against-new replay on the device engine. A cassette (S/moves/wave1/old/tool/rr.js
 * format: `entries` of kind http with base64 wire bodies) answers every request through an OkHttp
 * interceptor, matched as tools/provider-fixtures/intercept.js `find` does (exact url, then url
 * with the same query names, then the path; each answer used once, then the last one repeats).
 * Raw cassettes never enter the repo: they are read from a folder (see [fixturesDir]).
 */
object Wave1Replay {
    /** -Dchitram.wave1, else env CHITRAM_WAVE1, else ~/.chitram-fixtures/wave1; null when missing. */
    fun fixturesDir(): File? = (System.getProperty("chitram.wave1") ?: System.getenv("CHITRAM_WAVE1")
        ?: File(System.getProperty("user.home"), ".chitram-fixtures/wave1").path).let(::File).takeIf { it.isDirectory }

    fun resource(name: String): String = Wave1Replay::class.java.classLoader!!.getResource(name)!!.readText()

    /** A record from test resources wave1/<id>.<which>.json, checked with the app's rules. */
    fun record(id: String, which: String): Pair<JsonObject, EngineRecord?> {
        val entry = Json.parseToJsonElement(resource("wave1/$id.$which.json")).jsonObject
        return entry to (SourceSpec.check(entry) as? Checked.Ok)?.record
    }

    class Entry(val o: JsonObject) {
        var used = false
        val url = o.str("url").orEmpty()
        val method = o.str("method") ?: "GET"
        val loose = o.str("loose")
        val pathKey = o.str("pathKey")
        /** Gate mutation `hang`: the host never answers (S/moves/tool/mut.js, intercept.js waits for the abort). */
        val hangs = o.str("hang") == "true"
    }

    class Cassette(file: File) {
        val root: JsonObject = Json.parseToJsonElement(GZIPInputStream(file.inputStream()).readBytes().toString(Charsets.UTF_8)).jsonObject
        val entries: List<Entry> = root.getValue("entries").jsonArray.map { it.jsonObject }.filter { it.str("kind") == "http" }.map(::Entry)
        val startMs: Long = (root["meta"] as? JsonObject)?.str("startEpochMs")?.toLongOrNull() ?: 0L
        fun bodyOf(e: Entry): ByteArray {
            val raw = Base64.getDecoder().decode(e.o.str("body").orEmpty())
            val gz = headers(e).any { (k, v) -> k.equals("Content-Encoding", true) && v.contains("gzip", true) }
            return if (gz && raw.isNotEmpty()) GZIPInputStream(raw.inputStream()).readBytes() else raw
        }
        fun headers(e: Entry): List<Pair<String, String>> = (e.o["headers"] as? JsonArray).orEmpty()
            .mapNotNull { h -> (h as? JsonArray)?.takeIf { it.size >= 2 }?.let { it[0].text() to it[1].text() } }
        /** TMDB answers the case recorded: runtime (film) and the IMDb id. */
        /** A hung TMDB answer (gate mutation `hang@<n>T`) gives no value: the app's TMDB call ends on its own time limit with none. */
        private fun tmdb(path: Regex): JsonObject? = entries.firstOrNull { it.url.startsWith("https://api.tmdb.org/") && path.containsMatchIn(it.url) && it.o.str("status") == "200" && !it.hangs }
            ?.let { runCatching { Json.parseToJsonElement(bodyOf(it).toString(Charsets.UTF_8)).jsonObject }.getOrNull() }
        private val details = tmdb(Regex("/3/(movie|tv)/\\d+\\?"))
        val runtime: Int? = details?.str("runtime")?.toDoubleOrNull()?.toInt()?.takeIf { it > 0 }
        val titleYear: Pair<String?, String?>? = details?.let { (it.str("title") ?: it.str("name")) to (it.str("release_date") ?: it.str("first_air_date"))?.take(4) }
        val imdb: String? = tmdb(Regex("/external_ids"))?.str("imdb_id")
        /** meta.case is provider:movie:id or provider:series:id:season:episode. */
        val title: EngineTitle by lazy { titleOf() }
        private fun titleOf(): EngineTitle = ((root["meta"] as? JsonObject)?.let { it.str("kotlinCase") ?: it.str("case") } ?: error("no meta.case")).split(':').let { p ->
            if (p[1] == "movie") EngineTitle("movie", p[2].toLong()) else EngineTitle("tv", p[2].toLong(), p[3].toInt(), p[4].toInt())
        }
    }

    private fun looseKey(method: String, u: String): String {
        val x = u.toHttpUrlOrNull() ?: return "$method $u"
        val names = x.queryParameterNames.sorted().joinToString("&")
        return "$method ${x.scheme}://${x.host}${if (x.port == okhttp3.HttpUrl.defaultPort(x.scheme)) "" else ":${x.port}"}${x.encodedPath}?$names"
    }
    private fun pathKey(method: String, u: String): String = looseKey(method, u).substringBefore('?')

    /** One replay: every request answered from [c]; the requests made and the misses are kept. */
    class Replay(private val c: Cassette) {
        init { c.entries.forEach { it.used = false } }
        val requests = mutableListOf<String>()
        val misses = mutableListOf<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val url = req.url.toString()
            val e = synchronized(this) {
                requests += "${req.method} $url " + req.headers.names().sorted().joinToString(",") { "$it=${req.header(it)}" }
                find(req.method, url) ?: run { misses += "${req.method} $url"; null }
            } ?: throw java.io.IOException("replay miss ${req.method} $url")
            if (e.hangs) hang(chain)
            e.o["error"]?.let { err ->
                val code = (err as? JsonObject)?.str("code")
                val msg = (err as? JsonObject)?.str("message") ?: "fetch failed"
                throw if (code == "ENOTFOUND") java.net.UnknownHostException(msg) else java.io.IOException(msg)
            }
            val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(e.o.str("status")!!.toInt()).message("replay")
            for ((k, v) in c.headers(e)) if (!Regex("^(content-encoding|content-length|transfer-encoding)$", RegexOption.IGNORE_CASE).matches(k)) runCatching { b.addHeader(k, v) }
            b.body(c.bodyOf(e).toResponseBody(null)).build()
        }.build()

        /**
         * A host that never answers: wait until the call is cancelled (its callTimeout, or the
         * caller's cancel), else until the read time limit, as a silent socket would. Never returns.
         */
        private fun hang(chain: okhttp3.Interceptor.Chain): Nothing {
            val call = chain.call()
            val callMs = call.timeout().timeoutNanos() / 1_000_000
            val limitMs = if (callMs > 0) callMs + 1_000 else chain.readTimeoutMillis().toLong().takeIf { it > 0 } ?: 10_000L
            val t0 = System.nanoTime()
            while (!call.isCanceled() && (System.nanoTime() - t0) / 1_000_000 < limitMs) {
                try { Thread.sleep(20) } catch (ie: InterruptedException) { throw java.io.InterruptedIOException("interrupted") }
            }
            if (call.isCanceled()) throw java.io.IOException("Canceled")
            throw java.net.SocketTimeoutException("timeout")
        }

        private fun find(method: String, url: String): Entry? {
            val lk = looseKey(method, url)
            val pk = pathKey(method, url)
            val tiers: List<(Entry) -> Boolean> = listOf({ it.url == url }, { it.loose == lk }, { it.pathKey == pk })
            for (t in tiers) c.entries.firstOrNull { it.method == method && !it.used && t(it) }?.let { it.used = true; return it }
            for (t in tiers) c.entries.lastOrNull { it.method == method && t(it) }?.let { return it }
            return null
        }
    }

    /** What one path gave for a case: the outcome, rows (projected), and the requests. */
    class Ran(val outcome: String, val message: String?, val rows: List<Row>, val requests: List<String>, val misses: List<String>, val proof: String? = null)
    data class Row(val url: String, val languages: Set<String>, val audio: Set<String>, val subtitles: Set<String>, val qualities: Set<Int>,
                   val headers: Map<String, String>, val durationSec: Double?, val incomplete: Boolean)

    fun project(r: Resolved) = Row(r.url, (r.languages + r.catalogLanguages).toSet(), r.audio.mapNotNull { it.language }.toSet(),
        r.subtitles.map { "${it.url} ${it.lang} ${it.label}" }.toSet(), r.levels.map { it.height }.toSet(), r.headers, r.durationSec, r.incomplete)

    fun deps(c: Cassette, config: ((String, String) -> kotlinx.serialization.json.JsonElement?)? = null) =
        if (config == null) EngineDeps(imdbOf = { _, _ -> c.imdb }, runtimeMinutes = { c.runtime }, now = { c.startMs }, titleInfo = { _, _ -> c.titleYear })
        else EngineDeps(imdbOf = { _, _ -> c.imdb }, runtimeMinutes = { c.runtime }, now = { c.startMs }, titleInfo = { _, _ -> c.titleYear }, config = config)

    /** [config]: the served resolve-config sections (public secrets); null keeps the app default. */
    fun runEngine(c: Cassette, rec: EngineRecord, t: EngineTitle, config: ((String, String) -> kotlinx.serialization.json.JsonElement?)? = null): Ran {
        val rp = Replay(c)
        val r = try { runBlocking { JsonSourceEngine(rp.client, deps(c, config)).resolve(rec, t) } }
            catch (e: Throwable) { return Ran("threw", e.toString().take(200), emptyList(), rp.requests, rp.misses) }
        return when (r) {
            is EngineResult.Rows -> Ran("rows", null, r.rows.map(::project), rp.requests, rp.misses, r.proof)
            is EngineResult.NotListed -> Ran("notListed", r.why, emptyList(), rp.requests, rp.misses)
            is EngineResult.Failed -> Ran("failed", r.message, emptyList(), rp.requests, rp.misses)
            EngineResult.WrongFilm -> Ran("wrongFilm", null, emptyList(), rp.requests, rp.misses)
        }
    }

    /** The app's compiled VIDOUT resolver (old path), with the record's config section. */
    fun runVidout(c: Cassette, config: JsonObject?, t: EngineTitle): Ran {
        val rp = Replay(c)
        val cfg = com.chitram.app.resolve.VidoutConfig(
            enabled = config?.str("enabled") != "false",
            base = config?.str("base") ?: VidoutResolver.ORIGIN,
            catalogue = config?.str("catalogue") ?: VidoutResolver.CATALOGUE,
            userAgent = config?.str("userAgent") ?: VidoutResolver.UA,
        )
        return try {
            val rows = runBlocking { VidoutResolver(rp.client).resolveAll(t.type, t.tmdbId, t.season, t.episode, cfg = cfg) }
            Ran(if (rows.isEmpty()) "notListed" else "rows", null, rows.map(::project), rp.requests, rp.misses)
        } catch (e: Throwable) {
            Ran("failed", e.message ?: e.javaClass.simpleName, emptyList(), rp.requests, rp.misses)
        }
    }

    /** Old against new: what the new path lost (each must be empty) and gained. */
    class Diff(old: Ran, new: Ran) {
        private val byUrl = new.rows.associateBy { it.url }
        val lostRows = old.rows.filter { it.url !in byUrl }.map { it.url }
        private val pairs = old.rows.mapNotNull { o -> byUrl[o.url]?.let { o to it } }
        val lostLanguages = pairs.flatMap { (o, n) -> (o.languages - n.languages) + (o.audio - n.audio).map { "audio:$it" } }
        val lostSubtitles = pairs.flatMap { (o, n) -> o.subtitles - n.subtitles }
        val lostQualities = pairs.flatMap { (o, n) -> o.qualities - n.qualities }
        val lostHeaders = pairs.flatMap { (o, n) -> o.headers.filter { (k, v) -> n.headers[k] != v }.map { (k, v) -> "$k=$v" } }
        val gained = new.rows.filter { n -> old.rows.none { it.url == n.url } }.map { "row ${it.url}" } +
            pairs.flatMap { (o, n) -> (n.languages - o.languages).map { "lang $it" } + (n.headers.keys - o.headers.keys).map { "header $it" } +
                (n.qualities - o.qualities).map { "quality $it" } + (n.subtitles - o.subtitles).map { "subtitle" } +
                listOfNotNull("durationSec ${n.durationSec}".takeIf { n.durationSec != o.durationSec }) }
        val lost: Int = lostRows.size + lostLanguages.size + lostSubtitles.size + lostQualities.size + lostHeaders.size
    }

    private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.content
    private fun kotlinx.serialization.json.JsonElement.text(): String = (this as? JsonPrimitive)?.content ?: toString()
}
