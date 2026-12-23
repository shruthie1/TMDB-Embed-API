package com.chitram.app

import com.chitram.app.data.SubtitleRef
import com.chitram.app.player.OpenSubs
import com.chitram.app.player.RowSubs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The playing row's own subtitles (row.subtitles). Before: the first 12 in upstream
 * order (PlayerVm `.take(12)`), so Telugu late in an alphabetic list was cut
 * (Vidrift RRR 579974: 69 files). Now: Telugu then English (OpenSubs owner rule),
 * at most [RowSubs.PER_LANGUAGE] each, chosen before the cap. Web twin: web/lib/rowSubtitles.js.
 */
class RowSubsTest {
    private val many: List<SubtitleRef> =
        listOf("Arabic", "Bengali", "Chinese", "Croatian", "Czech", "Danish", "Dutch").mapIndexed { i, l -> SubtitleRef("https://h/$i.vtt", l) } +
            (0 until 14).map { SubtitleRef("https://h/en$it.vtt", "English", label = if (it == 0) "English" else "English ${it + 1}") } +
            listOf("French", "German", "Hindi", "Tamil").mapIndexed { i, l -> SubtitleRef("https://h/x$i.vtt", l) } +
            SubtitleRef("https://h/te.vtt", "Telugu")

    @Test fun `Telugu last of 26 is kept and comes first`() {
        val out = RowSubs.pick(many)
        assertEquals(listOf("Telugu · server", "English · server", "English · server 2", "English · server 3"), out.map { it.label })
        assertEquals("https://h/te.vtt", out[0].url)
        assertEquals("te", out[0].lang)
    }

    @Test fun `only Telugu and English`() {
        assertTrue(RowSubs.pick(many).all { it.lang == "te" || it.lang == "en" })
    }

    @Test fun `codes and vidrock labels`() {
        assertEquals("te", RowSubs.language(SubtitleRef("u", "tel")))
        assertEquals("en", RowSubs.language(SubtitleRef("u", "en-US")))
        assertEquals("en", RowSubs.language(SubtitleRef("u", "English2")))
        assertEquals("en", RowSubs.language(SubtitleRef("u", "Subtitle 3", label = "English Hi4")))
        assertNull(RowSubs.language(SubtitleRef("u", "Tamil")))
    }

    @Test fun `no url twice, no relative url, no forced file, no playlist`() {
        val out = RowSubs.pick(listOf(
            SubtitleRef("https://h/a.vtt", "English"),
            SubtitleRef("https://h/a.vtt", "English"),
            SubtitleRef("/rel.vtt", "English"),
            SubtitleRef("https://h/f.vtt", "English", label = "English - English (forced)"),
            SubtitleRef("https://h/p.m3u8", "English"),
            SubtitleRef("https://h/b.srt", "eng"),
        ))
        assertEquals(listOf("https://h/a.vtt", "https://h/b.srt"), out.map { it.url })
        assertEquals(listOf("text/vtt", "application/x-subrip"), out.map { it.mime })
    }

    @Test fun `menu order - Telugu first (catalogue then row), then English`() {
        val cat = listOf(OpenSubs.Track("os-te", "te", "Telugu"), OpenSubs.Track("os-en", "en", "English"))
        val merged = RowSubs.merge(cat, RowSubs.pick(many))
        assertEquals(listOf("os-te", "https://h/te.vtt", "os-en", "https://h/en0.vtt", "https://h/en1.vtt", "https://h/en2.vtt"), merged.map { it.url })
    }

    @Test fun `a checked catalogue file starts before an unchecked server file`() {
        val row = RowSubs.pick(many)
        val en = listOf(OpenSubs.Track("os-en", "en", "English"))
        val merged = RowSubs.merge(en, row)
        assertEquals("https://h/te.vtt", merged[0].url)
        assertEquals("os-en", merged[RowSubs.startIndex(merged, en)].url)
        val te = listOf(OpenSubs.Track("os-te", "te", "Telugu")) + en
        val both = RowSubs.merge(te, row)
        assertEquals("os-te", both[RowSubs.startIndex(both, te)].url)
        assertEquals(0, RowSubs.startIndex(row, emptyList()))
    }

    @Test fun `PlayerVm uses the language pick, not the first 12`() {
        val src = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue(!src.contains("sideloadable(s.subtitles).take(12)"))
        assertTrue(src.contains("RowSubs.pick(s.subtitles)"))
        assertTrue(src.contains("RowSubs.startIndex(allSubs, subs)"))
    }
}
