package com.chitram.app

import com.chitram.app.data.DeviceEvents
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.PlaybackReport
import com.chitram.app.data.CodecSupport
import com.chitram.app.player.StallMeter
import com.chitram.app.player.launchOutcome
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.ShapeDrift
import com.chitram.app.resolve.StreamCache
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

/** Audit fixes 2026-12-19: drift on Play events, late MultiMovies rows cached on arrival, stall counters. */
class AuditFixes1219Test {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val codecs = CodecSupport { _, _ -> null }

    @Before fun fresh() = MultiMoviesResolver.resetServerState()
    @After fun stop() { runCatching { server.shutdown() } }

    // ---- 1: drift reaches the Play `provider` event -------------------------------

    @Test fun aPlayResolveWithDriftIsReportedAsPageShapeChangedNotEmpty() {
        val out = OnDeviceResolver.Outcome().apply {
            failed = true
            drift = ShapeDrift("vidrift", 1, "embed.vidrift.net", "unparsed stream field", listOf("orionNext"))
        }
        assertEquals("error" to "drift: unparsed stream field (orionNext)", launchOutcome(out, Result.success(emptyList<Any>())))
        // No Outcome (the old path): the same resolve looked like a clean miss.
        assertEquals("empty" to null, launchOutcome(null, Result.success(emptyList<Any>())))
        assertEquals("ok" to null, launchOutcome(OnDeviceResolver.Outcome(), Result.success(listOf(1))))
        assertNull("a cancelled resolve says nothing", launchOutcome(out, Result.failure<List<Any>>(kotlinx.coroutines.CancellationException("left"))))
        assertEquals("error" to "drift: unparsed stream field (orionNext)", launchOutcome(out, Result.failure<List<Any>>(IllegalStateException("x"))))
    }

    private fun od(cache: StreamCache? = null, mm: MultiMoviesResolver? = null): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val client = OkHttpClient()
        return OnDeviceResolver(null, ResolveConfigStore(client, "$base/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> null }, imdbFor = { _, _ -> null },
            multimovies = mm, cache = cache)
    }

    /** mapple and vaplayer off, so launchAll asks only MultiMovies (the mock). */
    private val config = """{"version":7,"mapple":{"enabled":false},"vaplayer":{"enabled":false},"routes":{"mapple":{"apk":"off"},"vaplayer":{"apk":"off"}}}"""

    @Test fun launchAllHandsEachProviderItsResolverOutcome() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.path!!.startsWith("/config")) MockResponse().setBody(config) else MockResponse().setResponseCode(403)
        }
        val o = od(mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 1_000, resolveStepMs = 300, lateAskMs = null))
        val outcomes = java.util.concurrent.ConcurrentHashMap<String, OnDeviceResolver.Outcome>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val jobs = o.launchAll(scope, "movie", 5, 0, 0, codecs, outcomes = outcomes)
            withTimeout(20_000) { jobs.awaitAll() }
            assertEquals(o.names().toSet(), outcomes.keys)
            val mm = outcomes.getValue(OnDeviceResolver.MULTIMOVIES)
            assertTrue("the failure is on the Outcome launchAll handed out", mm.failed)
            assertNotNull("with the resolver's own reason", mm.note)
            assertEquals("error", launchOutcome(mm, Result.success(emptyList<Any>()))!!.first)
        } finally { scope.cancel() }
    }

    // ---- 2: a late MultiMovies answer is cached when it lands ---------------------

    private fun sources(vararg s: Pair<String, String?>) =
        """{"stream":{"server":"x","sources":[${s.joinToString(",") { (p, l) -> """{"url":"$base$p","kind":"hls"${l?.let { ",\"language\":\"$it\"" } ?: ""}}""" }}]}}"""

    private val genericMaster = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO=\"a\"\nv720.m3u8\n"

    @Test fun aLateMultiMoviesAnswerReachesTheCacheWithoutAnotherPlay() = runBlocking {
        val asks = java.util.concurrent.atomic.AtomicInteger()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                if (path.startsWith("/api/resolve")) asks.incrementAndGet()
                return when {
                    path.startsWith("/config") -> MockResponse().setBody(config)
                    path.startsWith("/api/resolve") && "only=slow" in path ->
                        MockResponse().setHeadersDelay(700, TimeUnit.MILLISECONDS).setBody(sources("/late.m3u8" to "Telugu"))
                    path.startsWith("/api/resolve") && "only=" in path -> MockResponse().setBody(sources())
                    path.startsWith("/api/resolve") -> MockResponse().setBody(sources("/a.m3u8" to "English"))
                    path.startsWith("/movie/") -> MockResponse().setBody("""<script>var c={"servers":[{"id":"slow"}]}</script>""")
                    path == "/a.m3u8" || path == "/late.m3u8" -> MockResponse().setBody(genericMaster)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val cache = StreamCache(MemoryKeyValue())
        val o = od(cache, MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000))
        val first = o.resolveAll(OnDeviceResolver.MULTIMOVIES, "movie", 3, 0, 0, codecs, "Telugu")
        assertTrue("the first answer lacks the slow server's row", first.none { "late.m3u8" in it.url })
        val key = StreamCache.key("movie", 3, 0, 0)
        val asked = asks.get()
        withTimeout(5_000) { while (cache.device(key, OnDeviceResolver.MULTIMOVIES, "Telugu").orEmpty().none { "late.m3u8" in it.url }) delay(25) }
        val kept = cache.device(key, OnDeviceResolver.MULTIMOVIES, "Telugu")!!
        assertTrue("the first rows stay", kept.any { "/a.m3u8" in it.url })
        // Every unheard server answered and its master built: the slot is then complete (MmHealCacheTest).
        withTimeout(5_000) { while (cache.devicePartial(key, OnDeviceResolver.MULTIMOVIES, "Telugu")) delay(25) }
        assertEquals(2, cache.device(key, OnDeviceResolver.MULTIMOVIES, "Telugu")!!.size)
        assertEquals("kept with no second resolve", asked, asks.get())
    }

    // ---- 3: stall counters ---------------------------------------------------------

    @Test fun startUpBufferingIsNotAStall() {
        val m = StallMeter()
        m.onBuffering(0); m.onReady(2_000)
        assertEquals(StallMeter.Counts(0, 0, 0), m.snapshot(5_000))
    }

    @Test fun bufferingAfterReadyIsAStallAndReadyAgainARecovery() {
        val m = StallMeter()
        m.onBuffering(0); m.onReady(1_000)
        m.onBuffering(10_000); m.onBuffering(10_500); m.onReady(11_200)
        m.onBuffering(20_000); m.onReady(20_300)
        assertEquals(StallMeter.Counts(2, 1_500, 2), m.snapshot(30_000))
    }

    @Test fun anOpenStallCountsItsTimeButNoRecovery() {
        val m = StallMeter()
        m.onReady(0); m.onBuffering(1_000)
        assertEquals(StallMeter.Counts(1, 500, 0), m.snapshot(1_500))
        m.onStopped(4_000)
        assertEquals(StallMeter.Counts(1, 3_000, 0), m.snapshot(9_000))
    }

    @Test fun seekBufferingIsNotAStallAndResetStartsOver() {
        val m = StallMeter()
        m.onReady(0); m.onSeek(); m.onBuffering(100); m.onReady(900)
        assertEquals(StallMeter.Counts(0, 0, 0), m.snapshot(1_000))
        m.onBuffering(2_000); m.onReady(2_400)
        assertEquals(StallMeter.Counts(1, 400, 1), m.snapshot(3_000))
        m.reset()
        assertEquals(StallMeter.Counts(0, 0, 0), m.snapshot(4_000))
        m.onBuffering(5_000)
        assertEquals("after a reset the start-up load is not a stall", 0, m.snapshot(6_000).stalls)
    }

    @Test fun thePlayEventCarriesTheStallFields() {
        val e = DeviceEvents.play(PlaybackReport(type = "movie", tmdbId = 1, provider = "mapple", ok = true, stallCount = 2, stallMs = 1_500, recoveryCount = 1), "evt-00000001", 1L)
        assertEquals("2", e["stalls"]!!.jsonPrimitive.content)
        assertEquals("1500", e["stallMs"]!!.jsonPrimitive.content)
        assertEquals("1", e["recoveries"]!!.jsonPrimitive.content)
    }
}
