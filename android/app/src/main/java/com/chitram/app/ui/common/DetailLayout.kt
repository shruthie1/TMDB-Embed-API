package com.chitram.app.ui.common

import androidx.compose.ui.input.key.Key

/**
 * Detail page shape by window size (owner 2026-11-24). Phone landscape showed the
 * backdrop as a 43% strip and pushed Play below the screen edge.
 *
 * WIDE (landscape phone, tablet, TV): the backdrop fills the whole first screen
 * behind a left and bottom scrim; poster, title, meta and the action row sit
 * bottom-left, all above the fold.
 * TALL (portrait phone): 16:9 backdrop on top, poster overlap, Play below.
 */
object DetailLayout {
    enum class Mode { TALL, WIDE }

    fun mode(widthDp: Float, heightDp: Float): Mode = if (widthDp > heightDp) Mode.WIDE else Mode.TALL

    /** Portrait backdrop block: 16:9 of the width plus 40 dp for the poster overlap. */
    fun tallArtHeight(widthDp: Float): Float = widthDp * 9f / 16f + 40f

    /** Wide hero height: the visible screen, less a bottom system bar when there is one. */
    fun wideHeroHeight(screenHeightDp: Float, bottomBarDp: Float): Float = (screenHeightDp - bottomBarDp).coerceAtLeast(MIN_WIDE_HERO)

    /**
     * Height the wide hero content needs from the top of the screen: status bar,
     * Back pill, then the poster (2:3) or the text column, whichever is taller,
     * and the bottom margin. Tests use it to prove Play is above the fold.
     */
    fun wideContentHeight(statusDp: Float): Float =
        statusDp + BACK_BLOCK + maxOf(WIDE_POSTER_W * 1.5f, WIDE_TEXT_COLUMN) + WIDE_BOTTOM

    const val MIN_WIDE_HERO = 280f
    const val WIDE_POSTER_W = 96f
    /** Back pill (36) and its 8 dp top margin, plus 8 dp air. */
    const val BACK_BLOCK = 52f
    /** Logo/title 56, tagline 22, meta 28, action row 12 + 44. */
    const val WIDE_TEXT_COLUMN = 162f
    const val WIDE_BOTTOM = 16f
}

/**
 * Play/Resume takes focus on the details page as soon as it can play (owner
 * 2026-11-24: "focus on play and resume buttons on loading"; user 2026-12-25:
 * skeleton shapes, not a live Play, while the title loads). Play -> Resume
 * keeps the same node, so focus stays.
 */
object DetailFocus {
    enum class Press { PLAY, RETRY }

    /**
     * The action row is skeleton shapes while the title loads (user 2026-12-25:
     * Play was a live button over the skeleton). An error shows "Try again"
     * instead, so the row never stays a skeleton for good.
     */
    fun skeleton(loaded: Boolean, failed: Boolean): Boolean = !loaded && !failed

    /** What OK on the Play slot does: play, or retry a failed load. Loading has no button. */
    fun press(loaded: Boolean, failed: Boolean): Press = if (!loaded && failed) Press.RETRY else Press.PLAY

    fun label(loaded: Boolean, failed: Boolean, playLabel: String): String =
        if (!loaded && failed) "Try again" else playLabel

    /**
     * Ask for focus when the title lands only if Play never had it and the viewer
     * has not moved anywhere real: by arrow key to content on the page, or to the rail
     * or the update bar (web claimPlay, review 2026-12-25). Every path that focuses Play
     * uses it. Focus on content without an arrow key is not the viewer's choice.
     */
    fun focusOnLoad(playFocusedBefore: Int, viewerOnContent: Boolean, focusElsewhere: Boolean): Boolean =
        playFocusedBefore == 0 && !viewerOnContent && !focusElsewhere

    /** How long the TV rail waits for a details page to take focus. */
    const val RAIL_WAIT_MS = 15_000L

    fun isMove(key: Key): Boolean =
        key == Key.DirectionUp || key == Key.DirectionDown || key == Key.DirectionLeft || key == Key.DirectionRight
}

/**
 * Times Play took focus, per title and load attempt (review 2026-12-25: a plain
 * remembered count carried from title A to B and from a failed load to Try
 * again, so B landed with nothing focused). [reset] with the same key keeps it.
 */
class PlayFocusLedger {
    private var key: Any? = null
    private var count = 0
    fun reset(newKey: Any) { if (newKey != key) { key = newKey; count = 0 } }
    /** Play took focus; returns how many times for this key. */
    fun focused(): Int = ++count
    fun focusOnLoad(viewerOnContent: Boolean, focusElsewhere: Boolean): Boolean =
        DetailFocus.focusOnLoad(count, viewerOnContent, focusElsewhere)
}
