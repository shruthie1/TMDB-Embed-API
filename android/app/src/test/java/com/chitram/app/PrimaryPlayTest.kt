package com.chitram.app

import androidx.compose.ui.graphics.Color
import com.chitram.app.ui.common.BtnPrimary
import com.chitram.app.ui.common.Focus
import com.chitram.app.ui.common.Tok
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Primary Play (2026-12-20 user request, "use gradients"): Play / Resume /
 * Watch now on the details hero and the home hero take the accent gradient
 * (BtnPrimary), the same stops and angle as web --btn-primary-* in
 * web/app/tokens.css. The home hero has no My List; the details page keeps it.
 */
class PrimaryPlayTest {
    private fun read(vararg paths: String) = paths.map(::File).first { it.exists() }.readText()
    private fun src(rel: String) = read("src/main/java/com/chitram/app/$rel", "app/src/main/java/com/chitram/app/$rel")
    private val tokens by lazy { read("../../web/app/tokens.css", "../web/app/tokens.css").replace(Regex("/\\*[\\s\\S]*?\\*/"), "") }
    private val tvApp by lazy { src("ui/tv/TvApp.kt") }
    private val phoneApp by lazy { src("ui/phone/PhoneApp.kt") }

    private fun rgb(name: String): Color {
        val (r, g, b) = Regex("$name:(\\d+) (\\d+) (\\d+);").find(tokens)!!.destructured
        return Color(r.toInt(), g.toInt(), b.toInt())
    }
    private fun tok(name: String) = Regex("$name:([^;]+);").find(tokens)!!.groupValues[1].trim()

    @Test fun stopsAndAngleMatchTokens() {
        assertEquals(rgb("--rgb-accent-from"), BtnPrimary.from)
        assertEquals(rgb("--rgb-accent-to"), BtnPrimary.to)
        assertEquals(rgb("--rgb-btn-primary-hover-from"), BtnPrimary.hoverFrom)
        assertEquals(rgb("--rgb-btn-primary-hover-to"), BtnPrimary.hoverTo)
        assertEquals(rgb("--rgb-btn-primary-focus-from"), BtnPrimary.focusFrom)
        assertEquals(rgb("--rgb-btn-primary-focus-to"), BtnPrimary.focusTo)
        assertEquals(rgb("--rgb-btn-primary-pressed-from"), BtnPrimary.pressedFrom)
        assertEquals(rgb("--rgb-btn-primary-pressed-to"), BtnPrimary.pressedTo)
        assertTrue(tok("--color-accent-gradient").startsWith("linear-gradient(${BtnPrimary.ANGLE_DEG.toInt()}deg,"))
        assertTrue(tok("--btn-primary-bg-focus").startsWith("linear-gradient(${BtnPrimary.ANGLE_DEG.toInt()}deg,"))
        assertEquals("var(--color-accent-gradient)", tok("--btn-primary-bg"))
        assertEquals("var(--color-on-accent)", tok("--btn-primary-fg"))
        assertEquals(Color.White, BtnPrimary.fg)
        assertEquals("#FFFFFF", tok("--color-on-accent").uppercase())
        assertEquals(Tok.accentFrom, BtnPrimary.from)
        assertEquals(Tok.accent, BtnPrimary.to)
    }

    @Test fun glowAndScaleMatchTokens() {
        val (blur, alpha) = Regex("^0 0 (\\d+)px rgb\\(var\\(--rgb-accent-from\\) / ([0-9.]+)\\)$").find(tok("--btn-primary-glow"))!!.destructured
        assertEquals(blur.toFloat(), BtnPrimary.GLOW_BLUR_CSS_PX, 0.001f)
        assertEquals(alpha.toFloat(), BtnPrimary.glow.alpha, 1f / 255)
        assertEquals(BtnPrimary.from.copy(alpha = 1f), BtnPrimary.glow.copy(alpha = 1f))
        assertEquals("var(--focus-scale)", tok("--btn-primary-scale-focus"))
        assertEquals(Focus.Phone.controlScale, BtnPrimary.scale(isTv = false), 0.001f)
        assertEquals(Focus.Tv.controlScale, BtnPrimary.scale(isTv = true), 0.001f)
    }

    @Test fun statesPickTheRightStops() {
        assertEquals(BtnPrimary.from to BtnPrimary.to, BtnPrimary.stops())
        assertEquals(BtnPrimary.focusFrom to BtnPrimary.focusTo, BtnPrimary.stops(focused = true))
        assertEquals(BtnPrimary.hoverFrom to BtnPrimary.hoverTo, BtnPrimary.stops(hovered = true))
        assertEquals(BtnPrimary.pressedFrom to BtnPrimary.pressedTo, BtnPrimary.stops(pressed = true))
        // Focus wins over hover; focused and pressed goes back to the rest stops (web :focus:active).
        assertEquals(BtnPrimary.focusFrom to BtnPrimary.focusTo, BtnPrimary.stops(focused = true, hovered = true))
        assertEquals(BtnPrimary.from to BtnPrimary.to, BtnPrimary.stops(focused = true, pressed = true))
    }

    /** CSS 120deg: the line runs toward the lower right, through the centre, |w sin a| + |h cos a| long. */
    @Test fun gradientLineMatchesCss() {
        val (s, e) = BtnPrimary.line(200f, 50f)
        val len = 200f * kotlin.math.abs(kotlin.math.sin(Math.toRadians(120.0))).toFloat() + 50f * kotlin.math.abs(kotlin.math.cos(Math.toRadians(120.0))).toFloat()
        assertEquals(100f, (s.x + e.x) / 2, 0.01f)
        assertEquals(25f, (s.y + e.y) / 2, 0.01f)
        assertEquals(len, kotlin.math.hypot(e.x - s.x, e.y - s.y), 0.01f)
        assertTrue(e.x > s.x && e.y > s.y)
    }

    /** The focused Play must look different from rest: each stop is brighter (WCAG luminance). */
    @Test fun focusIsBrighter() {
        fun lum(c: Color) = listOf(c.red, c.green, c.blue).map { if (it <= 0.03928f) it / 12.92f else Math.pow((it + 0.055) / 1.055, 2.4).toFloat() }
            .let { 0.2126f * it[0] + 0.7152f * it[1] + 0.0722f * it[2] }
        assertTrue(lum(BtnPrimary.focusFrom) / lum(BtnPrimary.from) >= 1.3f)
        assertTrue(lum(BtnPrimary.focusTo) / lum(BtnPrimary.to) >= 1.15f)
    }

    /** Code only: comments may say "My List" to explain why it is gone. */
    private fun code(s: String) = s.lines().filterNot { it.trim().startsWith("//") || it.trim().startsWith("*") }.joinToString("\n")
    private fun tvHero() = code(tvApp.substringAfter("private fun TvHero(").substringBefore("\nprivate fun MetaLine("))
    private fun phoneHero() = code(phoneApp.substringAfter("private fun HeroCarousel(").substringBefore("\n}\n"))
    private fun tvDetailActions() = tvApp.substringAfter("modifier = Modifier.focusRequester(playFocus)").substringBefore("TvButton(\"\", primary = false, icon = Icons.Filled.Refresh")
    private fun phoneDetailActions() = phoneApp.substringAfter("private fun DetailActions(").substringBefore("\n}\n")

    @Test fun homeHeroHasNoMyList() {
        assertFalse(tvHero().contains("My List"))
        assertFalse(tvHero().contains("myList"))
        assertFalse(phoneHero().contains("My List"))
        assertFalse(phoneHero().contains("myList"))
        // TV: Right on Watch now (now the only action) still shows the next slide.
        assertTrue(Regex("navSlot\\(geo, HERO, \"watch\"\\)[\\s\\S]*?Key.DirectionRight[\\s\\S]*?onIndex\\(\\(i \\+ 1\\) % pool.size\\)").containsMatchIn(tvHero()))
    }

    @Test fun detailsKeepsMyList() {
        assertTrue(tvDetailActions().contains("\"My List\""))
        assertTrue(phoneDetailActions().contains("\"My List\""))
    }

    @Test fun onlyHeroPlayUsesPrimary() {
        assertTrue(tvHero().contains("accent = true"))
        assertTrue(tvApp.lines().first { it.contains("modifier = Modifier.focusRequester(playFocus)") }.contains("accent = true"))
        assertEquals("only the two TV hero Play buttons", 2, Regex("accent = true").findAll(tvApp).count())
        assertTrue(phoneHero().contains("PrimaryPlayButton("))
        assertTrue(phoneDetailActions().contains("PrimaryPlayButton("))
        assertEquals("only the two phone hero Play buttons", 2, Regex("(?<!fun )PrimaryPlayButton\\(").findAll(phoneApp).count())
        // The player is not part of this: PlayerScreen does not use it.
        assertFalse(src("ui/common/PlayerScreen.kt").contains("BtnPrimary"))
    }
}
