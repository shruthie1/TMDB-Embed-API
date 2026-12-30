package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.DirectRoute
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.RowRace
import com.chitram.app.player.RowRace.Verdict
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.SegmentStash
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Start race (RACE-SPEC.md, 2026-12-24): the cases the spec lists for both
 * platforms. Web twin: web/test/startRace.test.js on web/lib/player/startRace.js.
 * Why: TMDB 1402181 on a Fire TV took 61.4 s; about 46 s went to dead rows.
 */
class RowRaceTest {
    private fun row(id: String, provider: String, langs: List<String> = listOf("Telugu"), suspect: Boolean = false,
                    onDevice: String? = null, progressive: Boolean = false, host: String = "$id.example") =
        Source(id, provider, provider, "https://vm/m3u8-proxy?url=https%3A%2F%2F$host%2Fm.m3u8", progressive, "1080p", emptyList(), langs, false, false,
            emptyList(), null, null, false, onDevice = onDevice, directUrl = "https://$host/m.m3u8", lengthSuspect = suspect)

    private val tsSegment: ByteArray = ByteArray(188 * 40).also { b -> for (i in b.indices step 188) b[i] = 0x47 }


    // ---- Which rows race ----

    @Test fun teluguBeatsAFasterHindiRow() {
        // v2: the head plays at once and is never probed; only Telugu rows wait beside it.
        val rows = listOf(row("a", "castletv"), row("h", "vidrift", listOf("Hindi")), row("b", "hubcloud"))
        assertEquals(listOf("b"), RowRace.hedgeRows(rows, rows[0], "Telugu", picked = false).rows.map { it.id })
    }

    @Test fun anUnlabelledRowIsNotRacedWhenTheHeadIsLabelled() {
        val rows = listOf(row("a", "castletv"), row("u", "vidrift", emptyList()), row("b", "hubcloud"))
        assertEquals(listOf("b"), RowRace.hedgeRows(rows, rows[0], "Telugu", false).rows.map { it.id })
    }

    @Test fun aSuspectRowStaysOutUnlessEveryRowIsSuspect() {
        val mixed = listOf(row("a", "castletv"), row("s", "vidrift", suspect = true), row("b", "hubcloud"))
        assertEquals(listOf("b"), RowRace.hedgeRows(mixed, mixed[0], "Telugu", false).rows.map { it.id })
        val all = listOf(row("a", "castletv", suspect = true), row("b", "hubcloud", suspect = true))
        assertEquals(listOf("b"), RowRace.hedgeRows(all, all[0], "Telugu", false).rows.map { it.id })
    }

    @Test fun netMirrorVaPlayerAndTokenRowsAreNeverFetched() {
        val rows = listOf(row("n", "netmirror"), row("d", "castletv", onDevice = "netmirror"), row("v", "vaplayer"), row("a", "castletv", host = "c2.example"), row("b", "hubcloud"))
        assertEquals(listOf("a", "b"), RowRace.hedgeRows(rows, rows[0], "Telugu", false).rows.map { it.id })
    }

    @Test fun neverRacedComesFromTheRecordRaceFlag() {
        // Shipped: netmirror and vaplayer race false; newtv, catalogue and token rows never race.
        assertTrue(RowRace.neverRaced(row("n", "NetMirror")))
        assertTrue(RowRace.neverRaced(row("v", "x", onDevice = "VaPlayer")))
        assertTrue(RowRace.neverRaced(row("t", "NetmirrorNewTV")))
        assertTrue(RowRace.neverRaced(row("p", "newtv-primevideo")))
        assertTrue(RowRace.neverRaced(row("c", "castletv").copy(segmentToken = "tok")))
        assertTrue(RowRace.neverRaced(row("netmirror-12", "castletv")))
        assertFalse(RowRace.neverRaced(row("h", "hubcloud")))
        try {
            com.chitram.app.data.ProviderRecords.use(com.chitram.app.data.ProviderRecords.parse(kotlinx.serialization.json.Json.parseToJsonElement(
                """[{"id":"hubcloud","client":{"race":false}},{"id":"vaplayer","client":{"race":true}}]""")))
            assertTrue(RowRace.neverRaced(row("h", "hubcloud")))
            assertFalse(RowRace.neverRaced(row("v", "vaplayer")))
            assertTrue("netmirror stays off", RowRace.neverRaced(row("n", "netmirror")))
        } finally {
            com.chitram.app.data.ProviderRecords.resetToShipped()
        }
    }

    @Test fun oneRowPerProviderAndHostAtMostTwoBesideTheHead() {
        val rows = listOf(row("a", "castletv"), row("a2", "castletv", host = "z.example"), row("b", "hubcloud", host = "a.example"),
            row("c", "mapple"), row("d", "vidout"), row("e", "insertunit"))
        assertEquals(listOf("c", "d"), RowRace.hedgeRows(rows, rows[0], "Telugu", false).rows.map { it.id })
    }

    @Test fun aViewerPickOrASingleRowMeansNoRace() {
        val rows = listOf(row("a", "castletv"), row("b", "hubcloud"))
        assertEquals("viewer-pick", RowRace.hedgeRows(rows, rows[0], "Telugu", picked = true).why)
        assertEquals("one-row", RowRace.hedgeRows(rows.take(1), rows[0], "Telugu", false).why)
        val vm = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        assertTrue("a pick cancels the race", Regex("""if \(p\[0] in setOf\([^)]*"src"[^)]*\)\) \{ raceRun\?\.cancel\(\)""").containsMatchIn(vm))
    }

    // ---- Media bytes ----

    @Test fun placeholderLosesAndItsRowStaysInTheList() {
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47) + ByteArray(66)
        assertEquals(Verdict.REFUSED, RowRace.judgeMedia(png, png.size, png.size.toLong()).first)
        val page = "<!DOCTYPE html><html>blocked</html>".toByteArray()
        assertEquals("html", RowRace.judgeMedia(page, page.size, 5000).second)
        assertEquals(Verdict.PROVEN, RowRace.judgeMedia(tsSegment, tsSegment.size, tsSegment.size.toLong()).first)
        // CastleTV: TS behind a fake image header.
        val disguised = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47) + ByteArray(100) + tsSegment
        assertEquals(Verdict.PROVEN, RowRace.judgeMedia(disguised, minOf(4096, disguised.size), disguised.size.toLong()).first)

        // The refused row stays in the list, unmarked; it sinks inside its language for this play.
        val rows = listOf(row("a", "castletv"), row("b", "hubcloud"))
        val refused = RowRace.refusedIds(mapOf("a" to RowRace.Result(Verdict.REFUSED, "image"), "b" to RowRace.Result(Verdict.PROVEN)))
        assertEquals(listOf("b", "a"), PlayPolicy.ordered(rows, emptySet(), "Telugu", null, refused = refused).map { it.id })
        assertFalse(rows.first().bytesRefused)
    }

    @Test fun mp4LengthComesFromMvhd() {
        val b = ByteArray(64)
        "mvhd".toByteArray().copyInto(b, 8)
        // version 0: timescale at +16, duration at +20 from the box type
        fun put(at: Int, v: Long) { for (k in 0..3) b[at + k] = (v shr (24 - 8 * k)).toByte() }
        put(8 + 16, 1000); put(8 + 20, 8_280_000)
        assertEquals(8280.0, RowRace.mp4DurationSec(b, b.size)!!, 0.01)
    }

    // ---- The decision ----

    @Test fun aProvenHeadWinsAtOnce() {
        val rows = listOf(row("a", "castletv"), row("b", "hubcloud"))
        val d = RowRace.pickWinner(rows, mapOf("a" to RowRace.Result(Verdict.PROVEN, atMs = 100)), startedAt = 0, now = 100)
        assertTrue(d.decided); assertEquals("a", d.winner?.id)
    }

    @Test fun aLowerRowWaitsTheGraceForTheHead() {
        val rows = listOf(row("a", "castletv"), row("b", "hubcloud"))
        val r = mapOf("b" to RowRace.Result(Verdict.PROVEN, atMs = 200))
        assertEquals(200 + RowRace.RACE_GRACE_MS, RowRace.pickWinner(rows, r, 0, 250).waitUntil)
        assertEquals("b", RowRace.pickWinner(rows, r, 0, 200 + RowRace.RACE_GRACE_MS).winner?.id)
    }

    @Test fun aShorterCopyLosesToAFullOneAndAWrongLengthNeverWins() {
        val rows = listOf(row("a", "castletv"), row("b", "hubcloud"))
        val r = mapOf("a" to RowRace.Result(Verdict.PROVEN, atMs = 10, length = RowRace.Length.SHORTER),
            "b" to RowRace.Result(Verdict.PROVEN, atMs = 900, length = RowRace.Length.OK))
        assertEquals("b", RowRace.pickWinner(rows, r, 0, 900).winner?.id)
        val m = mapOf("a" to RowRace.Result(Verdict.PROVEN, atMs = 10, length = RowRace.Length.MISMATCH), "b" to RowRace.Result(Verdict.REFUSED))
        assertNull(RowRace.pickWinner(rows, m, 0, 20).winner)
        assertEquals(RowRace.Length.SHORTER, RowRace.lengthOf(5965.0, 138, movie = true, strict = false))
        assertEquals(RowRace.Length.MISMATCH, RowRace.lengthOf(5965.0, 138, movie = true, strict = true))
    }

    @Test fun allFailMeansTheHeadPlaysAsToday() {
        val rows = listOf(row("a", "castletv"), row("b", "hubcloud"), row("c", "mapple"))
        val all = rows.associate { it.id to RowRace.Result(Verdict.REFUSED, "http 403") }
        val d = RowRace.pickWinner(rows, all, startedAt = 0, now = 10)
        assertTrue(d.decided); assertNull(d.winner)
    }

    // ---- Reuse ----

    private val server = MockWebServer()
    @After fun stop() = runCatching { server.shutdown() }.let { }

    @Test fun theWinnerAndLosersAreReusedWithoutANewFetch() {
        val hits = CopyOnWriteArrayList<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                hits += request.path!!
                return when (request.path) {
                    "/m.m3u8" -> MockResponse().setHeader("Content-Type", "application/vnd.apple.mpegurl")
                        .setBody("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nv.m3u8\n")
                    "/v.m3u8" -> MockResponse().setHeader("Content-Type", "application/vnd.apple.mpegurl")
                        .setBody("#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\ns0.ts\n#EXTINF:6.0,\ns1.ts\n#EXT-X-ENDLIST\n")
                    "/s0.ts" -> MockResponse().setHeader("Content-Type", "video/mp2t").setBody(Buffer().write(tsSegment))
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        server.start()
        val cache = PlaylistCache()
        val client = PlaylistInterceptor.attach(OkHttpClient(), cache) { listOf("te") }
        val res = RowRace.fetchRow(client, server.url("/m.m3u8").toString(), progressive = false, deadlineMs = System.currentTimeMillis() + 4000, record = cache.segments.ticket())
        assertEquals(Verdict.PROVEN, res.verdict)
        assertEquals(12.0, res.durationSec!!, 0.01)
        assertTrue(res.kept)
        val before = hits.size
        // The player's own asks: master, playlist and first segment, all from memory.
        for (p in listOf("/m.m3u8", "/v.m3u8", "/s0.ts")) client.newCall(Request.Builder().url(server.url(p)).build()).execute().use { assertEquals(200, it.code); it.body!!.bytes() }
        assertEquals("no new request: $hits", before, hits.size)
        assertEquals(0L, cache.segments.size())
        // Failover order: a proven loser first inside its language.
        val rows = listOf(row("x", "castletv"), row("y", "hubcloud"), row("z", "mapple"))
        assertEquals("z", PlayPolicy.ordered(rows, setOf("x"), "Telugu", null, proven = setOf("z")).first().id)
    }

    @Test fun keptSegmentsAreCappedAndFreed() {
        val s = SegmentStash()
        assertFalse(s.put("u", ByteArray(SegmentStash.MAX_ENTRY_BYTES + 1), null, s.ticket()))
        assertTrue(s.put("a", ByteArray(1000), null, s.ticket()))
        assertEquals(1000L, s.clear())
        assertEquals(8 * 1024 * 1024, RowRace.SEGMENT_READ_CAP)
    }

    // ---- No repeats on the same dead row ----

    @Test fun noRepeatAfterAliveNoFrame() {
        assertTrue(FailPolicy.aliveNoFrameNext(alive = true, lastPlayable = false))
        assertFalse("the last row keeps today's patience", FailPolicy.aliveNoFrameNext(alive = true, lastPlayable = true))
        assertFalse("no answer at all keeps today's path", FailPolicy.aliveNoFrameNext(alive = false, lastPlayable = false))
        assertEquals(RowRace.PROVEN_NO_FRAME_MS, RowRace.provenNoFrameMs(proven = true, lastPlayable = false))
        assertNull(RowRace.provenNoFrameMs(proven = true, lastPlayable = true))
        assertNull(RowRace.provenNoFrameMs(proven = false, lastPlayable = false))
        // judgeDead takes the next row before any re-resolve or device twin, and has no proxy retry.
        val vm = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        val body = vm.substringAfter("private fun judgeDead(").substringBefore("private fun ")
        assertTrue(body.indexOf("aliveNoFrameNext") in 1 until body.indexOf("FailPolicy.onError("))
        assertFalse(body.contains("FallBack("))
    }

    // ---- Certificate errors (TV clock 17 days behind) ----

    @Test fun aCertificateFailureIsDetectedAndTheHostKeepsItsDirectTry() {
        val chain = javax.net.ssl.SSLHandshakeException("Chain validation failed")
        val anchor = javax.net.ssl.SSLHandshakeException("java.security.cert.CertPathValidatorException: Trust anchor for certification path not found.")
        assertTrue(RowRace.isCertError(java.io.IOException(chain)))
        assertTrue(RowRace.isCertError(anchor))
        assertFalse(RowRace.isCertError(java.net.SocketTimeoutException("timeout")))
        // Owner decision 2026-12-26: no proxy retry and no learned proxy switch after a certificate failure.
        val b = row("b", "vidrift", host = "cdn.example").copy(directUrl = "https://cdn.example/other.m3u8")
        assertTrue(DirectRoute.isDirect(DirectRoute.forPlay(b)))
    }

    // ---- Same constants as the web (guard) ----

    @Test fun theConstantsMatchTheWeb() {
        val js = listOf(File("../../web/lib/player/startRace.js"), File("../web/lib/player/startRace.js")).first { it.exists() }.readText()
        fun num(name: String): Long {
            val m = Regex("""export const $name = ([0-9 *]+);""").find(js) ?: error("$name missing in startRace.js")
            return m.groupValues[1].split('*').map { it.trim().toLong() }.reduce { x, y -> x * y }
        }
        assertEquals(num("RACE_ROWS"), RowRace.RACE_ROWS.toLong())
        assertEquals(num("RACE_GRACE_MS"), RowRace.RACE_GRACE_MS)
        assertEquals(num("RACE_MAX_MS"), RowRace.RACE_MAX_MS)
        assertEquals(num("PROVEN_NO_FRAME_MS"), RowRace.PROVEN_NO_FRAME_MS)
        assertEquals(num("RACE_MP4_BYTES"), RowRace.RACE_MP4_BYTES.toLong())
        assertEquals(num("RACE_MIN_SEGMENT_BYTES"), RowRace.RACE_MIN_SEGMENT_BYTES.toLong())
        // Hedge timings differ by platform on purpose (RACE-SPEC-V2.md): both declare both.
        if (js.contains("HEDGE_START_MS")) { num("HEDGE_START_MS"); num("HEDGE_SWITCH_MS") }
        assertTrue(RowRace.HEDGE_START_MS > 0 && RowRace.HEDGE_SWITCH_MS > RowRace.HEDGE_START_MS)
    }
}
