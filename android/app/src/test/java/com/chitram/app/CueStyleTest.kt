package com.chitram.app

import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import com.chitram.app.player.CueStyle
import com.chitram.app.player.CueStyle.Run
import com.chitram.app.player.CueStyle.StyleRange
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Caption look matched to the HubCloud player study
 * (docs/diagnostics/2026-12-19-hubcloud-player-study.md, section 3).
 */
class CueStyleTest {
    // Size: 2.66% of player height on TV, 4.2% on a phone.

    @Test fun tvSizeIsShareOfPlayerHeight() {
        assertEquals(14.364f, CueStyle.fontDp(540f, isTv = true), 0.001f)
        assertEquals(19.152f, CueStyle.fontDp(720f, isTv = true), 0.001f)
    }

    @Test fun phoneSizeIsShareOfPlayerHeight() {
        assertEquals(15.12f, CueStyle.fontDp(360f, isTv = false), 0.001f)
        assertEquals(17.262f, CueStyle.fontDp(411f, isTv = false), 0.001f)
    }

    @Test fun sizeClampsToFloorAndCeiling() {
        assertEquals(11f, CueStyle.fontDp(100f, isTv = true), 0f)
        assertEquals(13f, CueStyle.fontDp(100f, isTv = false), 0f)
        assertEquals(96f, CueStyle.fontDp(10_000f, isTv = true), 0f)
    }

    // Bottom: 8% of player height, rising above the controls while shown.

    @Test fun bottomIsEightPercentWithControlsHidden() {
        assertEquals(43.2f, CueStyle.bottomDp(540f, controlsDp = 0f), 0.001f)
    }

    @Test fun bottomClearsTheControlsWhileShown() {
        assertEquals(130f, CueStyle.bottomDp(360f, controlsDp = 118f), 0.001f)
    }

    @Test fun bottomNeverDropsBelowEightPercent() {
        assertEquals(80f, CueStyle.bottomDp(1000f, controlsDp = 20f), 0.001f)
    }

    // Italics survive: media3 hands over StyleSpan ranges, not plain text.

    @Test fun italicRangeBecomesItalicRun() {
        val runs = CueStyle.runs("Hello there friend", listOf(StyleRange(6, 11, italic = true, bold = false)))
        assertEquals(listOf(Run("Hello ", false, false), Run("there", true, false), Run(" friend", false, false)), runs)
    }

    @Test fun overlappingRangesCombine() {
        val runs = CueStyle.runs("abcd", listOf(StyleRange(0, 3, italic = true, bold = false), StyleRange(2, 4, italic = false, bold = true)))
        assertEquals(listOf(Run("ab", true, false), Run("c", true, true), Run("d", false, true)), runs)
    }

    @Test fun annotatedStringKeepsItalicAcrossLines() {
        val cue = CueStyle.runs("Keep rowing.\nDon't look back.", listOf(StyleRange(0, 29, italic = true, bold = false)))
        val text = CueStyle.annotate(CueStyle.lines(listOf(cue)))
        assertEquals("Keep rowing.\nDon't look back.", text.text)
        val italic = text.spanStyles.filter { it.item.fontStyle == FontStyle.Italic }
        assertEquals(text.text.length, italic.sumOf { it.end - it.start } + 1) // all but the joining newline
    }

    @Test fun boldBecomesBoldSpan() {
        val text = CueStyle.annotate(CueStyle.lines(listOf(CueStyle.runs("a b", listOf(StyleRange(2, 3, false, true))))))
        assertTrue(text.spanStyles.any { it.item.fontWeight == FontWeight.Bold && text.text.substring(it.start, it.end) == "b" })
    }

    @Test fun mojibakeIsRepairedPerRun() {
        val lines = CueStyle.lines(listOf(CueStyle.runs("â™Ş La la", emptyList())))
        assertEquals("♪ La la", CueStyle.annotate(lines).text)
    }

    // At most two lines, without losing words.

    @Test fun threeLinesFoldIntoTwo() {
        val cues = listOf(CueStyle.runs("one\ntwo", emptyList()), CueStyle.runs("three", listOf(StyleRange(0, 5, true, false))))
        val text = CueStyle.annotate(CueStyle.lines(cues))
        assertEquals("one\ntwo three", text.text)
        assertTrue(text.spanStyles.any { it.item.fontStyle == FontStyle.Italic && text.text.substring(it.start, it.end) == "three" })
    }

    @Test fun blankLinesAndEdgesAreTrimmed() {
        assertEquals("hi", CueStyle.annotate(CueStyle.lines(listOf(CueStyle.runs("  hi \n\n", emptyList())))).text)
        assertEquals("", CueStyle.annotate(CueStyle.lines(emptyList())).text)
    }

    // The edge: four shadows, three scaled with the text.

    @Test fun edgeIsFourShadowsScaledWithText() {
        val small = CueStyle.edge(fontPx = 20f, onePx = 1f)
        val big = CueStyle.edge(fontPx = 40f, onePx = 1f)
        assertEquals(4, small.size)
        for (i in 0..2) assertEquals(small[i].blurRadius * 2, big[i].blurRadius, 0.001f)
        assertEquals(small[3].blurRadius, big[3].blurRadius, 0f)
        assertEquals(0.6f, small[1].offset.x, 0.001f)
        assertEquals(-0.6f, small[2].offset.x, 0.001f)
    }
}
