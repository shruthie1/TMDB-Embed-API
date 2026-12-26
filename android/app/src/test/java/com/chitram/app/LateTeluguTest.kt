package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.LastPlayed
import com.chitram.app.player.LateTelugu
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 656908 (2026-12-19): the first answer held a Russian InsertUnit row and Hindi rows;
 * the Telugu rows came with the full follow-up and the Russian row kept playing.
 */
class LateTeluguTest {
    private fun row(id: String, provider: String, vararg langs: String, selectable: Boolean = false, unsupported: Boolean = false) = Source(
        id = id, provider = provider, label = provider, url = "https://cdn/$id.m3u8", progressive = false, quality = "1080p",
        levels = emptyList(), languages = langs.toList(), selectableAudio = selectable, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = unsupported)

    private val ru = row("iu", "insertunit", "Russian")
    private val hi = row("vo", "vidout", "Hindi")
    private val hc = row("hc", "hubcloud", "Telugu", "Hindi", selectable = true)
    private val mm = row("mm", "multimovies", "Telugu")
    private val full = listOf(hc, mm, ru, hi)

    @Test fun switchesOnceFromRussianToTheFirstTeluguRow() {
        assertEquals("hc", LateTelugu.target(full, ru, 12_000, "Telugu", used = false, viewerChose = false)?.id)
        assertEquals("[lang] late Telugu row hubcloud: switching once from insertunit at 12s", LateTelugu.line(ru, hc, 12_000, "Telugu"))
    }

    @Test fun neverWithoutATeluguRowAfterTheWindowTwiceOrAfterAHandChoice() {
        assertNull(LateTelugu.target(listOf(ru, hi), ru, 1_000, "Telugu", used = false, viewerChose = false))
        assertNull(LateTelugu.target(full, ru, LateTelugu.WINDOW_MS, "Telugu", used = false, viewerChose = false))
        assertNull(LateTelugu.target(full, ru, 1_000, "Telugu", used = true, viewerChose = false))
        assertNull(LateTelugu.target(full, ru, 1_000, "Telugu", used = false, viewerChose = true))
    }

    @Test fun neverLeavesATeluguOrUntaggedRowAndSkipsFailedOrUndecodableRows() {
        assertNull(LateTelugu.target(full, mm, 1_000, "Telugu", used = false, viewerChose = false))
        val untagged = row("x", "vaplayer")
        assertNull(LateTelugu.target(full + untagged, untagged, 1_000, "Telugu", used = false, viewerChose = false))
        assertEquals("mm", LateTelugu.target(full, ru, 1_000, "Telugu", used = false, viewerChose = false, failed = setOf("hc"))?.id)
        val bad = listOf(row("hc", "hubcloud", "Telugu", unsupported = true), mm, ru)
        assertEquals("mm", LateTelugu.target(bad, ru, 1_000, "Telugu", used = false, viewerChose = false)?.id)
    }

    @Test fun aRowWithoutTeluguIsRememberedOnlyWhenPickedByHand() {
        assertFalse(LastPlayed.remembers(ru, "Telugu", manual = false))
        assertTrue(LastPlayed.remembers(ru, "Telugu", manual = true))
        assertTrue(LastPlayed.remembers(mm, "Telugu", manual = false))
        assertTrue(LastPlayed.remembers(row("x", "vaplayer"), "Telugu", manual = false))
    }

    @Test fun playerVmWiresTheSwitchAfterEveryLateMerge() {
        val src = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        assertEquals(3, Regex("""lateSwitch\(r, preferred\)""").findAll(src).count())
        // "alt": another copy of the playing language (PlayerHangTest) is a viewer choice too.
        assertTrue(src.contains("if (p[0] in setOf(\"add\", \"lang\", \"src\", \"pair\", \"trk\", \"alt\")) viewerChose = true"))
        assertTrue(src.contains("LastPlayed.remembers(row,"))
    }
}
