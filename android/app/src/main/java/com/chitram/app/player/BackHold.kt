package com.chitram.app.player

/**
 * No playback behind another screen (owner, 2026-12-25: Home on the Fire TV left the
 * film running). Leaving the player screen pauses. A film that was on screen stays
 * paused on return, with its place saved. A film still loading may not start in the
 * back; it goes on when the viewer returns.
 */
internal class BackHold(private val pause: () -> Unit, private val play: () -> Unit) {
    var hidden = false
        private set
    private var resume = false

    fun onHidden(playing: Boolean, framed: Boolean) {
        if (hidden) return
        hidden = true
        resume = playing && !framed
        pause()
    }

    /** The player was told to play. In the back that waits for the viewer. */
    fun onPlayAsked(framed: Boolean) {
        if (!hidden) return
        if (!framed) resume = true
        pause()
    }

    fun onShown() {
        if (!hidden) return
        hidden = false
        if (resume) play()
        resume = false
    }
}
