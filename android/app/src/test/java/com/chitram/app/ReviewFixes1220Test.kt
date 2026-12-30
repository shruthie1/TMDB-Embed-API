package com.chitram.app

import com.chitram.app.player.FailPolicy
import com.chitram.app.resolve.DisguisedTs
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.StreamInterceptor
import java.io.File
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * docs/diagnostics/2026-12-20-review-mapple-vaplayer-netmirror.md and
 * 2026-12-20-review-vidrock-castle-vidout.md: vaplayer JPEG-wrapped TS segments,
 * the mapple 15 s bumper, the vidout cold-segment 404.
 */
class ReviewFixes1220Test {
    private val server = MockWebServer()
    private val client = OkHttpClient()

    @Before fun start() = server.start()
    @After fun stop() = server.shutdown()

    // ---- vaplayer: JPEG before the TS stream --------------------------------

    @Test fun measuredLayoutFindsTheTsStartAfterTheJpeg() {
        // 1384528: JPEG EOI ends at 139160, first sync at 139162.
        val body = Fixtures1220.jpeg(139_160) + byteArrayOf(0, 0) + Fixtures1220.ts(6)
        assertEquals(139_162, DisguisedTs.skip(body))
    }

    @Test fun threePacketsAreEnoughTwoAreNot() {
        assertEquals(1000, DisguisedTs.skip(Fixtures1220.jpeg(1000) + Fixtures1220.ts(3)))
        assertEquals(0, DisguisedTs.skip(Fixtures1220.jpeg(1000) + Fixtures1220.ts(2)))
    }

    @Test fun nothingIsSkippedWithoutTheJpegPrefixOrWithoutTs() {
        assertEquals(0, DisguisedTs.skip(Fixtures1220.ts(6)))
        assertEquals(0, DisguisedTs.skip(byteArrayOf(1, 2, 3) + Fixtures1220.jpeg(500) + Fixtures1220.ts(6)))
        assertEquals(0, DisguisedTs.skip(Fixtures1220.jpeg(20_000)))
        assertTrue(DisguisedTs.jpegPrefixed(Fixtures1220.jpeg(10)))
        assertFalse(DisguisedTs.jpegPrefixed(Fixtures1220.ts(1)))
    }

    private fun fetch(provider: String?, body: ByteArray, type: String): Pair<okhttp3.Headers, ByteArray> {
        server.enqueue(MockResponse().setHeader("Content-Type", type).setBody(okio.Buffer().write(body)))
        val c = StreamInterceptor.client(client, emptyMap(), "T", provider = provider)
        return c.newCall(Request.Builder().url(server.url("/seg/0.jpg")).build()).execute().use { it.headers to it.body!!.bytes() }
    }

    @Test fun vaplayerImageSegmentIsServedFromTheTsSync() {
        val ts = Fixtures1220.ts(20)
        val (h, got) = fetch("VaPlayer", Fixtures1220.jpeg(139_160) + byteArrayOf(0, 0) + ts, "image/jpeg")
        assertArrayEquals(ts, got)
        assertEquals("${ts.size}", h["Content-Length"])
        assertEquals("video/mp2t", h["Content-Type"])
    }

    @Test fun otherProvidersAndOtherBodiesAreLeftAlone() {
        val disguised = Fixtures1220.jpeg(5_000) + Fixtures1220.ts(5)
        assertArrayEquals(disguised, fetch("vidrock", disguised, "image/jpeg").second)
        assertArrayEquals(disguised, fetch(null, disguised, "image/jpeg").second)
        // Not an image type: untouched even for vaplayer.
        assertArrayEquals(disguised, fetch("VaPlayer", disguised, "video/mp2t").second)
        // An image with no TS after it: untouched (the player fails as before; the resolve check rejects it).
        val jpegOnly = Fixtures1220.jpeg(30_000)
        assertArrayEquals(jpegOnly, fetch("VaPlayer", jpegOnly, "image/jpeg").second)
        // A plain TS segment: untouched.
        val plain = Fixtures1220.ts(5)
        assertArrayEquals(plain, fetch("VaPlayer", plain, "image/jpeg").second)
    }

    @Test fun everyVaplayerPlayerClientStrips() {
        // The player (PlayerVm.sourceFor, probeClient, previewSourceFor), FileTags and cast (forRow) pass the row's provider.
        val src = listOf("src/main/java/com/chitram/app", "app/src/main/java/com/chitram/app").map { File(it) }.first { it.exists() }
        val vm = File(src, "player/PlayerVm.kt").readText()
        assertEquals(3, Regex("""(?s)StreamInterceptor\.playerClient\((?:(?!playerClient).){0,400}?provider = s\.provider""").findAll(vm).count())
        assertTrue(File(src, "resolve/FileTags.kt").readText().contains("provider = s.provider"))
        assertTrue(File(src, "resolve/StreamHttp.kt").readText().contains("signedFrom(s), provider = s.provider"))
    }

    // ---- mapple: short ENDLIST playlist -------------------------------------

    private val bumper = "#EXTM3U\n#EXT-X-TARGETDURATION:15\n#EXTINF:15.0,\nseg0.ts\n#EXT-X-ENDLIST\n"

    @Test fun shortVodNeedsRuntimeAndEndlist() {
        assertTrue(MappleResolver.shortVod(bumper, 178))
        assertFalse("no runtime: current behaviour", MappleResolver.shortVod(bumper, null))
        assertFalse(MappleResolver.shortVod(bumper, 0))
        assertFalse("no ENDLIST: not judged", MappleResolver.shortVod(bumper.replace("#EXT-X-ENDLIST\n", ""), 178))
        val full = "#EXTM3U\n" + "#EXTINF:6.0,\ns.ts\n".repeat(1780) + "#EXT-X-ENDLIST\n" // 178 min
        assertFalse(MappleResolver.shortVod(full, 178))
        val at82 = "#EXTM3U\n" + "#EXTINF:6.0,\ns.ts\n".repeat(1460) + "#EXT-X-ENDLIST\n" // 146 min = 82% of 178
        assertFalse(MappleResolver.shortVod(at82, 178))
        val under = "#EXTM3U\n" + "#EXTINF:6.0,\ns.ts\n".repeat(1450) + "#EXT-X-ENDLIST\n"
        // A film's shorter version (145 of 178 min) reaches the list; the player decides.
        assertFalse(MappleResolver.shortVod(under, 178))
        // An episode keeps one level (0.82).
        assertTrue(MappleResolver.shortVod(under, 178, movie = false))
        val at60 = "#EXTM3U\n" + "#EXTINF:6.0,\ns.ts\n".repeat(1060) + "#EXT-X-ENDLIST\n" // 106 min, 0.596
        assertTrue("under 0.6: broken or another film", MappleResolver.shortVod(at60, 178))
        // Floor min(40 min, 0.6 x runtime) since 2026-12-24: 39 of 60 min (0.65) is a shorter version.
        val floor = "#EXTM3U\n" + "#EXTINF:6.0,\ns.ts\n".repeat(390) + "#EXT-X-ENDLIST\n" // 39 min of 60
        assertFalse("0.65 of a 60-min film: a shorter version", MappleResolver.shortVod(floor, 60))
        val frag = "#EXTM3U\n" + "#EXTINF:6.0,\ns.ts\n".repeat(160) + "#EXT-X-ENDLIST\n" // 16 min of 35
        assertTrue("under 0.6 of a 35-min film", MappleResolver.shortVod(frag, 35))
    }

    // ---- vidout: one retry on a cold-segment 404 ----------------------------

    @Test fun firstSegmentRetryComesFromTheRecordFlag() {
        try {
            val served = com.chitram.app.data.ProviderRecords.parse(kotlinx.serialization.json.Json.parseToJsonElement(
                """[{"id":"vidout","client":{"retryFirst404":false}},{"id":"vidrock","client":{"retryFirst404":true}}]"""))
            com.chitram.app.data.ProviderRecords.use(served)
            assertFalse(FailPolicy.segmentRetryOnce("vidout", 404, retried = false))
            assertTrue(FailPolicy.segmentRetryOnce("vidrock", 404, retried = false))
            assertFalse("only once", FailPolicy.segmentRetryOnce("vidrock", 404, retried = true))
            assertFalse(FailPolicy.segmentRetryOnce("vidrock", 403, retried = false))
        } finally {
            com.chitram.app.data.ProviderRecords.resetToShipped()
        }
    }

    @Test fun vidout404GetsOneRetryOthersFailOverAtOnce() {
        assertTrue(FailPolicy.segmentRetryOnce("vidout", 404, retried = false))
        assertTrue(FailPolicy.segmentRetryOnce("VIDOUT", 404, retried = false))
        assertFalse("only once", FailPolicy.segmentRetryOnce("vidout", 404, retried = true))
        assertFalse(FailPolicy.segmentRetryOnce("vidout", 403, retried = false))
        assertFalse(FailPolicy.segmentRetryOnce("vidout", 410, retried = false))
        for (p in listOf("vidrock", "castletv", "multimovies", "VaPlayer", "mapple", null))
            assertFalse("$p", FailPolicy.segmentRetryOnce(p, 404, retried = false))
        assertEquals(2_000L, FailPolicy.SEGMENT_RETRY_MS)
        // The refusal itself is unchanged: next row now.
        val vidrock = Fixtures1220.source("vidrock")
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onSegmentRefused(vidrock, deviceRetried = false))
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onSegmentRefused(Fixtures1220.source("vidout"), deviceRetried = false))
    }

    @Test fun playerWiresTheVidoutRetryBeforeTheRefusal() {
        val src = listOf("src/main/java/com/chitram/app", "app/src/main/java/com/chitram/app").map { File(it) }.first { it.exists() }
        val vm = File(src, "player/PlayerVm.kt").readText()
        val body = vm.substringAfter("private fun onLoadFailed(").substringBefore("\n    }\n")
        val retry = body.indexOf("FailPolicy.segmentRetryOnce(")
        assertTrue(retry > 0)
        assertTrue("retry is checked before the refusal fails over", retry < body.indexOf("onSegmentRefused(s, code!!, uri)"))
        assertTrue(vm.contains("segmentRetried.clear()"))
    }
}

/** Byte fixtures for [ReviewFixes1220Test] and the vaplayer resolve test. */
object Fixtures1220 {
    /** A JPEG-like block of [size] bytes: FF D8 ... FF D9, with stray 0x47 bytes that are not at a 188 stride. */
    fun jpeg(size: Int): ByteArray = ByteArray(size) { i ->
        when (i) {
            0 -> 0xFF.toByte(); 1 -> 0xD8.toByte()
            size - 2 -> 0xFF.toByte(); size - 1 -> 0xD9.toByte()
            else -> if (i % 257 == 0) 0x47 else ((i * 31) % 251 + 1).toByte().let { if (it == 0x47.toByte()) 0x48 else it }
        }
    }

    /** [n] MPEG-TS packets: sync byte, then filler with no 0x47. */
    fun ts(n: Int): ByteArray = ByteArray(n * 188) { i -> if (i % 188 == 0) 0x47 else ((i % 188) % 60 + 1).toByte() }

    fun source(provider: String) = com.chitram.app.data.Source(
        "id-$provider", provider, provider, "https://cdn.test/$provider/master.m3u8", false, "1080p", emptyList(), emptyList(), false, false,
        emptyList(), null, null, false,
    )
}
