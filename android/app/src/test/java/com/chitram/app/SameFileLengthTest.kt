package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawStream
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.StartRace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Fire TV 1.2.98 (2026-12-25, Leo 949229): the ?full=1 answer marked the VidBolt file
 * api.vidbolt.cymru/.../949229/v/main/master.m3u8 as 6407 s and lengthSuspect, but the
 * device had the same file, so the VM row was folded into the device row with its
 * languages only (`[lang] full follow-up languages updated on multimovies`). The length
 * facts were lost and the device row kept its place. A same-file merge now carries the
 * server's durationSec and lengthSuspect too. Nothing is dropped; the row stays pickable.
 */
class SameFileLengthTest {
    private val codecs = CodecSupport { _, _ -> true }
    private val inner = "https://api.vidbolt.cymru/p/olmAlhoqQEXAwMPyiT4eEy/d/03/movies/29/949229/v/main/master.m3u8"
    private val proxied = "http://127.0.0.1:18943/m3u8-proxy?url=" + java.net.URLEncoder.encode(inner, "UTF-8")

    private fun device(id: String, provider: String, url: String, langs: List<String>) =
        Source(id, provider, provider, url, false, "1080p", emptyList(), langs, false, false, emptyList(), null, null, false, onDevice = provider)

    private fun vm(id: String, provider: String, url: String, langs: List<String>, sec: Double?, suspect: Boolean) =
        Source(id, provider, provider, url, false, "1080p", emptyList(), langs, false, false, emptyList(), null, null, false,
            durationSec = sec, lengthSuspect = suspect)

    @Test fun vmAnswerGivesTheDeviceRowItsLength() {
        val shown = listOf(device("mm", "multimovies", inner, listOf("Telugu")), device("ct", "CastleTV", "https://img1.hscow.com/hls_mps/245068578/720/index_287.m3u8", listOf("Telugu")))
        val d = StartRace.dropVmDupes(shown, listOf(vm("v1", "multimovies", proxied, listOf("Telugu"), 6407.3, true)))
        val mm = d.shown.first { it.id == "mm" }
        assertEquals("one row, the device one", 2, d.shown.size)
        assertEquals(6407.3, mm.durationSec!!, 0.01)
        assertTrue("server mark kept", mm.lengthSuspect)
        assertEquals("the right-length row of the language goes first", listOf("ct", "mm"), PlayPolicy.ordered(d.shown, emptySet(), "Telugu", null).map { it.id })
    }

    @Test fun fullAnswerGivesTheShownRowItsLength() {
        val shown = listOf(device("mm", "multimovies", inner, listOf("Telugu")), device("ct", "CastleTV", "https://img1.hscow.com/hls_mps/245068578/720/index_287.m3u8", listOf("Telugu")))
        val more = StreamsResponse(success = true, streams = listOf(
            RawStream(url = proxied, provider = "multimovies", quality = "1080p", languages = listOf("Telugu"), durationSec = 6407.3, lengthSuspect = true),
        ))
        val (list, _) = Ranking.mergeMoreLanguages(shown, more, "Telugu", codecs)
        assertEquals("absorbed, not added", 2, list.size)
        val mm = list.first { it.id == "mm" }
        assertEquals(6407.3, mm.durationSec!!, 0.01)
        assertTrue(mm.lengthSuspect)
        assertEquals("re-ranked: still listed, after the right-length row", listOf("ct", "mm"), list.map { it.id })
    }

    @Test fun aLengthTheDeviceMeasuredIsNotReplaced() {
        val own = device("mm", "multimovies", inner, listOf("Telugu")).copy(durationSec = 9690.0)
        val d = StartRace.dropVmDupes(listOf(own), listOf(vm("v1", "multimovies", proxied, listOf("Telugu"), 6407.3, false)))
        assertEquals(9690.0, d.shown.single().durationSec!!, 0.01)
    }

    /** Review A: the device measured a full-length copy; the server's suspect mark for a short measure is not taken. */
    @Test fun aRightLengthDeviceRowIsNotMarkedByAShortServerLength() {
        val own = device("mm", "multimovies", inner, listOf("Telugu")).copy(durationSec = 9690.0)
        val d = StartRace.dropVmDupes(listOf(own), listOf(vm("v1", "multimovies", proxied, listOf("Telugu"), 6407.3, true)), runtimeMin = 163)
        assertFalse(d.shown.single().lengthSuspect)
        val more = StreamsResponse(success = true, streams = listOf(
            RawStream(url = proxied, provider = "multimovies", quality = "1080p", languages = listOf("Telugu"), durationSec = 6407.3, lengthSuspect = true),
        ))
        assertFalse(Ranking.mergeMoreLanguages(listOf(own), more, "Telugu", codecs, runtimeMin = 163).first.single().lengthSuspect)
    }

    /** Review A: every other case keeps the mark (namesake language, unknown lengths, unknown runtime). */
    @Test fun theServerMarkIsKeptWhenTheDeviceCannotProveFullLength() {
        val full = device("mm", "multimovies", inner, listOf("Telugu")).copy(durationSec = 9690.0)
        val bare = device("mm", "multimovies", inner, listOf("Telugu"))
        fun mark(target: Source, sec: Double?, runtime: Int?) =
            StartRace.dropVmDupes(listOf(target), listOf(vm("v1", "multimovies", proxied, listOf("Telugu"), sec, true)), runtimeMin = runtime).shown.single().lengthSuspect
        assertTrue("server length unknown (namesake language mark)", mark(full, null, 163))
        assertTrue("server length also full: the mark is about something else", mark(full, 9688.0, 163))
        assertTrue("device length unknown", mark(bare, 6407.3, 163))
        assertTrue("runtime unknown", mark(full, 6407.3, null))
        assertTrue("device copy short too", mark(full.copy(durationSec = 6400.0), 6407.3, 163))
    }

    /** Review B: two device rows of one file both get the server facts (mergeMoreLanguages does the same). */
    @Test fun everyDeviceRowOfTheFileGetsTheFacts() {
        val a = device("mm1", "multimovies", inner, listOf("Telugu"))
        val b = device("mm2", "multimovies", inner, listOf("Telugu"))
        val d = StartRace.dropVmDupes(listOf(a, b), listOf(vm("v1", "multimovies", proxied, listOf("Telugu"), 6407.3, true)))
        assertEquals(listOf(true, true), d.shown.map { it.lengthSuspect })
        assertEquals(listOf(6407.3, 6407.3), d.shown.map { it.durationSec })
    }
}
