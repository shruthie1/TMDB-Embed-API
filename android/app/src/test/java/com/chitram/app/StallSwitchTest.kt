package com.chitram.app

import com.chitram.app.player.StallSwitch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * A host that resets every connection mid-film (web: 232 s on "Buffering", 118
 * requests for one segment, no switch, 2026-12-26). The APK's clock reads buffered
 * media, so retries that bring nothing leave the row at 25 s; an outage stops it.
 */
class StallSwitchTest {
    private val ms = 25_000L

    /** Ticks every 500 ms from `from` for `forMs`; returns the times it said "leave". */
    private fun run(s: StallSwitch, from: Long, forMs: Long, stalled: Boolean = true, buffered: (Long) -> Long): List<Long> {
        val left = mutableListOf<Long>()
        var t = from
        while (t <= from + forMs) { if (s.tick(stalled, buffered(t), t)) left += t; t += 500 }
        return left
    }

    @Test fun hostResetMidFilmLeavesTheRowAt25s() {
        val s = StallSwitch(ms)
        // The buffer stops growing at 733 s of film: ExoPlayer retries, nothing arrives.
        val left = run(s, from = 1_000, forMs = 30_000) { 733_000L }
        assertEquals(listOf(26_000L), left)
    }

    @Test fun slowButGrowingBufferIsNeverLeft() {
        val s = StallSwitch(ms)
        val left = run(s, from = 1_000, forMs = 120_000) { t -> 733_000L + t / 10 }
        assertEquals(emptyList<Long>(), left)
    }

    @Test fun offlineStopsTheClockAndTheReturnStartsItFromZero() {
        val s = StallSwitch(ms)
        assertEquals(emptyList<Long>(), run(s, from = 1_000, forMs = 20_000) { 733_000L })
        // Offline for 60 s: not stalled in the clock's sense, no switch.
        assertEquals(emptyList<Long>(), run(s, from = 21_500, forMs = 60_000, stalled = false) { 733_000L })
        s.reset()
        // Back online and still nothing arrives: 25 s from the return, not from the first stall.
        val left = run(s, from = 82_000, forMs = 30_000) { 733_000L }
        assertEquals(listOf(107_000L), left)
    }

    @Test fun aStallThatEndsIsForgotten() {
        val s = StallSwitch(ms)
        run(s, from = 0, forMs = 20_000) { 733_000L }
        assertFalse(s.tick(false, 740_000L, 20_500))
        assertEquals(listOf(46_000L), run(s, from = 21_000, forMs = 26_000) { 740_000L })
    }
}
