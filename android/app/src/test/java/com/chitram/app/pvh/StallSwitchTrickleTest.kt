package com.chitram.app.pvh

import com.chitram.app.player.StallSwitch
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The mid-play stall rule, driven the way PlayerVm.checkStall drives it (one tick per
 * 500 ms). Scenario s03e: a landed row whose bytes trickle below real time buffers
 * almost all the time, yet never tripped the rule. These tests fail on 76c71ec.
 */
class StallSwitchTrickleTest {
    private val switchMs = 25_000L

    /** Buffering every tick, the buffer creeping up 50 ms per tick (bytes trickle). */
    @Test fun trickleBufferGrowthNeverLeaves() {
        val s = StallSwitch(switchMs)
        var buffered = 10_000L
        var firedAt = -1L
        for (t in 0L..120_000L step 500) {
            buffered += 50
            if (s.tick(stalled = true, playedMs = 0L, bufferedMs = buffered, now = t)) { firedAt = t; break }
        }
        assertTrue("buffering for 120 s with a trickle never left the row (StallSwitch.kt:22 resets on any growth)", firedAt in 0..60_000)
    }

    /** 4.5 s buffering, 0.5 s of play, again and again (about 10% of real time). */
    @Test fun playBurstsNeverLeave() {
        val s = StallSwitch(switchMs)
        var firedAt = -1L
        var played = 0L
        for (t in 0L..120_000L step 500) {
            val playing = (t / 500) % 10 == 9L
            if (playing) played += 500
            if (s.tick(stalled = !playing, playedMs = played, bufferedMs = 10_000L, now = t)) { firedAt = t; break }
        }
        assertTrue("buffering 90% of 120 s never left the row (StallSwitch.kt:21 resets on any non-stalled tick)", firedAt in 0..60_000)
    }
}
