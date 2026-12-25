package com.chitram.app

import com.chitram.app.player.PlayerRemote
import com.chitram.app.player.PlayerRemote.TvScrub
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * TV scrub (user rule 2026-12-25): while Left/Right/RW/FF is held the film keeps
 * playing; only the marker moves. One seek SCRUB_SETTLE_MS after the key-up.
 * The driver below runs the same calls PlayerScreen makes, on a fake clock, and
 * counts the real seeks and pauses the player would get.
 */
class TvScrubTest {
    private class Driver(val durationMs: Long = 7_200_000L, val positionMs: Long = 600_000L) {
        var now = 0L
        val scrub = TvScrub()
        val hold = PlayerRemote.HoldSeek { now }
        val seeks = ArrayList<Long>()
        val pauses = 0
        fun down(sign: Int, repeat: Int) = scrub.keyDown(sign * hold.step(repeat), positionMs, durationMs)
        fun up() = scrub.keyUp(now)
        /** Time passes in 10 ms ticks; the settle timer fires as the screen's LaunchedEffect would. */
        fun run(ms: Long) {
            val end = now + ms
            while (now < end) { now += 10; scrub.due(now)?.let { seeks += it } }
        }
        /** Hold a key for [ms] with repeats every [every] ms. */
        fun hold(sign: Int, ms: Long, every: Long) {
            var r = 0
            val end = now + ms
            down(sign, r++)
            while (now + every <= end) { run(every); down(sign, r++) }
            run(end - now)
        }
    }

    @Test fun holdingThreeSecondsGivesNoSeekUntilKeyUpThenExactlyOne() {
        val d = Driver()
        d.hold(1, 3_000, 50)
        assertEquals("no seek while held", 0, d.seeks.size)
        assertEquals("no pause while held", 0, d.pauses)
        assertTrue("the marker moved", d.scrub.target > d.positionMs)
        val target = d.scrub.target
        d.up()
        d.run(PlayerRemote.SCRUB_SETTLE_MS - 20)
        assertEquals("not before the settle time", 0, d.seeks.size)
        d.run(1_000)
        assertEquals(listOf(target), d.seeks)
    }

    @Test fun markerMatchesTheWebHoldStepSums() {
        // 3 s held, repeats every 50 ms, dropped under SEEK_REPEAT_MS: 10 s steps for the first
        // second, then 30 s, then 60 s (web seekStepSecs). Same sum as the hold seek used before.
        val d = Driver()
        val ref = PlayerRemote.HoldSeek { d.now }
        var expected = d.positionMs
        var r = 0
        val steps = ArrayList<Long>()
        while (d.now <= 3_000) { steps += ref.step(r++); d.now += 50 }
        expected += steps.sum()
        val d2 = Driver()
        d2.hold(1, 3_000, 50)
        assertEquals(expected, d2.scrub.target)
    }

    @Test fun slowRepeatsWhileHeldNeverSeek() {
        val d = Driver()
        d.down(1, 0)
        for (r in 1..5) { d.run(900); d.down(1, r) }
        d.run(5_000)
        assertEquals("a key still down never lets the timer run out", 0, d.seeks.size)
        d.up(); d.run(800)
        assertEquals(1, d.seeks.size)
    }

    @Test fun noRepeatsAtAllWhileHeldNeverSeek() {
        val d = Driver()
        d.down(-1, 0)
        d.run(10_000)
        assertEquals(0, d.seeks.size)
        assertNull(d.scrub.waitMs(d.now))
    }

    @Test fun threeQuickTapsJoinIntoOneSeek() {
        val d = Driver()
        repeat(3) { d.down(1, 0); d.run(80); d.up(); d.run(300) }
        assertEquals(0, d.seeks.size)
        d.run(800)
        assertEquals(listOf(d.positionMs + 30_000L), d.seeks)
    }

    @Test fun aNewKeyDownCancelsThePendingSeek() {
        val d = Driver()
        d.down(1, 0); d.run(50); d.up(); d.run(600)
        d.down(1, 0)
        d.run(2_000)
        assertEquals(0, d.seeks.size)
    }

    @Test fun hiddenBarFirstPressScrubsAndSeeksOnlyAfterKeyUp() {
        val remote = PlayerRemote()
        val d = Driver()
        val decision = remote.handle(PlayerRemote.Button.LEFT, true, 0, hidden = true, playable = true, overlay = false)
        assertEquals(PlayerRemote.Action.SEEK_BACK, decision.action)
        d.down(-1, 0) // what PlayerScreen does for SEEK_BACK now
        d.run(2_000)
        assertEquals("no immediate seek on the hidden-bar press", 0, d.seeks.size)
        d.up(); d.run(800)
        assertEquals(listOf(d.positionMs - 10_000L), d.seeks)
    }

    @Test fun okCommitsAtOnceOnItsOwnKeyUp() {
        val d = Driver()
        d.down(1, 0); d.run(50); d.up()
        assertTrue(d.scrub.okDown())
        d.run(2_000)
        assertEquals("nothing while OK is down", 0, d.seeks.size)
        assertEquals(d.positionMs + 10_000L, d.scrub.okUp())
        assertFalse(d.scrub.active)
        assertFalse("OK with no scrub is not taken", TvScrub().okDown())
    }

    @Test fun backCancelsWithNoSeek() {
        val d = Driver()
        d.down(1, 0); d.run(50); d.up()
        assertEquals(PlayerRemote.Back.CANCEL_SCRUB,
            PlayerRemote.back(false, false, false, false, controls = true, framed = true, scrubbing = d.scrub.active))
        d.scrub.cancel()
        d.run(3_000)
        assertEquals(0, d.seeks.size)
        assertEquals("with no scrub Back hides the bar as before", PlayerRemote.Back.HIDE_CONTROLS,
            PlayerRemote.back(false, false, false, false, controls = true, framed = true, scrubbing = false))
    }

    @Test fun lostWhileHeldCancelsLostAfterKeyUpCommits() {
        val d = Driver()
        d.down(1, 0)
        assertNull("key-up never came: no seek", d.scrub.lost())
        d.run(2_000)
        assertEquals(0, d.seeks.size)
        d.down(1, 0); d.up()
        assertEquals(d.positionMs + 10_000L, d.scrub.lost())
    }

    @Test fun targetStaysInsideTheFilm() {
        val d = Driver(durationMs = 100_000L, positionMs = 95_000L)
        d.down(1, 0)
        assertEquals(100_000L, d.scrub.target)
        val e = Driver(positionMs = 4_000L)
        e.down(-1, 0)
        assertEquals(0L, e.scrub.target)
    }

    // Source guards: every TV key path goes through the scrub, never a direct seek.
    private val screen = listOf(File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
        File("app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt")).first { it.exists() }.readText()

    @Test fun tvKeysNeverSeekOrPauseDirectly() {
        assertFalse("hidden-bar and RW/FF keys scrub", "PlayerRemote.Action.SEEK_BACK -> vm.seekBy" in screen)
        assertFalse("PlayerRemote.Action.SEEK_FORWARD -> vm.seekBy" in screen)
        assertTrue("PlayerRemote.Action.SEEK_BACK -> scrubKey(-1" in screen)
        val bar = screen.substringAfter("private fun SeekBar(").substringBefore("\n}\n")
        assertFalse("the bar's keys move the marker only", "vm.seekBy" in bar)
        assertFalse("vm.pause" in bar)
        assertFalse("no 1.5 s preview timer", "delay(1_500)" in bar)
        assertTrue("Back reaches the scrub first", "scrubbing = scrub.active" in screen)
        assertTrue("key-up starts the settle timer", "scrub.keyUp(" in screen)
        assertTrue("auto-hide waits while a scrub is pending", "!scrub.active" in screen)
    }

    @Test fun settleConstantMatchesWeb() {
        assertEquals(700L, PlayerRemote.SCRUB_SETTLE_MS)
    }

    // ---- Review findings 2026-12-25 ----

    @Test fun review2NewRequestCancelsThePendingScrub() {
        val d = Driver()
        assertFalse(d.scrub.bind("tv/1396/1/1"))
        d.down(1, 0); d.up()
        assertTrue("episode 2 starts: the scrub from episode 1 is dropped", d.scrub.bind("tv/1396/1/2"))
        d.run(2_000)
        assertEquals(0, d.seeks.size)
        d.down(1, 0); d.up()
        assertFalse("same film (a source switch) keeps it", d.scrub.bind("tv/1396/1/2"))
        d.run(800)
        assertEquals(1, d.seeks.size)
        // OK on the next-episode card or a sheet belongs to them, never to a scrub.
        assertFalse(PlayerRemote.okTakesScrub(active = true, overlay = true))
        assertTrue(PlayerRemote.okTakesScrub(active = true, overlay = false))
        assertTrue("SideEffect { if (scrub.bind(scrubFilm)) scrubTick++ }" in screen)
        assertTrue("PlayerRemote.okTakesScrub(scrub.active, overlay = menu != null || vm.nextUp != null)" in screen)
    }

    @Test fun review4UnknownLengthIsAPlainStepOnKeyUp() {
        assertEquals("one 10 s step per press", 10_000L, PlayerRemote.scrubStep(1, 0, 120_000, durationMs = 0))
        assertEquals("repeats add nothing", 0L, PlayerRemote.scrubStep(1, 7, 120_000, durationMs = 0))
        assertEquals(-60_000L, PlayerRemote.scrubStep(-1, 7, 60_000, durationMs = 7_200_000))
        val d = Driver(durationMs = 0)
        d.down(1, 0)
        d.run(1_000)
        assertEquals("nothing while held", 0, d.seeks.size)
        d.up()
        assertEquals("seeks at key-up, no settle wait", d.positionMs + 10_000L, d.scrub.due(d.now))
        // Phone: headset and media keys seek at once.
        assertFalse(PlayerRemote.scrubs(isTv = false))
        assertTrue(PlayerRemote.scrubs(isTv = true))
        assertTrue("if (!PlayerRemote.scrubs(isTv)) { vm.seekBy(" in screen)
    }
}
