package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.StartRace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 1.2.115 on the phone, movie 1322273 (2026-12-29): "VidBolt did not work. GD Mirror did not work".
 * Both servers' Telugu rows sit on proxy.vidbolt.xyz: master 200, every segment 403
 * {"error":"upstream refused"}. The same server's 2160p row on stray.vidbolt.xyz (no language
 * tag) gives segments 200. A hand pick of the server's top row was refused and the viewer was
 * sent back to (or kept on) another server; the picked server's own working row never played.
 * Rule: a refused hand pick plays the picked server's next live row first (same menu group),
 * in the wanted language or with no tag; never another language. Web twin: switchFlow.sameServerNext.
 */
class SameServerPickTest {
    private fun row(id: String, provider: String, langs: List<String> = listOf("Telugu"), refused: Boolean = false,
                    quality: String = "1080p", url: String = "https://h/$id/master.m3u8") =
        Source(id, provider, provider, url, false, quality, emptyList(), langs, false, false,
            emptyList(), null, null, false, bytesRefused = refused)

    // VidBolt (record multimovies): the device's first-segment check marked both Telugu rows refused.
    private val hc = row("hc", "hubcloud")
    private val vbTe1 = row("vbTe1", "multimovies", refused = true, url = "https://proxy.vidbolt.xyz/a/master.m3u8")
    private val vbTe2 = row("vbTe2", "multimovies", refused = true, url = "https://proxy.vidbolt.xyz/b/master.m3u8")
    private val vb4k = row("vb4k", "multimovies", langs = emptyList(), quality = "2160p", url = "https://stray.vidbolt.xyz/c/master.m3u8")
    private val vbHi = row("vbHi", "multimovies", langs = listOf("Hindi"))

    @Test fun vidboltPickWithAPictureOnScreenPlaysItsOwnWorkingRow() {
        val out = PlayPolicy.manualPick(vbTe1, current = hc, framed = true, sources = listOf(hc, vbTe1, vbTe2, vb4k), tried = emptySet(), lang = "Telugu", height = 1080)
        assertEquals(PlayPolicy.Pick.Instead(vb4k), out)
    }

    @Test fun vidboltPickOnTheLoadingScreenPlaysItsOwnWorkingRowNotAnotherServer() {
        val out = PlayPolicy.manualPick(vbTe1, current = null, framed = false, sources = listOf(vbTe1, hc, vbTe2, vb4k), tried = emptySet(), lang = "Telugu", height = null)
        assertEquals(PlayPolicy.Pick.Instead(vb4k), out)
    }

    // GD mirror: the first pick played and its segments were refused (row marked, back to HubCloud).
    // The second pick of the same top row must not be "Staying on HubCloud".
    @Test fun gdMirrorSecondPickPlaysItsOwnWorkingRow() {
        val gdTe = row("gdTe", "gdmirror", refused = true, url = "https://proxy.vidbolt.xyz/d/master.m3u8")
        val gd4k = row("gd4k", "gdmirror", langs = emptyList(), quality = "2160p", url = "https://stray.vidbolt.xyz/e/master.m3u8")
        val out = PlayPolicy.manualPick(gdTe, current = hc, framed = true, sources = listOf(hc, gdTe, gd4k), tried = setOf("gdTe"), lang = "Telugu", height = 1080)
        assertEquals(PlayPolicy.Pick.Instead(gd4k), out)
    }

    @Test fun anotherLanguageOfThePickedServerIsNotPlayedInstead() {
        // Only a Hindi row left on VidBolt: the old rule stands (keep the picture on screen).
        val out = PlayPolicy.manualPick(vbTe1, current = hc, framed = true, sources = listOf(hc, vbTe1, vbHi), tried = emptySet(), lang = "Telugu", height = 1080)
        assertEquals(PlayPolicy.Pick.KeepCurrent, out)
    }

    // GD mirror first pick: its Telugu row was not marked, so it played and its segments were refused.
    // The next row is GD mirror's own: Telugu first (maple), then untagged, never VidBolt or HubCloud.
    @Test fun gdMirrorRowRefusedAtPlayGoesToItsOwnNextRow() {
        val gdTe = row("gdTe", "gdmirror", url = "https://proxy.vidbolt.xyz/d/master.m3u8")
        val gdMaple = row("gdMaple", "gdmirror", url = "https://maple6.darkbright6.top/f/master.m3u8")
        val gd4k = row("gd4k", "gdmirror", langs = emptyList(), quality = "2160p", url = "https://stray.vidbolt.xyz/e/master.m3u8")
        val all = listOf(hc, gdTe, vbTe1, gd4k, gdMaple)
        assertEquals(gdMaple, PlayPolicy.sameServerNext(gdTe, all, setOf("gdTe"), "Telugu", 1080))
        assertEquals(gd4k, PlayPolicy.sameServerNext(gdMaple, all, setOf("gdTe", "gdMaple"), "Telugu", 1080))
        assertEquals(null, PlayPolicy.sameServerNext(gd4k, all, setOf("gdTe", "gdMaple", "gd4k"), "Telugu", 1080))
    }

    @Test fun theSameFileOfThePickedServerIsNotTriedAgain() {
        val a = row("a", "multimovies", url = "https://proxy.vidbolt.xyz/same/master.m3u8")
        val b = row("b", "multimovies", url = "https://proxy.vidbolt.xyz/same/master.m3u8")
        assertEquals(vb4k, PlayPolicy.sameServerNext(a, listOf(a, b, vb4k), emptySet(), "Telugu", null))
    }

    // The first pick of an unmarked row is refused at play (onSegmentRefused), or fails another way
    // before its frame: the picked server's next row plays before the way back or the list.
    @Test fun aHandPickThatFailsAtPlayTriesItsOwnServerFirst() {
        val src = SourceText.app("player/PlayerVm.kt")
        fun body(fn: String): String {
            val i = src.indexOf("private fun $fn(")
            assertTrue("no $fn in PlayerVm", i >= 0)
            val j = src.indexOf("\n    private fun ", i + 1).let { if (it < 0) src.length else it }
            return src.substring(i, j)
        }
        for (fn in listOf("onSegmentRefused", "onBadSegments", "backFromPick")) {
            val b = body(fn)
            val own = b.indexOf("toSameServer(")
            assertTrue("$fn tries the picked server's own next row", own >= 0)
            assertTrue("$fn: before the way back", own < b.indexOf("manualFallback = null"))
        }
        val f = body("failover")
        assertTrue("failover tries the picked server's own next row", f.indexOf("toSameServer(") in 0 until f.indexOf("lateMove.failed("))
    }

    // R3: our server is only the fallback. A hand-picked device row refused before its frame
    // plays the picked server's own next live row before our server's backup copy of the
    // failed row (toBackup). Every toBackup call on a failure path comes after a toSameServer call.
    @Test fun theSameServersNextRowPlaysBeforeOurServersBackup() {
        val src = SourceText.app("player/PlayerVm.kt")
        for (fn in listOf("onSegmentRefused", "judgeDead", "handleError")) {
            val i = src.indexOf("private fun $fn(")
            assertTrue("no $fn in PlayerVm", i >= 0)
            val b = src.substring(i, src.indexOf("\n    private fun ", i + 1).let { if (it < 0) src.length else it })
            var from = 0
            var k = b.indexOf("toBackup(")
            assertTrue("$fn still plays the backup", k >= 0)
            while (k >= 0) {
                val before = b.substring(from, k)
                assertTrue("$fn: the picked server's own next row before the backup at $k", before.contains("toSameServer("))
                // A failure that is not a refusal keeps the wanted language: PlayPolicy.sameServerBeforeBackup decides.
                if (fn != "onSegmentRefused") assertTrue("$fn: only a next row that keeps the language goes before the backup", before.contains("beforeBackup = true"))
                from = k + 1
                k = b.indexOf("toBackup(", from)
            }
        }
    }

    // The coordinator review of app-117-1: a failure that is not a refusal (expired link, timeout,
    // host blocked for this phone) is no proof the row is dead. A Telugu pick does not leave Telugu
    // for an untagged row of its server before the backup or the re-resolve is tried.
    private val te = row("te", "castletv")
    private val teNext = row("teNext", "castletv", url = "https://h2/teNext/master.m3u8")
    private val untagged = row("un", "castletv", langs = emptyList())
    private val untaggedNext = row("unNext", "castletv", langs = emptyList(), url = "https://h2/unNext/master.m3u8")

    @Test fun teluguPickUntaggedNextOrdinaryErrorTheBackupFirst() {
        assertEquals(false, PlayPolicy.sameServerBeforeBackup(te, untaggedNext, "Telugu", segmentsRefused = false))
    }

    @Test fun teluguPickTeluguNextTheNextFirst() {
        assertEquals(true, PlayPolicy.sameServerBeforeBackup(te, teNext, "Telugu", segmentsRefused = false))
    }

    @Test fun untaggedPickUntaggedNextTheNextFirst() {
        assertEquals(true, PlayPolicy.sameServerBeforeBackup(untagged, untaggedNext, "Telugu", segmentsRefused = false))
    }

    @Test fun segmentsRefusedTheNextFirstTaggedOrNot() {
        assertEquals(true, PlayPolicy.sameServerBeforeBackup(te, untaggedNext, "Telugu", segmentsRefused = true))
        assertEquals(true, PlayPolicy.sameServerBeforeBackup(te, teNext, "Telugu", segmentsRefused = true))
    }

    @Test fun noNextRowTheBackup() {
        assertEquals(false, PlayPolicy.sameServerBeforeBackup(te, null, "Telugu", segmentsRefused = false))
        assertEquals(false, PlayPolicy.sameServerBeforeBackup(te, null, "Telugu", segmentsRefused = true))
    }

    // The picked server has no other live row: no same-server row, so our server's backup plays.
    @Test fun noOtherRowOfThePickedServerTheBackupRuns() {
        val dev = Source("dev", "castletv", "castletv", "https://h/dev/master.m3u8", false, "1080p", emptyList(), listOf("Telugu"),
            false, false, emptyList(), null, null, false, onDevice = "castletv")
        val vm = row("vm", "castletv", url = "https://vm/backup/other/master.m3u8")
        val hi = row("hi", "castletv", langs = listOf("Hindi"))
        assertNull(PlayPolicy.sameServerNext(dev, listOf(hc, dev, hi), setOf("dev"), "Telugu", 1080))
        assertEquals(vm, StartRace.backupFor(dev, mapOf("dev" to vm), setOf("dev")))
    }
}
