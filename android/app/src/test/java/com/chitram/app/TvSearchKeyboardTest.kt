package com.chitram.app

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.chitram.app.ui.tv.openSearchField
import com.chitram.app.ui.tv.syncSearchField
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

/**
 * TV search keyboard (2026-12-19): the IME opened on an old query with the cursor
 * at 0, so it showed nothing before the cursor and Backspace deleted nothing.
 * The legacy BasicTextField(String) builds TextFieldValue(query) = selection 0
 * whenever TvSearch is recomposed fresh (Back from Detail) while SearchVm keeps
 * the query, and keeps the old selection when the text is set from outside.
 */
class TvSearchKeyboardTest {
    @Test fun legacyDefaultPutsCursorAtStart() {
        // The cause: what BasicTextField(String) remembers on a fresh composition.
        assertEquals(TextRange(0), TextFieldValue("animal").selection)
    }

    @Test fun freshScreenWithKeptQueryOpensWithCursorAtEnd() {
        // TvSearch left composition (Detail) and came back: no previous field state.
        val v = syncSearchField(null, "animal")
        assertEquals("animal", v.text)
        // Selecting the field opens the keyboard through openSearchField: cursor at the end.
        assertEquals(TextRange(6), openSearchField(v).selection)
    }

    @Test fun recentChipTextNeverCarriesAnOffsetPastTheOldLayout() {
        // Crash 2026-12-19: empty field (laid out for ""), recent chip "RRR", focus falls
        // to the field before it lays out "RRR". Compose reads the old layout at
        // selection end - 1, so any end > 0 throws offset(n) out of bounds [0, 0).
        for (q in listOf("RRR", "animal", "a")) {
            val v = syncSearchField(TextFieldValue(""), q)
            assertEquals(q, v.text)
            assertEquals(TextRange.Zero, v.selection)
            assertEquals(null, v.composition)
        }
        // Chip pressed again with a different kept query (the 2nd and 3rd press).
        assertEquals(TextRange.Zero, syncSearchField(TextFieldValue("RRR", TextRange(3)), "ramayana").selection)
        // Then the keyboard opens on the chip's text with the cursor at the end.
        assertEquals(TextRange(3), openSearchField(syncSearchField(TextFieldValue(""), "RRR")).selection)
    }

    @Test fun clearFromOutsideEmptiesTheField() {
        assertEquals(TextFieldValue("", TextRange(0)), syncSearchField(TextFieldValue("animal", TextRange(6)), ""))
        assertEquals(TextFieldValue("", TextRange(0)), syncSearchField(null, ""))
    }

    @Test fun ownEditsAreKept() {
        // The IME's own value (cursor mid-word, composition) must not be overwritten.
        val typing = TextFieldValue("anim", TextRange(2), composition = TextRange(0, 4))
        assertSame(typing, syncSearchField(typing, "anim"))
    }

    @Test fun reopeningTheKeyboardShowsTheOldQueryWithCursorAtEnd() {
        // Focus loss collapsed the selection at 0 (or the user moved it): re-open puts it at the end.
        val v = openSearchField(TextFieldValue("animal", TextRange(0)))
        assertEquals("animal", v.text)
        assertEquals(TextRange(6), v.selection)
        assertEquals(null, v.composition)
        // Backspace from there can reach every character.
        assertEquals(6, v.selection.start)
    }
}
