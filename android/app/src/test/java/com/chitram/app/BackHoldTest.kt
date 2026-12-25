package com.chitram.app

import com.chitram.app.player.BackHold
import org.junit.Assert.*
import org.junit.Test

class BackHoldTest {
    private var playing = false
    private var framed = false
    private lateinit var hold: BackHold
    /** As the player does it: every change to "play" is reported (onPlayWhenReadyChanged). */
    private fun play() { if (!playing) { playing = true; hold.onPlayAsked(framed) } }
    private fun setUp(playing: Boolean, framed: Boolean) {
        this.playing = playing; this.framed = framed
        hold = BackHold(pause = { this.playing = false }, play = { play() })
    }

    @Test fun homeStopsAFilmAndItStaysPausedOnReturn() {
        setUp(playing = true, framed = true)
        hold.onHidden(playing, framed); assertFalse(playing)
        hold.onShown(); assertFalse(playing)
        play(); assertTrue("Play works again", playing)
    }
    @Test fun aFilmStillLoadingWaitsForTheViewer() {
        setUp(playing = true, framed = false)
        hold.onHidden(playing, framed); assertFalse(playing)
        play(); assertFalse("a row that lands in the back must not start", playing)
        hold.onShown(); assertTrue(playing)
    }
    @Test fun aRowThatArrivesWhileInTheBackWaitsToo() {
        setUp(playing = false, framed = false) // still finding sources
        hold.onHidden(playing, framed)
        play(); assertFalse(playing)
        hold.onShown(); assertTrue(playing)
    }
    @Test fun aPausedFilmStaysPaused() {
        setUp(playing = false, framed = true)
        hold.onHidden(playing, framed); hold.onShown(); assertFalse(playing)
        play(); assertTrue(playing)
    }
    @Test fun thePlayerUsesIt() {
        val vm = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue(vm.contains("override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) { if (playWhenReady) backHold.onPlayAsked(framed) }"))
        assertTrue(vm.contains("backHold.onHidden(player.playWhenReady, framed)"))
        assertTrue(vm.contains("backHold.onShown()"))
    }
}
