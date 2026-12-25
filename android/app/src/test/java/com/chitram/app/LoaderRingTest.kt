package com.chitram.app

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.chitram.app.ui.common.PlayerUi
import com.chitram.app.ui.common.Tok
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Loader ring and player title logo (2026-12-25): PlayerUi.Loader / PlayerUi.Logo and
 * res/drawable/loader_ring_*.xml mirror web --loader-ring-* / --player-logo-*
 * (web/app/tokens.css). web/test/loaderRing.test.js checks the same from the web side.
 */
class LoaderRingTest {
    private fun file(p: String) = listOf(File(p), File("app/$p"), File("../$p"), File("../../$p")).first { it.exists() }
    private val tokens = listOf(File("../web/app/tokens.css"), File("../../web/app/tokens.css")).first { it.exists() }.readText()
    private fun tok(name: String) = Regex("""\Q$name\E:\s*([^;]+);""").find(tokens)?.groupValues?.get(1)?.trim()
        ?: error("token $name missing in tokens.css")
    private fun num(name: String) = tok(name).replace(Regex("[^0-9.]"), "").toFloat()
    private fun res(p: String) = file("src/main/res/$p").readText()

    @Test fun loaderMatchesTheWebTokens() {
        assertEquals(num("--loader-ring-size").dp, PlayerUi.Loader.size)
        assertEquals(num("--loader-ring-tv-size").dp, PlayerUi.Loader.tvSize)
        assertEquals(num("--loader-ring-buffer-size").dp, PlayerUi.Loader.bufferSize)
        assertEquals(num("--loader-ring-stroke").dp, PlayerUi.Loader.stroke)
        assertEquals(num("--loader-ring-tail-start"), PlayerUi.Loader.TAIL_START_DEG)
        assertEquals(num("--loader-ring-turn").toInt(), PlayerUi.Loader.TURN_MS)
        assertEquals(num("--loader-ring-turn-reduced").toInt(), PlayerUi.Loader.TURN_REDUCED_MS)
        assertEquals(num("--loader-ring-fade-in").toInt(), PlayerUi.Loader.FADE_IN_MS)
        assertEquals("rgb(var(--rgb-white) / .1)", tok("--loader-ring-track"))
        assertEquals(Color.White.copy(alpha = 0.1f).toString(), PlayerUi.Loader.track.copy(alpha = 0.1f).toString())
        assertEquals("var(--color-accent)", tok("--loader-ring-head"))
        assertEquals(Tok.accent, PlayerUi.Loader.head)
        assertEquals("34 211 238", tok("--rgb-accent-to"))
        assertEquals(Color(0xFF22D3EE), Tok.accent)
        assertEquals(56.dp, PlayerUi.Loader.size(true))
        assertEquals(44.dp, PlayerUi.Loader.size(false))
    }

    /** One drawable per size so the stroke is 3 dp in each; the numbers come from the tokens. */
    @Test fun drawablesCarryTheTokens() {
        for (s in listOf(PlayerUi.Loader.bufferSize, PlayerUi.Loader.size, PlayerUi.Loader.tvSize)) {
            assertNotNull("drawable for $s", PlayerUi.Loader.drawable(s))
            val n = s.value.toInt()
            val xml = res("drawable/loader_ring_$n.xml")
            assertTrue(xml.contains("""android:viewportWidth="$n""""))
            assertEquals(2, Regex("""android:strokeWidth="${PlayerUi.Loader.stroke.value.toInt()}"""").findAll(xml).count())
            assertTrue(xml.contains("""android:strokeColor="#1AFFFFFF""""))
            val offset = PlayerUi.Loader.TAIL_START_DEG / 360f
            assertTrue(xml.contains("""<item android:offset="$offset" android:color="#0022D3EE" />"""))
            assertTrue(xml.contains("""<item android:offset="1" android:color="#FF22D3EE" />"""))
            // Render-thread properties only: group rotation and path alphas.
            assertTrue(xml.contains("@animator/loader_ring_turn"))
        }
        val turn = res("animator/loader_ring_turn.xml")
        assertTrue(turn.contains("""android:propertyName="rotation""""))
        assertTrue(turn.contains("""android:duration="${PlayerUi.Loader.TURN_MS}""""))
        assertTrue(turn.contains("""android:repeatCount="infinite""""))
        for (f in listOf("stroke", "fill")) {
            val a = res("animator/loader_ring_in_$f.xml")
            assertTrue(a.contains("""android:duration="${PlayerUi.Loader.FADE_IN_MS}""""))
            assertTrue(Regex("""propertyName="(stroke|fill)Alpha"""").containsMatchIn(a))
        }
        assertNull(PlayerUi.Loader.drawable(33.dp))
    }

    @Test fun logoMatchesTheWebTokens() {
        assertEquals(num("--player-logo-load-h"), PlayerUi.Logo.LOAD_H)
        assertEquals(num("--player-logo-load-w"), PlayerUi.Logo.LOAD_W)
        assertEquals(num("--player-logo-bar-h"), PlayerUi.Logo.BAR_H)
        assertEquals(num("--player-logo-bar-w"), PlayerUi.Logo.BAR_W)
        assertEquals(num("--player-logo-dark-luma"), PlayerUi.Logo.DARK_LUMA)
        assertEquals(num("--player-logo-fade").toInt(), PlayerUi.Logo.FADE_MS)
        // The bar does not grow: the logo is at most 1.5x the title font.
        assertTrue(PlayerUi.Logo.BAR_H <= 2f)
    }

    @Test fun darkLogoRuleMatchesWeb() {
        fun px(a: Int, r: Int, g: Int, b: Int, n: Int = 10) = IntArray(n) { (a shl 24) or (r shl 16) or (g shl 8) or b }
        assertTrue(PlayerUi.Logo.isDark(px(255, 0, 0, 0)))
        assertTrue(PlayerUi.Logo.isDark(px(255, 20, 30, 80)))
        assertFalse(PlayerUi.Logo.isDark(px(255, 255, 255, 255)))
        assertFalse(PlayerUi.Logo.isDark(px(255, 255, 0, 0)))
        assertFalse(PlayerUi.Logo.isDark(px(0, 0, 0, 0)))
        assertFalse(PlayerUi.Logo.isDark(IntArray(0)))
        // Pixels under half alpha do not count.
        assertFalse(PlayerUi.Logo.isDark(intArrayOf((100 shl 24), 0xFFFFFFFF.toInt())))
    }

    /** Loading screen and top bar both draw PlayerLogo; the play request carries the logo. */
    @Test fun playerShowsTheLogoOnBothSurfaces() {
        val screen = file("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt").readText()
        assertTrue(screen.contains("PlayerLogo(r.logo, nameSize, bar = false"))
        assertTrue(screen.contains("PlayerLogo(r.logo, m.title, bar = true)"))
        assertFalse("no main-thread spinner", screen.contains("android.widget.ProgressBar"))
        val req = com.chitram.app.player.PlayRequest("movie", 1L, "RRR", logo = "/x.png")
        assertEquals("/x.png", req.logo)
    }
}
