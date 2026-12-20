package com.chitram.app

import com.chitram.app.player.PlayerRemote
import com.chitram.app.player.PlayerRemote.*
import org.junit.Assert.*
import org.junit.Test

class PlayerRemoteTest {
    @Test fun hiddenArrowsSeekImmediatelyThenHandFurtherArrowsToTheFocusedSeeker() {
        for ((button, action) in listOf(Button.LEFT to Action.SEEK_BACK, Button.RIGHT to Action.SEEK_FORWARD)) {
            val r = PlayerRemote()
            val first = r.handle(button, true, 0, true, true, false)
            assertEquals(action, first.action)
            assertTrue(first.consumed)
            assertTrue(first.reveal)
            assertEquals(Focus.SEEK, first.focus)
            assertEquals(Action.NONE, r.handle(button, false, 0, false, true, false).action)
            assertFalse("next down belongs to the now-focused seek bar", r.handle(button, true, 0, false, true, false).consumed)
        }
    }
    @Test fun hiddenSelectTogglesOnlyOnceAcrossTheFocusChangeAndLongPress() {
        val r = PlayerRemote()
        assertEquals(Action.TOGGLE, r.handle(Button.SELECT, true, 0, true, true, false).action)
        assertTrue(r.handle(Button.SELECT, true, 1, false, true, false).consumed)
        val up = r.handle(Button.SELECT, false, 0, false, true, false)
        assertTrue(up.consumed)
        assertEquals(Action.NONE, up.action)
        assertFalse("next normal click must still reach its button", r.handle(Button.SELECT, true, 0, false, true, false).consumed)
        assertFalse(r.handle(Button.SELECT, false, 0, false, true, false).consumed)
    }
    @Test fun mediaCommandsAreExplicitAndDoNotAlsoReachTheSessionOnKeyUp() {
        for ((button, action) in listOf(Button.TOGGLE to Action.TOGGLE, Button.PLAY to Action.PLAY, Button.PAUSE to Action.PAUSE)) {
            val r = PlayerRemote()
            assertEquals(action, r.handle(button, true, 0, true, true, false).action)
            assertEquals(Action.NONE, r.handle(button, true, 1, false, true, false).action)
            val up = r.handle(button, false, 0, false, true, false)
            assertTrue(up.consumed)
            assertEquals(Action.NONE, up.action)
            assertEquals("another press still works", action, r.handle(button, true, 0, false, true, false).action)
        }
    }
    @Test fun mediaWorksWithAnOpenMenuWithoutStealingItsFocus() {
        val d = PlayerRemote().handle(Button.PAUSE, true, 0, false, true, true)
        assertEquals(Action.PAUSE, d.action)
        assertTrue(d.consumed)
        assertFalse(d.reveal)
        assertEquals(Focus.NONE, d.focus)
        assertFalse(PlayerRemote().handle(Button.LEFT, true, 0, true, true, true).consumed)
    }
    @Test fun arrowsCannotSeekBeforePlayableVideoAndRevealKeysDoNotToggle() {
        assertFalse(PlayerRemote().handle(Button.RIGHT, true, 0, true, false, false).consumed)
        val d = PlayerRemote().handle(Button.DOWN, true, 0, true, true, false)
        assertEquals(Action.REVEAL, d.action)
        assertEquals(Focus.PRIMARY, d.focus)
        assertEquals(Action.NONE, PlayerRemote().handle(Button.FORWARD, true, 0, true, false, false).action)
    }

    // Back, innermost first (user 2026-12-20): panel, then controls, then the screen.
    // One model on phone and TV, playing or paused (v1's "paused Back leaves" is gone).
    @Test fun backClosesTheInnermostLayerFirstAndHidesControlsEvenWhenPaused() {
        fun b(details: Boolean = false, drilled: Boolean = false, menu: Boolean = false, next: Boolean = false,
              controls: Boolean = false) =
            PlayerRemote.back(details, drilled, menu, next, controls)
        assertEquals(Back.CLOSE_DETAILS, b(details = true, menu = true, controls = true))
        assertEquals(Back.SERVER_UP, b(drilled = true, menu = true, controls = true))
        assertEquals(Back.CLOSE_MENU, b(menu = true, controls = true))
        assertEquals(Back.DISMISS_NEXT, b(next = true, controls = true))
        assertEquals("controls open must not leave", Back.HIDE_CONTROLS, b(controls = true))
        assertEquals(Back.EXIT, b(controls = false))
    }

    // The full Back walk a viewer makes from a drilled Server sheet: one layer per press.
    @Test fun backWalkFromADrilledServerSheetTakesOneLayerPerPress() {
        var drilled = true; var menu = true; var controls = true; var exited = false
        val seen = mutableListOf<Back>()
        while (!exited) {
            val b = PlayerRemote.back(false, drilled, menu, false, controls)
            seen += b
            when (b) {
                Back.SERVER_UP -> drilled = false
                Back.CLOSE_MENU -> menu = false
                Back.HIDE_CONTROLS -> controls = false
                Back.EXIT -> exited = true
                else -> error("unexpected $b")
            }
        }
        assertEquals(listOf(Back.SERVER_UP, Back.CLOSE_MENU, Back.HIDE_CONTROLS, Back.EXIT), seen)
    }

    /**
     * Back in the first second (web TV live repro 2026-12-21, same model here): before the
     * first frame the loading screen covers the bar, but PlayerScreen's `controls` starts true.
     * Back was spent hiding a bar that was not drawn, so the first press did nothing.
     * Walks the screen state the way PlayerScreen.back() writes it.
     */
    private fun walk(details: Boolean, menu: Boolean, controls: Boolean, framedAfter: Int = Int.MAX_VALUE): List<Back> {
        var d = details; var m = menu; var c = controls; var exited = false
        val seen = mutableListOf<Back>()
        while (!exited && seen.size < 6) {
            val b = PlayerRemote.back(d, false, m, false, c, framed = seen.size >= framedAfter)
            seen += b
            when (b) {
                Back.CLOSE_DETAILS -> d = false
                Back.CLOSE_MENU -> m = false
                Back.HIDE_CONTROLS -> c = false
                Back.EXIT -> exited = true
                else -> error("unexpected $b")
            }
        }
        return seen
    }

    @Test fun backOnTheLoadingScreenLeavesOnTheFirstPress() {
        assertEquals(listOf(Back.EXIT), walk(details = false, menu = false, controls = true))
    }

    @Test fun backOnTheLoadingScreenClosesDetailsOrTheServerSheetFirst() {
        assertEquals(listOf(Back.CLOSE_DETAILS, Back.EXIT), walk(details = true, menu = false, controls = true))
        assertEquals(listOf(Back.CLOSE_MENU, Back.EXIT), walk(details = false, menu = true, controls = true))
    }

    @Test fun backFromTheFirstFrameHidesTheBarThenLeaves() {
        assertEquals(listOf(Back.HIDE_CONTROLS, Back.EXIT), walk(details = false, menu = false, controls = true, framedAfter = 0))
    }

    @Test fun holdSeekStepGrowsWithHoldTimeNotRepeatCount() {
        assertEquals(listOf(10_000L, 10_000L, 30_000L, 30_000L, 60_000L, 60_000L, 120_000L, 120_000L),
            listOf(0L, 999L, 1_000L, 1_999L, 2_000L, 3_999L, 4_000L, 20_000L).map { PlayerRemote.seekStepMs(it) })
    }

    @Test fun heldKeyAcceleratesAndFastRepeatsAreDropped() {
        var now = 1_000_000L
        val h = PlayerRemote.HoldSeek { now }
        assertEquals("a tap is 10 s", 10_000L, h.step(0))
        now += 50
        assertEquals("repeat inside 200 ms is dropped", 0L, h.step(1))
        val steps = mutableListOf<Long>()
        for (i in 1..25) { now += PlayerRemote.SEEK_REPEAT_MS; steps += h.step(i) }
        assertEquals(listOf(10_000L, 10_000L, 10_000L, 10_000L), steps.take(4))
        assertEquals(30_000L, steps[5])
        assertEquals(60_000L, steps[10])
        assertEquals(120_000L, steps.last())
    }

    @Test fun repeatsAfterTheHiddenBarSeekStartAFreshHold() {
        var now = 5_000_000L
        val h = PlayerRemote.HoldSeek { now }
        h.step(0); now += 10_000          // an old hold, long finished
        assertEquals("first repeat reaching the seek bar is a 10 s step, not 120 s", 10_000L, h.step(3))
    }
}
