package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Source
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamCache
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * MultiMovies "now full" on the device (server twin: lib/mmhub/partialHeal.js and the
 * heal handler in apiServer.js). When every VidBolt server unheard at return answers 2xx
 * later and its masters build, the kept answer loses its partial mark in place: rows and
 * expiry stay. A 429, a 5xx or a failed late master keeps it partial.
 */
class MmHealCacheTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val codecs = CodecSupport { _, _ -> null }
    private val clock = AtomicLong(1_000_000_000_000L)

    @Before fun fresh() = MultiMoviesResolver.resetServerState()
    @After fun stop() { runCatching { server.shutdown() } }

    private val config = """{"version":7,"mapple":{"enabled":false},"vaplayer":{"enabled":false},"routes":{"mapple":{"apk":"off"},"vaplayer":{"apk":"off"}}}"""

    private fun sources(vararg s: Pair<String, String?>) =
        """{"stream":{"server":"x","sources":[${s.joinToString(",") { (p, l) -> """{"url":"$base$p","kind":"hls"${l?.let { ",\"language\":\"$it\"" } ?: ""}}""" }}]}}"""

    private val genericMaster = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO=\"a\"\nv720.m3u8\n"

    /** `slow` answers a Telugu master after 700 ms; `bad` (when [badCode] > 0) answers [badCode]. */
    private fun serve(badCode: Int = 0, lateMasterCode: Int = 200) {
        val ids = if (badCode > 0) """{"id":"slow"},{"id":"bad"}""" else """{"id":"slow"}"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                return when {
                    path.startsWith("/config") -> MockResponse().setBody(config)
                    path.startsWith("/api/resolve") && "only=slow" in path ->
                        MockResponse().setHeadersDelay(700, TimeUnit.MILLISECONDS).setBody(sources("/late.m3u8" to "Telugu"))
                    path.startsWith("/api/resolve") && "only=bad" in path -> MockResponse().setResponseCode(badCode)
                    path.startsWith("/api/resolve") && "only=" in path -> MockResponse().setBody(sources())
                    path.startsWith("/api/resolve") -> MockResponse().setBody(sources("/a.m3u8" to "English"))
                    path.startsWith("/movie/") -> MockResponse().setBody("""<script>var c={"servers":[$ids]}</script>""")
                    path == "/a.m3u8" -> MockResponse().setBody(genericMaster)
                    path == "/late.m3u8" -> if (lateMasterCode == 200) MockResponse().setBody(genericMaster) else MockResponse().setResponseCode(lateMasterCode)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    private val cache = StreamCache(MemoryKeyValue()) { clock.get() }

    private fun od(): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val client = OkHttpClient()
        return OnDeviceResolver(null, ResolveConfigStore(client, "$base/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> null }, imdbFor = { _, _ -> null },
            multimovies = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000), cache = cache)
    }

    private val mm = OnDeviceResolver.MULTIMOVIES

    private suspend fun keptWithLate(key: String): List<Source> {
        withTimeout(5_000) { while (cache.device(key, mm, "Telugu").orEmpty().none { "late.m3u8" in it.url }) delay(25) }
        return cache.device(key, mm, "Telugu")!!
    }

    @Test fun everyUnheardServerAnsweringLaterMakesTheKeptAnswerComplete() = runBlocking {
        serve()
        val first = od().resolveAll(mm, "movie", 21, 0, 0, codecs, "Telugu")
        assertTrue("the first answer is partial", first.isNotEmpty() && first.all { it.incomplete })
        val key = StreamCache.key("movie", 21, 0, 0)
        keptWithLate(key)
        withTimeout(5_000) { while (cache.devicePartial(key, mm, "Telugu")) delay(25) }
        val kept = cache.device(key, mm, "Telugu")!!
        assertEquals(setOf("$base/a.m3u8", "$base/late.m3u8"), kept.map { it.url }.toSet())
        assertTrue("no row stays incomplete", kept.none { it.incomplete })
        assertTrue("Telugu label kept", kept.single { "late.m3u8" in it.url }.languages.contains("Telugu"))
        // The slot keeps the partial answer's end (5 min), not a new 30 min one.
        clock.addAndGet(StreamCache.PARTIAL_TTL_MS - 1_000)
        assertFalse(cache.devicePartial(key, mm, "Telugu"))
        assertEquals(2, cache.device(key, mm, "Telugu")!!.size)
        clock.addAndGet(2_000)
        assertNull("expiry kept", cache.device(key, mm, "Telugu"))
    }

    private suspend fun staysPartial(id: Long) {
        val key = StreamCache.key("movie", id, 0, 0)
        keptWithLate(key)
        delay(500)
        assertTrue("stays partial", cache.devicePartial(key, mm, "Telugu"))
        assertTrue(cache.device(key, mm, "Telugu")!!.all { it.incomplete })
    }

    @Test fun aServerThat429sKeepsTheKeptAnswerPartial() = runBlocking {
        serve(badCode = 429)
        od().resolveAll(mm, "movie", 22, 0, 0, codecs, "Telugu")
        staysPartial(22)
    }

    @Test fun aDeadServerKeepsTheKeptAnswerPartial() = runBlocking {
        serve(badCode = 503)
        od().resolveAll(mm, "movie", 23, 0, 0, codecs, "Telugu")
        staysPartial(23)
    }

    @Test fun aLateMasterThatFailsKeepsTheKeptAnswerPartial() = runBlocking {
        serve(lateMasterCode = 502)
        od().resolveAll(mm, "movie", 24, 0, 0, codecs, "Telugu")
        val key = StreamCache.key("movie", 24, 0, 0)
        delay(1_500)
        assertTrue(cache.devicePartial(key, mm, "Telugu"))
    }

    // ---- StreamCache.healDevice -----------------------------------------------------

    private fun row(id: String, url: String, incomplete: Boolean = true, lang: String = "Telugu") = Source(
        id = id, provider = mm, label = id, url = url, progressive = false, quality = "720p", levels = emptyList(),
        languages = listOf(lang), selectableAudio = false, hybrid = false, subtitles = emptyList(), videoCodec = null,
        codecString = null, unsupported = false, incomplete = incomplete, onDevice = mm)

    @Test fun healNeedsAnAnchorInTheSlot() {
        val c = StreamCache(MemoryKeyValue()) { clock.get() }
        c.putDevice("t", mm, "Telugu", listOf(row("a", "https://x/a.m3u8")), "fp")
        assertFalse("another answer's anchors", c.healDevice("t", mm, "Telugu", setOf("https://x/other.m3u8"), emptyList(), "fp"))
        assertTrue(c.devicePartial("t", mm, "Telugu"))
        assertFalse("another config", c.healDevice("t", mm, "Telugu", setOf("https://x/a.m3u8"), emptyList(), "fp2"))
        assertTrue(c.devicePartial("t", mm, "Telugu"))
        assertTrue(c.healDevice("t", mm, "Telugu", setOf("https://x/a.m3u8"), listOf(row("l", "https://x/late.m3u8")), "fp"))
        assertFalse(c.devicePartial("t", mm, "Telugu"))
        assertEquals("a late row missing from the slot joins it", listOf("a", "l"), c.device("t", mm, "Telugu")!!.map { it.id })
        assertTrue(c.device("t", mm, "Telugu")!!.none { it.incomplete })
    }

    @Test fun healLeavesACompleteOrMissingSlotAlone() {
        val c = StreamCache(MemoryKeyValue()) { clock.get() }
        assertFalse(c.healDevice("t", mm, "Telugu", setOf("https://x/a.m3u8"), emptyList(), null))
        c.putDevice("t", mm, "Telugu", listOf(row("a", "https://x/a.m3u8", incomplete = false)))
        assertFalse(c.healDevice("t", mm, "Telugu", setOf("https://x/a.m3u8"), emptyList(), null))
    }
}
