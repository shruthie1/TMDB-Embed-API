package com.chitram.app

import com.chitram.app.engine.EngineTitle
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
 * Wave 4 cassette replay (S/moves/tool/rr.js format, entries of kind `http` or `fetch`), matched as
 * [Wave1Replay] does: exact url, then the same query names, then the path; each answer used once,
 * then the last one repeats. Meta `case` is `movie:<id>` or `series:<id>:<s>:<e>`.
 * Raw cassettes never enter the repo: they are read from ~/.chitram-fixtures.
 */
object StepPartsReplay {
    fun dir(name: String): File? = File(System.getProperty("user.home"), ".chitram-fixtures/$name").takeIf { it.isDirectory }

    /** The worktree root (holds lib/providers/records.json). */
    fun root(): File = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
        .first { File(it, "lib/providers/records.json").isFile }

    fun record(id: String): JsonObject = Json.parseToJsonElement(File(root(), "lib/providers/records.json").readText()).jsonObject
        .getValue("providers").jsonArray.map { it.jsonObject }.first { (it["id"] as? JsonPrimitive)?.content == id }

    class Entry(val o: JsonObject) {
        @Volatile var used = false
        val url = o.s("url").orEmpty()
        val method = o.s("method") ?: "GET"
        val loose = o.s("loose")
        val pathKey = o.s("pathKey")
        val hangs = o.s("hang") == "true"
    }

    class Cassette(val file: File) {
        val root: JsonObject = Json.parseToJsonElement(GZIPInputStream(file.inputStream()).readBytes().toString(Charsets.UTF_8)).jsonObject
        val entries: List<Entry> = root.getValue("entries").jsonArray.map { it.jsonObject }.filter { it.s("kind") == "http" || it.s("kind") == "fetch" }.map(::Entry)
        val meta: JsonObject = Json.parseToJsonElement(File(file.parentFile, "meta.json").readText()).jsonObject
        val title: EngineTitle = meta.s("case")!!.split(':').let { p -> if (p[0] == "movie") EngineTitle("movie", p[1].toLong()) else EngineTitle("tv", p[1].toLong(), p[2].toInt(), p[3].toInt()) }
        fun bodyOf(e: Entry): ByteArray {
            val raw = Base64.getDecoder().decode(e.o.s("body").orEmpty())
            val gz = headers(e).any { (k, v) -> k.equals("Content-Encoding", true) && v.contains("gzip", true) }
            return if (gz && raw.isNotEmpty()) runCatching { GZIPInputStream(raw.inputStream()).readBytes() }.getOrDefault(raw) else raw
        }
        fun headers(e: Entry): List<Pair<String, String>> = (e.o["headers"] as? JsonArray).orEmpty()
            .mapNotNull { h -> (h as? JsonArray)?.takeIf { it.size >= 2 }?.let { (it[0] as JsonPrimitive).content to (it[1] as JsonPrimitive).content } }
    }

    private fun looseKey(method: String, u: String): String {
        val x = u.toHttpUrlOrNull() ?: return "$method $u"
        val names = x.queryParameterNames.sorted().joinToString("&")
        return "$method ${x.scheme}://${x.host}${if (x.port == okhttp3.HttpUrl.defaultPort(x.scheme)) "" else ":${x.port}"}${x.encodedPath}?$names"
    }

    /** One replay: every request answered from [c]; requests made and misses kept. Device-local hosts pass to [local]. */
    class Replay(private val c: Cassette, private val local: okhttp3.Interceptor? = null) {
        init { c.entries.forEach { it.used = false } }
        val requests = java.util.Collections.synchronizedList(mutableListOf<String>())
        val misses = java.util.Collections.synchronizedList(mutableListOf<String>())
        val client: OkHttpClient = OkHttpClient.Builder().apply { if (local != null) addInterceptor(local) }.addInterceptor { chain ->
            val req = chain.request()
            val url = req.url.toString()
            requests += "${req.method} $url " + req.headers.names().sorted().joinToString(",")
            val e = synchronized(c) { find(req.method, url) } ?: run { misses += "${req.method} $url"; throw java.io.IOException("replay miss ${req.method} $url") }
            if (e.hangs) hang(chain)
            e.o["error"]?.let { err ->
                val code = (err as? JsonObject)?.s("code")
                val msg = (err as? JsonObject)?.s("message") ?: "fetch failed"
                throw if (code == "ENOTFOUND") java.net.UnknownHostException(msg) else java.io.IOException(msg)
            }
            val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(e.o.s("status")!!.toInt()).message("replay")
            for ((k, v) in c.headers(e)) if (!Regex("^(content-encoding|content-length|transfer-encoding)$", RegexOption.IGNORE_CASE).matches(k)) runCatching { b.addHeader(k, v) }
            b.body(c.bodyOf(e).toResponseBody(null)).build()
        }.build()

        private fun hang(chain: okhttp3.Interceptor.Chain): Nothing {
            val call = chain.call()
            val callMs = call.timeout().timeoutNanos() / 1_000_000
            val limitMs = if (callMs > 0) callMs + 1_000 else 10_000L
            val t0 = System.nanoTime()
            while (!call.isCanceled() && (System.nanoTime() - t0) / 1_000_000 < limitMs) {
                try { Thread.sleep(20) } catch (ie: InterruptedException) { throw java.io.InterruptedIOException("interrupted") }
            }
            if (call.isCanceled()) throw java.io.IOException("Canceled")
            throw java.net.SocketTimeoutException("timeout")
        }

        private fun find(method: String, url: String): Entry? {
            val lk = looseKey(method, url)
            val pk = lk.substringBefore('?')
            val tiers: List<(Entry) -> Boolean> = listOf({ it.url == url }, { it.loose == lk }, { it.pathKey == pk })
            for (t in tiers) c.entries.firstOrNull { it.method == method && !it.used && t(it) }?.let { it.used = true; return it }
            for (t in tiers) c.entries.lastOrNull { it.method == method && t(it) }?.let { return it }
            return null
        }
    }

    /** One row as compared: [url] already normalised by the caller. */
    data class Row(val url: String, val label: String, val quality: String, val progressive: Boolean, val languages: Set<String>,
                   val subtitles: Set<String>, val headers: Map<String, String>)
    class Ran(val outcome: String, val message: String?, val rows: List<Row>)

    /** Old against new: what the new path lost (each must be empty), changed and gained. */
    class Diff(old: Ran, new: Ran) {
        private val byUrl = new.rows.associateBy { it.url }
        val lostRows = old.rows.filter { it.url !in byUrl }.map { it.url }
        private val pairs = old.rows.mapNotNull { o -> byUrl[o.url]?.let { o to it } }
        val lostLanguages = pairs.flatMap { (o, n) -> o.languages - n.languages }
        val lostSubtitles = pairs.flatMap { (o, n) -> o.subtitles - n.subtitles }
        val lostQualities = pairs.filter { (o, n) -> o.quality != n.quality }.map { (o, n) -> "${o.quality}->${n.quality}" }
        val lostHeaders = pairs.flatMap { (o, n) -> o.headers.filter { (k, v) -> n.headers[k] != v }.map { (k, _) -> k } }
        val changed = pairs.flatMap { (o, n) -> listOfNotNull("label".takeIf { o.label != n.label }, "kind".takeIf { o.progressive != n.progressive }) }
        val gained = new.rows.filter { n -> old.rows.none { it.url == n.url } }.map { "row" } +
            pairs.flatMap { (o, n) -> (n.languages - o.languages).map { "lang $it" } + (n.subtitles - o.subtitles).map { "subtitle" } + (n.headers.keys - o.headers.keys).map { "header $it" } }
        val lost: Int = lostRows.size + lostLanguages.size + lostSubtitles.size + lostQualities.size + lostHeaders.size + changed.size
    }

    private fun JsonObject.s(k: String): String? = (this[k] as? JsonPrimitive)?.content
}
