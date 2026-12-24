package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.DeviceEvents
import com.chitram.app.data.PlaybackReport
import com.chitram.app.player.FreezeMeter
import com.chitram.app.player.FreezePinger
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Release jank monitor (2026-12-20): a ping posted to Main that waits 700 ms or more is
 * one freeze, tagged with the screen and the player phase. Nothing runs per frame; the
 * play event carries the worst freeze since Play.
 */
class FreezeMeterTest {
    @Test fun shortWaitsAreNotFreezes() {
        val m = FreezeMeter()
        assertNull(m.observe(lagMs = 120, at = 1_000))
        assertNull(m.observe(lagMs = FreezeMeter.FREEZE_MS - 1, at = 2_000))
        assertEquals(0, m.since(0).count)
    }

    @Test fun aFreezeCarriesScreenAndPhase() {
        val m = FreezeMeter()
        m.screen = "Player"
        m.phase = { "Resolving" }
        val f = m.observe(lagMs = 2_400, at = 10_000)!!
        assertEquals("Player:Resolving", f.where)
        m.phase = null
        m.screen = "Home"
        assertEquals("Home", m.observe(lagMs = 800, at = 11_000)!!.where)
    }

    @Test fun sinceGivesTheWorstFreezeOfThisPlay() {
        val m = FreezeMeter()
        m.screen = "Detail"; m.observe(5_000, at = 1_000)   // before Play: not this play's
        m.screen = "Player"; m.phase = { "Resolving" }
        m.observe(900, at = 20_000)
        m.observe(2_400, at = 21_000)
        m.phase = { "Playing" }
        m.observe(750, at = 30_000)
        val s = m.since(10_000)
        assertEquals(3, s.count)
        assertEquals(2_400L, s.worstMs)
        assertEquals("Player:Resolving", s.where)
    }

    @Test fun keepsOnlyTheLastFew() {
        val m = FreezeMeter(keep = 4)
        repeat(10) { m.observe(1_000, at = it * 10_000L) }
        assertEquals(4, m.since(0).count)
    }

    @Test fun onePingInFlightAtATime() {
        var t = 0L
        val posted = ArrayList<Runnable>()
        val m = FreezeMeter()
        val p = FreezePinger(post = { posted += it }, uptime = { t }, wall = { 50_000L + t }, meter = m)
        p.tick(); p.tick(); p.tick()
        // Main is blocked: the ticks while one ping waits post nothing more, so one
        // long block is one freeze, not one per tick.
        assertEquals(1, posted.size)
        t = 2_400
        posted.removeAt(0).run()
        assertEquals(1, m.since(0).count)
        assertEquals(2_400L, m.since(0).worstMs)
        p.tick()
        assertEquals(1, posted.size)
        t = 2_500
        posted.removeAt(0).run()
        assertEquals(1, m.since(0).count)
    }

    /** tv-freeze 2026-12-24: one sample of what Main runs per freeze, none while Main keeps up. */
    @Test fun aLatePingSamplesMainOnce() {
        var t = 0L
        val posted = ArrayList<Runnable>()
        val samples = ArrayList<String>()
        val p = FreezePinger(post = { posted += it }, uptime = { t }, wall = { t }, meter = FreezeMeter(),
            sample = { "Ranking.merge" }, onSample = { samples += it })
        p.tick(); t = 300; p.tick()
        assertTrue(samples.isEmpty())
        t = 800; p.tick(); t = 1_200; p.tick(); t = 5_000; p.tick()
        assertEquals(listOf("Ranking.merge"), samples)
        posted.removeAt(0).run()
        p.tick(); t = 5_100; posted.removeAt(0).run(); p.tick()
        assertEquals(1, samples.size)
        val stack = com.chitram.app.player.FreezeWatch.mainStack(Thread.currentThread())!!
        assertTrue(stack, stack.contains("aLatePingSamplesMainOnce"))
    }

    @Test fun playEventCarriesTheFreezeOnlyWhenThereIsOne() {
        val base = PlaybackReport(type = "movie", tmdbId = 9L, provider = "vidrock", ok = true)
        val none = DeviceEvents.play(base, "id-000001", 1L)
        assertFalse(none.containsKey("freezeMs"))
        val e = DeviceEvents.play(base.copy(freezes = 2, freezeMs = 2_400, freezeAt = "Player:Resolving"), "id-000002", 1L)
        assertEquals("2400", e["freezeMs"]!!.jsonPrimitive.content)
        assertEquals("2", e["freezes"]!!.jsonPrimitive.content)
        assertEquals("Player:Resolving", e["freezeAt"]!!.jsonPrimitive.content)
        assertTrue(Api.json.encodeToString(kotlinx.serialization.json.JsonObject.serializer(), e).length < 600)
        // The legacy /api/playback-report body carries them too (server lib/plays/jank.js).
        val legacy = DeviceEvents.legacyBody(e, "tv")!!
        assertTrue(legacy, legacy.contains("\"freezeMs\":2400") && legacy.contains("\"freezeAt\":\"Player:Resolving\""))
        assertFalse(DeviceEvents.legacyBody(none, "tv")!!.contains("freeze"))
    }
}
