package com.chitram.app

import com.chitram.app.player.PlayClock
import com.chitram.app.player.StallSwitch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A host that resets every connection mid-film (web: 232 s on "Buffering", 118
 * requests for one segment, no switch, 2026-12-26) leaves the row at 25 s of
 * buffering; an outage stops the clock. Only real play ends a stall: buffer growth
 * does not (pvh s03c, s03e). Normal rebuffers and seeks never add up to a switch.
 */
class StallSwitchTest {
    private val ms = 25_000L

    /** Ticks every 500 ms from `from` for `forMs`; returns the times it said "leave". */
    private fun run(s: StallSwitch, from: Long, forMs: Long, stalled: (Long) -> Boolean = { true }, played: (Long) -> Long = { 0L }, buffered: (Long) -> Long = { 733_000L }): List<Long> {
        val left = mutableListOf<Long>()
        var t = from
        while (t <= from + forMs) { if (s.tick(stalled(t), played(t), buffered(t), t)) left += t; t += 500 }
        return left
    }

    @Test fun hostResetMidFilmLeavesTheRowAt25s() {
        val s = StallSwitch(ms)
        // The buffer stops growing at 733 s of film: ExoPlayer retries, nothing arrives.
        assertEquals(listOf(26_000L), run(s, from = 1_000, forMs = 30_000))
        assertFalse(s.grew)
    }

    @Test fun bufferGrowthWithoutPlayIsNotProgress() {
        val s = StallSwitch(ms)
        assertEquals(listOf(26_000L), run(s, from = 1_000, forMs = 30_000) { t -> 733_000L + t / 10 })
        assertTrue("bytes still came: PlayerVm keeps the row when it is the last one", s.grew)
    }

    @Test fun offlineStopsTheClockAndTheReturnStartsItFromZero() {
        val s = StallSwitch(ms)
        assertEquals(emptyList<Long>(), run(s, from = 1_000, forMs = 20_000))
        // Offline for 60 s: not stalled in the clock's sense, no switch.
        assertEquals(emptyList<Long>(), run(s, from = 21_500, forMs = 60_000, stalled = { false }))
        s.reset()
        // Back online and still nothing arrives: 25 s from the return, not from the first stall.
        assertEquals(listOf(107_000L), run(s, from = 82_000, forMs = 30_000))
    }

    @Test fun aStallThatEndsInRealPlayIsForgotten() {
        val s = StallSwitch(ms)
        run(s, from = 0, forMs = 20_000)
        // 6 s of real play, then a new stall: 25 s from that stall.
        assertEquals(emptyList<Long>(), run(s, from = 20_500, forMs = 6_000, stalled = { false }, played = { t -> t - 20_500 }))
        assertEquals(listOf(52_000L), run(s, from = 27_000, forMs = 26_000, played = { 6_000L }))
    }

    /** A normal rebuffer: 4 s buffering, then 60 s of play, for 20 minutes. No switch. */
    @Test fun normalRebuffersNeverSwitch() {
        val s = StallSwitch(ms)
        var played = 0L
        var t = 0L
        while (t <= 1_200_000L) {
            val stalled = t % 64_000 < 4_000
            if (!stalled) played += 500
            assertFalse("left at $t", s.tick(stalled, played, 733_000L + t, t))
            t += 500
        }
    }

    /** Seek after seek, each one buffering 15 s with no play between: a seek starts the count again. */
    @Test fun seeksNeverSwitch() {
        val s = StallSwitch(ms)
        var t = 0L
        while (t <= 120_000L) {
            if (t % 15_000 == 0L) s.reset()
            assertFalse("left at $t", s.tick(true, 0L, 733_000L, t))
            t += 500
        }
    }

    /** A slow row that plays half the time (5 s buffering, 5 s play) keeps going. */
    @Test fun slowButPlayingRowIsNeverLeft() {
        val s = StallSwitch(ms)
        var played = 0L
        var t = 0L
        while (t <= 600_000L) {
            val stalled = t % 10_000 < 5_000
            if (!stalled) played += 500
            assertFalse("left at $t", s.tick(stalled, played, 733_000L + t / 4, t))
            t += 500
        }
    }

    @Test fun playClockSumsRealBursts() {
        val c = PlayClock()
        c.onPlaying(true, 1_000); c.onPlaying(false, 1_058)
        c.onPlaying(true, 5_000); c.onPlaying(false, 5_083)
        assertEquals(141L, c.ms(9_000))
        c.onPlaying(true, 10_000)
        assertEquals(2_141L, c.ms(12_000))
        c.reset(13_000, playing = false)
        assertEquals(0L, c.ms(14_000))
    }
}
