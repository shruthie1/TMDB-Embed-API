package com.chitram.app

import com.chitram.app.ui.common.SearchFocus
import com.chitram.app.ui.tv.railEntryIndex
import com.chitram.app.ui.tv.TvWeb
import com.chitram.app.ui.tv.SearchEntry
import com.chitram.app.ui.tv.searchEntry
import com.chitram.app.ui.tv.SearchTarget
import com.chitram.app.ui.tv.searchTarget
import com.chitram.app.ui.common.SearchFocusEvent
import java.io.File
import org.junit.Assert.*
import org.junit.Test

class TvSearchJourneyTest {
    @Test fun detailReturnsToParentTabRatherThanSearch() {
        assertEquals(1, railEntryIndex(-1, listOf(-1, 1)))
        assertEquals(0, railEntryIndex(-1, listOf(-1, 0, 1)))
        assertEquals(2, railEntryIndex(-1, listOf(-1, -1, 2, 1)))
        assertEquals(1, railEntryIndex(-1, listOf(-1)))
        assertEquals(0, railEntryIndex(0, listOf(1)))
    }
    @Test fun pendingHandoffSurvivesLoadingAndWindowReturnUntilCurrentCardIsPlaced() {
        assertFalse(SearchFocus.ready(true, "animal", "animal", true, 3, "animal", true))
        assertFalse(SearchFocus.ready(true, "animal", "ani", false, 3, "ani", true))
        assertFalse(SearchFocus.ready(true, "animal", "animal", false, 3, null, true))
        assertFalse(SearchFocus.ready(true, "animal", "animal", false, 3, "animal", false))
        assertTrue(SearchFocus.ready(true, "animal", "animal", false, 3, "animal", true))
        // Once focus acknowledges the intent, returning from a detail must not steal focus again.
        assertFalse(SearchFocus.ready(false, "animal", "animal", false, 3, "animal", true))
    }
    @Test fun emptyAndClearedQueriesNeverFocusOldResults() {
        assertFalse(SearchFocus.ready(true, "animal", "animal", false, 0, "animal", true))
        assertFalse(SearchFocus.ready(true, "", "animal", false, 3, "animal", true))
    }
    @Test fun gridPaddingClearsTheScaledPosterAndItsOuterRing() {
        val overflow = TvWeb.POSTER_H * (TvWeb.CARD_SCALE - 1f) / 2f +
            (TvWeb.RING + TvWeb.RING_OFFSET) * TvWeb.CARD_SCALE
        assertTrue("Scaled focus ring must stay below the results header", TvWeb.FOCUS_PAD > overflow)
    }

    @Test fun searchEntryPrefersNavigableContentAndNeverStaleResults() {
        assertEquals(SearchEntry.RECENT, searchEntry("", "", false, 0, false, 2, 12))
        assertEquals(SearchEntry.TRENDING, searchEntry("", "", false, 0, false, 0, 12))
        assertEquals(SearchEntry.RESULT, searchEntry("animal", "animal", false, 3, false, 2, 12))
        assertEquals(SearchEntry.FIELD, searchEntry("animal", "ani", false, 3, false, 2, 12))
        assertEquals(SearchEntry.FIELD, searchEntry("animal", "animal", true, 3, false, 2, 12))
        assertEquals(SearchEntry.RETRY, searchEntry("animal", "animal", false, 0, true, 2, 12))
        // Clear removes every chip: the entry falls to the trending grid, else the field.
        assertEquals(SearchEntry.TRENDING, searchEntry("", "", false, 0, false, 0, 12))
        assertEquals(SearchEntry.FIELD, searchEntry("", "", false, 0, false, 0, 0))
        // No results: the trending grid under the message.
        assertEquals(SearchEntry.TRENDING, searchEntry("zzqx", "zzqx", false, 0, false, 2, 12))
        assertEquals(SearchEntry.FIELD, searchEntry("zzqx", "zzqx", false, 0, false, 2, 0))
    }

    @Test fun partialSearchEntersUsableResultsAndEmptyFailureThenRetryRecovers() {
        assertEquals(SearchEntry.RESULT, searchEntry("animal", "animal", false, 3, true, 0, 0))
        assertEquals(SearchEntry.RETRY, searchEntry("animal", "old query", false, 3, true, 0, 0))
        assertEquals(SearchEntry.RETRY, searchEntry("animal", "animal", false, 0, true, 0, 0))
        assertEquals(SearchEntry.RESULT, searchEntry("animal", "animal", false, 4, false, 0, 0))
    }


    /** Back from a Trending now card lands on that card, also when recent searches show (idle and no results). */
    @Test fun backFromTrendingCardRestoresThatCard() {
        assertEquals(SearchTarget.OPENED, searchTarget(SearchEntry.RECENT, opened = true))
        assertEquals(SearchTarget.RECENT, searchTarget(SearchEntry.RECENT, opened = false))
        assertEquals(SearchTarget.OPENED, searchTarget(SearchEntry.TRENDING, opened = true))
        assertEquals(SearchTarget.FIRST_CARD, searchTarget(SearchEntry.TRENDING, opened = false))
        assertEquals(SearchTarget.OPENED, searchTarget(SearchEntry.RESULT, opened = true))
        assertEquals(SearchTarget.FIRST_RESULT, searchTarget(SearchEntry.RESULT, opened = false))
        assertEquals(SearchTarget.RETRY, searchTarget(SearchEntry.RETRY, opened = true))
        assertEquals(SearchTarget.FIELD, searchTarget(SearchEntry.FIELD, opened = true))
    }

    /** Focus on Try again keeps the pending move; pressing it asks for one. A good retry then lands on the results. */
    @Test fun successfulRetryMovesFocusToResults() {
        assertTrue(SearchFocus.pending(true, SearchFocusEvent.RETRY_FOCUSED))
        assertFalse(SearchFocus.pending(false, SearchFocusEvent.RETRY_FOCUSED))
        val afterPress = SearchFocus.pending(false, SearchFocusEvent.RETRY_PRESSED)
        assertTrue(afterPress)
        // Retry succeeds: the pending move fires on the new results.
        assertTrue(SearchFocus.ready(afterPress, "animal", "animal", false, 3, "animal", true))
        assertFalse(SearchFocus.pending(true, SearchFocusEvent.RESULT_FOCUSED))
        assertTrue(SearchFocus.pending(false, SearchFocusEvent.SUBMIT))
        assertFalse(SearchFocus.pending(true, SearchFocusEvent.TYPED))
        val tv = listOf("src/main/java/com/chitram/app/ui/tv/TvApp.kt", "app/src/main/java/com/chitram/app/ui/tv/TvApp.kt")
            .map(::File).first { it.exists() }.readText()
        val retry = tv.substringAfter("TvChip(\"Try again\"").substringBefore("\n")
        assertFalse("Retry focus must not cancel the pending move", retry.contains("toResults = false"))
        assertTrue(retry.contains("SearchFocusEvent.RETRY_PRESSED"))
    }


}
