package com.chitram.app

import androidx.media3.common.C
import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.DirectRoute
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PreCheck
import com.chitram.app.resolve.FirstSegment
import com.chitram.app.resolve.StreamCache
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * O.M: Operation Mole 1384528, APK 1.2.81 on the phone (2026-12-19 20:04 IST):
 * VidBolt took 32.1 s to reach HubCloud. The VM row carried byteCheck ok:false,
 * but the phone played a VM answer kept by 1.2.80 (written before the field
 * existed), waited 10 s for a frame, retried via the proxy, refreshed every
 * provider, then played the pinned VidBolt row again.
 */
class SegmentRefusedFastTest {
    private val codecs = CodecSupport { _, _ -> null }
    private val title = "movie:1384528:0:0"

    private fun row(id: String, provider: String, langs: List<String>, refused: Boolean = false, onDevice: String? = null,
                    progressive: Boolean = false, token: String? = null, direct: String? = null) =
        Source(id, provider, provider, "https://vm/m3u8-proxy?url=$id", progressive, "1080p", emptyList(), langs, false, false,
            emptyList(), null, null, false, onDevice = onDevice, segmentToken = token, bytesRefused = refused, proxyUrl = direct)

    private fun vmAnswer(byteCheck: String?) = Api.json.decodeFromString(StreamsResponse.serializer(),
        """{"success":true,"count":2,"streams":[
            {"url":"https://vm/m3u8-proxy?url=hc","provider":"hubcloud","quality":"804p","languages":["Telugu"],"byteCheck":{"ok":true}},
            {"url":"https://vm/m3u8-proxy?url=vb","provider":"multimovies","quality":"1080p","languages":["Telugu","Tamil"]${if (byteCheck != null) ",\"byteCheck\":$byteCheck" else ""}}
        ]}""")

    // ---- A: why bytesRefused was false on the phone --------------------------------

    @Test fun keptVmAnswerFromAnOlderAppIsNotServedAfterAnUpdate() {
        val kv = MemoryKeyValue()
        // 1.2.80 kept the 19:44 answer; its RawStream had no byteCheck, so the kept copy had none.
        StreamCache(kv, appVersion = 93).putVm(title, false, vmAnswer(null))
        assertNotNull("same app: the kept answer is reused", StreamCache(kv, appVersion = 93).vm(title, false))
        assertNull("an updated app never trusts rows an older app kept", StreamCache(kv, appVersion = 95).vm(title, false))
    }

    @Test fun keptAnswerWithoutAnAppStampIsNotServed() {
        val kv = MemoryKeyValue()
        StreamCache(kv, appVersion = 94).putVm(title, false, vmAnswer("""{"ok":false,"reason":"segment http 403"}"""))
        // 1.2.81 wrote no stamp: what it kept is treated as an older app's.
        kv.put(StreamCache.APP_KEY, null)
        assertNull(StreamCache(kv, appVersion = 95).vm(title, false))
    }

    @Test fun keptAnswerKeepsTheByteCheckThroughARestart() {
        val kv = MemoryKeyValue()
        StreamCache(kv, appVersion = 95).putVm(title, false, vmAnswer("""{"ok":false,"reason":"segment http 403"}"""))
        val back = StreamCache(kv, appVersion = 95).vm(title, false)!!
        val rows = Ranking.fromResponse(back, "Telugu", codecs)
        assertTrue(rows.single { it.provider == "multimovies" }.bytesRefused)
        assertFalse(rows.single { it.provider == "hubcloud" }.bytesRefused)
    }

    @Test fun fullAnswerByteCheckMarksTheRowAlreadyShown() {
        // The first answer had no verdict yet (segmentVerify still running); ?full=1 has it.
        val shown = Ranking.fromResponse(vmAnswer(null), "Telugu", codecs)
        assertFalse(shown.single { it.provider == "multimovies" }.bytesRefused)
        val (list, _) = Ranking.mergeMoreLanguages(shown, vmAnswer("""{"ok":false,"reason":"segment http 403"}"""), "Telugu", codecs)
        val vb = list.filter { it.provider == "multimovies" }
        assertEquals("kept once, same id", 1, vb.size)
        assertEquals(shown.single { it.provider == "multimovies" }.id, vb.single().id)
        assertTrue(vb.single().bytesRefused)
    }

    @Test fun aPinnedProvidersRefusedRowDoesNotLeadItsLanguage() {
        // REFRESH pinned multimovies by hand (keepProvider) and played the dead VidBolt row again.
        val rows = listOf(
            row("hc", "hubcloud", listOf("Telugu")),
            row("vb", "multimovies", listOf("Telugu"), refused = true),
            row("ta", "vidrift", listOf("Tamil")),
        )
        val pinned = Ranking.applyPin(rows, "multimovies", "Telugu", manual = true)
        assertEquals(listOf("hc", "vb", "ta"), pinned.map { it.id })
        // A live pinned row still leads (unchanged).
        val live = Ranking.applyPin(rows.map { it.copy(bytesRefused = false) }, "multimovies", "Telugu", manual = true)
        assertEquals("vb", live.first().id)
    }

    // ---- B: a refused segment fails over at once ------------------------------------

    @Test fun aRefusedMediaSegmentIsRecognised() {
        for (code in listOf(403, 404, 410)) {
            assertTrue(PlayPolicy.segmentRefused(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_DEFAULT, code))
            assertTrue(PlayPolicy.segmentRefused(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_AUDIO, code))
            assertTrue(PlayPolicy.segmentRefused(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_VIDEO, code))
        }
        // A playlist 403 is a stale link (REFRESH stays); a caption file is not the film.
        assertFalse(PlayPolicy.segmentRefused(C.DATA_TYPE_MANIFEST, C.TRACK_TYPE_UNKNOWN, 403))
        assertFalse(PlayPolicy.segmentRefused(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_TEXT, 403))
        // No reply (network, TLS) or a server error is not a refusal.
        assertFalse(PlayPolicy.segmentRefused(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_DEFAULT, null))
        assertFalse(PlayPolicy.segmentRefused(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_DEFAULT, 500))
        assertFalse(PlayPolicy.segmentRefused(C.DATA_TYPE_MEDIA, C.TRACK_TYPE_DEFAULT, 429))
    }

    @Test fun aRefusedSegmentFailsOverWithNoRefreshTwinOrProxy() {
        // VM VidBolt row, playing direct: was proxy retry, then REFRESH.
        val vm = row("vb", "multimovies", listOf("Telugu"), direct = "https://vm/m3u8-proxy?url=vb")
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onSegmentRefused(vm, deviceRetried = false))
        assertFalse("no proxy retry on a refused segment", DirectRoute.shouldFallBack(vm, framed = false, vmUp = true, segmentRefused = true))
        // A network or TLS failure of a direct play keeps its proxy retry.
        assertTrue(DirectRoute.shouldFallBack(vm, framed = false, vmUp = true))
        // GD mirror (REFRESH before) and a device VidBolt row (RERESOLVE before).
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onSegmentRefused(row("gd", "gdmirror", listOf("Telugu")), deviceRetried = false))
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onSegmentRefused(row("d", "multimovies", listOf("Telugu"), onDevice = "multimovies"), deviceRetried = false))
        // Kept: an on-device row whose segment token is bound to the phone's IP (VaPlayer):
        // a Wi-Fi/mobile switch makes it 403, and one re-resolve mints a token for the new IP.
        val va = row("va", "VaPlayer", listOf("Telugu"), onDevice = "VaPlayer", token = "t")
        assertEquals(FailPolicy.Action.RERESOLVE, FailPolicy.onSegmentRefused(va, deviceRetried = false))
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onSegmentRefused(va, deviceRetried = true))
    }

    // ---- C: bounded parallel pre-check ---------------------------------------------

    private val ok = FirstSegment.Result(FirstSegment.Verdict.OK, 206)
    private val refused = FirstSegment.Result(FirstSegment.Verdict.REFUSED, 403)

    @Test fun theHighestRankedPassingRowPlaysEvenWhenALaterOneAnswersFirst() = runBlocking {
        val rows = listOf(row("hc", "hubcloud", listOf("Telugu")), row("vr", "vidrock", listOf("Telugu")), row("vr2", "vidrock", listOf("Telugu")))
        val pick = coroutineScope {
            PreCheck.choose(this, rows, "Telugu") { s -> if (s.id == "hc") { delay(200); ok } else ok }
        }
        assertEquals("hc", pick?.id)
    }

    @Test fun aRefusedHeadIsSkippedInsideItsLanguage() = runBlocking {
        val rows = listOf(row("vb", "multimovies", listOf("Telugu")), row("hc", "hubcloud", listOf("Telugu")), row("ta", "vidrift", listOf("Tamil")))
        val marked = ArrayList<String>()
        val pick = coroutineScope {
            PreCheck.choose(this, rows, "Telugu", onVerdict = { s, r -> if (r.verdict == FirstSegment.Verdict.REFUSED) marked += s.id }) { s ->
                if (s.id == "vb") refused else ok
            }
        }
        assertEquals("hc", pick?.id)
        assertEquals(listOf("vb"), marked)
    }

    @Test fun aLaterLanguageNeverBeatsTheViewersLanguage() = runBlocking {
        // Every Telugu row in the window is refused: Tamil is NOT probed or picked; serial behaviour takes over.
        val probed = java.util.Collections.synchronizedList(ArrayList<String>())
        val rows = listOf(row("vb", "multimovies", listOf("Telugu")), row("gd", "gdmirror", listOf("Telugu")), row("ta", "vidrift", listOf("Tamil")))
        val pick = coroutineScope { PreCheck.choose(this, rows, "Telugu") { s -> probed += s.id; if (s.provider == "vidrift") ok else refused } }
        assertNull(pick)
        assertFalse(probed.contains("ta"))
    }

    @Test fun anUnknownAnswerNeverReordersLiveRows() = runBlocking {
        // The head times out (no verdict): it is not proven dead, so it still plays first.
        val rows = listOf(row("hc", "hubcloud", listOf("Telugu")), row("vr", "vidrock", listOf("Telugu")))
        val t0 = System.currentTimeMillis()
        val pick = coroutineScope { PreCheck.choose(this, rows, "Telugu", capMs = 300) { s -> if (s.id == "hc") { delay(5_000); ok } else ok } }
        assertEquals("hc", pick?.id)
        assertTrue("capped", System.currentTimeMillis() - t0 < 2_000)
    }

    @Test fun atMostThreeProbesRunAtOnce() = runBlocking {
        val rows = (1..6).map { row("r$it", "p$it", listOf("Telugu")) }
        val now = AtomicInteger(); val peak = AtomicInteger(); val calls = AtomicInteger()
        coroutineScope {
            PreCheck.choose(this, rows, "Telugu") { _ ->
                calls.incrementAndGet(); peak.accumulateAndGet(now.incrementAndGet(), ::maxOf); delay(100); now.decrementAndGet(); refused
            }
        }
        assertTrue("peak ${peak.get()}", peak.get() <= PreCheck.MAX_PROBES)
        assertTrue("calls ${calls.get()}", calls.get() <= PreCheck.MAX_PROBES)
    }

    @Test fun progressiveNetmirrorAndKnownRefusedRowsAreNotProbed() = runBlocking {
        val probed = java.util.Collections.synchronizedList(ArrayList<String>())
        val rows = listOf(row("nm", "netmirror", listOf("Telugu")), row("hc", "hubcloud", listOf("Telugu")))
        val pick = coroutineScope { PreCheck.choose(this, rows, "Telugu") { s -> probed += s.id; ok } }
        assertEquals("nm", pick?.id) // no verdict: never skipped
        assertFalse(probed.contains("nm"))
        val rows2 = listOf(row("vb", "multimovies", listOf("Telugu"), refused = true), row("mp4", "x", listOf("Telugu"), progressive = true), row("hc", "hubcloud", listOf("Telugu")))
        probed.clear()
        val pick2 = coroutineScope { PreCheck.choose(this, rows2, "Telugu") { s -> probed += s.id; ok } }
        assertEquals("mp4", pick2?.id)
        assertFalse(probed.contains("vb"))
        assertFalse(probed.contains("mp4"))
    }

    @Test fun aSingleCandidateIsNotProbed() = runBlocking {
        val calls = AtomicInteger()
        val rows = listOf(row("hc", "hubcloud", listOf("Telugu")), row("ta", "vidrift", listOf("Tamil")))
        val pick = coroutineScope { PreCheck.choose(this, rows, "Telugu") { _ -> calls.incrementAndGet(); refused } }
        assertEquals("hc", pick?.id)
        assertEquals(0, calls.get())
    }

    @Test fun markKeepsEveryRowAndLanguage() {
        val rows = listOf(row("vb", "multimovies", listOf("Telugu", "Tamil")), row("hc", "hubcloud", listOf("Telugu")))
        val out = PreCheck.mark(rows, setOf("vb"))
        assertEquals(rows.map { it.id }, out.map { it.id })
        assertEquals(rows.map { it.languages }, out.map { it.languages })
        assertTrue(out[0].bytesRefused)
        assertFalse(out[1].bytesRefused)
    }

    // ---- C: the probe itself (shared with the MultiMovies resolver) ----------------

    private val server = MockWebServer()
    @After fun stop() = server.shutdown()

    private fun serve(segment: () -> MockResponse) {
        val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x480\nlo.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nhi.m3u8\n"
        val variant = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n/s/seg0.ts\n#EXT-X-ENDLIST\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/m/master.m3u8" -> MockResponse().setBody(master)
                "/m/lo.m3u8", "/m/hi.m3u8" -> MockResponse().setBody(variant)
                "/s/seg0.ts" -> segment()
                else -> MockResponse().setResponseCode(404)
            }
        }
    }

    @Test fun probeReportsARefusedFirstSegment() = runBlocking {
        serve { MockResponse().setResponseCode(403) }
        val r = FirstSegment.probe(OkHttpClient(), server.url("/m/master.m3u8").toString(), 5_000)
        assertEquals(FirstSegment.Verdict.REFUSED, r.verdict)
        assertEquals(403, r.code)
    }

    @Test fun probeAcceptsAPlayableFirstSegmentWithASmallRange() = runBlocking {
        serve { MockResponse().setResponseCode(206).setBody("G".repeat(16)) }
        val r = FirstSegment.probe(OkHttpClient(), server.url("/m/master.m3u8").toString(), 5_000)
        assertEquals(FirstSegment.Verdict.OK, r.verdict)
        val reqs = (0 until server.requestCount).map { server.takeRequest() }
        val seg = reqs.single { it.path == "/s/seg0.ts" }
        assertEquals("bytes=0-15", seg.getHeader("Range"))
        // The start rung (480p under the start cap) is probed, as the player loads it first.
        assertTrue(reqs.any { it.path == "/m/lo.m3u8" })
    }

    @Test fun probeCallsAServerErrorOrSilenceUnknown() = runBlocking {
        serve { MockResponse().setResponseCode(502) }
        assertEquals(FirstSegment.Verdict.UNKNOWN, FirstSegment.probe(OkHttpClient(), server.url("/m/master.m3u8").toString(), 5_000).verdict)
        serve { MockResponse().setBody("x").setHeadersDelay(5, TimeUnit.SECONDS) }
        val t0 = System.currentTimeMillis()
        assertEquals(FirstSegment.Verdict.UNKNOWN, FirstSegment.probe(OkHttpClient(), server.url("/m/master.m3u8").toString(), 400).verdict)
        assertTrue(System.currentTimeMillis() - t0 < 2_000)
    }

}
