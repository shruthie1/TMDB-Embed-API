package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Source
import com.chitram.app.resolve.DeviceRepairConfig
import com.chitram.app.resolve.FrontBook
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.PathFailure
import com.chitram.app.resolve.RepairBook
import com.chitram.app.resolve.RepairRunner
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Review of 734fdc8: findings 1 to 6. */
class RepairReviewFixesTest {
    private val site = MappleRepairSite()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val noCodecs = CodecSupport { _, _ -> null }
    private val fix = mapOf("sessionPath" to "/api/ui/bootstrap", "encryptPath" to "/api/media/prepare")
    private val was = mapOf("sessionPath" to "/api/ui/session", "encryptPath" to "/api/encrypt")

    @Before fun start() { site.start() }
    @After fun stop() { scope.cancel(); site.stop() }

    private class Rig(val od: OnDeviceResolver, val book: RepairBook, val runner: RepairRunner, val mapple: MappleResolver, val kv: MemoryKeyValue, val store: ResolveConfigStore)

    /** Built the way App builds it ([RepairRunner.wire]). */
    private fun rig(kv: MemoryKeyValue = MemoryKeyValue()): Rig {
        val client = site.client()
        val hosts = HostBook(kv)
        val store = ResolveConfigStore(client, "https://vm.test" + ResolveConfigStore.PATH, kv)
        val book = RepairBook(kv)
        val mapple = MappleResolver(client, hosts, kv)
        val od = OnDeviceResolver(null, store, mapple, VaplayerResolver(client, hosts) { null }, { _, _ -> null }, repairs = book)
        val runner = RepairRunner.wire(scope, book, client, kv, store, od, mapple)
        return Rig(od, book, runner, mapple, kv, store)
    }

    // ---- 1. the late Telugu row carries the repair id --------------------------------

    @Test fun lateRowCarriesTheRepairId() = runBlocking {
        site.served = """{"bases":["https://mapple.test"],"sessionPath":"/api/ui/session","encryptPath":"/api/encrypt","fronts":["s2","s12"],"betterWaitMs":100,"betterWaitMaxMs":5000}"""
        site.bare = setOf("s2")
        site.masterDelayMs = mapOf("s12" to 600L)
        val r = rig()
        val trial = r.book.trial("mapple", fix, was, "https://mapple.test", "d1")
        val late = CompletableDeferred<List<Source>>()
        val first = r.od.launchAll(scope, "movie", 579974, 0, 0, noCodecs, late = late, lateScope = scope).awaitAll().flatten()
        val mappleFirst = first.single { it.provider == "mapple" }
        assertEquals("first row: the bare front, no Telugu", trial.id, mappleFirst.repairId)
        val lateRow = withTimeout(10_000) { late.await() }.single()
        assertTrue(lateRow.languages.toString(), lateRow.languages.any { it.equals("Telugu", true) })
        assertEquals(trial.id, lateRow.repairId)
    }

    // ---- 2. the served providers list drops a stored repair ---------------------------

    @Test fun providersListWithoutTheProviderDropsTheStoredRepair() {
        val book = RepairBook(MemoryKeyValue())
        book.trial("mapple", fix, was, "https://mapple.test", "d1")
        val served = MappleResolver.pathValues(com.chitram.app.resolve.MappleConfig(sessionPath = "/api/ui/session", encryptPath = "/api/encrypt"))
        assertNull(book.active("mapple", served, "https://mapple.test", DeviceRepairConfig(providers = emptySet())))
        assertNull(book.get("mapple"))
    }

    // ---- 3. only path evidence counts against a repair ---------------------------------

    @Test fun onlyPathEvidenceCountsAgainstARepair() {
        val t = 1_000_000L
        fun counts(reason: String?, framed: Boolean = false, resolvedAt: Long? = t + 10) = RepairBook.playFailureCounts(reason, framed, resolvedAt, t)
        assertTrue(counts("mapple: segment http 404"))
        assertTrue(counts("Response code: 403"))
        assertTrue(counts("mapple: master HTTP 410"))
        assertFalse("head timeout", counts("head timeout after 8000ms"))
        assertFalse("slow network", counts("stalled: no bytes for 12s"))
        assertFalse("decoder", counts("decoder init failed: video/hevc"))
        assertFalse("server busy", counts("mapple: segment http 503"))
        assertFalse("after the first frame", counts("mapple: segment http 404", framed = true))
        assertFalse("a kept row resolved before this play", counts("mapple: segment http 404", resolvedAt = t - 1))
        assertFalse("never resolved fresh", counts("mapple: segment http 404", resolvedAt = null))
        assertFalse(counts(null))
    }

    @Test fun playOkAndPlayFailedFromTheRow() {
        var clock = 2_000_000L
        val book = RepairBook(MemoryKeyValue()) { clock }
        val trial = book.trial("mapple", fix, was, "https://mapple.test", "d1")
        book.resolvedOk("mapple")
        val row = Source(id = "device-mapple", provider = "mapple", label = "mapple", url = "u", progressive = false, quality = "1080p", levels = emptyList(),
            languages = emptyList(), selectableAudio = false, hybrid = false, subtitles = emptyList(), videoCodec = null, codecString = null, unsupported = false,
            onDevice = "mapple", repairId = trial.id)
        // A timeout never counts; two path failures of a fresh row drop it.
        book.playFailed(row, "head timeout", framed = false, requestedAt = clock - 5)
        book.playFailed(row, "mapple: segment http 404", framed = false, requestedAt = clock - 5)
        assertNotNull(book.get("mapple"))
        book.playFailed(row, "mapple: segment http 404", framed = false, requestedAt = clock - 5)
        assertNull(book.get("mapple"))
        // Proof: a row without a repair id sends nothing; with one, the event once.
        val t2 = book.trial("mapple", fix, was, "https://mapple.test", "d2")
        assertNull(book.playOk(row.copy(repairId = null), 579974, report = true, eventId = "e", at = clock))
        assertNotNull(book.playOk(row.copy(repairId = t2.id), 579974, report = true, eventId = "e", at = clock))
        assertNull(book.playOk(row.copy(repairId = t2.id), 579974, report = true, eventId = "e2", at = clock))
        clock += 1
    }

    // ---- 4. the search runs with no player open, and stops when one opens -------------

    private fun failure() = PathFailure("mapple", "session", "sessionPath", 403, "https://mapple.test", "movie", 579974, 0, 0,
        mapOf("sessionPath" to "/api/ui/session", "mediaSessionPath" to "/api/media-session", "encryptPath" to "/api/encrypt", "watchPath" to "/watch/{type}/{id}"), System.currentTimeMillis())

    @Test fun searchWaitsForThePlayerToClose() = runBlocking {
        val r = rig()
        r.store.refresh()
        r.runner.playerOpened()
        r.runner.onPathFailure(failure())
        delay(400)
        assertEquals("nothing beside a playing film", 0, site.countPrefix("/_next/"))
        r.runner.playerClosed()
        withTimeout(20_000) { r.runner.awaitIdle() }
        assertTrue(site.countPrefix("/_next/") > 0)
        assertNotNull(r.book.get("mapple"))
    }

    @Test fun searchRunsAtOnceWithNoPlayerOpen() = runBlocking {
        val r = rig()
        r.store.refresh()
        r.runner.onPathFailure(failure())
        withTimeout(20_000) { while (r.book.get("mapple") == null) delay(50) }
    }

    @Test fun aPlayerOpeningStopsTheSearchUncounted() = runBlocking {
        site.chunkDelayMs = 150
        val r = rig()
        r.store.refresh()
        r.runner.onPathFailure(failure())
        withTimeout(10_000) { while (site.countPrefix("/_next/") == 0) delay(20) }
        r.runner.playerOpened()
        withTimeout(10_000) { r.runner.awaitIdle() }
        val fetched = site.countPrefix("/_next/")
        assertTrue("stopped early: $fetched chunks", fetched < 29)
        assertNull(r.book.get("mapple"))
        assertNull("aborted, not counted", r.kv.get(RepairBook.triesKey("mapple")))
        assertEquals(1, r.runner.pendingCount())
        // Closing again resumes it.
        site.chunkDelayMs = 0
        r.runner.playerClosed()
        withTimeout(20_000) { r.runner.awaitIdle() }
        assertNotNull(r.book.get("mapple"))
    }

    @Test fun meteredStillWaits() = runBlocking {
        val kv = MemoryKeyValue()
        val client = site.client()
        val store = ResolveConfigStore(client, "https://vm.test" + ResolveConfigStore.PATH, kv)
        store.refresh()
        val book = RepairBook(kv)
        val runner = RepairRunner(scope, book, client, kv, config = { store.current() }, refreshConfig = { store.refresh() }, metered = { true })
        runner.onPathFailure(failure())
        withTimeout(10_000) { runner.awaitIdle() }
        assertEquals(0, site.countPrefix("/_next/"))
        assertEquals(1, runner.pendingCount())
    }

    // ---- 5. trial fronts: FrontBook's best known, few requests -------------------------

    @Test fun trialTriesTheBestKnownFrontFirstAndStaysUnderTheCap() = runBlocking {
        site.served = """{"bases":["https://mapple.test"],"sessionPath":"/api/ui/session","encryptPath":"/api/encrypt","fronts":["s1","s2","s3","s12"]}"""
        site.hasOn = setOf("s12")
        val kv = MemoryKeyValue()
        FrontBook(kv).found("s12", true)
        assertEquals("best known first, at most 3", listOf("s12", "s1", "s2"), RepairRunner.trialFronts(FrontBook(kv), listOf("s1", "s2", "s3", "s12")))
        val r = rig(kv)
        r.store.refresh()
        r.runner.playerOpened() // hold it, then run it by hand
        r.runner.onPathFailure(failure())
        val before = site.seen.size
        val watchBefore = site.countPrefix("/watch/")
        val out = r.runner.runPending()
        assertTrue(out.toString(), out.getValue("mapple").startsWith("trial"))
        assertEquals("only the best known front", 1, site.count("/api/media/prepare"))
        assertEquals("one session candidate: the full resolve is its test", 2, site.countPrefix("/watch/") - watchBefore)
        val spent = site.seen.drop(before).count { !it.requestUrl!!.encodedPath.startsWith(ResolveConfigStore.PATH) }
        println("trial attempt requests: $spent")
        assertTrue("requests $spent", spent <= 42)
    }

    // ---- 6. wiring -----------------------------------------------------------------------

    @Test fun wireConnectsTheResolverAndClosesTheBreakerOnATrial() = runBlocking {
        val r = rig()
        assertNotNull(r.mapple.onPathFailure)
        // The failing play opens the breaker count; the trial clears it.
        r.od.resolveOne(OnDeviceResolver.MAPPLE, "movie", 579974, 0, 0, noCodecs)
        withTimeout(20_000) { while (r.book.get("mapple") == null) delay(50) }
        assertEquals(0, r.od.breakerFails("mapple"))
    }
}
