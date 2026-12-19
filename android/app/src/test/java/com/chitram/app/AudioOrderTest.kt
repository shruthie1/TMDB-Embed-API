package com.chitram.app

import com.chitram.app.data.Ranking
import com.chitram.app.player.AudioChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 2026-12-20, web vidout row (hi DEFAULT, ta) with langs te,ta,hi: only the
 * first language was matched, then the manifest DEFAULT played Hindi. The whole
 * order is walked; the DEFAULT stands only when nothing in it matches.
 */
class AudioOrderTest {
    private data class T(val language: String?, val label: String?)
    private val hindi = T("hi", "Hindi")
    private val tamil = T("ta", "Tamil")
    private fun first(order: List<String>, tracks: List<T>) =
        AudioChoice.firstInOrder(order, tracks) { t, want -> Ranking.trackMatches(t.language, t.label, want) }

    @Test fun noTeluguPlaysTheNextPreferredLanguageNotTheDefault() {
        assertEquals(listOf(tamil), first(listOf("Telugu", "Tamil", "Hindi"), listOf(hindi, tamil)))
    }

    @Test fun orderDecidesNotManifestOrder() {
        assertEquals(listOf(hindi), first(listOf("Telugu", "Hindi", "Tamil"), listOf(tamil, hindi)))
    }

    @Test fun nothingMatchesLeavesTheDefault() {
        assertEquals(emptyList<T>(), first(listOf("Telugu", "Kannada"), listOf(hindi, tamil)))
    }

    @Test fun everyTrackOfTheWinningLanguageIsKeptForTheChannelChoice() {
        val ta51 = T("ta", "Tamil 5.1")
        assertEquals(listOf(tamil, ta51), first(listOf("Telugu", "Tamil"), listOf(hindi, tamil, ta51)))
    }

    @Test fun noLanguagesChosenMeansTeluguFirstThenTheRest() {
        assertEquals(listOf("Telugu", "Tamil", "Hindi", "Malayalam", "Kannada"), AudioChoice.order("Telugu", emptyList()))
    }

    @Test fun chosenLanguagesKeepTheViewerOrder() {
        assertEquals(listOf("Tamil", "Hindi"), AudioChoice.order("Tamil", listOf("ta", "hi")))
        assertEquals(listOf("Telugu", "Tamil", "Hindi"), AudioChoice.order("Telugu", listOf("te", "ta", "hi")))
    }

    @Test fun aPickInThePlayerLeadsWithoutRepeats() {
        assertEquals(listOf("Hindi", "Telugu", "Tamil"), AudioChoice.order("Hindi", listOf("te", "ta", "hi")))
    }

    @Test fun muxedRowSwapsInTheFirstOrderedLanguageItCarries() {
        assertEquals("Tamil", AudioChoice.firstCarried(listOf("Telugu", "Tamil", "Hindi"), listOf("Hindi", "Tamil")))
        assertNull(AudioChoice.firstCarried(listOf("Telugu"), listOf("Hindi", "Tamil")))
    }
}
