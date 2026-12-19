package com.chitram.app

import com.chitram.app.ui.common.PhoneSizing
import com.chitram.app.ui.common.TvScale
import com.chitram.app.ui.common.langName
import com.chitram.app.ui.tv.TvWeb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Sizes scale with the screen (visual QA 2026-12-19). Inputs are the home list's
 * space in dp: width without side insets, height above the tab bar.
 */
class ScreenSizingTest {
    private val phones = listOf(360f to 672f, 411f to 786f, 430f to 800f)
    private val landscapes = listOf(736f to 300f, 865f to 331f, 890f to 350f)
    private val tablets = listOf(800f to 1152f, 1280f to 672f)

    @Test fun phonePortraitShowsThreeCardsAndAPeek() {
        // Was a fixed 112 dp: 2.8 cards at 360 dp.
        for ((w, h) in phones) {
            val visible = PhoneSizing.cardsVisible(w, h)
            assertTrue("$w: $visible visible", visible in 3.3f..3.5f)
        }
        assertEquals(92.4f, PhoneSizing.cardWidth(360f, 672f), 0.1f)
        assertEquals(112.9f, PhoneSizing.cardWidth(430f, 800f), 0.1f)
    }

    @Test fun everyFormFactorShowsAThirtyToFiftyPercentPeek() {
        for ((w, h) in phones + landscapes + tablets) {
            val peek = PhoneSizing.cardsVisible(w, h) % 1f
            assertTrue("$w x $h peek $peek", peek in 0.3f..0.5f || PhoneSizing.cardWidth(w, h) == PhoneSizing.CARD_MIN)
        }
    }

    @Test fun cardStaysInsideItsLimitsAndTwoByThree() {
        for ((w, h) in phones + landscapes + tablets) {
            val c = PhoneSizing.cardWidth(w, h)
            assertTrue("$w x $h card $c", c in PhoneSizing.CARD_MIN..PhoneSizing.CARD_MAX)
        }
        // Tablets get bigger cards, not more of the same small ones (was 6.4 x 112 dp at 800).
        assertTrue(PhoneSizing.cardWidth(800f, 1152f) > 130f)
        assertTrue(PhoneSizing.cardsVisible(800f, 1152f) < 5.6f)
    }

    @Test fun landscapePosterIsCappedByHeight() {
        for ((w, h) in landscapes) assertTrue(PhoneSizing.cardWidth(w, h) * 1.5f <= maxOf(h * 0.45f, PhoneSizing.CARD_MIN * 1.5f) + 0.01f)
    }

    @Test fun heroLeavesTheFirstRowOnScreen() {
        // Was: landscape hero = the whole height; tablet portrait 1000 of 1280 dp.
        for ((w, h) in phones + tablets) {
            val hero = PhoneSizing.heroHeight(w, h)
            val rowEnd = hero + PhoneSizing.rowHeight(PhoneSizing.cardWidth(w, h))
            assertTrue("$w x $h: row ends at $rowEnd", rowEnd <= h + 0.5f)
        }
        // Landscape phones: the hero copy needs its minimum; the row header and poster tops still show.
        for ((w, h) in landscapes) {
            val hero = PhoneSizing.heroHeight(w, h)
            assertTrue("$w x $h hero $hero", hero < h - 60f)
            assertTrue(hero >= PhoneSizing.HERO_MIN_WIDE)
        }
        assertTrue(PhoneSizing.heroHeight(800f, 1152f) < 900f)
        // Portrait phones keep (about) the old 4:5 hero.
        assertEquals(411f / 0.8f, PhoneSizing.heroHeight(411f, 786f), 1f)
    }

    @Test fun logoAndWordmarkScaleWithWidthWithinLimits() {
        val (w360, h360) = PhoneSizing.heroLogo(360f, 672f)
        val (w800, _) = PhoneSizing.heroLogo(800f, 1152f)
        assertEquals(216f, w360, 0.1f)
        assertEquals(73.4f, h360, 0.1f)
        assertEquals(360f, w800, 0.1f)
        val (_, wideH) = PhoneSizing.heroLogo(865f, 331f)
        assertTrue(wideH in 40f..96f)
        assertEquals(22f, PhoneSizing.wordmarkSp(360f, 672f), 0.05f)
        assertEquals(26.2f, PhoneSizing.wordmarkSp(430f, 800f), 0.1f)
        assertEquals(30f, PhoneSizing.wordmarkSp(800f, 1152f), 0.01f)
        assertEquals(20.2f, PhoneSizing.wordmarkSp(865f, 331f), 0.1f)
    }

    @Test fun tvAlwaysDrawsTheSame960By540Page() {
        // Same proportions at 720p and 1080p whatever the box reports for density.
        assertEquals(2f, TvScale.density(1920, 1080), 0f)          // 1080p, any dpi (was 1.0 at 160)
        assertEquals(1.3333f, TvScale.density(1280, 720), 0.001f) // 720p (was 1.0 at mdpi, 1.33 at tvdpi)
        assertEquals(4f, TvScale.density(3840, 2160), 0f)
        assertEquals(2f, TvScale.density(1920, 1200), 0f)           // 16:10 keeps the width
        // Card title at 1080p density 160: 23 css px -> 11.5 dp -> 23 px (was 11.5 px... 14 px measured).
        assertEquals(23f, TvWeb.CARD_TITLE * TvWeb.CSS_PX_DP * TvScale.density(1920, 1080), 0.01f)
    }

    @Test fun tvLayoutStaysInsideTheOverscanSafeArea() {
        // 5% of 1920x1080: x 96-1824, y 54-1026 (css px = 1080p px).
        assertEquals(96f, TvWeb.SAFE_X, 0f)
        assertEquals(54f, TvWeb.SAFE_Y, 0f)
        assertTrue(TvWeb.RAIL_W + TvWeb.GUTTER >= 96f)
        assertTrue(TvWeb.DETAIL_TOP >= 54f)
    }

    @Test fun tvRailKeepsTheNarrowLeftInsetOf1_2_77() {
        // Owner 2026-12-19 on 1.2.83: "left padding is too wide". 1.2.80 moved the rail to the
        // 5% overscan inset: glyphs at x 125, content at x 189 of 1920. 1.2.77 had x 30.
        assertEquals(15.36f, TvWeb.RAIL_X, 0.001f)
        assertEquals(30.16f, TvWeb.RAIL_X + TvWeb.RAIL_ITEM_PAD, 0.01f)
        assertEquals(76.96f, TvWeb.RAIL_W, 0.01f)
        assertTrue("content starts at ${TvWeb.RAIL_W + TvWeb.GUTTER}", TvWeb.RAIL_W + TvWeb.GUTTER < 110f)
    }

    @Test fun tmdbOnlyLanguageCodesGetNames() {
        assertEquals("Cantonese", langName("cn"))
        assertEquals(null, langName("xx"))
        assertEquals("Telugu", langName("te"))
        assertEquals("Korean", langName("ko"))
    }
}
