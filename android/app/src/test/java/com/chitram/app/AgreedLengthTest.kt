package com.chitram.app

import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayPolicy.ShortRow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.URLEncoder

/**
 * Mirrors web/test/agreedLength.test.js and web/test/failoverBudget.test.js.
 * movie/1793054 "Naa Wife Missing", TMDB 138 min: every source is the same
 * 99.4 min cut (CastleTV 5965.8 s, MultiMovies 5965.76 s, measured 2026-12-24).
 */
class AgreedLengthTest {
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private val mm1 = ShortRow("1", "multimovies", "/ts-proxy?url=${enc("https://bcdnt.hakunaymatata.com/resource/af4a9da3.mp4?sig=1")}", 5965.76)
    private val mm2 = ShortRow("2", "multimovies", "/ts-proxy?url=${enc("https://bcdnt.hakunaymatata.com/bt/d1a6d18f.mp4?sig=1")}", 5965.76)
    private val castle = ShortRow("3", "CastleTV", "/m3u8-proxy?url=${enc("https://img1.fcxmb.com/hls_mps/189a/720/index_266.m3u8?t=1")}", 5965.8)
    private val castleDemux = ShortRow("4", "CastleTV", "/castle-demux/e149d6574dd692c7b75932f8/master.m3u8", 5965.8)
    private val runtime = 138

    private fun ms(sec: Double) = (sec * 1000).toLong()

    // ---- which short lengths may count -------------------------------------

    @Test fun passesThe1793054Cut() = assertTrue(PlayPolicy.shortCandidate(runtime, 5965.76))

    @Test fun neverCountsTheNetMirrorClipATrailerOrASample() {
        assertFalse(PlayPolicy.shortCandidate(runtime, 600.0))
        assertFalse(PlayPolicy.shortCandidate(runtime, 150.0))
        assertFalse("40 min floor holds with a short TMDB runtime", PlayPolicy.shortCandidate(20, 600.0))
        assertFalse(PlayPolicy.shortCandidate(50, 35 * 60.0))
    }

    @Test fun relativeAndAbsoluteFloors() {
        assertEquals(0.6, PlayPolicy.AGREE_MIN_RATIO, 0.0)
        assertEquals(40, PlayPolicy.AGREE_FLOOR_MIN)
        assertFalse(PlayPolicy.shortCandidate(138, 0.59 * 138 * 60))
        assertTrue(PlayPolicy.shortCandidate(138, 0.61 * 138 * 60))
    }

    @Test fun notACandidateWhenTheCheckPassesOrCannotRun() {
        assertFalse(PlayPolicy.shortCandidate(138, 130 * 60.0))
        assertFalse(PlayPolicy.shortCandidate(null, 99 * 60.0))
        assertFalse(PlayPolicy.shortCandidate(138, Double.NaN))
    }

    @Test fun agreedLengthPassesTheRuntimeCheckWithinTolerance() {
        assertEquals(PlayPolicy.Runtime.MISMATCH, PlayPolicy.runtimeVerdict(138, ms(5965.76)))
        assertEquals(PlayPolicy.Runtime.OK, PlayPolicy.runtimeVerdict(138, ms(5965.76), 5965.8))
        assertEquals(PlayPolicy.Runtime.MISMATCH, PlayPolicy.runtimeVerdict(138, ms(5965.8 + 65), 5965.8))
        assertEquals("the 600 s clip never passes", PlayPolicy.Runtime.MISMATCH, PlayPolicy.runtimeVerdict(138, 600_000, 5965.8))
    }

    // ---- what makes two sources independent --------------------------------

    @Test fun originIsTheInnermostRegistrableDomain() {
        assertEquals("hakunaymatata.com", PlayPolicy.originOf(mm1.mediaUrl))
        assertEquals("fcxmb.com", PlayPolicy.originOf(castle.mediaUrl))
        assertEquals("example.co.uk", PlayPolicy.originOf("https://cdn.example.co.uk/a.m3u8"))
    }

    @Test fun ourOwnServerHasNoOrigin() {
        assertEquals("", PlayPolicy.originOf(castleDemux.mediaUrl))
        assertEquals("", PlayPolicy.originOf("http://localhost:8790/castle-demux/x/master.m3u8"))
        assertEquals("", PlayPolicy.originOf(null))
    }

    @Test fun agreesOn1793054() {
        val a = PlayPolicy.findAgreement(listOf(mm1, mm2, castle, castleDemux))
        assertNotNull(a)
        assertTrue(kotlin.math.abs(a!!.sec - 5965.8) < 1)
        assertEquals(listOf("1", "2", "3", "4"), a.keys.sorted())
    }

    @Test fun oneProviderNeverCountsTwice() {
        assertNull(PlayPolicy.findAgreement(listOf(mm1, mm2)))
        assertNull(PlayPolicy.findAgreement(listOf(castle, castleDemux)))
    }

    @Test fun twoProvidersOnOneHostNeverCountTwice() {
        val vidrock = ShortRow("9", "vidrock", "/m3u8-proxy?url=${enc("https://img2.fcxmb.com/hls_mps/189a/720/index.m3u8")}", 5966.0)
        assertNull(PlayPolicy.findAgreement(listOf(castle, vidrock)))
    }

    @Test fun providersJoinThroughASharedHostThenASharedProvider() {
        val a = ShortRow("a", "p1", "https://x.example.com/1.mp4", 6000.0)
        val b = ShortRow("b", "p1", "https://y.example.org/2.mp4", 6000.0)
        val c = ShortRow("c", "p2", "https://y.example.org/3.mp4", 6000.0)
        assertNull(PlayPolicy.findAgreement(listOf(a, b, c)))
    }

    @Test fun agreesWithinSixtySecondsAndNotBeyond() {
        assertEquals(60.0, PlayPolicy.AGREE_TOLERANCE_SEC, 0.0)
        assertNotNull(PlayPolicy.findAgreement(listOf(mm1, castle.copy(durationSec = mm1.durationSec + 55))))
        assertNull(PlayPolicy.findAgreement(listOf(mm1, castle.copy(durationSec = mm1.durationSec + 65))))
    }

    // ---- the agreement over one play (PlayerVm's walk) ----------------------

    private data class Rep(val provider: String, val mediaUrl: String?, val ok: Boolean)

    private class Walk(val agreement: PlayPolicy.Agreement<Rep>, val sent: List<Rep>, val deal: PlayPolicy.Deal<Rep>?)

    private fun walk(rows: List<ShortRow>, movie: Boolean = true, runtimeMin: Int = runtime, fullRow: String? = null): Walk {
        val agreement = PlayPolicy.Agreement<Rep>(movie) { PlayPolicy.failureKey(it.provider, it.mediaUrl) }
        val once = PlayPolicy.ReportOnce()
        val sent = ArrayList<Rep>()
        val send = { r: Rep -> if (once.first(PlayPolicy.failureKey(r.provider, r.mediaUrl))) sent += r }
        for (row in rows) {
            val rep = Rep(row.provider, row.mediaUrl, ok = false)
            if (!agreement.hold(row, runtimeMin, rep)) send(rep)
        }
        if (fullRow != null) {
            agreement.settle().forEach(send)
            sent += Rep(fullRow, null, ok = true)
            return Walk(agreement, sent, null)
        }
        val deal = agreement.accept()
        if (deal != null) { deal.flush.forEach(send); sent += Rep(deal.keys.first(), null, ok = true) }
        else agreement.flush().forEach(send)
        return Walk(agreement, sent, deal)
    }

    @Test fun acceptsAndSendsNoFailureForTheAgreedLength() {
        val w = walk(listOf(mm1, castle, mm2, castleDemux))
        assertNotNull(w.deal)
        assertTrue(w.agreement.acceptedSec!! > 5965)
        assertEquals(emptyList<Rep>(), w.sent.filter { !it.ok })
        assertEquals(1, w.sent.count { it.ok })
    }

    @Test fun aShortRowThatDoesNotAgreeIsSent() {
        val other = ShortRow("7", "vidrock", "https://other.example/a.m3u8", 90 * 60.0)
        assertEquals(listOf("vidrock"), walk(listOf(mm1, castle, other)).sent.filter { !it.ok }.map { it.provider })
    }

    @Test fun aFullLengthFileWins() {
        val w = walk(listOf(mm1, castle), fullRow = "insertunit")
        assertEquals(2, w.sent.count { !it.ok })
        assertNull(w.agreement.acceptedSec)
        assertFalse(w.agreement.hold(mm2, runtime, Rep("multimovies", mm2.mediaUrl, false)))
        assertNull(w.agreement.accept())
    }

    @Test fun oneSourceAloneIsNeverTrusted() {
        val w = walk(listOf(mm1, mm2))
        assertNull(w.deal)
        assertEquals(2, w.sent.count { !it.ok })
    }

    @Test fun theNetMirrorClipIsNeverHeldOrAccepted() {
        fun clip(k: String, p: String, h: String) = ShortRow(k, p, "https://$h/clip.m3u8", 600.0)
        val w = walk(listOf(clip("1", "netmirror", "a.example"), clip("2", "newtv", "b.example"), clip("3", "x", "c.example")))
        assertNull(w.deal)
        assertEquals(3, w.sent.count { !it.ok })
    }

    @Test fun filmsOnly() {
        val w = walk(listOf(mm1, castle), movie = false)
        assertNull(w.deal)
        assertEquals(2, w.sent.count { !it.ok })
    }

    @Test fun anAgreedRowThatFailsForRealIsNotRevived() {
        val w = walk(listOf(mm1, castle))
        assertEquals(listOf("1", "3"), w.deal!!.keys.sorted())
        w.agreement.drop("1")
        assertEquals(listOf("3"), w.agreement.accept()!!.keys)
        w.agreement.drop("3")
        assertNull(w.agreement.accept())
    }

    @Test fun dropBeforeAcceptanceChangesNothing() {
        val a = PlayPolicy.Agreement<Rep>(true) { PlayPolicy.failureKey(it.provider, it.mediaUrl) }
        a.hold(mm1, runtime, Rep("multimovies", mm1.mediaUrl, false))
        a.drop("1")
        a.hold(castle, runtime, Rep("CastleTV", castle.mediaUrl, false))
        assertEquals(listOf("1", "3"), a.accept()!!.keys.sorted())
    }

    @Test fun theAgreedPickIsTeluguFirst() {
        fun row(id: String, p: String, langs: List<String>) = com.chitram.app.data.Source(
            id = id, provider = p, label = "", url = "https://$p.example/$id.m3u8", progressive = false, quality = "720p",
            levels = emptyList(), languages = langs, selectableAudio = false, hybrid = false, subtitles = emptyList(),
            videoCodec = null, codecString = null, unsupported = false,
        )
        val rows = listOf(row("0", "multimovies", listOf("English")), row("1", "CastleTV", listOf("Tamil", "Telugu")))
        val lang = FailPolicy.wantedLanguage(null, null, null, "Telugu")
        assertEquals("1", FailPolicy.failoverStep(rows, emptySet(), lang, null, lang, false).next?.id)
    }

    // ---- review 2026-12-24: origin-less rows, choose before accept, pending list ----

    private val vm = "https://tmdb-187-127-137-163.sslip.io"
    private val vidrockFcxmb = ShortRow("9", "vidrock", "/m3u8-proxy?url=${enc("https://img2.fcxmb.com/x.m3u8")}", 5966.0)

    @Test fun aRowWithNoKnownOriginNeverCountsAsASource() {
        // One origin's cut: CastleTV via our demux plus vidrock on fcxmb.
        assertNull(PlayPolicy.findAgreement(listOf(ShortRow("4", "CastleTV", "/castle-demux/abc/master.m3u8", 5965.8), vidrockFcxmb)))
        // An absolute url on our own API or VM host with no inner url is no origin either.
        assertEquals("", PlayPolicy.originOf("$vm/castle-demux/abc/master.m3u8"))
        assertEquals("", PlayPolicy.originOf("https://chtrm2.vercel.app/api/x.m3u8"))
        assertEquals("fcxmb.com", PlayPolicy.originOf("$vm/m3u8-proxy?url=${enc("https://img2.fcxmb.com/x.m3u8")}"))
        assertNull(PlayPolicy.findAgreement(listOf(ShortRow("4", "CastleTV", "$vm/castle-demux/abc/master.m3u8", 5965.8), vidrockFcxmb)))
    }

    @Test fun anOriginLessRowStillPlaysOnceTwoKnownOriginsAgree() {
        val a = PlayPolicy.findAgreement(listOf(mm1, castle, castleDemux.copy(mediaUrl = "$vm/castle-demux/e149/master.m3u8")))
        assertEquals(listOf("1", "3", "4"), a!!.keys.sorted())
    }

    @Test fun peekChoosesWithoutDiscardingHeldReports() {
        val a = PlayPolicy.Agreement<Rep>(true) { PlayPolicy.failureKey(it.provider, it.mediaUrl) }
        a.hold(mm1, runtime, Rep("multimovies", mm1.mediaUrl, false))
        a.hold(castle, runtime, Rep("CastleTV", castle.mediaUrl, false))
        assertEquals(listOf("1", "3"), a.peek()!!.keys.sorted())
        assertNull("peek accepts nothing", a.acceptedSec)
        assertEquals("no playable row: every held report goes out", 2, a.flush().size)
    }

    private fun row(id: String, p: String, langs: List<String>) = com.chitram.app.data.Source(
        id = id, provider = p, label = "", url = "https://$p.example/$id.m3u8", progressive = false, quality = "720p",
        levels = emptyList(), languages = langs, selectableAudio = false, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = false,
    )

    @Test fun agreedPickIsTeluguFirstAmongTheAgreedRowsOnly() {
        val rows = listOf(row("0", "multimovies", listOf("English")), row("1", "CastleTV", listOf("Telugu")), row("2", "x", listOf("Telugu")))
        val k = rows.map { PlayPolicy.rowKey(it) }
        assertEquals("1", FailPolicy.agreedPick(rows, setOf("0", "1", "2"), listOf(k[0], k[1]), "Telugu")?.id)
        assertEquals("0", FailPolicy.agreedPick(rows, setOf("0", "1", "2"), listOf(k[0]), "Telugu")?.id)
        assertNull("agreed rows gone from the list: no pick", FailPolicy.agreedPick(rows, setOf("0", "1", "2"), listOf("x|gone.example/7.m3u8"), "Telugu"))
    }

    /**
     * VM row ids are "<provider>-<index in the answer>" (Ranking.toSource) and device row
     * ids "device-<provider>" (OnDevice.toSource). A link refresh re-numbers VM rows and a
     * device re-resolve reuses its id for a new file. The agreement is keyed by provider
     * plus file, so it finds the held file under its new id and never plays another file
     * under the old one.
     */
    @Test fun theAgreementFollowsTheFileNotTheRowId() {
        fun vmRow(id: String, p: String, file: String, sig: Int, langs: List<String>) = row(id, p, langs).copy(
            url = "https://tmdb-187-127-137-163.sslip.io/m3u8-proxy?url=${enc("https://$file?sig=$sig")}")
        // Before the refresh: multimovies-0 is file A (99 min), CastleTV-1 is file B (99 min).
        val a0 = vmRow("multimovies-0", "multimovies", "bcdnt.hakunaymatata.com/a.mp4", 1, listOf("Telugu"))
        val b1 = vmRow("CastleTV-1", "CastleTV", "img1.fcxmb.com/b/index.m3u8", 1, listOf("Telugu"))
        val ag = PlayPolicy.Agreement<Rep>(true) { PlayPolicy.failureKey(it.provider, it.mediaUrl) }
        for (r in listOf(a0, b1)) ag.hold(PlayPolicy.shortRow(r, 5965.8), runtime, Rep(r.provider, r.url, false))
        val keys = ag.peek()!!.keys
        // After the refresh: multimovies-0 is another file C, file A is multimovies-1, B is CastleTV-0.
        val after = listOf(
            vmRow("multimovies-0", "multimovies", "bcdnt.hakunaymatata.com/c.mp4", 2, listOf("Telugu")),
            vmRow("multimovies-1", "multimovies", "bcdnt.hakunaymatata.com/a.mp4", 2, listOf("Telugu")),
            vmRow("CastleTV-0", "CastleTV", "img1.fcxmb.com/b/index.m3u8", 2, listOf("Telugu")),
        )
        val dead = after.map { it.id }.toSet()
        assertEquals(setOf("multimovies-1", "CastleTV-0"), FailPolicy.agreedIds(after, keys))
        assertEquals("multimovies-1", FailPolicy.agreedPick(after, dead, keys, "Telugu")?.id)
    }

    @Test fun noRowLeftWaitsForThePendingListThenStops() {
        val rows = listOf(row("0", "multimovies", listOf("Telugu")))
        val all = setOf("0")
        assertTrue("no alive row, list pending: wait", FailPolicy.keepWaiting(rows, all, "Telugu", null, "Telugu", morePending = true, waitedMs = 0))
        assertFalse("the wait always ends", FailPolicy.keepWaiting(rows, all, "Telugu", null, "Telugu", morePending = true, waitedMs = FailPolicy.FULL_WAIT_MS))
        assertFalse("list landed", FailPolicy.keepWaiting(rows, all, "Telugu", null, "Telugu", morePending = false, waitedMs = 0))
        assertFalse("a Telugu row is alive: no wait", FailPolicy.keepWaiting(rows, emptySet(), "Telugu", null, "Telugu", morePending = true, waitedMs = 0))
        val hindi = listOf(row("0", "a", listOf("Telugu")), row("1", "b", listOf("Hindi")))
        assertTrue("only another language alive: the old wait still holds", FailPolicy.keepWaiting(hindi, setOf("0"), "Telugu", null, "Telugu", morePending = true, waitedMs = 0))
    }

    // ---- failure reports once per play, and the re-resolve budget -----------

    @Test fun failureKeyIsProviderAndFileWithoutSignatures() {
        val a = PlayPolicy.failureKey("multimovies", "/ts-proxy?url=${enc("https://bcdnt.hakunaymatata.com/r/a.mp4?sig=1")}")
        val b = PlayPolicy.failureKey("multimovies", "/ts-proxy?url=${enc("https://bcdnt.hakunaymatata.com/r/a.mp4?sig=2")}")
        assertEquals(a, b)
        assertEquals("multimovies|bcdnt.hakunaymatata.com/r/a.mp4", a)
        assertFalse(a == PlayPolicy.failureKey("CastleTV", "/ts-proxy?url=${enc("https://bcdnt.hakunaymatata.com/r/a.mp4")}"))
        assertFalse("two demux files stay two", PlayPolicy.failureKey("CastleTV", "/castle-demux/a/master.m3u8") == PlayPolicy.failureKey("CastleTV", "/castle-demux/b/master.m3u8"))
    }

    @Test fun reportOnceSendsARowsFailureOnce() {
        val once = PlayPolicy.ReportOnce()
        assertTrue(once.first("p|f"))
        assertFalse(once.first("p|f"))
        assertTrue(once.first("p|g"))
    }

    @Test fun theBudgetComesBackOnlyAfterTenSecondsOfConfirmedPlay() {
        assertFalse(FailPolicy.realPlay(9_500, confirmed = true))
        assertTrue(FailPolicy.realPlay(10_000, confirmed = true))
        assertFalse("a rejected row never earns it back", FailPolicy.realPlay(60_000, confirmed = false))
    }

    // ---- PlayerVm wiring (guard tests on the source) ------------------------

    private val src = listOf(File("src/main/java/com/chitram/app/player/PlayerVm.kt"), File("app/src/main/java/com/chitram/app/player/PlayerVm.kt")).first { it.exists() }.readText()
    private fun fn(name: String): String {
        val i = src.indexOf("private fun $name(")
        assertTrue("$name exists", i >= 0)
        val j = src.indexOf("\n    private fun ", i + 1).let { if (it < 0) src.length else it }
        return src.substring(i, j)
    }

    @Test fun runtimeCheckUsesTheAcceptedLengthAndHoldsTheReport() {
        val f = fn("checkRuntime")
        assertTrue(f.contains("PlayPolicy.runtimeVerdict(r.runtimeMin, d, agreement.acceptedSec)"))
        assertTrue(f.contains("short = short"))
        assertTrue("no row left: wait for a pending list first", f.contains("FailPolicy.keepWaiting(") && f.contains("waitForFull("))
        assertTrue("then the agreed length, else keep playing", f.contains("shortLeft(") && fn("shortLeft").contains("playAgreed("))
        assertTrue("advance waits on the same rule", fn("advance").contains("FailPolicy.keepWaiting("))
        assertTrue("the wait loop uses it too", fn("waitForFull").contains("FailPolicy.keepWaiting("))
    }

    @Test fun everyFailureGoesThroughTheOnceFilter() {
        val f = fn("sendFailure")
        assertTrue(f.contains("reportedFailures.first(PlayPolicy.failureKey("))
        // The only direct reportPlayback calls: the ok report and sendFailure.
        assertEquals(2, Regex("""g\.api\.reportPlayback\(""").findAll(src).count())
    }

    @Test fun heldReportsLeaveWithThePlay() {
        val start = src.substring(src.indexOf("fun start(r: PlayRequest)"))
        assertTrue(start.indexOf("flushHeld()") in 0 until start.indexOf("request = r"))
        assertTrue(src.substring(src.indexOf("override fun onCleared()")).take(300).contains("flushHeld()"))
        assertTrue(src.substring(src.indexOf("fun leave()")).take(400).contains("flushHeld()"))
        assertTrue("a full-length ok settles", fn("confirmOk").contains("agreement.settle()"))
    }

    @Test fun everyRowFailedTriesTheAgreedLengthBeforeTheEndCard() {
        val f = fn("advance")
        val i = f.indexOf("playAgreed(")
        assertTrue(i >= 0 && i < f.indexOf("Every source failed"))
        assertTrue(f.contains("flushHeld()"))
    }

    @Test fun theAgreedPickIsRankedTeluguFirstNotByTheRowThatFailed() {
        val f = fn("playAgreed")
        assertTrue(f.contains("FailPolicy.wantedLanguage(selectedAudioLanguage, null, null, desiredAudio())"))
        assertTrue(f.contains("tried.removeAll("))
        assertTrue("the row is chosen before anything is accepted", f.indexOf("FailPolicy.agreedPick(") in 0 until f.indexOf("agreement.accept()"))
    }

    @Test fun theRefreshBudgetComesBackAfterRealPlay() {
        assertTrue(fn("checkBudget").contains("FailPolicy.realPlay("))
        assertTrue(fn("checkBudget").contains("refreshedOnce = false"))
    }
}
