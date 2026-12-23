package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.PlayPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Mirrors web/test/deadSources.test.js "a second row for a file that just failed". */
class SameFileFailoverTest {
    private fun src(id: String, url: String, langs: List<String> = listOf("Telugu"), q: String = "1080p", p: String = "multimovies") = Source(
        id = id, provider = p, label = "", url = url, progressive = false, quality = q,
        levels = emptyList(), languages = langs, selectableAudio = false, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = false,
    )
    private fun file(id: String, path: String, sig: Int, langs: List<String> = listOf("Telugu"), q: String = "1080p") =
        src(id, "https://vm.example/m3u8-proxy?url=https%3A%2F%2Fcdn.example%2F$path.mp4%3Fsign%3D$sig", langs, q)
    private val vidrift = src("v-0", "https://v.example/x.m3u8", emptyList(), p = "vidrift")

    @Test fun sameFileGoesLastAndIsNeverDropped() {
        val rows = listOf(file("m-0", "a", 1), file("m-1", "a", 2), file("m-2", "b", 1), vidrift)
        assertEquals(listOf("m-2", "v-0", "m-1"), PlayPolicy.ordered(rows, setOf("m-0"), "Telugu", null).map { it.id })
        assertEquals("nothing dead: list order", listOf("m-0", "m-1", "m-2", "v-0"), PlayPolicy.ordered(rows, emptySet(), "Telugu", null).map { it.id })
    }

    /** 2026-12-23: the Telugu twin sat behind a Hindi row, so a relay failure changed the language. */
    @Test fun sameFileIsStillTriedBeforeAnotherLanguage() {
        val rows = listOf(file("m-0", "a", 1), file("h-0", "c", 1, listOf("Hindi")), file("m-1", "a", 2))
        assertEquals(listOf("m-1", "h-0"), PlayPolicy.ordered(rows, setOf("m-0"), "Telugu", null).map { it.id })
    }

    @Test fun anotherLanguageOrQualityIsNotTheFailedRow() {
        val te = file("m-3", "a", 3)
        assertEquals("m-3", PlayPolicy.nextAlive(listOf(file("m-0", "a", 1, listOf("Hindi")), te, vidrift), setOf("m-0"), "Telugu", null)?.id)
        assertNotEquals(PlayPolicy.fileKey(te), PlayPolicy.fileKey(file("q", "a", 1, q = "720p")))
    }

    @Test fun urlsThatDoNotNameTheFileHaveNoKey() {
        for (u in listOf("https://vm.example/castle-demux/master.m3u8?job=1", "/api/x.m3u8?id=1", "https://p.example/m/TOKEN", ""))
            assertNull(u, PlayPolicy.fileKey(src("x", u)))
    }
}
