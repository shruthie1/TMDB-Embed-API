package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.HomeRows
import com.chitram.app.ui.common.HomeVm
import com.chitram.app.ui.common.heroRefreshLoop
import com.chitram.app.ui.tv.TvWeb
import kotlinx.coroutines.*
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Test
import kotlinx.serialization.Serializable
import java.io.File
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * The home hero is TMDB trending today in the viewer's languages (web
 * /api/rows/hero, 2026-12-25). It refreshes while Home is open, and a refresh
 * never swaps the slide being viewed. Twin of web test/heroTrending.test.js
 * and test/components/heroFresh.test.jsx.
 */
class HeroTrendingTest {
    private fun t(id: Long, bd: String? = "/x") = Title(id, "movie", "T$id", backdrop = bd)
    private suspend fun until(done: () -> Boolean) = withTimeout(10_000) { while (!done()) delay(20) }
    private fun body(vararg ids: Long, expiresAt: Long? = null) =
        """{"status":"success",${expiresAt?.let { "\"fetchedAt\":${System.currentTimeMillis()},\"expiresAt\":$it," } ?: ""}"titles":[${
            ids.joinToString(",") { """{"tmdbId":$it,"title":"T$it","backdrop":"/b$it.jpg"}""" }}]}"""

    @Test fun contractNamesTheHero() {
        val hero = DiscoveryContract.bundled.hero
        assertEquals("hero", hero.kind)
        assertEquals(6, hero.count)
        assertEquals(60, hero.minRefreshSec)
        assertEquals(hero.count, TvWeb.HERO_COUNT)
    }

    @Test fun heroPoolPutsTrendingBeforeTheFallbackRows() {
        // Trending only (user 2026-12-25): Continue watching is the first row, never hero slides.
        assertEquals(listOf(3L, 2L, 4L, 5L), HomeRows.heroPool(listOf(t(3), t(2), t(4)), listOf(t(5))).map { it.tmdbId })
        assertEquals(listOf(5L, 6L), HomeRows.heroPool(emptyList(), listOf(t(5), t(6))).map { it.tmdbId })
    }

    @Test fun stableHeroKeepsTheViewedSlide() {
        val shown = listOf(t(1), t(2), t(3))
        assertEquals(listOf(t(4), t(2), t(5), t(6)) to 1, HomeRows.stableHero(shown, listOf(t(4), t(5), t(6)), 1))
        assertEquals(listOf(t(3), t(2), t(9)) to 1, HomeRows.stableHero(shown, listOf(t(3), t(2), t(9)), 1))
        assertEquals(t(3), HomeRows.stableHero(shown, listOf(t(2), t(8)), 2).first[2])
        assertEquals(listOf(t(4)) to 0, HomeRows.stableHero(emptyList(), listOf(t(4)), 0))
        assertEquals(shown to 0, HomeRows.stableHero(shown, emptyList(), 0))
        // A title the viewer finished is not held.
        assertEquals(listOf(t(4)) to 0, HomeRows.stableHero(shown, listOf(t(4)), 1) { it.tmdbId != 2L })
    }

    // This user's TV once ran 17 days behind. The row's life comes from the
    // server alone (expiresAt - servedAt, less the HTTP Age), counted from
    // arrival. Same table as web test/heroTrending.test.js.
    @Serializable data class ClockCase(val name: String, val skewMin: Long, val ageSec: Long, val fetchedAgoMs: Long, val leftMs: Long)
    @Serializable data class ClockCases(val deviceNow: Long, val cases: List<ClockCase>)
    private val clockCases: ClockCases by lazy {
        val f = listOf(File("../web/test/fixtures/hero-clock/cases.json"), File("../../web/test/fixtures/hero-clock/cases.json")).first { it.exists() }
        Api.json.decodeFromString(ClockCases.serializer(), f.readText())
    }

    @Test fun snapshotTimesFollowTheServerWhateverTheDeviceClock() {
        assertEquals(14, clockCases.cases.size)
        val now = clockCases.deviceNow
        for (c in clockCases.cases) {
            val sent = now - c.skewMin * 60_000 - c.ageSec * 1_000
            val store = CatalogSnapshotStore(MemoryKeyValue()) { now }
            store.put("hero|te", CatalogTitles(listOf(t(1)), fetchedAt = sent - 5_000, expiresAt = sent + 595_000,
                servedAt = sent, ageMs = c.ageSec * 1_000))
            val snap = store.get("hero|te")
            assertNotNull(c.name, snap)
            assertEquals(c.name, now - c.fetchedAgoMs, snap!!.fetchedAt)
            assertEquals(c.name, now + c.leftMs, snap.expiresAt)
            assertTrue(c.name, store.fresh("hero|te"))
        }
    }

    @Test fun rowAnswersCarryTheirHttpAge() = runBlocking {
        val server = MockWebServer()
        server.enqueue(MockResponse().setHeader("Age", "480").setBody(body(1)))
        server.enqueue(MockResponse().setBody(body(1)))
        server.start()
        try {
            val api = Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0)
            assertEquals(480_000L, api.rowResult("hero", "langs=te", refresh = true).ageMs)
            assertEquals(0L, api.rowResult("hero", "langs=te", refresh = true).ageMs)
        } finally { server.shutdown() }
    }

    /**
     * Hero requests in 29.5 min of virtual time while Home stays open. The
     * network is real (MockWebServer); the refresh loop and [HomeVm.monoNow]
     * run on the test scheduler. One request per server-stated life (10 min),
     * none extra after a refresh or a resume; a failing server is asked once a
     * minute (the contract floor), as web does.
     */
    private fun heroAsksIn30Min(mode: String): Int = runBlocking {
        val server = MockWebServer()
        val asks = AtomicInteger()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val now = System.currentTimeMillis()
                fun ok(vararg ids: Long) = MockResponse().setBody("""{"status":"success","fetchedAt":$now,"expiresAt":${now + 600_000},"servedAt":$now,""" +
                    """"titles":[${ids.joinToString(",") { """{"tmdbId":$it,"title":"T$it","backdrop":"/b$it.jpg"}""" }}]}""")
                if (request.requestUrl!!.encodedPath != "/api/rows/hero") return ok(90, 91)
                return if (asks.incrementAndGet() > 1 && mode == "failure") MockResponse().setResponseCode(503) else ok(1, 2)
            }
        }
        server.start()
        val sched = VirtualTime()
        val scope = CoroutineScope(sched + SupervisorJob())
        val kv = MemoryKeyValue()
        val snaps = CatalogSnapshotStore(MemoryKeyValue())
        if (mode == "resume") {
            val now = System.currentTimeMillis()
            snaps.put("hero|te", CatalogTitles(listOf(t(1), t(2)), fetchedAt = now - 300_000, expiresAt = now + 300_000, servedAt = now))
        }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0),
            LanguagePrefs(kv).apply { save(listOf("te")) }, ProgressStore(kv), MyListStore(kv), snaps, scope,
            monoNow = { sched.now })
        fun settle() { repeat(2_000) { sched.runCurrent(); if (!vm.busy) { sched.runCurrent(); return }; Thread.sleep(2) } }
        try {
            vm.load()
            // Home resumes: the loop starts with the load, before the saved hero is read.
            scope.launch { heroRefreshLoop({ vm.heroRefreshInMs() }, { vm.refreshHero() }) }
            while (sched.now < 1_770_000) { settle(); sched.advanceTo(sched.now + 1_000) }
            settle()
            asks.get()
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test fun heroIsAskedOncePerLifeWhileHomeStaysOpen() {
        assertEquals("normal: load, 10 min, 20 min", 3, heroAsksIn30Min("normal"))
        assertEquals("resume with a fresh hero (5 min left): 5, 15, 25 min", 3, heroAsksIn30Min("resume"))
        assertEquals("failure from 10 min: load, then once a minute 10..29 min", 21, heroAsksIn30Min("failure"))
    }

    @Test fun heroRefreshCountsFromTheFetchWhenTheDeviceClockIsDaysOff() = runBlocking {
        val day = 86_400_000L
        for (skew in listOf(-17 * day, 17 * day)) {
            val server = MockWebServer()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val now = System.currentTimeMillis() - skew
                    return MockResponse().setBody("""{"status":"success","fetchedAt":${now - 5_000},"expiresAt":${now + 595_000},"servedAt":$now,""" +
                        """"titles":[{"tmdbId":1,"title":"T1","backdrop":"/b1.jpg"}]}""")
                }
            }
            server.start()
            val scope = CoroutineScope(coroutineContext + SupervisorJob())
            val kv = MemoryKeyValue()
            var mono = 1_000_000L
            val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0),
                LanguagePrefs(kv).apply { save(listOf("te")) }, ProgressStore(kv), MyListStore(kv),
                CatalogSnapshotStore(MemoryKeyValue()), scope, monoNow = { mono })
            try {
                vm.load()
                until { vm.heroTitles?.firstOrNull()?.tmdbId == 1L }
                val first = vm.heroRefreshInMs()
                assertTrue("skew $skew: $first", first in 590_000L..595_000L)
                // A clock corrected while Home is open does not move it; elapsed time does.
                mono += 60_000
                assertEquals(first - 60_000, vm.heroRefreshInMs())
            } finally { scope.cancel(); server.shutdown() }
        }
    }

    @Test fun homeShowsTheHeroRowRefreshesItWhileOpenAndNeverSwapsTheViewedSlide() = runBlocking {
        val server = MockWebServer()
        val hero = AtomicReference("1,2,3")
        val heroAsks = AtomicInteger()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                if (path == "/api/rows/hero") {
                    heroAsks.incrementAndGet()
                    val ids = hero.get()
                    if (ids == "fail") return MockResponse().setResponseCode(503)
                    return MockResponse().setBody(body(*ids.split(",").map { it.toLong() }.toLongArray(),
                        expiresAt = System.currentTimeMillis() + 600_000))
                }
                return MockResponse().setBody(body(90, 91, 92))
            }
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val progress = ProgressStore(kv).apply {
            save(Progress("movie", 55, positionMs = 400_000, durationMs = 1_000_000, title = "Resume", backdrop = "/r.jpg"))
        }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            progress, MyListStore(kv), CatalogSnapshotStore(MemoryKeyValue()), scope)
        try {
            vm.load()
            // The hero row and its Top 10 filler are two requests: wait for both.
            until { vm.heroTitles?.let { it.firstOrNull()?.tmdbId == 1L && it.size >= 6 } == true }
            assertFalse(vm.heroTitles!!.any { it.tmdbId == 55L })
            assertEquals(listOf(1L, 2L, 3L, 90L, 91L, 92L), vm.heroTitles!!.map { it.tmdbId })
            // Fresh for 10 min: the open-Home ticker waits for expiry.
            assertTrue(vm.heroRefreshInMs() in 590_000L..600_000L)
            vm.showHero(1)
            // A failed refresh keeps the last good hero.
            hero.set("fail"); val before = heroAsks.get(); vm.refreshHero()
            until { heroAsks.get() > before }; delay(200)
            assertEquals(listOf(1L, 2L, 3L, 90L, 91L, 92L), vm.heroTitles!!.map { it.tmdbId })
            // A new list: the slide on screen (2, index 1) stays where it is.
            hero.set("7,8,9"); vm.refreshHero()
            until { vm.heroTitles?.any { it.tmdbId == 7L } == true }
            assertEquals(2L, vm.heroTitles!![vm.heroAt].tmdbId)
            assertEquals(1, vm.heroAt)
            assertEquals(listOf(7L, 2L, 8L, 9L, 90L, 91L), vm.heroTitles!!.map { it.tmdbId })
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test fun anOldServerWithoutTheHeroRowFallsBackToTopTen() = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                if (request.requestUrl!!.encodedPath == "/api/rows/hero") MockResponse().setResponseCode(404).setBody("""{"error":"unknown row"}""")
                else MockResponse().setBody(body(90, 91))
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), CatalogSnapshotStore(MemoryKeyValue()), scope)
        try {
            vm.load()
            until { !vm.heroTitles.isNullOrEmpty() }
            assertEquals(90L, vm.heroTitles!!.first().tmdbId)
            assertEquals(60_000L, vm.heroRefreshInMs())
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test fun anExpiredHeroAnswerIsNeverKeptOnDiskForAnHour() = runBlocking {
        val server = MockWebServer()
        val asks = AtomicInteger()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                asks.incrementAndGet()
                return MockResponse().setHeader("Cache-Control", "public, max-age=0, s-maxage=0, stale-while-revalidate=60")
                    .setHeader("Content-Type", "application/json").setBody(body(1))
            }
        }
        server.start()
        val dir = Files.createTempDirectory("chitram-hero").toFile()
        val base = server.url("").toString().trimEnd('/')
        val api = Api(Api.buildClient(), base, Api.httpCache(dir), vmBase = base, catalogHedgeMs = 0)
        try {
            api.rowResult("hero", "langs=te"); api.rowResult("hero", "langs=te")
            assertEquals(2, asks.get())
        } finally { server.shutdown() }
    }
}

/**
 * Virtual time without kotlinx-coroutines-test (not on the classpath): tasks
 * run only in [runCurrent], and delays wake in [advanceTo] in time order.
 */
@OptIn(InternalCoroutinesApi::class)
class VirtualTime : CoroutineDispatcher(), Delay {
    @Volatile var now = 0L; private set
    private val queue = java.util.concurrent.ConcurrentLinkedQueue<Runnable>()
    private val timed = java.util.PriorityQueue<Triple<Long, Long, CancellableContinuation<Unit>>>(compareBy({ it.first }, { it.second }))
    private var seq = 0L
    override fun dispatch(context: kotlin.coroutines.CoroutineContext, block: Runnable) { queue.add(block) }
    override fun scheduleResumeAfterDelay(timeMillis: Long, continuation: CancellableContinuation<Unit>) {
        synchronized(timed) { timed.add(Triple(now + timeMillis.coerceAtLeast(0), seq++, continuation)) }
    }
    fun runCurrent() { while (true) (queue.poll() ?: return).run() }
    fun advanceTo(target: Long) {
        runCurrent()
        while (true) {
            val next = synchronized(timed) { timed.peek()?.takeIf { it.first <= target }?.also { timed.poll() } } ?: break
            now = maxOf(now, next.first)
            if (next.third.isActive) next.third.resume(Unit) {}
            runCurrent()
        }
        now = target
    }
}
