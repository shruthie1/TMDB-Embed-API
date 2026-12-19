package com.chitram.app

import com.chitram.app.ui.common.SearchFocus
import com.chitram.app.ui.tv.railEntryIndex
import com.chitram.app.ui.tv.TvWeb
import com.chitram.app.ui.tv.SearchEntry
import com.chitram.app.ui.tv.searchEntry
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
        assertEquals(SearchEntry.RECENT, searchEntry("", "", false, 0, false, 2))
        assertEquals(SearchEntry.SUGGESTION, searchEntry("", "", false, 0, false, 0))
        assertEquals(SearchEntry.RESULT, searchEntry("animal", "animal", false, 3, false, 2))
        assertEquals(SearchEntry.FIELD, searchEntry("animal", "ani", false, 3, false, 2))
        assertEquals(SearchEntry.FIELD, searchEntry("animal", "animal", true, 3, false, 2))
        assertEquals(SearchEntry.RETRY, searchEntry("animal", "animal", false, 0, true, 2))
        // Clear removes the old chip and the fallback must now reach suggestions.
        assertEquals(SearchEntry.SUGGESTION, searchEntry("", "", false, 0, false, 0))
    }

    @Test fun partialSearchEntersUsableResultsAndEmptyFailureThenRetryRecovers() {
        assertEquals(SearchEntry.RESULT, searchEntry("animal", "animal", false, 3, true, 0))
        assertEquals(SearchEntry.RETRY, searchEntry("animal", "old query", false, 3, true, 0))
        assertEquals(SearchEntry.RETRY, searchEntry("animal", "animal", false, 0, true, 0))
        assertEquals(SearchEntry.RESULT, searchEntry("animal", "animal", false, 4, false, 0))
    }

}
