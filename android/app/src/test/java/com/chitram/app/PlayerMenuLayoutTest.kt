package com.chitram.app

import com.chitram.app.data.VideoFit
import com.chitram.app.ui.common.MenuTap
import com.chitram.app.ui.common.fitItems
import com.chitram.app.ui.common.menuTap
import com.chitram.app.ui.common.playerMenuLayout
import org.junit.Assert.*
import org.junit.Test

class PlayerMenuLayoutTest {
    @Test fun phonePlaybackGetsInsetRoundedPanelRatherThanOldFullHeightDrawer() {
        val p = playerMenuLayout(844f, 390f, false)
        assertFalse(p.bottomSheet)
        assertTrue(p.inset > 0)
        assertTrue(p.width < 844f / 2)
        assertTrue(p.height < 390f)
        assertTrue(p.width + 2 * p.inset <= 844f)
        assertTrue(p.height + 2 * p.inset <= 390f)
    }
    @Test fun portraitUsesBottomSheetAndRotationGetsLandscapePanel() {
        val p = playerMenuLayout(390f, 844f, false)
        assertTrue(p.bottomSheet)
        assertEquals(390f, p.width)
        assertTrue(p.height < 844f)
        val next = playerMenuLayout(844f, 390f, false)
        assertFalse(next.bottomSheet)
        assertTrue(next.inset > 0)
    }
    @Test fun tvRetainsEdgePanelAndSmallWindowsNeverOverflow() {
        val tv = playerMenuLayout(960f, 540f, true)
        assertFalse(tv.bottomSheet)
        assertEquals(540f, tv.height)
        assertEquals(0f, tv.inset)
        for ((w,h) in listOf(320f to 180f, 200f to 320f, 160f to 90f)) {
            val p = playerMenuLayout(w,h,false)
            assertTrue(p.width > 0 && p.height > 0)
            assertTrue(p.width + p.inset*2 <= w)
            assertTrue(p.height + p.inset*2 <= h)
        }
    }
    @Test fun tvFitRowsCheckCurrentAndApplyInPlace() {
        val rows = fitItems(VideoFit.Fit, autoAs = "width")
        // Same order and words as web Settings > Picture.
        assertEquals(listOf("Auto (full width)", "Fit width", "Fit whole", "Fill screen", "Stretch"), rows.map { it.label })
        assertEquals(listOf("fit:Fit"), rows.filter { it.selected }.map { it.key })
        assertTrue("the panel title already says Picture", rows.all { it.group.isEmpty() })
        assertEquals("Full width, sides never cut", rows[1].detail)
        assertEquals(MenuTap.Fit, menuTap(rows[1])) // pick: apply, sheet stays open
        assertEquals(MenuTap.Close, menuTap(rows[2])) // re-pick current: close (A2)
        // the default names what it is doing now
        val auto = fitItems(VideoFit.Auto, autoAs = "contain")
        assertEquals(listOf("fit:Auto"), auto.filter { it.selected }.map { it.key })
        assertEquals("Auto (whole picture)", auto[0].label)
        // before the frame size is known it says only "Auto", as web does
        assertEquals("Auto", fitItems(VideoFit.Auto, autoAs = "")[0].label)
        assertEquals("Auto", fitItems(VideoFit.Auto)[0].label)
    }
    @Test fun autoLabelIsPlainUntilTheFrameIsKnown() {
        val src = java.io.File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt").readText()
        assertTrue(src.contains("var autoAs by remember { mutableStateOf(\"\") }"))
        assertTrue(src.contains("val shown = if (vs.width > 0 && vs.height > 0) resolved else \"\""))
    }
    /** Below four quality rows the picture options were off screen (TV, 1.2.98): they get their own bar button. */
    @Test fun tvPictureOptionsHaveTheirOwnBarButtonAndLeaveTheQualitySheet() {
        val src = java.io.File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt").readText()
        assertTrue(src.contains("Menu.Quality -> vm.qualityItems()\n"))
        assertTrue(src.contains("Menu.Picture -> fitItems(fit, autoAs)\n"))
        assertTrue(Regex("""if \(isTv\) CtlButton\(fitGlyph, "Picture: .*anchor\(Menu\.Picture\).*onMenu\(Menu\.Picture\)""").containsMatchIn(src))
    }
    /** Same cases as web/test/qualityName.test.js. */
    @Test fun qualityNamesFollowTheWidthOfAWideFilm() {
        for ((size, name) in listOf(
            (1920 to 820) to "1080p", (1920 to 804) to "1080p", (1280 to 536) to "720p", (854 to 356) to "480p", (848 to 352) to "480p",
            (1920 to 1080) to "1080p", (1718 to 720) to "720p", (1440 to 1080) to "1080p", (3840 to 1600) to "2160p",
            (1000 to 420) to "420p", (0 to 820) to "820p", (720 to 1280) to "1280p", (1920 to 0) to "",
        )) assertEquals("$size", name, com.chitram.app.ui.common.qualityName(size.first, size.second))
    }
    /** No baked bars: the four modes keep the media3 resize-mode results (AutoFit.fitBox). */
    @Test fun fitBoxMatchesMedia3ResizeModesWithoutBars() {
        fun size(f: VideoFit, ratio: Double) = com.chitram.app.player.AutoFit.fitBox(
            com.chitram.app.player.AutoFit.modeOf(f), 960.0, 540.0, 1080.0 * ratio, 1080.0).raster.let { it.w to it.h }
        fun eq(want: Pair<Double, Double>, got: Pair<Double, Double>) { assertEquals(want.first, got.first, 0.01); assertEquals(want.second, got.second, 0.01) }
        val scope = 2.39 // CinemaScope on a 16:9 960x540 TV
        eq(960.0 to 960.0 / scope, size(VideoFit.Fit, scope)) // letterbox, nothing cropped
        eq(540.0 * scope to 540.0, size(VideoFit.Fill, scope)) // crops the sides
        eq(960.0 to 960.0 / scope, size(VideoFit.FitWidth, scope))
        eq(960.0 to 540.0, size(VideoFit.Stretch, scope))
        val tall = 4.0 / 3.0
        eq(540.0 * tall to 540.0, size(VideoFit.Fit, tall)) // pillarbox
        eq(960.0 to 720.0, size(VideoFit.FitWidth, tall)) // crops top and bottom
        eq(960.0 to 720.0, size(VideoFit.Fill, tall))
    }
    @Test fun priorityMenusStartAtTopAndTvSelectionFocusFollowsTheNextPick(){
        val rows=listOf(com.chitram.app.player.MenuItem("te","Telugu"),com.chitram.app.player.MenuItem("hi","Hindi",selected=true))
        assertEquals(0,com.chitram.app.ui.common.menuStartIndex(rows,true,0))
        assertEquals(1,com.chitram.app.ui.common.menuStartIndex(rows,true,1))
        assertEquals(1,com.chitram.app.ui.common.menuStartIndex(rows,false,0))
        assertEquals(0,com.chitram.app.ui.common.menuStartIndex(emptyList(),true,0))
    }

    @Test fun pendingPickDoesNotScrollToOldLanguageAndCommittedSelectionCanTakeFocus(){
        val old=listOf(com.chitram.app.player.MenuItem("te","Telugu"),com.chitram.app.player.MenuItem("hi","Hindi",selected=true))
        assertEquals(0,com.chitram.app.ui.common.menuStartIndex(old,true,0))
        assertFalse(com.chitram.app.ui.common.menuNeedsInitialScroll(true,0,false))
        assertEquals(1,com.chitram.app.ui.common.menuStartIndex(old,true,1))
        assertFalse("pending pick must not scroll to old Hindi",com.chitram.app.ui.common.menuNeedsInitialScroll(true,1,false))
        val committed=old.map{it.copy(selected=it.key=="te")}
        assertEquals(0,com.chitram.app.ui.common.menuStartIndex(committed,true,1))
        assertFalse(com.chitram.app.ui.common.menuNeedsInitialScroll(true,1,false))
        assertTrue(com.chitram.app.ui.common.menuNeedsInitialScroll(false,0,false))
        assertFalse(com.chitram.app.ui.common.menuNeedsInitialScroll(false,0,true))
    }

}
