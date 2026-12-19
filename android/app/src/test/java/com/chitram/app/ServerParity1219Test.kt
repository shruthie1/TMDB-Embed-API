package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Ranking
import com.chitram.app.player.LoadingModel
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.HubcloudResolver
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ProviderThrottled
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.SelfImposedSkip
import com.chitram.app.resolve.StepException
import com.chitram.app.resolve.VaplayerResolver
import com.chitram.app.resolve.VidriftResolver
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
import java.net.UnknownHostException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/**
 * 2026-12-19: the day's server-only fixes, ported to the on-device path.
 * Server twins: providers/multimovies.js (late heal), utils/streamSchema.js
 * (track names), lib/runtime/metrics.js recordProviderThrottle, utils/dohResolver.js
 * (NXDOMAIN 6 h), lib/selfheal/ledger.js (back-off, quarantine),
 * web/lib/player/loadingModel.js (service down).
 */
class ServerParity1219Test {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')

    @Before fun fresh() = MultiMoviesResolver.resetServerState()
    @After fun stop() { runCatching { server.shutdown() } }

    // ---- 2: a late VidBolt answer heals the next resolve --------------------------

    private fun sources(vararg s: Pair<String, String?>) =
        """{"stream":{"server":"x","sources":[${s.joinToString(",") { (p, l) -> """{"url":"$base$p","kind":"hls"${l?.let { ",\"language\":\"$it\"" } ?: ""}}""" }}]}}"""

    private val genericMaster = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO=\"a\"\nv720.m3u8\n"

    private fun serveSlowTelugu(slowMs: Long) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                return when {
                    path.startsWith("/api/resolve") && "only=slow" in path ->
                        MockResponse().setHeadersDelay(slowMs, TimeUnit.MILLISECONDS).setBody(sources("/late.m3u8" to "Telugu"))
                    path.startsWith("/api/resolve") && "only=" in path -> MockResponse().setBody(sources())
                    path.startsWith("/api/resolve") -> MockResponse().setBody(sources("/a.m3u8" to "English"))
                    path.startsWith("/movie/") -> MockResponse().setBody("""<script>var c={"servers":[{"id":"slow"}]}</script>""")
                    path == "/a.m3u8" || path == "/late.m3u8" -> MockResponse().setBody(genericMaster)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    @Test fun aServerThatAnswersAfterTheStepCapAddsItsRowToTheNextResolve() = runBlocking {
        serveSlowTelugu(slowMs = 700)
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000)
        val first = mm.resolveAll("movie", 1, 0, 0)
        assertEquals(listOf("$base/a.m3u8"), first.map { it.url })
        assertTrue("slow was cut: the answer is partial", first.all { it.incomplete })
        withTimeout(5_000) { while (mm.lateRows("movie", 1, 0, 0).isEmpty()) delay(25) }
        val second = mm.resolveAll("movie", 1, 0, 0)
        val late = second.single { it.url == "$base/late.m3u8" }
        assertEquals("the late Telugu source keeps its language", "Telugu", late.audio.single().language)
        assertTrue("carried rows stay partial while slow is still unheard", second.all { it.incomplete })
    }

    @Test fun lateRowsLastFiveMinutes() = runBlocking {
        serveSlowTelugu(slowMs = 700)
        var clock = 1_000_000L
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = 3_000, now = { clock })
        mm.resolveAll("movie", 2, 0, 0)
        withTimeout(5_000) { while (mm.lateRows("movie", 2, 0, 0).isEmpty()) delay(25) }
        assertEquals(5 * 60 * 1000L, MultiMoviesResolver.LATE_ROWS_TTL_MS)
        clock += MultiMoviesResolver.LATE_ROWS_TTL_MS + 1
        assertTrue(mm.lateRows("movie", 2, 0, 0).isEmpty())
    }

    @Test fun lateAskOffKeepsTheOldCut() = runBlocking {
        serveSlowTelugu(slowMs = 700)
        val mm = MultiMoviesResolver(OkHttpClient(), base, masterTimeoutMs = 2_000, resolveStepMs = 300, lateAskMs = null)
        mm.resolveAll("movie", 3, 0, 0)
        delay(1_200)
        assertTrue(mm.lateRows("movie", 3, 0, 0).isEmpty())
    }

    // ---- 3: track names, aligned with utils/streamSchema.js ------------------------

    @Test fun trackNamesNameTheLanguagesTheServerNowMaps() {
        val names = listOf("Spanish", "French", "German", "Japanese", "Korean", "Chinese", "Portuguese", "Russian",
            "Turkish", "Arabic", "Thai", "Indonesian", "Italian")
        for (n in names) {
            assertEquals(n, Ranking.trackNameLanguage(n))
            assertEquals(n, Ranking.trackNameLanguage(n.lowercase()))
            assertEquals(n, Ranking.trackNameLanguage("$n AAC 2.0"))
        }
        assertEquals("Italian", Ranking.trackNameLanguage("ITA"))
        assertEquals("Arabic", Ranking.trackNameLanguage("ARA"))
        assertEquals("Indonesian", Ranking.trackNameLanguage("IND"))
        assertEquals("Telugu", Ranking.trackNameLanguage("TEL"))
    }

    @Test fun twoLetterEnglishWordsAreNotLanguageCodes() {
        for (w in listOf("IT", "ID", "AR")) assertNull(w, Ranking.trackNameLanguage(w))
        assertNull(Ranking.trackNameLanguage("Audio ID 2"))
    }

    // ---- 4: a provider-wide 429 is a pause, not a breaker miss ----------------------

    @Test fun hubcloudRateLimitCarriesItsRetryAfterWindow() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = MockResponse().setResponseCode(429).setHeader("Retry-After", "120")
        }
        val error = runCatching { HubcloudResolver(OkHttpClient(), base) { 0L }.resolveAll("movie", 1709391, "tt39390582", 0, 0) }.exceptionOrNull()
        assertTrue("got $error", error is ProviderThrottled)
        assertEquals(429, (error as StepException).code)
        assertEquals(120_000L, (error as ProviderThrottled).retryAfterMs)
    }

    private fun od(clock: () -> Long): OnDeviceResolver {
        val kv = MemoryKeyValue()
        val client = OkHttpClient()
        return OnDeviceResolver(null, ResolveConfigStore(client, "$base/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> null }, imdbFor = { _, _ -> null }) { clock() }
    }

    @Test fun aThrottlePausesForItsWindowAndCountsNoMiss() {
        var clock = 10_000_000L
        val od = od { clock }
        val name = OnDeviceResolver.HUBCLOUD
        for (t in 1..5) od.countFailure(name, "movie:$t:0:0", ProviderThrottled(name, 120_000L, "HTTP 429"))
        assertEquals("a rate limit is not a miss", 0, od.breakerFails(name))
        assertTrue("skipped inside the Retry-After window", od.isOpen(name))
        clock += 120_001L
        assertFalse("back once the window ends", od.isOpen(name))
        // An ordinary failure still counts.
        od.countFailure(name, "movie:9:0:0", StepException(name, 503, "HTTP 503"))
        assertEquals(1, od.breakerFails(name))
    }

    // ---- 5: a host with no DNS record is skipped for 6 h -----------------------------

    @Test fun aHostWithNoDnsRecordIsSkippedForSixHours() = runBlocking {
        var clock = 1_000_000L
        val book = HostBook(MemoryKeyValue()) { clock }
        val asked = mutableListOf<String>()
        val probe: suspend (String) -> HostBook.Probe<String> = { b ->
            asked += b
            if (b == "https://gone.example") HostBook.Probe.Dead(UnknownHostException("gone.example: dns rcode 3"))
            else HostBook.Probe.Ok(b, remember = false)
        }
        book.heal("p", listOf("https://gone.example", "https://live.example"), probe = probe)
        assertEquals(listOf("https://gone.example", "https://live.example"), asked)
        asked.clear()
        book.heal("p", listOf("https://gone.example", "https://live.example"), probe = probe)
        assertEquals("the NXDOMAIN host is not asked again", listOf("https://live.example"), asked)
        assertEquals(6 * 3600 * 1000L, HostBook.NX_TTL_MS)
        clock += HostBook.NX_TTL_MS + 1
        asked.clear()
        book.heal("p", listOf("https://gone.example", "https://live.example"), probe = probe)
        assertEquals("asked again after 6 h", listOf("https://gone.example", "https://live.example"), asked)
    }

    @Test fun noDnsAnywhereIsOfflineNotDeadHosts() = runBlocking {
        val book = HostBook(MemoryKeyValue())
        val asked = mutableListOf<String>()
        val probe: suspend (String) -> HostBook.Probe<String> = { b -> asked += b; HostBook.Probe.Dead(UnknownHostException(b)) }
        runCatching { book.heal("q", listOf("https://a.example", "https://b.example"), probe = probe) }
        assertFalse(book.nxdomain("a.example"))
        assertFalse(book.nxdomain("b.example"))
    }

    @Test fun noHardCodedIosmirror() {
        val dir = listOf(java.io.File("src/main/java"), java.io.File("app/src/main/java")).first { it.exists() }
        val hits = dir.walk().filter { it.isFile && it.extension == "kt" && it.readText().contains("iosmirror", true) }.map { it.name }.toList()
        assertEquals(emptyList<String>(), hits)
    }

    // ---- 6: heal back-off and quarantine, persisted ----------------------------------

    @Test fun failedHealsBackOffThenQuarantineAndComeBackOnAPass() = runBlocking {
        var clock = 1_000_000L
        val kv = MemoryKeyValue()
        val hosts = listOf("https://a.example", "https://b.example", "https://c.example")
        val asked = mutableListOf<String>()
        var alive = false
        val probe: suspend (String) -> HostBook.Probe<String> = { b ->
            asked += b
            if (alive && b == "https://c.example") HostBook.Probe.Ok(b) else HostBook.Probe.Dead(StepException("p", 503, "HTTP 503"))
        }
        fun book() = HostBook(kv) { clock }
        runCatching { book().heal("p", hosts, probe = probe) }
        assertEquals(hosts, asked)
        assertEquals(1, book().healFails("p"))
        // Inside the 30 min back-off only the first host is asked: no alternate walk.
        asked.clear()
        runCatching { book().heal("p", hosts, probe = probe) }
        assertEquals(listOf("https://a.example"), asked)
        assertEquals("a back-off try is not another failed heal", 1, book().healFails("p"))
        // Back-off 30 min, 1 h, 2 h, 4 h, 8 h: the sixth failed walk quarantines.
        val waits = listOf(30L, 60, 120, 240, 480).map { it * 60_000 }
        for (w in waits) {
            clock += w
            asked.clear()
            runCatching { book().heal("p", hosts, probe = probe) }
            assertEquals(hosts, asked)
        }
        assertEquals(6, book().healFails("p"))
        assertTrue(book().quarantined("p"))
        asked.clear()
        val held = runCatching { book().heal("p", hosts, probe = probe) }.exceptionOrNull()
        assertTrue("quarantine is a skip, not a failure: $held", held is SelfImposedSkip)
        assertEquals("quarantined: no request", emptyList<String>(), asked)
        // Auto-return: after the back-off one full walk runs; a verified pass releases it.
        alive = true
        clock += HostBook.healBackoffMs(6)
        assertEquals("https://c.example" to "https://c.example", book().heal("p", hosts, probe = probe))
        assertFalse(book().quarantined("p"))
        assertEquals(0, book().healFails("p"))
        assertEquals(24 * 3600 * 1000L, HostBook.healBackoffMs(12))
    }

    @Test fun aNewConfiguredListStartsAFreshLedger() = runBlocking {
        val kv = MemoryKeyValue()
        val book = HostBook(kv)
        val dead: suspend (String) -> HostBook.Probe<String> = { HostBook.Probe.Dead(StepException("p", 503, "HTTP 503")) }
        runCatching { book.heal("p", listOf("https://a.example"), probe = dead) }
        assertEquals(1, book.healFails("p"))
        val asked = mutableListOf<String>()
        runCatching { book.heal("p", listOf("https://n.example", "https://m.example"), probe = { b -> asked += b; HostBook.Probe.Dead(StepException("p", 503, "x")) }) }
        assertEquals("the VM sent new hosts: walk them all", listOf("https://n.example", "https://m.example"), asked)
    }

    @Test fun vidriftHostWalkBacksOffToo() = runBlocking {
        val other = MockWebServer()
        try {
            val seenA = CopyOnWriteArrayList<String>()
            val seenB = CopyOnWriteArrayList<String>()
            server.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest): MockResponse { seenA += request.path!!; return MockResponse().setResponseCode(503) } }
            other.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest): MockResponse { seenB += request.path!!; return MockResponse().setResponseCode(503) } }
            val b = other.url("").toString().trimEnd('/')
            val hosts = HostBook(MemoryKeyValue())
            val v = VidriftResolver(OkHttpClient(), listOf(base, b), hosts = hosts)
            assertTrue(runCatching { v.resolveAll("movie", 7, 0, 0) }.exceptionOrNull() is StepException)
            assertEquals(1, seenA.size); assertEquals(1, seenB.size)
            assertEquals(1, hosts.healFails(VidriftResolver.NAME))
            runCatching { v.resolveAll("movie", 8, 0, 0) }
            assertEquals("back-off: first host only", 2, seenA.size)
            assertEquals(1, seenB.size)
        } finally { runCatching { other.shutdown() } }
    }

    // ---- 7: service down on the loading screen ----------------------------------------

    private fun input(now: Long, serviceDown: Boolean, failed: Boolean = false, listReady: Boolean = false) = LoadingModel.Input(
        now = now, playAt = 0, title = "RRR", sources = if (listReady) emptyList() else null, labels = emptyMap(), firstListSize = 0,
        attempts = emptyList(), checks = emptyList(), framed = false, failed = failed, serviceDown = serviceDown,
    )

    @Test fun serviceDownSaysSoWhileTheListIsOnItsWay() {
        assertEquals(3_000L, LoadingModel.SERVICE_PROBE_AFTER_MS)
        val v = LoadingModel.view(input(4_000, serviceDown = true))
        assertEquals(LoadingModel.Phase.SERVICE_DOWN, v.phase)
        assertEquals("Streams service is down, retrying…", v.headline)
        assertEquals("Playback starts by itself when it is back.", v.detail)
        assertTrue(v.showTryAgain)
        assertEquals(LoadingModel.Phase.FINDING, LoadingModel.view(input(4_000, serviceDown = false)).phase)
        assertEquals("rows on screen win", LoadingModel.Phase.FOUND, LoadingModel.view(input(4_000, serviceDown = true, listReady = true)).phase)
    }

    @Test fun anEndCardWhileTheServiceIsDownSaysSo() {
        val v = LoadingModel.view(input(50_000, serviceDown = true, failed = true))
        assertEquals(LoadingModel.Phase.FAILED, v.phase)
        assertEquals("The streams service is down. Try again in a minute.", v.detail)
    }
}
