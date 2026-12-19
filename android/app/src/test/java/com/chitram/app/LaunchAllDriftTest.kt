package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.player.launchOutcome
import com.chitram.app.player.providerCheck
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamCache
import com.chitram.app.resolve.VaplayerResolver
import com.chitram.app.resolve.VidriftResolver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

/**
 * A page-shape drift ([com.chitram.app.resolve.ShapeDrift]) on Play's launchAll path is
 * handled as the Check path handles it (providerCheck over resolveAll): a failure with
 * the drift on the Outcome, never an empty "not listed" answer.
 */
class LaunchAllDriftTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val codecs = CodecSupport { _, _ -> null }
    private val pages = AtomicInteger()

    @Before fun fresh() { VidriftResolver.resetHeal() }
    @After fun stop() { VidriftResolver.resetHeal(); runCatching { server.shutdown() } }

    /** Only Vidrift on; its page has embedMeta with no stream field it reads. */
    private val config = """{"version":7,"mapple":{"enabled":false},"vaplayer":{"enabled":false},"routes":{"mapple":{"apk":"off"},"vaplayer":{"apk":"off"}}}"""

    private fun serve() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.path!!.startsWith("/config")) MockResponse().setBody(config)
                else { pages.incrementAndGet(); MockResponse().setBody("""<script>window.embedMeta = {"title":"x"};</script>""") }
        }
    }

    private var store: ResolveConfigStore? = null

    private fun od(cache: StreamCache? = null): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val client = OkHttpClient()
        return OnDeviceResolver(null, ResolveConfigStore(client, "$base/config", kv).also { store = it }, MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> null }, imdbFor = { _, _ -> null },
            vidrift = VidriftResolver(client, bases = listOf(base)), cache = cache)
    }

    private suspend fun launchOnce(o: OnDeviceResolver, id: Long): OnDeviceResolver.Outcome {
        val outcomes = java.util.concurrent.ConcurrentHashMap<String, OnDeviceResolver.Outcome>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val jobs = o.launchAll(scope, "movie", id, 0, 0, codecs, outcomes = outcomes)
            val rows = withTimeout(20_000) { jobs.awaitAll() }
            assertTrue(rows.all { it.isEmpty() })
            return outcomes.getValue(OnDeviceResolver.VIDRIFT)
        } finally { scope.cancel() }
    }

    @Test fun launchAllReportsDriftAsTheCheckPathDoes() = runBlocking {
        serve()
        // Check path: providerCheck over resolveAll.
        val check = od()
        var checkOut: OnDeviceResolver.Outcome? = null
        val (_, note) = providerCheck(OnDeviceResolver.VIDRIFT, onOutcome = { o, _ -> checkOut = o }) {
            check.resolveAll(OnDeviceResolver.VIDRIFT, "movie", 41, 0, 0, codecs, fresh = true)
        }
        assertNotNull("Check: drift on the Outcome", checkOut!!.drift)
        assertTrue("Check row: $note", "page shape changed" in note)

        // Play path: launchAll.
        val out = launchOnce(od(), 41)
        assertNotNull("launchAll: drift on the Outcome", out.drift)
        assertTrue(out.failed)
        assertTrue("note: ${out.note}", out.note!!.contains("page shape changed"))
        assertEquals("error" to "drift: orionStreams missing (orionStreams)", launchOutcome(out, Result.success(emptyList<Any>())))
    }

    @Test fun aDriftedPrewarmIsNotReusedAsAnEmptyAnswer() = runBlocking {
        serve()
        val o = od(StreamCache(MemoryKeyValue()))
        // The prewarm reads cached config only: load it first, so mapple/vaplayer stay off (no live request).
        store!!.get()
        o.prewarm("movie", 42, 0, 0, codecs, "Telugu")
        withTimeout(20_000) { o.prewarmJobs().awaitAll() }
        val out = launchOnce(o, 42)
        assertNotNull("Play after a drifted prewarm: drift on the Outcome", out.drift)
        assertEquals("error", launchOutcome(out, Result.success(emptyList<Any>()))!!.first)
    }

    @Test fun aSecondPlayOfTheSameTitleStillSaysDrift() = runBlocking {
        serve()
        val o = od(StreamCache(MemoryKeyValue()))
        launchOnce(o, 43)
        val again = launchOnce(o, 43)
        assertNotNull("second Play: drift, not a cached or breaker empty", again.drift)
    }

    /**
     * Drift counts toward the breaker on both paths (guarded). Once it opens, Play skips
     * the provider and says "paused" (never "empty"); a Check (fresh) still asks and says drift.
     */
    @Test fun afterThreeDriftedTitlesPlaySaysPausedAndCheckStillSaysDrift() = runBlocking {
        serve()
        val o = od(StreamCache(MemoryKeyValue()))
        for (id in 51L..53L) launchOnce(o, id)
        assertTrue(o.isOpen(OnDeviceResolver.VIDRIFT))
        val asked = pages.get()
        val paused = launchOnce(o, 54)
        assertEquals("skipped", launchOutcome(paused, Result.success(emptyList<Any>()))!!.first)
        assertTrue("note: ${paused.note}", paused.note!!.contains("paused"))
        assertEquals("a paused Play asks nothing", asked, pages.get())
        var checkOut: OnDeviceResolver.Outcome? = null
        providerCheck(OnDeviceResolver.VIDRIFT, onOutcome = { out, _ -> checkOut = out }) {
            o.resolveAll(OnDeviceResolver.VIDRIFT, "movie", 54, 0, 0, codecs, fresh = true)
        }
        assertNotNull("Check (fresh) passes the breaker and sees the drift", checkOut!!.drift)
    }
}
