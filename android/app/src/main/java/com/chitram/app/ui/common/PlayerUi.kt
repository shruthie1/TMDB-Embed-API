package com.chitram.app.ui.common

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * The player style, the mirror of the web --player-* and --player-tv-* tokens
 * (web/app/tokens.css, docs/diagnostics/2026-12-20-player-redesign.md):
 * no background at rest, a solid white fill with dark ink on focus, no border, no ring,
 * hugging panels. Checked by PlayerUiTest. The only player style since
 * 2026-12-20 (user: "Player V2 as default").
 */
object PlayerUi {
    /** --player-fg / -rest / -dim / -muted. */
    val fg = Color.White
    val fgRest = Color.White.copy(alpha = 0.88f)
    val fgDim = Color.White.copy(alpha = 0.70f)
    val fgMuted = Color.White.copy(alpha = 0.55f)
    /** --player-focus-bg (solid; owner 2026-12-25: 12% was not visible over a film),
     *  --player-focus-fg, --player-focus-fg-muted .7, --player-pressed-bg .16. */
    val focusBg = Color.White
    val focusFg = Tok.bg
    val focusFgMuted = Tok.bg.copy(alpha = 0.70f)
    val pressedBg = Color.White.copy(alpha = 0.16f)
    /** --player-panel-bg rgb(12 12 16 / .88). */
    val panelBg = Color(red = 12, green = 12, blue = 16, alpha = (0.88f * 255).toInt())

    data class Sizes(
        val icon: Dp, val hit: Dp, val label: TextUnit, val title: TextUnit, val subtitle: TextUnit,
        val panelW: Dp, val rowH: Dp, val rowFont: TextUnit, val rowMetaFont: TextUnit, val check: Dp,
        val sectionFont: TextUnit, val hideMs: Long,
        /** Panel back arrow: --player-chevron glyph, --player-back-hit round target. */
        val chevron: Dp, val backHit: Dp,
    )
    /** :root --player-*. */
    val phone = Sizes(20.dp, 36.dp, 13.sp, 18.sp, 14.sp, 320.dp, 40.dp, 15.sp, 13.sp, 20.dp, 12.sp, 4000L, 20.dp, 40.dp)
    /** --player-tv-*. */
    val tv = Sizes(28.dp, 48.dp, 18.sp, 28.sp, 18.sp, 420.dp, 48.dp, 18.sp, 15.sp, 24.dp, 16.sp, 5000L, 24.dp, 48.dp)
    /** --player-row-h-touch. */
    val rowHTouch = 48.dp

    fun sizes(isTv: Boolean) = if (isTv) tv else phone

    /** Controls and pills: nothing at rest, the white fill on focus. */
    fun controlContainer(focused: Boolean): Color = if (focused) focusBg else Color.Transparent
    fun controlContent(focused: Boolean): Color = if (focused) focusFg else fgRest

    /** Rows: no fill for the selected row (its check and white text mark it).
     *  A dim row (unsupported, or the list refreshing) stays muted unless focused,
     *  the same as web `.pmenu-item.dim`. */
    fun rowContainer(focused: Boolean): Color = if (focused) focusBg else Color.Transparent
    fun rowContent(selected: Boolean, focused: Boolean, dim: Boolean = false): Color =
        if (focused) focusFg else if (dim) fgMuted else if (selected) fg else fgDim

    /** Check mark and back arrow, and the second line of a row. */
    fun mark(focused: Boolean): Color = if (focused) focusFg else fg
    fun rowDetail(focused: Boolean): Color = if (focused) focusFgMuted else fgMuted

    /** Auto-hide while playing: 5 s on TV, as TV players do; 4 s on a phone. */
    fun hideMs(isTv: Boolean): Long = if (isTv) tv.hideMs else phone.hideMs
}
