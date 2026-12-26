package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.DeviceRepairConfig
import com.chitram.app.resolve.RepairBook
import com.chitram.app.resolve.RepairRunner
import com.chitram.app.resolve.ResolveConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Client self-heal spec 2.5, 2.6, 2.8 and the served `deviceRepair` block (A7). */
class RepairBookTest {
    private var clock = 1_766_731_200_000L
    private val kv = MemoryKeyValue()
    private fun book() = RepairBook(kv) { clock }
    private val on = DeviceRepairConfig()
    private val host = "https://mapple.fun"
    private val old = mapOf("sessionPath" to "/api/ui/session", "mediaSessionPath" to "/api/media-session", "encryptPath" to "/api/encrypt", "watchPath" to "/watch/{type}/{id}")
    private val fix = mapOf("sessionPath" to "/api/ui/bootstrap", "encryptPath" to "/api/media/prepare")

    private fun trial(b: RepairBook = book()) = b.trial("mapple", fix, mapOf("sessionPath" to "/api/ui/session", "encryptPath" to "/api/encrypt"), host, "dpl-1")

    @Test fun trialIsLiveAndSurvivesARestart() {
        val r = trial()
        assertEquals(r.id, book().active("mapple", old, host, on)?.id)
        assertEquals(RepairBook.TRIAL, book().get("mapple")!!.state)
    }

    @Test fun trialNotProvenIn24HoursDrops() {
        trial()
        clock += RepairBook.TRIAL_TTL_MS + 1
        assertNull(book().active("mapple", old, host, on))
        assertNull(book().get("mapple"))
    }

    @Test fun provenLivesSevenDays() {
        val b = book(); val r = trial(b)
        assertNotNull(b.proven(r.id, 579974, true, "e", clock))
        clock += RepairBook.TRIAL_TTL_MS + 1
        assertNotNull(b.active("mapple", old, host, on))
        clock += RepairBook.PROVEN_TTL_MS
        assertNull(b.active("mapple", old, host, on))
    }

    @Test fun servedSameValuesDrops() {
        val b = book(); trial(b)
        assertNull(b.active("mapple", old + fix, host, on))
    }

    @Test fun servedOtherValueDrops() {
        val b = book(); trial(b)
        assertNull(b.active("mapple", old + ("sessionPath" to "/api/v2/session"), host, on))
    }

    @Test fun servedHostChangeDrops() {
        val b = book(); trial(b)
        assertNull(b.active("mapple", old, "https://mapple.rip", on))
    }

    @Test fun twoFailuresInARowDrop() {
        val b = book(); val r = trial(b)
        b.failed("mapple", r.id)
        b.resolvedOk("mapple")
        b.failed("mapple", r.id)
        assertNotNull("an ok in between resets the count", b.get("mapple"))
        b.failed("mapple", r.id)
        assertNull(b.get("mapple"))
    }

    @Test fun offSwitchDropsAll() {
        val b = book(); trial(b)
        assertNull(b.active("mapple", old, host, DeviceRepairConfig(enabled = false)))
        assertNull(b.get("mapple"))
    }

    @Test fun reportOnlyAfterProofOnceAndNotWhenReportingIsOff() {
        val b = book(); val r = trial(b)
        assertNull(b.proven("r-unknown", 1, true, "e", clock))
        assertNull(b.proven(r.id, 579974, report = false, eventId = "e", at = clock))
        assertEquals(RepairBook.PROVEN, b.get("mapple")!!.state)
        assertFalse(b.get("mapple")!!.reported)
        assertNotNull(b.proven(r.id, 579974, true, "e", clock))
        assertTrue(b.get("mapple")!!.reported)
        assertNull(b.proven(r.id, 579974, true, "e2", clock))
    }

    @Test fun dailyLimits() {
        val b = book()
        assertTrue(b.mayAttempt("mapple"))
        b.recordAttempt("mapple", "d1", "failed")
        b.recordAttempt("mapple", "d2", "failed")
        assertFalse("2 per provider per UTC day", b.mayAttempt("mapple"))
        assertTrue(b.mayAttempt("vaplayer"))
        b.recordAttempt("vaplayer", null, "failed")
        assertFalse("3 for all providers", b.mayAttempt("vaplayer"))
        clock += RepairBook.DAY_MS
        assertTrue(b.mayAttempt("mapple"))
    }

    @Test fun sameDplWaitsADay() {
        val b = book()
        b.recordAttempt("mapple", "d1", "failed")
        assertTrue(b.sameDplFailed("mapple", "d1"))
        assertFalse(b.sameDplFailed("mapple", "d2"))
        clock += RepairBook.DAY_MS
        assertFalse(b.sameDplFailed("mapple", "d1"))
        b.recordAttempt("mapple", "d3", RepairBook.OK_RESULT)
        assertFalse(b.sameDplFailed("mapple", "d3"))
    }

    @Test fun combosAreEveryPickInRankOrder() {
        assertEquals(listOf(emptyMap<String, String>()), RepairRunner.combos(emptyMap()))
        assertEquals(listOf(mapOf("a" to "1", "b" to "x"), mapOf("a" to "1", "b" to "y"), mapOf("a" to "2", "b" to "x"), mapOf("a" to "2", "b" to "y")),
            RepairRunner.combos(linkedMapOf("a" to listOf("1", "2"), "b" to listOf("x", "y"))))
    }

    // ---- served deviceRepair (A7, DECISION 6) -------------------------------------------

    @Test fun absentBlockMeansRepairAndReportingOnForMapple() {
        val c = ResolveConfig.parse("""{"mapple":{}}""").deviceRepair
        assertTrue(c.enabled); assertTrue(c.report); assertEquals(setOf("mapple"), c.providers)
        assertTrue(c.allows("mapple")); assertFalse(c.allows("netmirror"))
    }

    @Test fun servedBlockIsParsedFieldByField() {
        val c = ResolveConfig.parse("""{"deviceRepair":{"enabled":false,"providers":["mapple","netmirror","vaplayer"],"report":"x"}}""").deviceRepair
        assertFalse(c.enabled); assertTrue("bad report keeps the default", c.report)
        assertEquals("netmirror is never repairable", setOf("mapple", "vaplayer"), c.providers)
        assertFalse(c.allows("mapple"))
    }
}
