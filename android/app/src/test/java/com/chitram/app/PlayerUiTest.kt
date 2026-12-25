package com.chitram.app

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.chitram.app.ui.common.CtlMetrics
import com.chitram.app.ui.common.PlayerUi
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * PlayerUi mirrors the web --player-* / --player-tv-* tokens (web/app/tokens.css).
 * A web value change without the APK twin fails here.
 */
class PlayerUiTest {
    private val tokens = listOf(File("../web/app/tokens.css"), File("../../web/app/tokens.css")).first { it.exists() }.readText()
    private fun tok(name: String) = Regex("""\Q$name\E:\s*([^;]+);""").find(tokens)?.groupValues?.get(1)?.trim()
        ?: error("token $name missing in tokens.css")
    private fun px(name: String) = tok(name).removeSuffix("px").toFloat()

    @Test fun sizesMatchTheWebTokens() {
        assertEquals(px("--player-icon").dp, PlayerUi.phone.icon)
        assertEquals(px("--player-hit").dp, PlayerUi.phone.hit)
        assertEquals(px("--player-row-h").dp, PlayerUi.phone.rowH)
        assertEquals(px("--player-row-h-touch").dp, PlayerUi.rowHTouch)
        assertEquals(px("--player-row-font").sp, PlayerUi.phone.rowFont)
        assertEquals(px("--player-panel-w").dp, PlayerUi.phone.panelW)
        assertEquals(px("--player-check").dp, PlayerUi.phone.check)
        assertEquals(px("--player-tv-icon").dp, PlayerUi.tv.icon)
        assertEquals(px("--player-tv-hit").dp, PlayerUi.tv.hit)
        assertEquals(px("--player-tv-row-h").dp, PlayerUi.tv.rowH)
        assertEquals(px("--player-tv-row-font").sp, PlayerUi.tv.rowFont)
        assertEquals(px("--player-tv-row-meta-font").sp, PlayerUi.tv.rowMetaFont)
        assertEquals(px("--player-tv-panel-w").dp, PlayerUi.tv.panelW)
        assertEquals(px("--player-tv-title").sp, PlayerUi.tv.title)
        assertEquals(px("--player-tv-subtitle").sp, PlayerUi.tv.subtitle)
        assertEquals(px("--player-chevron").dp, PlayerUi.phone.chevron)
        assertEquals(px("--player-tv-chevron").dp, PlayerUi.tv.chevron)
        assertEquals(px("--player-back-hit").dp, PlayerUi.phone.backHit)
        assertEquals(px("--player-tv-back-hit").dp, PlayerUi.tv.backHit)
        assertEquals(tok("--player-tv-hide-ms").toLong(), PlayerUi.tv.hideMs)
    }

    /** The bar is slim: the focus highlight is as high as the button (owner, 2026-12-25). */
    @Test fun barButtonsStaySlim() {
        val phone = CtlMetrics.of(false); val tv = CtlMetrics.of(true)
        assertEquals(px("--player-hit-touch").dp, phone.target)
        assertEquals(px("--player-icon").dp, phone.glyph)
        assertEquals(40.dp, tv.target)
        assertEquals(20.dp, tv.glyph)
        assertEquals("play is no bigger than the rest", tv.target, tv.primary)
        assertEquals(phone.target, phone.primary)
    }

    @Test fun noBackgroundAtRestWhiteFillDarkInkOnFocusNoSelectedFill() {
        assertEquals(Color.Transparent, PlayerUi.controlContainer(false))
        assertEquals(Color.Transparent, PlayerUi.rowContainer(false))
        // Owner 2026-12-25: the focused control must read at once over a film.
        assertEquals(Color.White, PlayerUi.controlContainer(true))
        assertEquals(Color.White, PlayerUi.rowContainer(true))
        for (ink in listOf(PlayerUi.controlContent(true), PlayerUi.rowContent(true, true), PlayerUi.mark(true))) assertEquals(PlayerUi.focusFg, ink)
        assertEquals(PlayerUi.focusFgMuted, PlayerUi.rowDetail(true))
        assertEquals("rgb(var(--rgb-white))", tok("--player-focus-bg"))
        assertEquals("var(--color-bg)", tok("--player-focus-fg"))
        assertEquals(0.70f, PlayerUi.focusFgMuted.alpha, 0.005f)
        assertTrue(tok("--player-focus-fg-muted").endsWith("/ .7)"))
        assertEquals(PlayerUi.rowContainer(false), Color.Transparent)
        assertEquals(Color.White, PlayerUi.rowContent(selected = true, focused = false))
        assertEquals(0.70f, PlayerUi.rowContent(selected = false, focused = false).alpha, 0.005f)
        assertEquals("rgb(12 12 16 / .88)", tok("--player-panel-bg"))
        assertEquals(0.88f, PlayerUi.panelBg.alpha, 0.01f)
    }

    @Test fun dimRowsStayMutedUnlessFocused() {
        assertEquals(PlayerUi.fgMuted, PlayerUi.rowContent(selected = false, focused = false, dim = true))
        assertEquals(PlayerUi.fgMuted, PlayerUi.rowContent(selected = true, focused = false, dim = true))
        assertEquals(PlayerUi.focusFg, PlayerUi.rowContent(selected = false, focused = true, dim = true))
    }

    @Test fun hideIsFiveSecondsOnTvAndFourOnAPhone() {
        assertEquals(5000L, PlayerUi.hideMs(isTv = true))
        assertEquals(4000L, PlayerUi.hideMs(isTv = false))
    }

    // 2026-12-20, user: "Player V2 as default ... We can remove player V1". One player style, no gate.
    @Test fun playerScreenHasOnePlayerStyleAndNoGate() {
        val src = listOf(File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
            File("app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt")).first { it.exists() }.readText()
        assertFalse("no v1/v2 gate left", src.contains("PlayerUi.ENABLED"))
        val generic = src.lines().filter { "Btn.container" in it || "Btn.content" in it || "Focus.ink" in it }
        assertTrue("generic button style inside the player: $generic", generic.isEmpty())
        assertTrue(src.contains("PlayerRemote.back("))
        assertTrue(src.contains("PlayerUi.hideMs(isTv)"))
        val ui = listOf(File("src/main/java/com/chitram/app/ui/common/PlayerUi.kt"),
            File("app/src/main/java/com/chitram/app/ui/common/PlayerUi.kt")).first { it.exists() }.readText()
        assertFalse(ui.contains("ENABLED"))
    }
}
