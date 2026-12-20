package com.chitram.app

import androidx.compose.ui.graphics.Color
import com.chitram.app.ui.common.Btn
import com.chitram.app.ui.common.Focus
import com.chitram.app.ui.common.Tok
import com.chitram.app.ui.tv.TvWeb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * One focus spec per mode, the same on web and APK (2026-12-20 UI gap audit,
 * docs/diagnostics/2026-12-20-ui-gaps-outlines.md).
 * Web source: web/app/tokens.css (:root for phone, [data-tv="true"] for TV).
 * TV sizes are web CSS px at 1920 wide; 1 CSS px = TvWeb.CSS_PX_DP dp.
 */
class FocusSpecTest {
    private fun read(vararg paths: String) = paths.map(::File).first { it.exists() }.readText()
    private val tokens by lazy { read("../../web/app/tokens.css", "../web/app/tokens.css").replace(Regex("/\\*[\\s\\S]*?\\*/"), "") }
    private val common by lazy { read("src/main/java/com/chitram/app/ui/common/Common.kt", "app/src/main/java/com/chitram/app/ui/common/Common.kt") }
    private val player by lazy { read("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt", "app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt") }
    private val tvApp by lazy { read("src/main/java/com/chitram/app/ui/tv/TvApp.kt", "app/src/main/java/com/chitram/app/ui/tv/TvApp.kt") }

    /** The top-level rule that starts a line with `selector`. */
    private fun block(selector: String): String {
        val m = Regex("^" + Regex.escape(selector) + "\\{([^}]*)\\}", RegexOption.MULTILINE).find(tokens)!!
        return m.groupValues[1]
    }
    private fun px(block: String, name: String) = Regex("$name:([0-9.]+)px").find(block)!!.groupValues[1].toFloat()
    private fun num(block: String, name: String) = Regex("$name:([0-9.]+)[;\\s]").find(block)!!.groupValues[1].toFloat()

    @Test fun phoneSpecMatchesWebRoot() {
        val root = block(":root")
        assertEquals(num(root, "--focus-scale"), Focus.Phone.controlScale, 0.001f)
        assertEquals(num(root, "--focus-scale-picture"), Focus.Phone.pictureScale, 0.001f)
    }

    @Test fun tvSpecMatchesWebTv() {
        val tv = block("[data-tv=\"true\"]")
        assertEquals(num(tv, "--focus-scale"), Focus.Tv.controlScale, 0.001f)
        assertEquals(num(tv, "--focus-scale-picture"), Focus.Tv.pictureScale, 0.001f)
        // TvWeb keeps the CSS-px figures; Focus.Tv is the one source the code reads.
        assertEquals(TvWeb.CARD_SCALE, Focus.Tv.pictureScale, 0.001f)
        assertEquals(TvWeb.CONTROL_SCALE, Focus.Tv.controlScale, 0.001f)
        assertEquals(TvWeb.CARD_MS, Focus.Tv.pictureMs)
        assertEquals(TvWeb.CONTROL_MS, Focus.Tv.controlMs)
    }

    @Test fun motionTokensMatchWeb() {
        // web --duration-base 180ms (controls) and cards.css --lift-ms 200ms (pictures).
        assertEquals(180, Focus.Phone.controlMs)
        assertEquals(200, Focus.Phone.pictureMs)
        assertEquals(Focus.Phone.controlMs, Focus.Tv.controlMs)
    }

    @Test fun oneSourceForScale() {
        // No ring fields at all: focus is scale, fill and shadow (2026-12-20).
        assertFalse(common.contains("ringWidth") || common.contains("ringOffset") || common.contains("val ring "))
        assertFalse(common.contains("const val controlScale = 1.04f"))
        assertFalse(player.contains("Focus.ringWidth") || player.contains("Focus.ringOffset"))
        // The player picks the spec for its mode, and controlFocus animates with it.
        assertTrue(player.contains("LocalFocusSpec provides Focus.spec(isTv)"))
        assertTrue(common.contains("animateFloatAsState"))
        // TV pages lift with Focus.Tv.
        assertTrue(tvApp.contains("Focus.Tv.pictureScale") && tvApp.contains("Focus.Tv.controlScale"))
    }

    private fun alpha(block: String, name: String) = Regex("$name:rgb\\(var\\(--rgb-[a-z-]+\\) / ([0-9.]+)\\)").find(block)!!.groupValues[1].toFloat()

    // Compose stores colour alpha in 8 bits, so .14 reads back as 36/255.
    /** One button style: Btn mirrors the web --btn-* and --sel-* tokens. */
    @Test fun buttonTokensMatchWeb() {
        val root = block(":root")
        assertEquals(alpha(root, "--btn-bg"), Btn.bg.alpha, 1f / 255)
        assertEquals(alpha(root, "--btn-bg-hover"), Btn.bgHover.alpha, 1f / 255)
        assertEquals(alpha(root, "--btn-bg-pressed"), Btn.bgPressed.alpha, 1f / 255)
        assertEquals(alpha(root, "--btn-bg-focus-pressed"), Btn.bgFocusPressed.alpha, 1f / 255)
        assertEquals(alpha(root, "--sel-bg"), Btn.selBg.alpha, 1f / 255)
        assertEquals(num(root, "--btn-disabled-opacity"), Btn.disabledAlpha, 0.001f)
        assertTrue(root.contains("--btn-bg-focus:rgb(var(--rgb-white));"))
        assertEquals(Color.White, Btn.bgFocus)
        assertEquals(Tok.bg, Btn.fgFocus)
        assertTrue(root.contains("--btn-scale-focus:var(--focus-scale);"))
        assertTrue(root.contains("--card-scale-focus:var(--focus-scale-picture);"))
        // Focus wins over selected; the mark turns dark on the white fill.
        assertEquals(Btn.bgFocus, Btn.container(focused = true, selected = true))
        assertEquals(Btn.selBg, Btn.container(focused = false, selected = true))
        assertEquals(Btn.bg, Btn.container(focused = false))
        assertEquals(Btn.bgPressed, Btn.container(focused = false, pressed = true))
        assertEquals(Btn.selMarkFocus, Btn.mark(focused = true))
        assertEquals(Btn.fgFocus, Btn.content(focused = true, selected = true))
        assertEquals(px(root, "--sel-mark-h"), Btn.selMarkHeight(false).value, 0.001f)
        assertEquals(px(block("[data-tv=\"true\"]"), "--sel-mark-h") * TvWeb.CSS_PX_DP, Btn.selMarkHeight(true).value, 0.001f)
    }

    /**
     * The one exception to the one button style: the hero Play (BtnPrimary,
     * web .btn-play, 2026-12-20). PrimaryPlayTest checks its values; here the
     * guard is that nothing else uses it and Btn itself stays translucent/white.
     */
    @Test fun primaryIsTheOnlyException() {
        assertTrue(common.contains("object BtnPrimary"))
        assertFalse(player.contains("BtnPrimary") || player.contains("primaryPlay("))
        val ui = listOf("src/main/java/com/chitram/app/ui", "app/src/main/java/com/chitram/app/ui").map(::File).first { it.exists() }
        val users = ui.walkTopDown().filter { it.extension == "kt" && it.name != "Common.kt" }
            .filter { f -> f.readText().contains("primaryPlay(") }.map { it.name }.sorted().toList()
        assertEquals(listOf("PhoneApp.kt", "TvApp.kt"), users)
        assertEquals(Btn.bg, Btn.container(focused = false))
        assertEquals(Color.White, Btn.container(focused = true))
    }

    /** Expanded TV rail: a row pill (--nav-focus-bg), an accent bar (--nav-active-bar), dim rows (--nav-dim). */
    @Test fun navTokensMatchWeb() {
        val root = block(":root")
        assertEquals(alpha(root, "--nav-focus-bg"), Btn.navFocusBg.alpha, 1f / 255)
        assertEquals(alpha(root, "--nav-dim"), Btn.navDim.alpha, 1f / 255)
        assertEquals(px(root, "--nav-active-bar-w") * TvWeb.CSS_PX_DP, Btn.navActiveBarWidth.value, 0.001f)
        assertEquals(Tok.accent, Btn.navActiveBar)
        // The collapsed rail is plain icons: no fill behind them at rest.
        val rail = Regex("fun RailButton\\([\\s\\S]*?\\n}\\n").find(tvApp)!!.value
        assertTrue(rail.contains("containerColor = Color.Transparent"))
        assertTrue(rail.contains("focusedContainerColor = Btn.navFocusBg"))
    }

    /** No ring anywhere: no focus-driven border in ui/, and no tv-material focusedBorder with a stroke except the card hairline. */
    @Test fun noFocusBorderInUi() {
        val ui = listOf("src/main/java/com/chitram/app/ui", "app/src/main/java/com/chitram/app/ui").map(::File).first { it.exists() }
        val bad = mutableListOf<String>()
        ui.walkTopDown().filter { it.extension == "kt" }.forEach { f ->
            f.readLines().forEachIndexed { i, line ->
                val l = line.trim()
                if (l.startsWith("//") || l.startsWith("*")) return@forEachIndexed
                if (Regex("(?<!Defaults)\\.border\\([^)]*(focus|Focus|ring)").containsMatchIn(l)) bad += "${f.name}:${i + 1} $l"
                if (Regex("focusedBorder\\s*=\\s*Border\\(").containsMatchIn(l) && !l.contains("BorderStroke(0.5.dp, Tok.border)")) bad += "${f.name}:${i + 1} $l"
                if (l.contains("focusedBorderColor") && !l.contains("focusedBorderColor = Tok.border")) bad += "${f.name}:${i + 1} $l"
            }
        }
        assertTrue("focus borders: $bad", bad.isEmpty())
    }

    /** TV weights equal desktop: no Bold or SemiBold labels on TV pages. The bold rank numeral lives in Common.kt RankBadge (Rank.NUM_WEIGHT, RankSpecTest). */
    @Test fun tvWeightsMatchDesktop() {
        val tvNav = read("src/main/java/com/chitram/app/ui/tv/TvNav.kt", "app/src/main/java/com/chitram/app/ui/tv/TvNav.kt")
        val heavy = (tvApp.lines() + tvNav.lines()).filter { it.contains("FontWeight.Bold") || it.contains("FontWeight.SemiBold") }
        assertTrue("heavy TV text: $heavy", heavy.isEmpty())
        // Web: the TV block sets no --weight-* token, so weights equal desktop.
        assertFalse(block("[data-tv=\"true\"]").contains("--weight-"))
    }
}
