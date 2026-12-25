package com.chitram.app.player

/** Remote gestures stay atomic when revealing controls changes the focused node. */
class PlayerRemote {
    enum class Button { LEFT, RIGHT, SELECT, UP, DOWN, MENU, TOGGLE, PLAY, PAUSE, FORWARD, REWIND, OTHER }
    enum class Action { NONE, TOGGLE, PLAY, PAUSE, SEEK_BACK, SEEK_FORWARD, REVEAL }
    enum class Focus { NONE, PRIMARY, SEEK }
    data class Decision(val consumed: Boolean, val action: Action = Action.NONE, val reveal: Boolean = false, val focus: Focus = Focus.NONE)
    private var selectUpPending = false

    /** What one Back press does, innermost layer first. */
    enum class Back { CANCEL_SCRUB, CLOSE_DETAILS, SERVER_UP, CLOSE_MENU, DISMISS_NEXT, HIDE_CONTROLS, EXIT }

    companion object {
        /**
         * Back in the player, phone and TV (Netflix, YouTube TV, Prime, Leanback):
         * visible controls hide first, playing or paused; Back with nothing on
         * screen leaves. One press each, no confirm.
         * [framed]: the bar can be drawn (first frame shown). Before that the loading
         * screen covers it while `controls` is still true, so Back leaves instead of
         * hiding nothing (web tvPlayerBack, live repro 2026-12-21).
         * [scrubbing]: a TV scrub is pending ([TvScrub.active]). Back cancels it first and
         * the film stays where it is (user 2026-12-25).
         */
        fun back(details: Boolean, serverDrilled: Boolean, menuOpen: Boolean, nextUp: Boolean,
                 controls: Boolean, framed: Boolean = true, scrubbing: Boolean = false): Back = when {
            scrubbing -> Back.CANCEL_SCRUB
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
         * TV scrub: the one real seek happens this long after the last key-up, so quick
         * taps join into one seek. Mirror of web SCRUB_SETTLE_MS (PlayerControls.jsx).
         */
        const val SCRUB_SETTLE_MS = 700L

        /**
         * The marker step for one scrub key-down. With the length unknown the viewer
         * cannot see where a hold would land, so only a plain 10 s step per press counts
         * (repeats add nothing) and it seeks on key-up ([TvScrub] blind).
         */
        fun scrubStep(sign: Int, repeat: Int, holdStepMs: Long, durationMs: Long): Long =
            if (durationMs > 0) sign * holdStepMs else if (repeat == 0) sign * seekStepMs(0) else 0L

        /** The 700 ms scrub is for TV. A phone's headset and media keys seek at once, as before. */
        fun scrubs(isTv: Boolean) = isTv

        /** OK commits a scrub only with no overlay: on the next-episode card or a sheet, OK is theirs. */
        fun okTakesScrub(active: Boolean, overlay: Boolean) = active && !overlay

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

    /**
     * One TV scrub (user rule 2026-12-25): while Left, Right, Rewind or Fast forward is
     * held, the film keeps playing. Only the marker, the time and the preview move. The
     * one seek comes [SCRUB_SETTLE_MS] after the key-up; a new key-down cancels that
     * timer, and the timer never starts or runs out while a key is down, however slow
     * the repeats. OK commits at once on its own key-up. Back cancels with no seek. A
     * key-up that never comes (focus, window or app lost) cancels with no seek.
     * Pure state: the screen asks [waitMs] and [due] on its own clock.
     */
    class TvScrub {
        /** Where the marker is, or -1 with no scrub. */
        var target = -1L; private set
        /** A scrub key is down now. */
        var held = false; private set
        private var releasedAt = -1L
        /** Length unknown: commit on key-up, no settle wait. */
        private var blind = false
        private var bound: String? = null
        private var okDown = false
        val active: Boolean get() = target >= 0

        /** A Left/Right/RW/FF key-down that moves the marker by [deltaMs] (0 = a dropped repeat). */
        fun keyDown(deltaMs: Long, positionMs: Long, durationMs: Long) {
            val from = if (target >= 0) target else positionMs
            val to = from + deltaMs
            target = if (durationMs > 0) to.coerceIn(0L, durationMs) else to.coerceAtLeast(0L)
            blind = durationMs <= 0
            held = true
            releasedAt = -1L
        }

        /** The scrub key came up at [now]: the settle timer starts. */
        fun keyUp(now: Long) {
            if (!held) return
            held = false
            releasedAt = now
        }

        /** Time left before the seek, or null when no timer runs (no scrub, or a key is down). */
        fun waitMs(now: Long): Long? =
            if (!active || held || okDown || releasedAt < 0) null
            else if (blind) 0L
            else maxOf(0L, releasedAt + SCRUB_SETTLE_MS - now)

        /** The seek target once the timer has run out; the scrub then ends. */
        fun due(now: Long): Long? = if (waitMs(now) == 0L) take() else null

        /** OK key-down during a scrub: true = consume it (the commit comes on its key-up). */
        fun okDown(): Boolean {
            if (!active) return false
            okDown = true
            return true
        }

        /** OK key-up: the target to seek to at once, or null when OK did not start on a scrub. */
        fun okUp(): Long? {
            if (!okDown) return null
            okDown = false
            return take()
        }

        /** Back: no seek; the film stays where it is. */
        fun cancel() {
            target = -1L; held = false; releasedAt = -1L; okDown = false; blind = false
        }

        /**
         * The film (title and episode) the scrub belongs to. A new request cancels a
         * pending scrub, so episode 2 never jumps to a time picked on episode 1.
         * True when one was cancelled.
         */
        fun bind(request: String?): Boolean {
            if (request == bound) return false
            bound = request
            val was = active
            cancel()
            return was
        }

        /**
         * Focus, window or app lost. With a key still down (its key-up will never come)
         * the scrub ends with no seek. After the key-up, the pending seek happens now.
         */
        fun lost(): Long? = if (held || okDown) { cancel(); null } else if (releasedAt >= 0) take() else { cancel(); null }

        private fun take(): Long? {
            val t = target.takeIf { it >= 0 }
            cancel()
            return t
        }
    }
}
