package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.ShippedEngineRecords
import com.chitram.app.data.Source
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecords
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamCache
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * The device path (OnDeviceResolver.resolveEngine) keeps a phased record's late and healed rows, as it
 * keeps the compiled VidBolt resolver's (MmHealCacheTest): the shipped multimovies record runs on the
 * engine, its plain ask answers English on time, the listed server answers Telugu after the phase end.
 * The late Telugu row joins the kept answer (keepLate) and the answer loses its partial mark (keepHealed).
 * Without the onLate / onHealed wiring in resolveEngine the kept answer never gets the Telugu row.
 */
class EngineLateDeviceTest {
    private val codecs = CodecSupport { _, _ -> null }
    private val clock = java.util.concurrent.atomic.AtomicLong(1_000_000_000_000L)
    private val mm = OnDeviceResolver.MULTIMOVIES

    @Before fun fresh() = PhasedRun.clearState()
    @After fun clear() { PhasedRun.clearState(); EngineRecords.use(null) }

    private val master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n"

    private fun answer(kind: String, url: String, lang: String, server: String) =
        """{"stream":{"server":"$server","sources":[{"kind":"$kind","url":"$url","quality":"1080p","language":"$lang"}]}}"""

    /** A fake VidBolt site on any host: the page lists luna; plain answers English, luna Telugu after [lunaMs]. */
    private fun site(lunaMs: Long) = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val u = req.url
        fun ok(code: Int, body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
            .body(body.toResponseBody("text/plain".toMediaType())).build()
        when {
            u.encodedPath.startsWith("/movie/") -> ok(200, """<script>window.__vbTok="tok";cfg={"servers":[{"id":"luna"}]}</script>""")
            u.encodedPath == "/api/resolve" && u.queryParameter("only") == null -> ok(200, answer("mp4", "https://f.example/x.mp4", "English", "atlas"))
            u.encodedPath == "/api/resolve" && u.queryParameter("only") == "luna" -> { Thread.sleep(lunaMs); ok(200, answer("hls", "https://h.example/m.m3u8", "Telugu", "luna")) }
            u.encodedPath == "/api/resolve" -> ok(200, """{"stream":{"sources":[]}}""")
            u.encodedPath.endsWith("/m.m3u8") -> ok(200, master)
            u.encodedPath.endsWith("/v.m3u8") -> ok(200, "#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n")
            u.encodedPath.endsWith(".ts") || u.encodedPath.endsWith(".mp4") -> ok(206, "0123456789abcdef")
            else -> ok(404, "")
        }
    }.build()

    /** The shipped multimovies record with a short phase (400 ms) and a 4 s late window. */
    private fun shortPhaseRecords(): JsonArray {
        val list = ShippedEngineRecords.LIST.map { Json.parseToJsonElement(it).jsonObject }
        return JsonArray(list.map { e ->
            if ((e["id"] as? JsonPrimitive)?.content != mm) e else {
                val src = e.getValue("source").jsonObject
                val sv = src.getValue("sources").jsonObject
                val phased = JsonObject(mapOf("stepMs" to JsonPrimitive(400), "reserveMs" to JsonPrimitive(0), "lateMs" to JsonPrimitive(4000)))
                JsonObject(e + ("source" to JsonObject(src + ("sources" to JsonObject(sv + ("phased" to phased))))))
            }
        })
    }

    @Test fun deviceKeepsTheLateTeluguRowAndHealsThePartialAnswer() = runBlocking {
        EngineRecords.use(shortPhaseRecords(), ShippedEngineRecords.VERSION)
        assertTrue("multimovies runs on the engine", OnDeviceResolver.engineFor(mm, EngineRecords.device()) != null)
        val client = site(lunaMs = 1_200)
        val kv = MemoryKeyValue()
        val cache = StreamCache(MemoryKeyValue()) { clock.get() }
        val engine = JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null }))
        val od = OnDeviceResolver(null, ResolveConfigStore(client, "https://vm.test" + ResolveConfigStore.PATH, kv),
            MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null }, { _, _ -> null },
            cache = cache, engine = engine)

        val first = od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu")
        assertEquals("only the plain row on time", listOf("https://f.example/x.mp4"), first.map { it.url })
        assertTrue("a cut ask makes the answer partial", first.all { it.incomplete })

        val key = StreamCache.key("movie", 579974, 0, 0)
        val kept: List<Source> = withTimeout(6_000) {
            while (cache.device(key, mm, "Telugu").orEmpty().none { it.url == "https://h.example/m.m3u8" }) delay(25)
            cache.device(key, mm, "Telugu")!!
        }
        val telugu = kept.single { it.url == "https://h.example/m.m3u8" }
        assertTrue("the late row keeps its Telugu label: ${telugu.languages}", "Telugu" in telugu.languages)
        assertEquals("kept for this server", mm, telugu.onDevice)

        withTimeout(6_000) { while (cache.devicePartial(key, mm, "Telugu")) delay(25) }
        val healed = cache.device(key, mm, "Telugu")!!
        assertEquals(setOf("https://f.example/x.mp4", "https://h.example/m.m3u8"), healed.map { it.url }.toSet())
        assertTrue("no row stays incomplete after the heal", healed.none { it.incomplete })
        assertTrue("Telugu still labelled", healed.single { it.url == "https://h.example/m.m3u8" }.languages.contains("Telugu"))
    }
}
