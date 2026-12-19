package com.chitram.app.ui.common

/**
 * Phone and tablet sizes from the window size (2026-12-19). Before this, cards
 * were a fixed 112 dp (2.8 visible at 360 dp, 6.4 on an 800 dp tablet), the
 * landscape hero filled the whole screen, the portrait tablet hero took 1000 of
 * 1280 dp, and the hero logo box and wordmark never changed size.
 *
 * Every function takes the space the home list actually gets, in dp: [w] wide
 * (side insets removed) and [h] tall (above the tab bar). Pure, so tests pin them.
 */
object PhoneSizing {
    /** Left gutter before the first card, and the gap between cards (PhoneApp). */
    const val GUTTER = 16f
    const val GAP = 10f
    /** Part of the next card that shows at the right edge: says "this row scrolls". */
    const val PEEK = 0.4f
    const val CARD_MIN = 92f
    const val CARD_MAX = 180f
    /** A poster is never taller than this part of the height (landscape phones). */
    const val CARD_MAX_H_FRACTION = 0.45f

    /** Whole cards shown before the peek, by width. */
    fun baseColumns(w: Float): Int = when {
        w < 480f -> 3   // phone portrait 320-479
        w < 720f -> 4   // small tablet portrait, foldables
        w < 960f -> 5   // phone landscape, tablet portrait 800
        w < 1200f -> 6
        else -> 7       // tablet landscape 1280+
    }

    /** Whole cards before the peek: the base count, more when the height caps the poster. */
    fun columns(w: Float, h: Float): Int {
        val cap = cardCap(h)
        var n = baseColumns(w)
        while (n < 12 && widthFor(w, n) > cap) n++
        return n
    }

    /** Card (poster) width: [columns] whole cards plus a [PEEK] of the next, 2:3 poster. */
    fun cardWidth(w: Float, h: Float): Float = widthFor(w, columns(w, h)).coerceIn(CARD_MIN, maxOf(CARD_MIN, cardCap(h)))

    /** Cards visible across the row at [cardWidth]: columns + peek. */
    fun cardsVisible(w: Float, h: Float): Float {
        val c = cardWidth(w, h)
        return (w - GUTTER + GAP) / (c + GAP)
    }

    private fun cardCap(h: Float): Float = minOf(CARD_MAX, h * CARD_MAX_H_FRACTION / 1.5f)
    private fun widthFor(w: Float, n: Int): Float = (w - GUTTER - n * GAP) / (n + PEEK)

    /** Height of one home row: 22 dp list gap, 41 dp header (label + 8), poster, 34 dp title and meta. */
    fun rowHeight(cardW: Float): Float = 22f + 41f + cardW * 1.5f + 34f

    /** Smallest hero: portrait, and landscape where the wordmark (status bar + 62 dp)
     *  and the copy (logo 40, meta 28, buttons 62, bottom 34 dp) must not overlap. */
    const val HERO_MIN = 200f
    const val HERO_MIN_WIDE = 236f
    /** Portrait hero is 4:5 of the width at most (the old fixed shape). */
    const val HERO_ASPECT = 0.8f
    /** Landscape hero never takes more than this share of the height. */
    const val HERO_MAX_WIDE = 0.72f

    /**
     * Home hero height. The first row (header and posters) fits below it when the
     * screen allows; the hero never drops under [HERO_MIN] ([HERO_MIN_WIDE] in landscape)
     * or under 45% of the height.
     * Portrait keeps 4:5 at most; landscape takes at most [HERO_MAX_WIDE] of the height.
     */
    fun heroHeight(w: Float, h: Float): Float {
        val wide = w > h
        val cap = if (wide) minOf(h, maxOf(h * HERO_MAX_WIDE, HERO_MIN_WIDE)) else w / HERO_ASPECT
        val floor = minOf(cap, maxOf(if (wide) HERO_MIN_WIDE else HERO_MIN, h * 0.45f))
        return (h - rowHeight(cardWidth(w, h))).coerceIn(floor, cap)
    }

    /** Hero logo box (max width x max height, dp). Old fixed box: 260 x 88, 260 x 64 in landscape. */
    fun heroLogo(w: Float, h: Float): Pair<Float, Float> {
        val wide = w > h
        return if (wide) {
            val maxW = (w * 0.3f).coerceIn(180f, 320f)
            maxW to (heroHeight(w, h) * 0.2f).coerceIn(40f, 96f)
        } else {
            val maxW = (w * 0.6f).coerceIn(200f, 360f)
            maxW to maxW * 0.34f
        }
    }

    /** Home wordmark size (sp): 22 at 360 dp, growing with the shorter side to 30. */
    fun wordmarkSp(w: Float, h: Float): Float = (minOf(w, h) * 0.061f).coerceIn(20f, 30f)
}

/**
 * TV scale (2026-12-19). The TV layout is designed on a 1920x1080 page that is
 * 960x540 dp at xhdpi (TvWeb.CSS_PX_DP = 0.5). It used to scale only through the
 * system density, so a 1080p box at density 160 (1920 dp wide) drew cards 25%
 * smaller than at 320 and card titles 14 px tall. TvApp now overrides the density
 * so every TV screen is 960 dp wide (or 540 dp tall when that is tighter): 720p,
 * 1080p and 4K at any dpi show the same layout, scaled to the panel.
 */
object TvScale {
    const val BASE_W_DP = 960f
    const val BASE_H_DP = 540f

    /** Density (px per dp) that maps a [widthPx] x [heightPx] screen onto the 960x540 dp design page. */
    fun density(widthPx: Int, heightPx: Int): Float =
        minOf(widthPx / BASE_W_DP, heightPx / BASE_H_DP).coerceAtLeast(0.5f)
}
