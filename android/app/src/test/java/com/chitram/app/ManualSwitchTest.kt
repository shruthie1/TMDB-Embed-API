package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawByteCheck
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 1.2.82 on the phone, O.M 1384528 (2026-12-19 20:47 to 20:53 IST): "switching to
 * others is not working reliably". VM source_stats for the title:
 *  - 20:48:04 gdmirror VidBolt picked by hand: segment http 403, 4.4 s, back to HubCloud.
 *    The server byteCheck and the 20:40 pre-check had already marked that master refused.
 *  - 20:50 VaPlayer picked by hand twice: ERROR_CODE_PARSING_CONTAINER_MALFORMED.
 * The Play pre-check added 1.37 s before the healthy head row started.
 */
class ManualSwitchTest {
    private val codecs = CodecSupport { _, _ -> null }

    private fun row(id: String, provider: String, langs: List<String> = listOf("Telugu"), refused: Boolean = false,
                    onDevice: String? = null, progressive: Boolean = false) =
        Source(id, provider, provider, "https://vm/m3u8-proxy?url=$id", progressive, "1080p", emptyList(), langs, false, false,
            emptyList(), null, null, false, onDevice = onDevice, bytesRefused = refused)

    private fun answer(reason: String?) = Api.json.decodeFromString(StreamsResponse.serializer(),
        """{"success":true,"count":2,"streams":[
            {"url":"https://vm/m3u8-proxy?url=hc","provider":"hubcloud","quality":"804p","languages":["Telugu"],"byteCheck":{"ok":true}},
            {"url":"https://vm/m3u8-proxy?url=cv","provider":"cineverse","quality":"1080p","languages":["Telugu"],"byteCheck":{"ok":false${if (reason != null) ",\"reason\":\"$reason\"" else ""}}}
        ]}""")

    // ---- (b) only an HTTP 403/404/410 is a refusal -------------------------------

    @Test fun serverTimeoutIsNotARefusal() {
        val rows = Ranking.fromResponse(answer("timeout"), "Telugu", codecs)
        assertFalse(rows.single { it.provider == "cineverse" }.bytesRefused)
    }

    @Test fun serverRefusalCodesStillSink() {
        for (r in listOf("segment http 403", "http 404", "variant http 410")) {
            val rows = Ranking.fromResponse(answer(r), "Telugu", codecs)
            assertTrue(r, rows.single { it.provider == "cineverse" }.bytesRefused)
        }
    }

    @Test fun otherServerFailuresAreNotRefusals() {
        for (r in listOf("timeout", "network ECONNRESET", "unreachable", "error boom", "segment http 500", "http 429", null))
            assertFalse("$r", Ranking.refusedBy(RawByteCheck(ok = false, reason = r)))
        assertFalse(Ranking.refusedBy(RawByteCheck(ok = true, reason = "segment http 403")))
        assertFalse(Ranking.refusedBy(null))
    }

    @Test fun fullFollowUpTimeoutDoesNotSinkAShownRow() {
        val shown = Ranking.fromResponse(answer(null).copy(streams = answer(null).streams.map { it.copy(byteCheck = null) }), "Telugu", codecs)
        val (list, _) = Ranking.mergeMoreLanguages(shown, answer("timeout"), "Telugu", codecs)
        assertFalse(list.single { it.provider == "cineverse" }.bytesRefused)
    }

    // ---- (a) a hand pick of a refused row -------------------------------------------

    @Test fun pickOfARefusedRowKeepsWhatIsPlaying() {
        val hc = row("hc", "hubcloud"); val vb = row("vb", "gdmirror", refused = true)
        val out = PlayPolicy.manualPick(vb, current = hc, framed = true, sources = listOf(hc, vb), tried = emptySet(), lang = "Telugu", height = null)
        assertEquals(PlayPolicy.Pick.KeepCurrent, out)
    }

    @Test fun pickOfARefusedRowWithNothingOnScreenPlaysTheNextGoodRow() {
        val vb = row("vb", "gdmirror", refused = true); val hc = row("hc", "hubcloud"); val ta = row("ta", "vidrock", langs = listOf("Tamil"))
        val out = PlayPolicy.manualPick(vb, current = null, framed = false, sources = listOf(vb, ta, hc), tried = emptySet(), lang = "Telugu", height = null)
        assertEquals(PlayPolicy.Pick.Instead(hc), out)
    }

    @Test fun pickOfARefusedRowWhileTheBestRowIsStartingLetsItStart() {
        val hc = row("hc", "hubcloud"); val vb = row("vb", "gdmirror", refused = true)
        assertEquals(PlayPolicy.Pick.KeepCurrent, PlayPolicy.manualPick(vb, current = hc, framed = false, sources = listOf(hc, vb), tried = emptySet(), lang = "Telugu", height = null))
    }

    @Test fun pickOfALiveRowPlaysIt() {
        val hc = row("hc", "hubcloud"); val vr = row("vr", "vidrock")
        assertEquals(PlayPolicy.Pick.Play(vr), PlayPolicy.manualPick(vr, hc, true, listOf(hc, vr), emptySet(), "Telugu", null))
    }

    @Test fun pickWhenEveryOtherRowIsRefusedStillPlaysThePick() {
        val vb = row("vb", "gdmirror", refused = true); val mm = row("mm", "multimovies", refused = true)
        assertEquals(PlayPolicy.Pick.Play(vb), PlayPolicy.manualPick(vb, null, false, listOf(vb, mm), emptySet(), "Telugu", null))
    }

    // ---- (d) a hand pick that fails goes back, never into a long recovery -------------

    @Test fun failedHandPickGoesBackInsteadOfRefreshOrDeviceTwin() {
        for (a in listOf(FailPolicy.Action.REFRESH, FailPolicy.Action.DEVICE, FailPolicy.Action.FAILOVER))
            assertTrue("$a", FailPolicy.backToPrevious(a, pickedByHand = true, hasPrevious = true))
    }

    @Test fun handPickGoesBackInsteadOfReResolvingAndWaitsOffline() {
        // pvh s03b: the re-resolve played the same dead URL again; back took 17.1 s, not 8.2 s.
        assertTrue(FailPolicy.backToPrevious(FailPolicy.Action.RERESOLVE, pickedByHand = true, hasPrevious = true))
        assertFalse(FailPolicy.backToPrevious(FailPolicy.Action.WAIT_ONLINE, pickedByHand = true, hasPrevious = true))
    }

    @Test fun automaticFailoverAndPicksBeforeAFrameAreUnchanged() {
        assertFalse(FailPolicy.backToPrevious(FailPolicy.Action.FAILOVER, pickedByHand = false, hasPrevious = true))
        assertFalse(FailPolicy.backToPrevious(FailPolicy.Action.FAILOVER, pickedByHand = true, hasPrevious = false))
    }
}
