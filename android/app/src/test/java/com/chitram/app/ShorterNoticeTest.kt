package com.chitram.app

import com.chitram.app.player.PlayPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ShorterNoticeTest {
    private val note = PlayPolicy.shorterNote(138, 5_965_000)

    @Test fun theShorterVersionNoteStaysFourSecondsAsOnWeb() {
        assertEquals(4_000L, PlayPolicy.SHORTER_NOTE_MS) // web lib/player/notice.js NOTICE_MS
        assertFalse(PlayPolicy.noticeMayClear(note, shownMs = 1_000))
        assertFalse(PlayPolicy.noticeMayClear(note, shownMs = 3_999))
        assertTrue(PlayPolicy.noticeMayClear(note, shownMs = 4_000))
    }

    @Test fun otherNoticesStillClearOnceThePictureMoves() {
        assertTrue(PlayPolicy.noticeMayClear("Trying CastleTV on the same source", shownMs = 0))
        assertTrue(PlayPolicy.noticeMayClear("Buffering…", shownMs = 0))
    }

    /** PlayerVm writes no per-row state after a call that already started the next row. */
    @Test fun nothingIsMarkedDoneAfterLeavingForAnotherRow() {
        val vm = listOf(File("src/main/java/com/chitram/app/player/PlayerVm.kt"), File("app/src/main/java/com/chitram/app/player/PlayerVm.kt")).first { it.exists() }.readText()
        val after = Regex("""leaveShorter\([^)]*\)\)\s*\{?\s*(runtimeDone|judged|landed|okPlayedMs|deliveredThisPlay)\s*=""")
        assertFalse(after.find(vm)?.value ?: "", after.containsMatchIn(vm))
    }
}
