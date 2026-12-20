package com.chitram.app.player

/** Remote gestures stay atomic when revealing controls changes the focused node. */
class PlayerRemote {
    enum class Button { LEFT, RIGHT, SELECT, UP, DOWN, MENU, TOGGLE, PLAY, PAUSE, FORWARD, REWIND, OTHER }
    enum class Action { NONE, TOGGLE, PLAY, PAUSE, SEEK_BACK, SEEK_FORWARD, REVEAL }
    enum class Focus { NONE, PRIMARY, SEEK }
    data class Decision(val consumed: Boolean, val action: Action = Action.NONE, val reveal: Boolean = false, val focus: Focus = Focus.NONE)
    private var selectUpPending = false

    /** What one Back press does, innermost layer first. */
    enum class Back { CLOSE_DETAILS, SERVER_UP, CLOSE_MENU, DISMISS_NEXT, HIDE_CONTROLS, EXIT }

    companion object {
        /**
         * Back in the player, phone and TV (Netflix, YouTube TV, Prime, Leanback):
         * visible controls hide first, playing or paused; Back with nothing on
         * screen leaves. One press each, no confirm.
         * [framed]: the bar can be drawn (first frame shown). Before that the loading
         * screen covers it while `controls` is still true, so Back leaves instead of
         * hiding nothing (web tvPlayerBack, live repro 2026-12-21).
         */
        fun back(details: Boolean, serverDrilled: Boolean, menuOpen: Boolean, nextUp: Boolean,
                 controls: Boolean, framed: Boolean = true): Back = when {
            details -> Back.CLOSE_DETAILS
            menuOpen && serverDrilled -> Back.SERVER_UP
            menuOpen -> Back.CLOSE_MENU
            nextUp -> Back.DISMISS_NEXT
            controls && framed -> Back.HIDE_CONTROLS
            else -> Back.EXIT
        }

        /** Repeats closer than this are dropped, so a fast remote cannot overshoot (web SEEK_REPEAT_MS). */
        const val SEEK_REPEAT_MS = 200L
        /** A gap longer than this ends a hold. */
        const val HOLD_GAP_MS = 600L

        /**
         * Hold-to-seek step (user 2026-12-20: the longer it is pressed, the faster
         * it goes). Depends on how long the key is HELD; a tap is always 10 s.
         * Mirror of web seekStepSecs in lib/tvKeys.js.
         */
        fun seekStepMs(heldMs: Long): Long = when {
            heldMs < 1_000 -> 10_000L
            heldMs < 2_000 -> 30_000L
            heldMs < 4_000 -> 60_000L
            else -> 120_000L
        }
    }

    /** One held Left/Right on the timeline: the step for each key event, 0 for a dropped repeat. */
    class HoldSeek(private val clock: () -> Long = System::currentTimeMillis) {
        private var start = 0L
        private var last = 0L
        fun step(repeat: Int): Long {
            val now = clock()
            // A new press, or a repeat that arrives with no tracked hold (the first
            // press was the hidden-bar seek that moved focus here): a fresh hold.
            if (repeat == 0 || now - last > HOLD_GAP_MS) { start = now; last = now; return seekStepMs(0) }
            if (now - last < SEEK_REPEAT_MS) return 0L
            last = now
            return seekStepMs(now - start)
        }
    }

    fun handle(button: Button, down: Boolean, repeat: Int, hidden: Boolean, playable: Boolean, overlay: Boolean): Decision {
        if (button == Button.SELECT) {
            if (!down && selectUpPending) {
                selectUpPending = false
                return Decision(true)
            }
            if (down && selectUpPending && repeat > 0) return Decision(true)
            if (down && repeat == 0) selectUpPending = false
        }
        val media = button in setOf(Button.TOGGLE, Button.PLAY, Button.PAUSE, Button.FORWARD, Button.REWIND)
        if (media) {
            // Consume both edges: a handled key must not also reach the MediaSession.
            if (!down || (repeat > 0 && button in setOf(Button.TOGGLE, Button.PLAY, Button.PAUSE))) return Decision(true)
            val action = when (button) {
                Button.TOGGLE -> Action.TOGGLE
                Button.PLAY -> Action.PLAY
                Button.PAUSE -> Action.PAUSE
                Button.FORWARD -> if (playable) Action.SEEK_FORWARD else Action.NONE
                Button.REWIND -> if (playable) Action.SEEK_BACK else Action.NONE
                else -> Action.NONE
            }
            val seek = action == Action.SEEK_FORWARD || action == Action.SEEK_BACK
            return Decision(true, action, !overlay, if (overlay) Focus.NONE else if (seek) Focus.SEEK else Focus.PRIMARY)
        }
        if (!down || !hidden || !playable || overlay) return Decision(false)
        return when (button) {
            Button.LEFT -> Decision(true, Action.SEEK_BACK, true, Focus.SEEK)
            Button.RIGHT -> Decision(true, Action.SEEK_FORWARD, true, Focus.SEEK)
            Button.SELECT -> {
                selectUpPending = true
                Decision(true, if (repeat == 0) Action.TOGGLE else Action.NONE, true, Focus.PRIMARY)
            }
            Button.UP, Button.DOWN, Button.MENU -> Decision(true, Action.REVEAL, true, Focus.PRIMARY)
            else -> Decision(false)
        }
    }
}
