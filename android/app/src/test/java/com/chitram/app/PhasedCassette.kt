package com.chitram.app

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
 * A recorded case read at test time from ~/.chitram-fixtures (never copied into the repo): every request is
 * answered from it, a Range read from the recorded bytes that cover it. Misses fail as a network error.
 * For the phased engine tests only; the replay harness for the whole server lives elsewhere.
 */
class PhasedCassette(file: File) {
    private class Entry(val o: JsonObject) {
        @Volatile var used = false
        val url = s(o, "url").orEmpty()
        val method = s(o, "method") ?: "GET"
        val loose = s(o, "loose")
        val pathKey = s(o, "pathKey")
        val hangs = s(o, "hang") == "true"
        val rangeStart: Long? = headers(o).firstOrNull { it.first.equals("content-range", true) }?.second
            ?.let { Regex("bytes (\\d+)-(\\d+)/").find(it)?.groupValues?.get(1)?.toLongOrNull() }
    }

    private val entries: List<Entry> = Json.parseToJsonElement(GZIPInputStream(file.inputStream()).readBytes().toString(Charsets.UTF_8)).jsonObject
        .getValue("entries").jsonArray.map { it.jsonObject }.filter { s(it, "kind") == "http" || s(it, "kind") == "fetch" }.map(::Entry)
    val requests = java.util.Collections.synchronizedList(mutableListOf<String>())
    val misses = java.util.Collections.synchronizedList(mutableListOf<String>())

    val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val url = req.url.toString()
        requests += "${req.method} $url"
        val range = req.header("Range")?.let { Regex("bytes=(\\d+)-(\\d+)").find(it) }?.let { it.groupValues[1].toLong() to it.groupValues[2].toLong() }
        val e = synchronized(this) { find(req.method, url, range?.first) } ?: run { misses += "${req.method} $url"; throw java.io.IOException("replay miss") }
        if (e.hangs) throw java.net.SocketTimeoutException("timeout")
        e.o["error"]?.let { throw java.io.IOException((it as? JsonObject)?.let { x -> s(x, "message") } ?: "fetch failed") }
        var body = bodyOf(e)
        var code = s(e.o, "status")!!.toInt()
        if (range != null && e.rangeStart != null) {
            val from = (range.first - e.rangeStart).toInt().coerceIn(0, body.size)
            val to = minOf(body.size, (range.second - e.rangeStart + 1).toInt()).coerceAtLeast(from)
            body = body.copyOfRange(from, to)
            code = 206
        }
        val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code).message("replay")
        for ((k, v) in headers(e.o)) if (!Regex("^(content-encoding|content-length|transfer-encoding|content-range)$", RegexOption.IGNORE_CASE).matches(k)) runCatching { b.addHeader(k, v) }
        b.body(body.toResponseBody(null)).build()
    }.build()

    private fun find(method: String, url: String, rangeStart: Long?): Entry? {
        val lk = looseKey(method, url)
        val pk = lk.substringBefore('?')
        val tiers: List<(Entry) -> Boolean> = listOf({ it.url == url }, { it.loose == lk }, { it.pathKey == pk })
        if (rangeStart != null) {
            // A Range read: the recorded answer whose bytes start at or before it, the closest first.
            for (t in tiers) entries.filter { it.method == method && t(it) && it.rangeStart != null && it.rangeStart <= rangeStart }
                .maxByOrNull { it.rangeStart!! }?.let { return it }
        }
        for (t in tiers) entries.firstOrNull { it.method == method && !it.used && t(it) }?.let { it.used = true; return it }
        for (t in tiers) entries.lastOrNull { it.method == method && t(it) }?.let { return it }
        return null
    }

    private fun bodyOf(e: Entry): ByteArray {
        val raw = Base64.getDecoder().decode(s(e.o, "body").orEmpty())
        val gz = headers(e.o).any { (k, v) -> k.equals("Content-Encoding", true) && v.contains("gzip", true) }
        return if (gz && raw.isNotEmpty()) runCatching { GZIPInputStream(raw.inputStream()).readBytes() }.getOrDefault(raw) else raw
    }

    companion object {
        /** The case directory under ~/.chitram-fixtures, or null when this machine has none. */
        fun case(path: String): PhasedCassette? =
            File(System.getProperty("user.home"), ".chitram-fixtures/$path/cassette.json.gz").takeIf { it.isFile }?.let(::PhasedCassette)

        private fun s(o: JsonObject, k: String): String? = (o[k] as? JsonPrimitive)?.content
        private fun headers(o: JsonObject): List<Pair<String, String>> = (o["headers"] as? JsonArray).orEmpty()
            .mapNotNull { h -> (h as? JsonArray)?.takeIf { it.size >= 2 }?.let { (it[0] as JsonPrimitive).content to (it[1] as JsonPrimitive).content } }
        private fun looseKey(method: String, u: String): String {
            val x = u.toHttpUrlOrNull() ?: return "$method $u"
            val names = x.queryParameterNames.sorted().joinToString("&")
            return "$method ${x.scheme}://${x.host}${if (x.port == okhttp3.HttpUrl.defaultPort(x.scheme)) "" else ":${x.port}"}${x.encodedPath}?$names"
        }
    }
}
