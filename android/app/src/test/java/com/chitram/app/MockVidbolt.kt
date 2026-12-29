package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.ShippedEngineRecords
import com.chitram.app.data.Source
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamCache
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.MockWebServer

/**
 * The VidBolt site (record `multimovies`, base https://vidbolt.xyz) as a local MockWebServer, for the
 * device path tests that drive it through the engine (cache, prewarm, refresh). A test client's
 * interceptor sends every request for [HOST] to the mock with [toMock]; the record runs unchanged.
 */
object MockVidbolt {
    const val HOST = "vidbolt.xyz"
    const val ORIGIN = "https://$HOST"
    /** The title page: the session token and one listed server (luna), so one resolve is 2 asks (plain + luna). */
    const val PAGE = """<script>window.__vbTok="tok";cfg={"servers":[{"id":"luna"}]}</script>"""
    /** luna's answer: no sources (every row comes from the plain ask). */
    const val EMPTY = """{"stream":{"server":"luna","sources":[]}}"""

    /** [req] with a [HOST] address moved to [server] (same path and query); any other request as is. */
    fun toMock(req: Request, server: MockWebServer): Request {
        if (req.url.host != HOST) return req
        return req.newBuilder().url(req.url.newBuilder().scheme("http").host(server.hostName).port(server.port).build()).build()
    }

    /**
     * [chain]'s request answered by [server] when it is for [HOST]; the answer carries the original request,
     * so the engine sees the record's address (never the mock's local one, which its address guard refuses).
     * Any other host goes on through [chain].
     */
    fun proceed(chain: Interceptor.Chain, server: MockWebServer): Response {
        val req = chain.request()
        if (req.url.host != HOST) return chain.proceed(req)
        // Answered here, on a plain client, as EngineCacheDeviceTest's fake site answers in its interceptor:
        // chain.proceed would connect through the engine's own client, whose address guard refuses the
        // mock's local address ("engine private address rejected"). The guard stays as it is.
        return direct.newCall(toMock(req, server)).execute().newBuilder().request(req).build()
    }

    /** The client that reaches the local mock: no engine guard, no redirects followed (the engine follows them itself). */
    private val direct = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build()

    /** True for a title page request on the mock. */
    fun isPage(path: String) = path.startsWith("/movie/") || path.startsWith("/tv/")

    /** An answer with one row per (path, language) pair, every address on [ORIGIN]. */
    fun sources(vararg rows: Pair<String, String>) =
        """{"stream":{"server":"x","sources":[${rows.joinToString(",") { (p, l) -> """{"url":"$ORIGIN$p","kind":"hls","quality":"1080p","language":"$l"}""" }}]}}"""

    /** A client that sends [HOST] to [server] and answers every other host 404 (no live request). */
    fun client(server: MockWebServer): OkHttpClient = OkHttpClient.Builder().addInterceptor(Interceptor { ch ->
        if (ch.request().url.host == HOST) proceed(ch, server)
        else Response.Builder().request(ch.request()).protocol(Protocol.HTTP_1_1).code(404).message("fake").body("".toResponseBody()).build()
    }).build()

    /** The shipped records with multimovies' phase set to [stepMs] and a [lateMs] late window. */
    fun records(stepMs: Int, lateMs: Int): JsonArray {
        val list = ShippedEngineRecords.LIST.map { Json.parseToJsonElement(it).jsonObject }
        return JsonArray(list.map { e ->
            if ((e["id"] as? JsonPrimitive)?.content != OnDeviceResolver.MULTIMOVIES) e else {
                val src = e.getValue("source").jsonObject
                val sv = src.getValue("sources").jsonObject
                val phased = JsonObject(mapOf("stepMs" to JsonPrimitive(stepMs), "reserveMs" to JsonPrimitive(0), "lateMs" to JsonPrimitive(lateMs)))
                JsonObject(e + ("source" to JsonObject(src + ("sources" to JsonObject(sv + ("phased" to phased))))))
            }
        })
    }

    /**
     * The device resolver over [client] with no Api: the engine runs the records EngineRecords holds
     * (the shipped ones after EngineRecords.use(null)). The config host 404s, so the defaults apply.
     */
    fun od(
        client: OkHttpClient,
        cache: StreamCache? = null,
        warmPlaylists: (suspend (Source, String) -> Unit)? = null,
        metered: () -> Boolean = { false },
        now: () -> Long = System::currentTimeMillis,
    ): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val engine = JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null }))
        return OnDeviceResolver(null, ResolveConfigStore(client, "https://vm.test" + ResolveConfigStore.PATH, kv),
            MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null },
            imdbFor = { _, _ -> null }, titleFor = { _, _ -> null },
            cache = cache, warmPlaylists = warmPlaylists, metered = metered, engine = engine, now = now)
    }
}
