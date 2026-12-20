package com.chitram.app

import com.chitram.app.player.ThumbVtt
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Seek preview size (docs/api/thumbnails.md). Live O.M 2026-12-20: 238x132
 * tiles in a 2400x2412 sprite. The box keeps the tile's own aspect and is
 * never squeezed into the 28/32 dp seek bar it sits above.
 */
class SeekPreviewSizeTest {
    private fun cue(w: Int, h: Int) = ThumbVtt.Cue(0, 60_000, "https://x/s.jpg", 1, 1, w, h)

    @Test fun boxKeepsTheTileAspectOnPhoneAndTv() {
        val phone = ThumbVtt.previewDp(cue(238, 132), isTv = false)!!
        assertEquals(140f, phone.first, 0f)
        assertEquals(140f * 132 / 238, phone.second, 0.01f)
        val tv = ThumbVtt.previewDp(cue(238, 132), isTv = true)!!
        assertEquals(240f, tv.first, 0f)
        assertEquals(238f / 132, tv.first / tv.second, 0.001f)
        // A 4:3 source stays 4:3, a scope film stays wide: the tile decides.
        val fourThree = ThumbVtt.previewDp(cue(120, 90), isTv = false)!!
        assertEquals(4f / 3, fourThree.first / fourThree.second, 0.001f)
        assertNull(ThumbVtt.previewDp(cue(0, 0), isTv = false))
        assertNull(ThumbVtt.previewDp(null, isTv = true))
    }

    // The preview lives in the bar's BoxWithConstraints (height 28/32 dp). A plain
    // Column there is capped at that height, so the 78 dp tile was measured at
    // 32 dp and FillBounds stretched it to 140x32 (4.4:1), with no room for the time.
    @Test fun previewColumnIsNotCappedByTheBarHeight() {
        val src = File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt").readText()
        val body = src.substringAfter("private fun SeekPreview(").substringBefore("\n}\n")
        assertTrue("SeekPreview sizes from ThumbVtt.previewDp", "ThumbVtt.previewDp(" in body)
        assertTrue("the Column takes its full height: requiredHeight(total)", ".requiredHeight(total)" in body)
    }
}
