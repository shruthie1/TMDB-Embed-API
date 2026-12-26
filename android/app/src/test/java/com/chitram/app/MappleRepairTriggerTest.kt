package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleConfig
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.PathFailure
import com.chitram.app.resolve.PathStepException
import com.chitram.app.resolve.RepairBook
import com.chitram.app.resolve.RepairRunner
import com.chitram.app.resolve.RepairTrigger
import com.chitram.app.resolve.ResolveConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.Headers.Companion.headersOf
import okhttp3.mockwebserver.MockResponse
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Client self-heal spec 2.2: what starts a repair, and what never does. */
class MappleRepairTriggerTest {
    private val site = MappleRepairSite()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Before fun start() { site.start() }
    @After fun stop() { scope.cancel(); site.stop() }

    private val old = MappleConfig(bases = listOf("https://mapple.test"), sessionPath = "/api/ui/session", encryptPath = "/api/encrypt", fronts = listOf("s12", "s2", "s4"))
    private val json = headersOf("Content-Type", "application/json")
    private val t = 1_766_731_200_000L

    // ---- classifier ------------------------------------------------------------------

    @Test fun todaysSession403JsonIsAPathSignature() {
        assertEquals(RepairTrigger.PATH, RepairTrigger.classify("session", 403, json, """{"success":false,"error":"Forbidden"}""", t))
        assertEquals(RepairTrigger.PATH, RepairTrigger.classify("session", 404, headersOf("Content-Type", "text/html"), "<h2>This page could not be found.</h2>", t))
        // 403 HTML that is not the not-found page: not a path signature.
        assertEquals(RepairTrigger.OTHER, RepairTrigger.classify("session", 403, headersOf("Content-Type", "text/html"), "<html>denied</html>", t))
    }

    @Test fun neverTriggerCases() {
        assertEquals(RepairTrigger.RATE, RepairTrigger.classify("session", 429, json, "{}", t))
        assertEquals(RepairTrigger.RATE, RepairTrigger.classify("session", 403, headersOf("Content-Type", "application/json", "Retry-After", "30"), "{}", t))
        assertEquals(RepairTrigger.RATE, RepairTrigger.classify("session", 403, json, """{"error":"rate limit exceeded"}""", t))
        assertEquals(RepairTrigger.BLOCKED, RepairTrigger.classify("session", 403, headersOf("cf-mitigated", "challenge"), "<html>Just a moment...</html>", t))
        assertEquals(RepairTrigger.BLOCKED, RepairTrigger.classify("session", 403, json, """{"error":"captcha required"}""", t))
        assertEquals(RepairTrigger.DOWN, RepairTrigger.classify("session", 502, json, "{}", t))
        val far = java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss 'GMT'", java.util.Locale.US).apply { timeZone = java.util.TimeZone.getTimeZone("GMT") }.format(java.util.Date(t + 17L * 86_400_000))
        assertEquals(RepairTrigger.CLOCK, RepairTrigger.classify("session", 403, headersOf("Content-Type", "application/json", "Date", far), "{}", t))
    }

    @Test fun encryptAndMediaSignatures() {
        assertEquals(RepairTrigger.PATH, RepairTrigger.classify("encrypt", 404, headersOf(), "", t))
        assertEquals(RepairTrigger.PATH, RepairTrigger.classify("encrypt", 403, json, "{}", t))
        assertEquals(RepairTrigger.OTHER, RepairTrigger.classify("encrypt", 200, json, "{}", t))
        assertEquals(RepairTrigger.PATH, RepairTrigger.classify("media", 405, headersOf(), "", t))
        assertEquals(RepairTrigger.OTHER, RepairTrigger.classify("media", 403, json, "{}", t))
    }

    // ---- resolver signals (no added request) ------------------------------------------

    private suspend fun resolveOnce(cfg: MappleConfig, kv: MemoryKeyValue = MemoryKeyValue()): Pair<List<PathFailure>, Throwable?> {
        val got = ArrayList<PathFailure>()
        val m = MappleResolver(site.client(), HostBook(kv), kv)
        m.onPathFailure = { got += it }
        val e = runCatching { m.resolve(cfg, "movie", 579974) }.exceptionOrNull()
        return got to e
    }

    @Test fun session403JsonSignalsAndIsNotAFailedHeal() = runBlocking {
        val kv = MemoryKeyValue()
        val (got, e) = resolveOnce(old, kv)
        assertTrue(e is PathStepException)
        assertEquals("sessionPath", got.single().field)
        assertEquals(0, HostBook(kv).healFails("mapple"))
        assertEquals(0, site.countPrefix("/_next/"))
    }

    @Test fun rateLimitChallengeAndDownDoNotSignal() = runBlocking {
        for (resp in listOf(
            { site.json("{}").setResponseCode(429).setHeader("Retry-After", "60") },
            { MockResponse().setResponseCode(403).setHeader("cf-mitigated", "challenge").setBody("<html>Just a moment...</html>") },
            { MockResponse().setResponseCode(503).setBody("down") },
        )) {
            site.oldSession = resp
            val (got, e) = resolveOnce(old)
            assertTrue(got.isEmpty())
            assertTrue(e !is PathStepException)
        }
    }

    @Test fun encrypt404OnThreeFrontsSignals() = runBlocking {
        val cfg = old.copy(sessionPath = "/api/ui/bootstrap")
        val (got, e) = resolveOnce(cfg)
        assertTrue(e.toString(), e is PathStepException)
        assertEquals("encryptPath", got.single().field)
        assertEquals("encrypt", got.single().step)
        assertEquals(3, site.count("/api/encrypt"))
    }

    @Test fun encrypt404OnFewerThanThreeFrontsIsNotListed() = runBlocking {
        val cfg = old.copy(sessionPath = "/api/ui/bootstrap", fronts = listOf("s12", "s2"))
        val (got, e) = resolveOnce(cfg)
        assertTrue(got.isEmpty())
        assertEquals(null, e)
    }

    // ---- runner never-trigger cases ---------------------------------------------------

    private fun failure() = PathFailure("mapple", "session", "sessionPath", 403, "https://mapple.test", "movie", 579974, 0, 0,
        MappleResolver.pathValues(old), System.currentTimeMillis())

    private fun runner(book: RepairBook, offline: Boolean = false, metered: Boolean = false, served: ResolveConfig = ResolveConfig(mapple = old)) =
        RepairRunner(scope, book, site.client(), MemoryKeyValue(), config = { served }, refreshConfig = { served },
            offline = { offline }, metered = { metered }, gateWaitMs = Long.MAX_VALUE)

    @Test fun offlineMeteredAndServedChangeStopBeforeAnyRequest() = runBlocking {
        val book = RepairBook(MemoryKeyValue())
        assertEquals("offline", runner(book, offline = true).attempt(failure()))
        assertEquals(RepairRunner.WAIT_UNMETERED, runner(book, metered = true).attempt(failure()))
        assertEquals("config-changed", runner(book, served = ResolveConfig(mapple = old.copy(sessionPath = "/api/ui/bootstrap"))).attempt(failure()))
        assertEquals(0, site.seen.size)
        assertTrue(book.mayAttempt("mapple"))
    }

    @Test fun oldPathStillInScriptsIsRecordedNotRenamed() = runBlocking {
        val book = RepairBook(MemoryKeyValue())
        val cur = old.copy(sessionPath = "/api/action-session")
        val f = failure().copy(values = MappleResolver.pathValues(cur))
        assertEquals("not-renamed", runner(book, served = ResolveConfig(mapple = cur)).attempt(f))
        assertTrue(book.get("mapple") == null)
    }

    @Test fun failedAttemptOnTheSameDeploymentIsNotRepeated() = runBlocking {
        site.sessionPath = "/api/nothing-here" // no candidate passes the session test
        val book = RepairBook(MemoryKeyValue())
        val r = runner(book)
        assertTrue(r.attempt(failure()).startsWith("failed"))
        val scripts = site.countPrefix("/_next/")
        assertEquals("same-dpl", r.attempt(failure()))
        assertEquals("no script fetched after the watch page", scripts, site.countPrefix("/_next/"))
    }
}
