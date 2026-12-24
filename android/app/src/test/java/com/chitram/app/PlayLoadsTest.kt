package com.chitram.app

import com.chitram.app.player.PlayLoads
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * RRR 579974 on the phone emulator (2026-12-24): after multimovies failed over, two
 * in-flight proxy.vidbolt.xyz loads of the OLD row answered 403. They were charged to
 * insertunit (forced to the proxy, then failed over) and to hubcloud (forced to the
 * proxy). A load counts only when it belongs to the current play().
 *
 * `inCurrent`: the event's period is in the player's current timeline (true/false),
 * or the event has no period (null: HLS playlist loads).
 */
class PlayLoadsTest {
    /** Load task ids as media3 hands them out (LoadEventInfo.getNewId): one counter, rising. */
    private var nextId = 0L
    private fun PlayLoads() = com.chitram.app.player.PlayLoads { nextId++ }

    @Test fun anErrorOfALoadStartedBeforeThisPlayIsNotThisRowsError() {
        val loads = PlayLoads()
        loads.started(7, inCurrent = null)          // multimovies playlist, in flight
        loads.reset()                               // play(insertunit)
        assertFalse(loads.ours(7, inCurrent = null))
        loads.started(9, inCurrent = null)          // insertunit's own master
        assertTrue(loads.ours(9, inCurrent = null))
        loads.reset()                               // play(hubcloud)
        assertFalse(loads.ours(9, inCurrent = null))
    }

    @Test fun anOldRowsStartQueuedPastResetIsStillTheOldRows() {
        // Media3 1.5.1 posts load events to the main looper and stamps eventTime there,
        // so a queued start of the old row arrives after reset() with a later time.
        // Its period is no longer in the timeline: it is not recorded, and its error is not ours.
        val loads = PlayLoads()
        loads.reset()
        loads.started(11, inCurrent = false)
        assertFalse(loads.ours(11, inCurrent = false))
        assertFalse(loads.ours(11, inCurrent = null))
    }

    @Test fun aSegmentOfTheCurrentPeriodIsOursWhateverTheTaskId() {
        val loads = PlayLoads()
        loads.reset()
        assertTrue(loads.ours(42, inCurrent = true))
        loads.started(3, inCurrent = true); loads.started(3, inCurrent = true)
        assertTrue(loads.ours(3, inCurrent = true))
    }
}
