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
}
