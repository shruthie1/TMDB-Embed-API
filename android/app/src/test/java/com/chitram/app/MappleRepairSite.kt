package com.chitram.app

import com.chitram.app.resolve.ResolveConfigStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/**
 * mapple.fun as it answered on 2026-12-26 after the rename: the old session path gives
 * 403 JSON, the old encrypt path 404, the new paths work; the watch page and its chunks
 * come from the trimmed fixture. Reached as https://mapple.test through [client].
 */
class MappleRepairSite {
    val server = MockWebServer()
    val seen = CopyOnWriteArrayList<RecordedRequest>()
    @Volatile var sessionPath = "/api/ui/bootstrap"
    @Volatile var encryptPath = "/api/media/prepare"
    /** Replaces the old-session answer (default: 403 JSON Forbidden). */
    @Volatile var oldSession: () -> MockResponse = { json("""{"success":false,"error":"Forbidden"}""").setResponseCode(403) }
    @Volatile var oldEncrypt: () -> MockResponse = { json("""{"error":"Not Found"}""").setResponseCode(404) }
    /** The served /api/resolve-config mapple section. */
    @Volatile var served = """{"bases":["https://mapple.test"],"sessionPath":"/api/ui/session","encryptPath":"/api/encrypt","fronts":["s12","s2","s4"]}"""
    @Volatile var deviceRepair: String? = null
    /** Fronts that answer a master with no audio list (no Telugu). */
    @Volatile var bare: Set<String> = emptySet()
    /** Fronts that have the title; null: every front. */
    @Volatile var hasOn: Set<String>? = null
    /** Per-front delay before the master answers. */
    @Volatile var masterDelayMs: Map<String, Long> = emptyMap()
    /** Delay before each chunk answers. */
    @Volatile var chunkDelayMs: Long = 0
    lateinit var base: String

    private fun res(path: String): String? = javaClass.classLoader!!.getResource("fixtures/mapple-repair/$path")?.readText()
    fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
    private fun bodyJson(r: RecordedRequest): JsonObject = Json.parseToJsonElement(r.body.clone().readUtf8()).jsonObject

    private val masterTe = """
        #EXTM3U
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="te",NAME="Telugu",DEFAULT=YES,URI="a/te.m3u8"
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="hi",NAME="Hindi",DEFAULT=NO,URI="a/hi.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"
        v/1080.m3u8
    """.trimIndent()

    private val masterBare = """
        #EXTM3U
        #EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
        v/1080.m3u8
    """.trimIndent()

    fun start(): MappleRepairSite {
        server.start(); base = server.url("/").toString().trimEnd('/')
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse { seen += request; return answer(request) }
        }
        return this
    }

    fun answer(r: RecordedRequest): MockResponse {
        val path = r.requestUrl!!.encodedPath
        val cookie = r.getHeader("Cookie")?.contains("_mapple_site=c1") == true
        return when {
            path == ResolveConfigStore.PATH -> json("""{"mapple":$served${deviceRepair?.let { ",\"deviceRepair\":$it" } ?: ""}}""")
            path.startsWith("/watch/") -> MockResponse().addHeader("Set-Cookie", "_mapple_site=c1; Path=/; HttpOnly")
                .setHeader("Content-Type", "text/html; charset=utf-8").setBody(res("watch.html")!!)
            path.startsWith("/_next/static/chunks/") -> MockResponse().setHeader("Content-Type", "application/javascript")
                .setBody(res("js/" + path.substringAfterLast('/')) ?: "/* empty chunk */").setHeadersDelay(chunkDelayMs, TimeUnit.MILLISECONDS)
            path == "/api/ui/session" && path != sessionPath -> oldSession()
            path == sessionPath -> if (cookie) json("""{"token":"RT","deploymentVersion":"45d933d0"}""") else json("""{"error":"no cookie"}""").setResponseCode(403)
            path == "/api/media-session" -> {
                val b = bodyJson(r)
                if (b["requestToken"]?.jsonPrimitive?.content != "RT") json("""{"error":"Invalid request token"}""").setResponseCode(401)
                else json("""{"token":"ST"}""")
            }
            path == "/api/encrypt" && path != encryptPath -> oldEncrypt()
            path == encryptPath -> {
                val b = bodyJson(r)
                if (b["requestToken"]?.jsonPrimitive?.content != "RT") json("""{"error":"no top-level token"}""")
                else json("""{"url":"/api/stream-encrypted?src=${b["data"]!!.jsonObject["source"]!!.jsonPrimitive.content}&id=${b["data"]!!.jsonObject["mediaId"]!!.jsonPrimitive.content}"}""")
            }
            path == "/api/stream-encrypted" -> {
                val src = r.requestUrl!!.queryParameter("src")!!
                if (hasOn?.contains(src) == false) json("""{"data":{"stream_url":"https://cdn.example/playback-unavailable"}}""")
                else if (r.requestUrl!!.queryParameter("token") == "ST") json("""{"data":{"stream_url":"$base/m/$src/master.m3u8"}}""")
                else json("""{"error":"bad tokens"}""")
            }
            path.endsWith("/master.m3u8") -> {
                val src = path.removePrefix("/m/").substringBefore('/')
                MockResponse().setBody(if (src in bare) masterBare else masterTe).setHeadersDelay(masterDelayMs[src] ?: 0, TimeUnit.MILLISECONDS)
            }
            else -> MockResponse().setResponseCode(404)
        }
    }

    /** https://mapple.test routed to the mock server. */
    fun client(): OkHttpClient {
        val local = server.url("/")
        return OkHttpClient.Builder().readTimeout(5, TimeUnit.SECONDS).addInterceptor { ch ->
            val u = ch.request().url
            ch.proceed(if (u.host == "mapple.test" || u.host == "vm.test") ch.request().newBuilder().url(u.newBuilder().scheme("http").host(local.host).port(local.port).build()).build() else ch.request())
        }.build()
    }

    fun count(path: String) = seen.count { it.requestUrl!!.encodedPath == path }
    fun countPrefix(path: String) = seen.count { it.requestUrl!!.encodedPath.startsWith(path) }
    fun stop() = server.shutdown()
}
