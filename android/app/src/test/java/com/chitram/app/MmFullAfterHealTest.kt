package com.chitram.app

import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.Resolved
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/**
 * Server twin: providers/multimovies.js, docs/diagnostics/2026-12-19-multimovies-partial-why.md.
 * The ask phase waits [MultiMoviesResolver.RESOLVE_STEP_MS] from when the asks go out (not
 * from the call start), inside the budget minus a master reserve. When every server that
 * was unheard at return answers 2xx later and its masters build, `onHealed` reports the
 * answer complete. A 429, a timeout or a failed late master never heals.
 */
class MmFullAfterHealTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')

    @Before fun fresh() = MultiMoviesResolver.resetServerState()
    @After fun stop() { runCatching { server.shutdown() } }

    private fun sources(vararg s: Pair<String, String?>) =
        """{"stream":{"server":"x","sources":[${s.joinToString(",") { (p, l) -> """{"url":"$base$p","kind":"hls"${l?.let { ",\"language\":\"$it\"" } ?: ""}}""" }}]}}"""

    private val genericMaster = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO=\"a\"\nv720.m3u8\n"

    /** `slow` answers the Telugu master after [slowMs]; `bad` answers [badCode] (0: listed only when set). */
    private fun serve(slowMs: Long, embedMs: Long = 0, badCode: Int = 0, lateMasterCode: Int = 200) {
        val ids = if (badCode > 0) """{"id":"slow"},{"id":"bad"}""" else """{"id":"slow"}"""
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                return when {
                    path.startsWith("/api/resolve") && "only=slow" in path ->
                        MockResponse().setHeadersDelay(slowMs, TimeUnit.MILLISECONDS).setBody(sources("/late.m3u8" to "Telugu"))
                    path.startsWith("/api/resolve") && "only=bad" in path -> MockResponse().setResponseCode(badCode)
                    path.startsWith("/api/resolve") && "only=" in path -> MockResponse().setBody(sources())
                    path.startsWith("/api/resolve") -> MockResponse().setBody(sources("/a.m3u8" to "English"))
                    path.startsWith("/movie/") -> MockResponse().setHeadersDelay(embedMs, TimeUnit.MILLISECONDS)
                        .setBody("""<script>var c={"servers":[$ids]}</script>""")
                    path == "/a.m3u8" -> MockResponse().setBody(genericMaster)
                    path == "/late.m3u8" -> if (lateMasterCode == 200) MockResponse().setBody(genericMaster) else MockResponse().setResponseCode(lateMasterCode)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    private class Heal(val anchors: List<String>, val rows: List<Resolved>)

    @Test fun defaultsWaitTwelveSecondsInsideTheBudget() {
        assertEquals(12_000L, MultiMoviesResolver.RESOLVE_STEP_MS)
        assertEquals(5_000L, MultiMoviesResolver.BOOTSTRAP_STEP_MS)
        assertEquals(2_500L, MultiMoviesResolver.MASTER_RESERVE_MS)
    }

    @Test fun theWaitRunsFromTheAskStartNotTheCallStart() = runBlocking {
        // Asks go out at ~1,200 ms; slow answers 250 ms later. Counted from the call start, a
        // 1,000 ms cap is over before the ask; from the ask start it leaves 750 ms for a busy machine.
        serve(slowMs = 250, embedMs = 1_200)
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 1_000, lateAskMs = null)
        val rows = mm.resolveAll("movie", 10, 0, 0)
        assertEquals(setOf("$base/a.m3u8", "$base/late.m3u8"), rows.map { it.url }.toSet())
        assertTrue("every server heard: complete", rows.none { it.incomplete })
    }

    @Test fun thePhaseEndsInsideTheBudgetMinusTheReserve() = runBlocking {
        serve(slowMs = 3_000)
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 5_000, lateAskMs = null, masterReserveMs = 500)
        val t0 = System.currentTimeMillis()
        val rows = mm.resolveAll("movie", 11, 0, 0, budgetMs = 1_500)
        val ms = System.currentTimeMillis() - t0
        assertTrue("took ${ms}ms", ms < 1_500)
        assertTrue("slow cut: partial", rows.all { it.incomplete })
    }

    @Test fun everyUnheardServerAnsweringLaterHealsTheAnswer() = runBlocking {
        serve(slowMs = 700)
        val heals = CopyOnWriteArrayList<Heal>()
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000)
        val first = mm.resolveAll("movie", 12, 0, 0, onHealed = { a, r -> heals += Heal(a, r) })
        assertTrue("slow was cut: partial", first.all { it.incomplete })
        withTimeout(5_000) { while (heals.isEmpty()) delay(25) }
        val h = heals.single()
        assertEquals(listOf("$base/a.m3u8"), h.anchors)
        assertEquals("Telugu", h.rows.single().audio.single().language)
    }

    @Test fun aServerThat429sKeepsTheAnswerPartial() = runBlocking {
        serve(slowMs = 700, badCode = 429)
        val heals = CopyOnWriteArrayList<Heal>()
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000)
        mm.resolveAll("movie", 13, 0, 0, onHealed = { a, r -> heals += Heal(a, r) })
        withTimeout(5_000) { while (mm.lateRows("movie", 13, 0, 0).isEmpty()) delay(25) }
        delay(200)
        assertTrue(heals.isEmpty())
    }

    @Test fun aDeadServerKeepsTheAnswerPartial() = runBlocking {
        serve(slowMs = 700, badCode = 503)
        val heals = CopyOnWriteArrayList<Heal>()
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000)
        mm.resolveAll("movie", 14, 0, 0, onHealed = { a, r -> heals += Heal(a, r) })
        withTimeout(5_000) { while (mm.lateRows("movie", 14, 0, 0).isEmpty()) delay(25) }
        delay(200)
        assertTrue(heals.isEmpty())
    }

    @Test fun aLateMasterThatFailsKeepsTheAnswerPartial() = runBlocking {
        serve(slowMs = 700, lateMasterCode = 502)
        val heals = CopyOnWriteArrayList<Heal>()
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000)
        mm.resolveAll("movie", 15, 0, 0, onHealed = { a, r -> heals += Heal(a, r) })
        delay(1_500)
        assertTrue(heals.isEmpty())
        assertFalse(mm.lateRows("movie", 15, 0, 0).isNotEmpty())
    }
}
