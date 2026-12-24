package com.chitram.app

import androidx.media3.common.C
import androidx.media3.common.text.Cue
import androidx.media3.extractor.text.CuesWithTiming
import com.chitram.app.player.ExternalSubs
import com.chitram.app.player.OpenSubs
import com.chitram.app.player.PlayerVm
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlinx.coroutines.launch
import java.io.File

/**
 * Phone trace 2026-12-24 (Vikram, vidrift): video and audio were loaded 7.4 s after
 * the tap, the first frame came at 12.1 s. media3 prepares the item only when every
 * attached subtitle file has opened, and embed.vidrift.in/api/subtitles answered in
 * 8.4 s. Subtitles were off. Sideloaded files now never ride on the media item.
 */
class ExternalSubsTest {
    private val te = OpenSubs.Track("https://subs.example/te.srt", "te", "Telugu", "application/x-subrip")
    private val en = OpenSubs.Track("https://subs.example/en.vtt", "en", "English", "text/vtt")
    private fun line(from: Long, to: Long, text: String) = ExternalSubs.Line(from * 1000, to * 1000, listOf(text))

    @Test fun `lines on screen at a position - start inclusive, end exclusive, overlaps merged in order`() {
        val ls = listOf(line(1_000, 3_000, "a"), line(2_000, 4_000, "b"), line(5_000, 6_000, "c"))
        assertEquals(emptyList<CharSequence?>(), ExternalSubs.at(ls, 999_000))
        assertEquals(listOf("a"), ExternalSubs.at(ls, 1_000_000))
        assertEquals(listOf("a", "b"), ExternalSubs.at(ls, 2_500_000))
        assertEquals(listOf("b"), ExternalSubs.at(ls, 3_000_000))
        assertEquals(emptyList<CharSequence?>(), ExternalSubs.at(ls, 4_500_000))
        assertEquals(listOf("c"), ExternalSubs.at(ls, 5_000_000))
    }

    @Test fun `parser output - a cue with no duration lasts until the next one starts`() {
        val c = { t: String -> listOf(Cue.Builder().setText(t).build()) }
        val ls = ExternalSubs.lines(listOf(CuesWithTiming(c("b"), 4_000_000, C.TIME_UNSET), CuesWithTiming(c("a"), 1_000_000, 2_000_000)))
        assertEquals(listOf(1_000_000L, 4_000_000L), ls.map { it.startUs })
        assertEquals(3_000_000L, ls[0].endUs)
        assertEquals(Long.MAX_VALUE, ls[1].endUs)
    }

    @Test fun `off - nothing chosen, nothing to draw, nothing to fetch`() {
        val x = ExternalSubs()
        x.reset(listOf(te, en), start = null)
        assertNull(x.track())
        assertNull(x.textsAt(2_000_000))
        assertEquals("every track stays listed", listOf("Telugu", "English"), x.tracks.map { it.label })
    }

    @Test fun `on - no lines until the file lands, then the line at the current position at once`() {
        val x = ExternalSubs()
        x.reset(listOf(te, en), start = 0)
        assertEquals(te, x.track())
        assertNull("not landed: nothing drawn, nothing waits", x.textsAt(2_000_000))
        x.put(te.url, listOf(line(1_000, 3_000, "late")))
        assertEquals(listOf("late"), x.textsAt(2_000_000))
        // Viewer turns English on: its own file, Telugu's is kept for this title.
        x.select(1)
        assertNull(x.textsAt(2_000_000))
        assertTrue(x.has(te.url))
        x.select(null)
        assertNull(x.track())
    }

    @Test fun `next play keeps a file only while the new list still has it`() {
        val x = ExternalSubs()
        x.reset(listOf(te, en), start = 0)
        x.put(te.url, listOf(line(0, 1_000, "x")))
        x.reset(listOf(te), start = 0) // failover to another row, same catalogue file
        assertTrue(x.has(te.url))
        x.reset(listOf(en), start = 0) // next episode
        assertFalse(x.has(te.url))
        assertNull(ExternalSubs().apply { reset(listOf(te), start = 5) }.track())
    }

    @Test fun `a failed file gives no lines and an exception the player never sees`() {
        val srv = MockWebServer()
        srv.enqueue(MockResponse().setResponseCode(404))
        srv.start()
        try {
            val t = OpenSubs.Track(srv.url("/x.srt").toString(), "te", "Telugu", null)
            val r = runCatching { ExternalSubs.fetch(OkHttpClient(), t) }
            assertTrue(r.isFailure)
        } finally { srv.shutdown() }
    }

    @Test fun `menu - sideloaded tracks listed after in-stream ones, Off only when nothing is on`() {
        val none = PlayerVm.subtitleMenu(emptyList(), disabled = true, ext = listOf("Telugu", "English"), extOn = null)
        assertEquals(listOf("sub:off", "sub:x:0", "sub:x:1"), none.map { it.key })
        assertEquals(listOf("Off", "Telugu", "English"), none.map { it.label })
        assertEquals(listOf(true, false, false), none.map { it.selected })
        val on = PlayerVm.subtitleMenu(emptyList(), disabled = true, ext = listOf("Telugu", "English"), extOn = 1)
        assertEquals(listOf(false, false, true), on.map { it.selected })
    }

    @Test fun `PlayerVm never puts subtitle files on the media item`() {
        val src = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertFalse(src.contains("setSubtitleConfigurations("))
        assertFalse(src.contains("SubtitleConfiguration.Builder"))
        assertTrue(src.contains("extSubs.reset(allSubs, startSub)"))
        // The caption overlay is fed by the file while one is chosen, not by media3's empty cue list.
        assertTrue(src.contains("if (extSubs.track() == null) cues = CueStyle.fromCues("))
    }

    private val te2 = OpenSubs.Track("https://os.example/te.srt", "te", "Telugu", "application/x-subrip")

    @Test fun `late list, no viewer pick - the start track is applied and the change is reported`() {
        val x = ExternalSubs()
        x.reset(listOf(en), null)                     // subtitles on, only the row's English at play
        assertTrue(x.relist(listOf(te2, en), 0))      // Telugu-first start track from the late list
        assertEquals(te2, x.track())
        assertFalse(x.relist(listOf(te2, en), 0))     // same again: nothing to redo
        val off = ExternalSubs()
        off.reset(listOf(en), null)
        assertFalse(off.relist(listOf(te2, en), null)) // subtitles off: nothing chosen, nothing to fetch
        assertNull(off.track())
    }

    @Test fun `late list never overrides a viewer pick - file kept by url, off and in-stream picks stay`() {
        val x = ExternalSubs()
        x.reset(listOf(en), null)
        x.pick(0)                                     // viewer chose English
        assertFalse(x.relist(listOf(te2, en), 0))
        assertEquals(en, x.track())
        assertEquals(1, x.selected)                   // menu index follows the new list
        val o = ExternalSubs()
        o.reset(listOf(en), 0)
        o.pick(null)                                  // viewer turned subtitles off (or chose an in-stream track)
        assertTrue(o.relist(listOf(te2, en), 0).not())
        assertNull(o.track())
        o.reset(listOf(te2, en), 0)                   // the next play starts fresh
        assertTrue(o.relist(listOf(te2, en), 0).not())
        assertEquals(te2, o.track())
    }

    @Test fun `play never waits for the subtitle list, the late list goes through relist for the same request only`() {
        val src = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertFalse(src.contains("SUBS_WAIT_MS"))
        assertTrue(src.contains("if (request == r) {"))
        assertTrue(src.contains("extSubs.relist("))
        // The sub handler marks viewer choices, so a late list cannot undo them.
        assertEquals(3, Regex("""extSubs\.pick\(""").findAll(src).count())
        // No caption-URL routing on the stream data source: sideloaded files never reach it.
        assertFalse(src.contains("okhttp3.Call.Factory { req ->"))
    }

    // ---- Review 2026-12-25 ----

    @Test fun `review 4 - a chunked answer over 4 MB stops at the cap`() {
        val srv = MockWebServer()
        srv.enqueue(MockResponse().setChunkedBody("1\n00:00:01,000 --> 00:00:02,000\n" + "a".repeat(5 * 1024 * 1024) + "\n", 64 * 1024))
        srv.start()
        try {
            val t = OpenSubs.Track(srv.url("/big.srt").toString(), "te", "Telugu", "application/x-subrip")
            val e = runCatching { ExternalSubs.fetch(OkHttpClient(), t) }.exceptionOrNull()
            assertEquals("too large", e?.message)
        } finally { srv.shutdown() }
    }

    @Test fun `review 4 S5 - a cancelled download stops at once and reports a cancel, not a failure`() {
        val srv = MockWebServer()
        // 3 MB at 64 KB per 100 ms: about 4.7 s to the end.
        srv.enqueue(MockResponse().setBody("1\n00:00:01,000 --> 00:00:02,000\n" + "a".repeat(3 * 1024 * 1024) + "\n\n")
            .throttleBody(64 * 1024, 100, java.util.concurrent.TimeUnit.MILLISECONDS))
        srv.start()
        try {
            val t = OpenSubs.Track(srv.url("/slow.srt").toString(), "te", "Telugu", "application/x-subrip")
            var seen: Throwable? = null
            val ms = kotlinx.coroutines.runBlocking {
                val job = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Default).launch {
                    try { ExternalSubs.load(OkHttpClient(), t) } catch (e: Throwable) { seen = e; throw e }
                }
                srv.takeRequest()
                kotlinx.coroutines.delay(300)
                val at = System.currentTimeMillis()
                job.cancel(); job.join()
                System.currentTimeMillis() - at
            }
            println("[review 4 S5] cancel to stop: ${ms}ms, caller saw ${seen?.javaClass?.simpleName}")
            assertTrue("the download stops at the cancel, not at the end: ${ms}ms", ms < 1_000)
            assertTrue("a cancel, so no failure notice: $seen", seen is kotlinx.coroutines.CancellationException)
        } finally { srv.shutdown() }
    }

    // S3 and S4 live in PlayerVm wiring (AndroidViewModel + ExoPlayer, no JVM harness here): source-reading tests.

    @Test fun `review 4 S3 - a file that fails before READY keeps its notice through READY`() {
        val src = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue("held when not READY", src.contains(
            "if (extSubs.failed(t.url)) { notice = ExternalSubs.FAILED_NOTICE; if (player.playbackState != Player.STATE_READY) extNotice = notice }"))
        assertTrue("READY shows it", src.contains("if (!offline) { notice = addedNotice ?: extNotice ?: \"\"; addedNotice = null; extNotice = null }"))
        val play = src.substringAfter("    fun play(row: Source,").substringBefore("extSubs.reset(allSubs, startSub)")
        assertTrue("a new play drops the old row's held notice", play.contains("extNotice = null"))
    }

    @Test fun `review 4 S4 - a late list lands on the playing row only, and the next play takes it`() {
        val src = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue(src.contains("if (request == r) { subs = t; android.util.Log.i(\"Chitram\", \"[subs] ${'$'}{t.size} tracks: ${'$'}{t.joinToString { it.label }}\"); if (phase == Phase.Playing) current?.let { lateSubs(it, t) } } }"))
        // Not Playing means the new title has not started: play() merges subs and only then sets Playing.
        val play = src.substringAfter("    fun play(row: Source,").substringBefore("\n    }\n")
        val merge = play.indexOf("RowSubs.merge(subs, RowSubs.pick(s.subtitles))")
        val reset = play.indexOf("extSubs.reset(allSubs, startSub)")
        val playing = play.indexOf("phase = Phase.Playing")
        assertTrue("$merge < $reset < $playing", merge in 0 until reset && reset < playing)
        assertEquals("play() is the only place that sets Playing", 1, Regex("""phase = Phase\.Playing""").findAll(src).count())
    }

    @Test fun `review 5 - a failed file is shown as not active, with the web's notice, and a late list does not put it back`() {
        val x = ExternalSubs()
        x.reset(listOf(te, en), 0)
        assertTrue(x.failed(te.url))
        assertNull("not ticked any more", x.track())
        assertFalse("only the file on screen", x.failed(en.url))
        assertFalse(x.relist(listOf(te, en), 0))
        assertNull(x.track())
        x.pick(0) // the viewer may try it again
        assertEquals(te, x.track())
        assertEquals("That subtitle could not be loaded.", ExternalSubs.FAILED_NOTICE)
        val src = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue(src.contains("if (extSubs.failed(t.url)) { notice = ExternalSubs.FAILED_NOTICE;"))
    }

    @Test fun `review 6 - lines are looked up by position, overlaps and long lines included`() {
        val ls = ArrayList<ExternalSubs.Line>()
        ls += line(0, 600_000, "long")                      // a 10-minute sign
        for (i in 1 until 2_000) ls += line(i * 1_000L, i * 1_000L + 900, "l$i")
        val ix = ExternalSubs.Index(ls)
        assertEquals(listOf("long", "l5"), ix.at(5_500_000))
        assertEquals(listOf("long"), ix.at(5_950_000))
        assertEquals(listOf("l700"), ix.at(700_100_000))
        assertEquals(emptyList<CharSequence?>(), ix.at(700_950_000))
        assertEquals(ExternalSubs.at(ls, 5_500_000), ix.at(5_500_000))
        assertFalse(File("src/main/java/com/chitram/app/player/ExternalSubs.kt").readText().contains("lines.filter {"))
    }

    @Test fun `review 6 - the overlay follows the position only while playing and on screen, and once after a seek`() {
        val src = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue(src.contains("while (player.isPlaying && uiVisible && extTick()) delay(ExternalSubs.TICK_MS)"))
        assertTrue("seek: one update", Regex("""DISCONTINUITY_REASON_SEEK_ADJUSTMENT\) \{ stallMeter\.onSeek\(\); extTick\(\) \}""").containsMatchIn(src))
        assertTrue("playing again restarts it", src.contains("if (playing) extFollow()"))
        assertFalse("no loop while (true) any more", src.contains("while (true) {\n                val now = extSubs.textsAt("))
        val ui = File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt").readText()
        assertTrue(ui.contains("vm.onUiVisible(true)") && ui.contains("vm.onUiVisible(false)"))
    }
}
