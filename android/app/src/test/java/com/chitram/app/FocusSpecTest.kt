package com.chitram.app

import androidx.compose.ui.graphics.Color
import com.chitram.app.ui.common.Btn
import com.chitram.app.ui.common.Focus
import com.chitram.app.ui.common.FocusTarget
import com.chitram.app.ui.common.RingShape
import com.chitram.app.ui.common.ringGeometry
import com.chitram.app.ui.common.Tok
import com.chitram.app.ui.tv.TvWeb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * One focus spec per mode, the same on web and APK (2026-12-20 UI gap audit,
 * docs/diagnostics/2026-12-20-ui-gaps-outlines.md), plus the shape-matched
 * focus ring per component (2026-12-21).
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
        // The ring lives in Focus.Ring only (2026-12-21); no loose ring fields elsewhere.
        assertFalse(common.contains("ringWidth") || common.contains("ringOffset"))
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

    /**
     * Focus ring (2026-12-21 user feedback on 1.2.91: scale alone did not read on TV).
     * Web tokens.css --focus-ring-w / --focus-ring-offset: 2px / 2px, TV 3px / 3px.
     */
    @Test fun ringTokensMatchWeb() {
        val root = block(":root"); val tv = block("[data-tv=\"true\"]")
        assertEquals(px(root, "--focus-ring-w"), Focus.Ring.Phone.width.value, 0.001f)
        assertEquals(px(root, "--focus-ring-offset"), Focus.Ring.Phone.offset.value, 0.001f)
        assertEquals(px(tv, "--focus-ring-w"), TvWeb.RING, 0.001f)
        assertEquals(px(tv, "--focus-ring-offset"), TvWeb.RING_OFFSET, 0.001f)
        assertEquals(TvWeb.RING * TvWeb.CSS_PX_DP, Focus.Ring.Tv.width.value, 0.001f)
        assertEquals(TvWeb.RING_OFFSET * TvWeb.CSS_PX_DP, Focus.Ring.Tv.offset.value, 0.001f)
        assertTrue(root.contains("--focus-ring-color:rgb(var(--rgb-white));"))
        assertTrue(root.contains("--focus-ring-gap:var(--color-bg);"))
        assertEquals(Color.White, Focus.Ring.color)
        assertEquals(Tok.bg, Focus.Ring.gap)
        // Never the outline property: the web ring is a box-shadow spread.
        assertTrue(root.contains("--focus-ring:0 0 0 var(--focus-ring-offset) var(--focus-ring-gap),0 0 0 calc(var(--focus-ring-offset) + var(--focus-ring-w)) var(--focus-ring-color);"))
    }

    /**
     * Card ring (2026-12-25 user: the card outline was thick white; slimmer and
     * silver). Posters, Top 10, Continue watching, stills and cast take
     * Focus.CardRing (web --card-focus-ring-*): 1.5px / 2px, TV 2px / 2px,
     * silver 196 201 209. Buttons, chips, nav and settings keep Focus.Ring.
     */
    @Test fun cardRingTokensMatchWeb() {
        val root = block(":root"); val tv = block("[data-tv=\"true\"]")
        assertEquals(px(root, "--card-focus-ring-w"), Focus.CardRing.Phone.width.value, 0.001f)
        assertEquals(px(root, "--card-focus-ring-offset"), Focus.CardRing.Phone.offset.value, 0.001f)
        assertEquals(px(tv, "--card-focus-ring-w"), TvWeb.CARD_RING, 0.001f)
        assertEquals(px(tv, "--card-focus-ring-offset"), TvWeb.CARD_RING_OFFSET, 0.001f)
        assertEquals(TvWeb.CARD_RING * TvWeb.CSS_PX_DP, Focus.CardRing.Tv.width.value, 0.001f)
        assertEquals(TvWeb.CARD_RING_OFFSET * TvWeb.CSS_PX_DP, Focus.CardRing.Tv.offset.value, 0.001f)
        // Slimmer than the control ring.
        assertTrue(Focus.CardRing.Phone.width < Focus.Ring.Phone.width)
        assertTrue(Focus.CardRing.Tv.width < Focus.Ring.Tv.width)
        // Silver, from web --rgb-silver.
        val rgb = Regex("--rgb-silver:(\\d+) (\\d+) (\\d+);").find(root)!!.groupValues.drop(1).map { it.toInt() }
        assertEquals(Color(rgb[0], rgb[1], rgb[2]), Focus.CardRing.color)
        assertTrue(root.contains("--card-focus-ring-color:rgb(var(--rgb-silver));"))
        assertEquals(Tok.bg, Focus.CardRing.gap)
        // Which targets take the card ring.
        val cards = setOf(FocusTarget.Poster, FocusTarget.Top10, FocusTarget.Still, FocusTarget.Avatar)
        for (t in FocusTarget.values()) assertEquals(t.name, t in cards, t.card)
        assertEquals(Focus.CardRing.Tv, Focus.ringFor(FocusTarget.Poster, isTv = true))
        assertEquals(Focus.Ring.Tv, Focus.ringFor(FocusTarget.Button, isTv = true))
        assertEquals(Focus.CardRing.color, Focus.ringColor(FocusTarget.Still))
        assertEquals(Color.White, Focus.ringColor(FocusTarget.Chip))
        assertTrue(common.contains("val spec = Focus.ringFor(target, isTv)"))
        assertTrue(common.contains("stroke(ring, Focus.ringColor(target))"))
    }

    /** One shape per component, the shape the web gets from that component's border-radius. */
    @Test fun ringShapePerComponent() {
        for (t in listOf(FocusTarget.Poster, FocusTarget.Top10, FocusTarget.Still, FocusTarget.LangTile, FocusTarget.SettingsRow)) assertEquals(t.name, RingShape.RoundedRect, t.ring)
        for (t in listOf(FocusTarget.Avatar, FocusTarget.IconButton)) assertEquals(t.name, RingShape.Circle, t.ring)
        for (t in listOf(FocusTarget.Button, FocusTarget.Play, FocusTarget.Chip)) assertEquals(t.name, RingShape.Pill, t.ring)
        assertEquals(RingShape.InsetPill, FocusTarget.NavRow.ring)
    }

    /** The ring follows the shape: concentric corners outside, a true circle and pill, an inset rail pill. */
    @Test fun ringGeometryFollowsTheShape() {
        // TV poster 218.88 x 328.32 css px, radius 10, ring 3 at offset 3.
        val (g, r) = ringGeometry(RingShape.RoundedRect, 218.88f, 328.32f, 10f, 3f, 3f)
        assertEquals(1.5f, g!!.outset, 0.001f); assertEquals(3f, g.stroke, 0.001f); assertEquals(11.5f, g.corner, 0.001f)
        assertEquals(4.5f, r.outset, 0.001f); assertEquals(3f, r.stroke, 0.001f); assertEquals(14.5f, r.corner, 0.001f)
        // Avatar 104 x 104: the ring box is 113 wide and its corner half of that, so a circle.
        val (_, c) = ringGeometry(RingShape.Circle, 104f, 104f, 0f, 3f, 3f)
        assertEquals((104f + 2 * c.outset) / 2f, c.corner, 0.001f)
        // Pill 200 x 56: corner half the ring box height, so still a pill.
        val (_, p) = ringGeometry(RingShape.Pill, 200f, 56f, 0f, 2f, 2f)
        assertEquals((56f + 2 * p.outset) / 2f, p.corner, 0.001f)
        // Rail row: inside the pill, no gap.
        val (ng, n) = ringGeometry(RingShape.InsetPill, 270f, 57.6f, 0f, 3f, 3f)
        assertEquals(null, ng); assertEquals(-1.5f, n.outset, 0.001f)
        assertEquals((57.6f - 3f) / 2f, n.corner, 0.001f)
        // A radius larger than the box never bends the ring past a pill.
        assertEquals(30f + 1.5f, ringGeometry(RingShape.RoundedRect, 100f, 60f, 999f, 3f, 3f).first!!.corner, 0.001f)
    }

    /** Each focusable draws its ring, only while focused; the player keeps its own focus style. */
    @Test fun ringIsWiredPerComponentAndOnlyOnFocus() {
        assertTrue(common.contains("if (!focused) this else this.drawWithContent"))
        for (t in listOf("FocusTarget.Poster", "FocusTarget.Top10", "FocusTarget.Still", "FocusTarget.Avatar",
                "FocusTarget.Chip", "FocusTarget.Button", "FocusTarget.IconButton", "FocusTarget.NavRow")) assertTrue(t, tvApp.contains(t))
        // Primary Play: the ring comes with primaryPlay (TV and phone).
        assertTrue(Regex("fun Modifier\\.primaryPlay[\\s\\S]*?focusRing\\(focused, FocusTarget\\.Play").containsMatchIn(common))
        val phone = read("src/main/java/com/chitram/app/ui/phone/PhoneApp.kt", "app/src/main/java/com/chitram/app/ui/phone/PhoneApp.kt")
        // Search field and its chips: the pill ring on both surfaces (2026-12-25 search spec).
        assertTrue(phone.contains("FocusTarget.Chip"))
        assertFalse(player.contains("focusRing("))
        assertFalse("search top result is gone", (tvApp + phone).contains("FocusTarget.TopResult"))
    }

    /** Grids and chip rows leave room at the sides for the lift and the ring (their scroll box clips). */
    @Test fun sideRoomClearsTheLiftAndRing() {
        val poster = TvWeb.CARD_W * (TvWeb.CARD_SCALE - 1f) / 2f + TvWeb.RING_ROOM * TvWeb.CARD_SCALE
        assertTrue("grid side room $poster", TvWeb.FOCUS_PAD_X > poster)
        assertEquals(TvWeb.RING + TvWeb.RING_OFFSET, TvWeb.RING_ROOM, 0.001f)
        assertEquals(24f + TvWeb.RING_ROOM, TvWeb.FOCUS_PAD, 0.001f)
        assertFalse(tvApp.contains("contentPadding = PaddingValues(vertical = FOCUS_PAD, horizontal = 4.dp)"))
    }

    /** No focus-driven .border in ui/ (the ring is focusRing), and no tv-material focusedBorder with a stroke except the card hairline. */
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
