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

    /**
     * Title logo in the player (web --player-logo-*, components/player/PlayerTitle.jsx).
     * Sizes are multiples of the title font the logo replaces, as the web em values.
     * A logo whose opaque pixels average under [DARK_LUMA] is drawn white.
     */
    object Logo {
        /** --player-logo-load-h / -w: loading screen, x its title font. */
        const val LOAD_H = 4.8f
        const val LOAD_W = 18f
        /** --player-logo-bar-h / -w: top bar, about the button height. */
        const val BAR_H = 1.9f
        const val BAR_W = 12f
        /** --player-logo-dark-luma. */
        const val DARK_LUMA = 0.18f
        /** --player-logo-fade: text to logo cross-fade. */
        const val FADE_MS = 200
        /** Width the logo is scaled to before sampling (web logoTone SAMPLE_W). */
        const val SAMPLE_W = 48

        /** [argb]: packed ARGB pixels. Same rule as web isDarkLogo: Rec. 709 luma of pixels with alpha >= 128. */
        fun isDark(argb: IntArray): Boolean {
            var sum = 0.0
            var n = 0
            for (p in argb) {
                if ((p ushr 24) and 0xFF < 128) continue
                val r = (p shr 16) and 0xFF; val g = (p shr 8) and 0xFF; val b = p and 0xFF
                sum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0
                n++
            }
            return n > 0 && sum / n < DARK_LUMA
        }
    }

    /**
     * Loader ring (web --loader-ring-*): static track, accent head with a fading tail,
     * a one-off fade-in. Drawn by res/drawable/loader_ring_<size>.xml, a render-thread
     * AnimatedVectorDrawable (rotation and alpha only), one file per size so the stroke
     * stays 3 dp. Reduced motion: the system animator scale; at 0 the ring stands still.
     */
    object Loader {
        /** --loader-ring-size / -tv-size / -buffer-size. */
        val size: Dp = 44.dp
        val tvSize: Dp = 56.dp
        val bufferSize: Dp = 40.dp
        /** --loader-ring-stroke. */
        val stroke: Dp = 3.dp
        /** --loader-ring-track white .1, --loader-ring-head --color-accent. */
        val track = Color(0x1AFFFFFF)
        val head = Tok.accent
        /** --loader-ring-tail-start: clear up to here, then the tail fades up to the head at 360. */
        const val TAIL_START_DEG = 90f
        /** --loader-ring-turn, --loader-ring-turn-reduced, --loader-ring-fade-in. */
        const val TURN_MS = 900
        const val TURN_REDUCED_MS = 2400
        const val FADE_IN_MS = 240

        fun size(isTv: Boolean): Dp = if (isTv) tvSize else size
        /** The drawable for a ring size; null for a size with no file. */
        fun drawable(size: Dp): Int? = when (size) {
            40.dp -> com.chitram.app.R.drawable.loader_ring_40
            44.dp -> com.chitram.app.R.drawable.loader_ring_44
            56.dp -> com.chitram.app.R.drawable.loader_ring_56
            else -> null
        }
    }
}
