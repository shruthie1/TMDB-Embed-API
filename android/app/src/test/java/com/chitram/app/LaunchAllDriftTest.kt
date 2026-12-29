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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

/**
 * A changed page (engine path: the multimovies record on MockVidbolt; the page still has the token
 * marker but no token it can read) on Play's launchAll path is handled as the Check path handles it
 * (providerCheck over resolveAll): a failure with a reason on the Outcome, never an empty
 * "not listed" answer, never a kept empty answer, and counted toward the breaker.
 */
class LaunchAllDriftTest {
    private val server = MockWebServer()
    private val codecs = CodecSupport { _, _ -> null }
    private val pages = AtomicInteger()
    private val mm = OnDeviceResolver.MULTIMOVIES

    @Before fun fresh() { com.chitram.app.engine.PhasedRun.clearState(); com.chitram.app.engine.EngineRecords.use(null) }
    @After fun stop() { runCatching { server.shutdown() }; com.chitram.app.engine.PhasedRun.clearState(); com.chitram.app.engine.EngineRecords.use(null) }

    /** The page changed shape: the token marker is there, the token is not; the API answers with no stream field. */
    private fun serve() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                if (MockVidbolt.isPage(path)) { pages.incrementAndGet(); return MockResponse().setBody("""<script>window.__vbTok = null;</script>""") }
                if (path.startsWith("/api/resolve")) return MockResponse().setBody("""{"changed":true}""")
                return MockResponse().setResponseCode(404)
            }
        }
    }

    private fun od(cache: StreamCache? = null) = MockVidbolt.od(MockVidbolt.client(server), cache)

    private suspend fun launchOnce(o: OnDeviceResolver, id: Long): OnDeviceResolver.Outcome {
        val outcomes = java.util.concurrent.ConcurrentHashMap<String, OnDeviceResolver.Outcome>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val jobs = o.launchAll(scope, "movie", id, 0, 0, codecs, outcomes = outcomes)
            val rows = withTimeout(30_000) { jobs.awaitAll() }
            assertTrue(rows.all { it.isEmpty() })
            return outcomes.getValue(mm)
        } finally { scope.cancel() }
    }

    @Test fun launchAllReportsDriftAsTheCheckPathDoes() = runBlocking {
        serve()
        // Check path: providerCheck over resolveAll.
        val check = od()
        var checkOut: OnDeviceResolver.Outcome? = null
        val (_, note) = providerCheck(mm, onOutcome = { o, _ -> checkOut = o }) {
            check.resolveAll(mm, "movie", 41, 0, 0, codecs, fresh = true)
        }
        assertTrue("Check: a failure on the Outcome", checkOut!!.failed)
        assertTrue("Check row: $note", "failed" in note)

        // Play path: launchAll.
        val out = launchOnce(od(), 41)
        assertTrue(out.failed)
        assertNotNull(out.note)
        assertTrue("note: ${out.note}", out.note!!.contains("failed"))
        assertEquals("error", launchOutcome(out, Result.success(emptyList<Any>()))!!.first)
    }

    @Test fun aDriftedPrewarmIsNotReusedAsAnEmptyAnswer() = runBlocking {
        serve()
        val o = od(StreamCache(MemoryKeyValue()))
        o.prewarm("movie", 42, 0, 0, codecs, "Telugu")
        withTimeout(30_000) { o.prewarmJobs().map { runCatching { it.await() } } }
        val out = launchOnce(o, 42)
        assertTrue("Play after a failed prewarm: a failure, not an empty answer", out.failed)
        assertEquals("error", launchOutcome(out, Result.success(emptyList<Any>()))!!.first)
    }

    @Test fun aSecondPlayOfTheSameTitleStillSaysDrift() = runBlocking {
        serve()
        val o = od(StreamCache(MemoryKeyValue()))
        launchOnce(o, 43)
        val again = launchOnce(o, 43)
        assertTrue("second Play: a failure, not a cached or breaker empty", again.failed)
        assertEquals("error", launchOutcome(again, Result.success(emptyList<Any>()))!!.first)
    }

    /**
     * The failure counts toward the breaker on both paths. Once it opens, Play skips
     * the provider and says "paused" (never "empty"); a Check (fresh) still asks and fails.
     */
    @Test fun afterThreeDriftedTitlesPlaySaysPausedAndCheckStillSaysDrift() = runBlocking {
        serve()
        val o = od(StreamCache(MemoryKeyValue()))
        for (id in 51L..53L) launchOnce(o, id)
        assertTrue(o.isOpen(mm))
        val asked = pages.get()
        val paused = launchOnce(o, 54)
        assertEquals("skipped", launchOutcome(paused, Result.success(emptyList<Any>()))!!.first)
        assertTrue("note: ${paused.note}", paused.note!!.contains("paused"))
        assertEquals("a paused Play asks nothing", asked, pages.get())
        var checkOut: OnDeviceResolver.Outcome? = null
        providerCheck(mm, onOutcome = { out, _ -> checkOut = out }) {
            o.resolveAll(mm, "movie", 54, 0, 0, codecs, fresh = true)
        }
        assertTrue("Check (fresh) passes the breaker and sees the failure", checkOut!!.failed)
        assertFalse("Check is not a breaker skip", checkOut!!.skipped)
    }
}
