package com.chitram.app

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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

    @Test fun noBackgroundAtRestSoftHighlightOnFocusNoSelectedFill() {
        assertEquals(Color.Transparent, PlayerUi.controlContainer(false))
        assertEquals(Color.Transparent, PlayerUi.rowContainer(false))
        assertEquals(0.12f, PlayerUi.controlContainer(true).alpha, 0.005f)
        assertEquals(PlayerUi.rowContainer(false), Color.Transparent)
        assertEquals(Color.White, PlayerUi.rowContent(selected = true, focused = false))
        assertEquals(0.70f, PlayerUi.rowContent(selected = false, focused = false).alpha, 0.005f)
        assertTrue(tok("--player-focus-bg").endsWith("/ .12)"))
        assertEquals("rgb(12 12 16 / .88)", tok("--player-panel-bg"))
        assertEquals(0.88f, PlayerUi.panelBg.alpha, 0.01f)
    }

    @Test fun hideIsFiveSecondsOnTvOnlyWhenEnabled() {
        assertEquals(5000L, PlayerUi.hideMs(isTv = true, enabled = true))
        assertEquals(4000L, PlayerUi.hideMs(isTv = true, enabled = false))
        assertEquals(4000L, PlayerUi.hideMs(isTv = false, enabled = true))
    }

    @Test fun gatedUntilTheUserApproves() {
        assertFalse("v2 ships only after the preview is approved", PlayerUi.ENABLED)
    }

    @Test fun playerScreenUsesPlayerUiWhenEnabledAndNoUngatedButtonStyle() {
        val src = listOf(File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
            File("app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt")).first { it.exists() }.readText()
        // Every Btn.container use in the player chrome sits behind PlayerUi.ENABLED (LoadingDetails excepted, listed).
        val ungated = src.lines().filter { "Btn.container" in it && "PlayerUi.ENABLED" !in it }
        assertTrue("ungated Btn.container in PlayerScreen.kt: $ungated", ungated.size <= 1)
        assertTrue(src.contains("PlayerRemote.back("))
        assertTrue(src.contains("PlayerUi.hideMs(isTv)"))
    }
}
