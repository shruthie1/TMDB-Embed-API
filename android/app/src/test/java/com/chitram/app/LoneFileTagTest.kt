package com.chitram.app

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.Tracks
import com.chitram.app.data.DeviceEvents
import com.chitram.app.player.PlayerVm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * VidBolt movie/1322273, 2026-12-30: an unlisted row whose muxed file has one AAC track
 * tagged "eng" played Telugu speech (language id te 0.922 and 0.998 on two clips). The app
 * read the tag as heard English, sent langOk=false and relabelled the row English; the web
 * keeps the row Unknown (useHls lists no muxed track under two) and sends no prefOk.
 * One file tag alone, on a row with no listed language, is no proof of another language.
 */
class LoneFileTagTest {
    private fun group(vararg langs: String?): Tracks.Group {
        val formats = langs.map { Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage(it).build() }.toTypedArray()
        return Tracks.Group(TrackGroup(*formats), false, IntArray(formats.size) { C.FORMAT_HANDLED }, BooleanArray(formats.size))
    }

    @Test fun unlistedRowWithOneEngTagIsNotProvenOther() {
        assertTrue(PlayerVm.loneTagUnproven(listed = emptyList(), master = emptyList(), audio = listOf(group("eng")), want = "Telugu"))
    }

    @Test fun unlistedRowWithOneTeluguTagStillCounts() {
        val audio = listOf(group("tel"))
        assertFalse(PlayerVm.loneTagUnproven(emptyList(), emptyList(), audio, "Telugu"))
        assertEquals(true, DeviceEvents.langOk("Telugu", PlayerVm.fileLanguages(audio, tagsOnly = false)))
    }

    @Test fun unlistedRowWithTwoTracksKeepsItsTags() {
        assertFalse(PlayerVm.loneTagUnproven(emptyList(), emptyList(), listOf(group("eng", "hin")), "Telugu"))
        assertFalse("two groups of one track each are two tracks", PlayerVm.loneTagUnproven(emptyList(), emptyList(), listOf(group("eng"), group("hin")), "Telugu"))
    }

    @Test fun listedTeluguRowWithOneEngTagKeepsTodaysRule() {
        assertFalse(PlayerVm.loneTagUnproven(listOf("Telugu"), emptyList(), listOf(group("eng")), "Telugu"))
    }

    @Test fun masterThatNamesLanguagesKeepsItsTags() {
        assertFalse(PlayerVm.loneTagUnproven(emptyList(), listOf("English", "Hindi"), listOf(group("eng")), "Telugu"))
    }

    @Test fun untaggedSingleTrackIsAlreadyUnknown() {
        assertFalse(PlayerVm.loneTagUnproven(emptyList(), emptyList(), listOf(group(null)), "Telugu"))
    }

    /** The guard sits in recordAudio before the row is relabelled and before fileAudio feeds report(). */
    @Test fun recordAudioUsesTheGuardBeforeRelabelling() {
        val vm = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        val record = vm.substringAfter("private fun recordAudio(t: Tracks)").substringBefore("private fun ")
        val guard = record.indexOf("loneTagUnproven(")
        assertTrue("recordAudio calls loneTagUnproven", guard >= 0)
        assertTrue("guard runs before the row is relabelled", guard < record.indexOf("current = source.copy(languages = known"))
        assertTrue("fileAudio is not filled from the lone tag", guard < record.indexOf("fileAudio[source.id] = fileLanguages("))
    }
}
