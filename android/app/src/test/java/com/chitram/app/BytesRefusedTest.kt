package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.RawStream
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import com.chitram.app.resolve.MultiMoviesResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * O.M: Operation Mole 1384528 (2026-12-19, mm-om-device.md): VidBolt's
 * proxy.vidbolt.xyz master and variant answer 200 but every segment answers 403
 * (VM and laptop alike). The server marks such a row `byteCheck {ok:false}` and
 * sinks it; the APK ignored the mark, put the row next to HubCloud, and on its
 * 403 refreshed every link and played the same provider again.
 */
class BytesRefusedTest {
    private val codecs = CodecSupport { _, _ -> null }

    private fun row(id: String, provider: String, langs: List<String>, refused: Boolean = false, onDevice: String? = null) =
        Source(id, provider, provider, "https://vm/m3u8-proxy?url=$id", false, "1080p", emptyList(), langs, false, false,
            emptyList(), null, null, false, onDevice = onDevice, bytesRefused = refused)

    // ---- Server rows carry the byte check ----------------------------------------

    @Test fun serverByteCheckFailedMarksTheRow() {
        val json = Json { ignoreUnknownKeys = true }
        val bad = json.decodeFromString(RawStream.serializer(),
            """{"url":"https://vm/m3u8-proxy?url=a","provider":"gdmirror","quality":"1080p","languages":["Telugu"],"byteCheck":{"ok":false,"reason":"segment http 403"}}""")
        val ok = json.decodeFromString(RawStream.serializer(),
            """{"url":"https://vm/m3u8-proxy?url=b","provider":"hubcloud","quality":"1080p","languages":["Telugu"],"byteCheck":{"ok":true}}""")
        val none = json.decodeFromString(RawStream.serializer(),
            """{"url":"https://vm/m3u8-proxy?url=c","provider":"vidrock","quality":"1080p","languages":["Telugu"]}""")
        assertTrue(Ranking.toSource(bad, 0, codecs)!!.bytesRefused)
        assertFalse(Ranking.toSource(ok, 1, codecs)!!.bytesRefused)
        assertFalse(Ranking.toSource(none, 2, codecs)!!.bytesRefused)
    }

    // ---- A refused row fails over at once ------------------------------------------

    @Test fun refusedRowFailsOverWithoutRefreshDeviceOrReResolve() {
        // VM VidBolt row: was DEVICE (same dead master), then REFRESH on 403.
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onError(row("mm", "multimovies", listOf("Telugu"), refused = true), 403, refreshedOnce = false))
        // GD mirror / VidBolt: was REFRESH (every link re-resolved, then the same provider again).
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onError(row("gd", "gdmirror", listOf("Telugu"), refused = true), 403, refreshedOnce = false))
        // Device VidBolt row: was RERESOLVE (a 5 s VidBolt run giving the same master).
        assertEquals(FailPolicy.Action.FAILOVER, FailPolicy.onError(row("dev", "multimovies", listOf("Telugu"), refused = true, onDevice = "multimovies"), 403, refreshedOnce = false))
        // Unmarked rows keep their recovery.
        // App gdcine: GD mirror runs on the device (resolveOn both), so a VM row asks its device twin first,
        // and after the twin was tried it still refreshes on 403.
        assertEquals(FailPolicy.Action.DEVICE, FailPolicy.onError(row("gd", "gdmirror", listOf("Telugu")), 403, refreshedOnce = false))
        assertEquals(FailPolicy.Action.REFRESH, FailPolicy.onError(row("gd", "gdmirror", listOf("Telugu")), 403, refreshedOnce = false, twinTried = true))
        assertEquals(FailPolicy.Action.RERESOLVE, FailPolicy.onError(row("dev", "multimovies", listOf("Telugu"), onDevice = "multimovies"), 403, refreshedOnce = false))
        // Offline still waits: the byte check says nothing about the network.
        assertEquals(FailPolicy.Action.WAIT_ONLINE, FailPolicy.onError(row("gd", "gdmirror", listOf("Telugu"), refused = true), null, refreshedOnce = false, offline = true))
    }

    // ---- A refused row sinks inside its language, never below another language -------

    @Test fun nextAlivePrefersAWorkingRowInTheSameLanguage() {
        val rows = listOf(
            row("vb", "multimovies", listOf("Telugu"), refused = true),
            row("gd", "gdmirror", listOf("Telugu"), refused = true),
            row("hc", "hubcloud", listOf("Telugu")),
            row("ta", "vidrift", listOf("Tamil")),
        )
        assertEquals("hc", PlayPolicy.nextAlive(rows, emptySet(), "Telugu", null)!!.id)
        // Telugu is not lost: a refused Telugu row still comes before a working Tamil one.
        assertEquals("vb", PlayPolicy.nextAlive(rows, setOf("hc"), "Telugu", null)!!.id)
    }

    @Test fun rankAndMenuSinkRefusedRowsInsideTheirGroup() {
        val rows = listOf(
            row("vb", "multimovies", listOf("Telugu"), refused = true),
            row("hc", "hubcloud", listOf("Telugu")),
            row("ta", "vidrift", listOf("Tamil")),
        )
        assertEquals(listOf("hc", "vb", "ta"), Ranking.rank(rows, "Telugu").map { it.id })
        assertEquals(listOf("hc", "vb", "ta"), Ranking.menuOrder(rows).map { it.id })
    }

    // ---- Device VidBolt: the server's first-segment check -------------------------

    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')

    @Before fun fresh() = MultiMoviesResolver.resetServerState()
    @After fun stop() = server.shutdown()

    private fun serve(segmentCode: Int) {
        val master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Telugu\",LANGUAGE=\"te\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1920x804,AUDIO=\"a\"\nv.m3u8\n"
        val variant = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n/s/seg0\n#EXTINF:6,\n/s/seg1\n#EXT-X-ENDLIST\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                return when {
                    path.startsWith("/api/resolve") -> MockResponse().setBody("""{"stream":{"server":"x","sources":[{"url":"$base/m/master.m3u8","kind":"hls","quality":"1080p","language":"Telugu"}]}}""")
                    path == "/m/master.m3u8" -> MockResponse().setBody(master)
                    path == "/m/v.m3u8" -> MockResponse().setBody(variant)
                    path == "/m/a.m3u8" -> MockResponse().setBody(variant)
                    path == "/s/seg0" -> if (segmentCode == 200) MockResponse().setBody("G".repeat(188)) else MockResponse().setResponseCode(segmentCode)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    @Test fun deviceRowWhoseFirstSegmentIs403IsMarkedAndKept() = runBlocking {
        serve(403)
        val rows = MultiMoviesResolver(OkHttpClient(), origin = base, segmentCheckMs = 10_000).resolveAll("movie", 1384528, 0, 0)
        assertEquals(1, rows.size) // kept, never dropped: Telugu stays visible
        assertTrue(rows[0].segmentRefused)
        assertEquals(listOf("Telugu"), rows[0].audio.mapNotNull { it.label })
    }

    @Test fun deviceRowWhoseFirstSegmentAnswersIsNotMarked() = runBlocking {
        serve(200)
        val rows = MultiMoviesResolver(OkHttpClient(), origin = base, segmentCheckMs = 10_000).resolveAll("movie", 1384528, 0, 0)
        assertEquals(1, rows.size)
        assertFalse(rows[0].segmentRefused)
    }
}
