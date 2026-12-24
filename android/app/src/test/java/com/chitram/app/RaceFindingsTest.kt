package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Source
import com.chitram.app.player.DirectRoute
import com.chitram.app.player.PlayLoads
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.RowRace
import com.chitram.app.player.RowRace.Verdict
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.SegmentStash
import com.chitram.app.resolve.StreamCache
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * APK review of the start race, 2026-12-24 (APK-FIXES.md F1 to F8), taken over from
 * the review's probe tests (they asserted the faults; these assert the fixes), and the
 * last main-thread paths (failover merges, the StreamCache write after a failed play).
 */
class RaceFindingsTest {
    private fun row(id: String, provider: String, langs: List<String>, host: String = "$id.example") =
        Source(id, provider, provider, "https://vm/m3u8-proxy?url=https%3A%2F%2F$host%2Fm.m3u8", false, "1080p", emptyList(), langs, false, false,
            emptyList(), null, null, false, directUrl = "https://$host/m.m3u8")
    private val ts: ByteArray = ByteArray(188 * 40).also { b -> for (i in b.indices step 188) b[i] = 0x47 }
    private val srv = MockWebServer()
    @After fun stop() { runCatching { srv.shutdown() }; DirectRoute.resetCertForTest() }
    private fun root() = listOf(File("src/main/java/com/chitram/app"), File("app/src/main/java/com/chitram/app")).first { it.isDirectory }
    private fun vmText() = File(root(), "player/PlayerVm.kt").readText()
    private fun body(text: String, name: String): String {
        val at = Regex("""\n    (private |internal |override )?(suspend )?fun $name\(""").find(text)?.range?.first ?: error("$name not found")
        val end = Regex("""\n    (private |internal |override )?(suspend )?fun """).find(text, at + 10)?.range?.first ?: text.length
        return text.substring(at, end)
    }

    // F1: rows are grouped by the head's own language, never "any other language".
    @Test fun f1_aHindiHeadNeverRacesTamilOrEnglishRows() {
        val h = row("h", "vidrift", listOf("Hindi"))
        val rows = listOf(h, row("t", "castletv", listOf("Tamil")), row("e", "hubcloud", listOf("English")), row("h2", "mapple", listOf("Hindi")))
        assertEquals(listOf("h2"), RowRace.hedgeRows(rows, h, "Telugu", picked = false).rows.map { it.id })
        val te = row("te", "vidout", listOf("Telugu", "Hindi"))
        assertEquals("a Telugu head races Telugu rows only", emptyList<String>(), RowRace.hedgeRows(listOf(te) + rows, te, "Telugu", false).rows.map { it.id })
    }

    // F2: a redirected master is read against its final url, in the race and in the player.
    @Test fun f2_aRedirectedMasterResolvesAgainstItsFinalUrlInTheRaceAndThePlayer() {
        val seen = CopyOnWriteArrayList<String>()
        srv.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse { val p = request.path!!; seen += p; return when (p) {
                "/a/master.m3u8" -> MockResponse().setResponseCode(302).setHeader("Location", "/b/master.m3u8")
                "/b/master.m3u8" -> MockResponse().setHeader("Content-Type", "application/vnd.apple.mpegurl").setBody("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nv.m3u8\n")
                "/b/v.m3u8" -> MockResponse().setHeader("Content-Type", "application/vnd.apple.mpegurl").setBody("#EXTM3U\n#EXTINF:6,\ns0.ts\n#EXT-X-ENDLIST\n")
                "/b/s0.ts" -> MockResponse().setBody(Buffer().write(ts))
                else -> MockResponse().setResponseCode(404) } }
        }
        srv.start()
        val cache = PlaylistCache()
        val client = PlaylistInterceptor.attach(OkHttpClient(), cache) { listOf("tel") }
        val url = srv.url("/a/master.m3u8").toString()
        val r = RowRace.fetchRow(client, url, progressive = false, deadlineMs = System.currentTimeMillis() + 4000, record = cache.segments.ticket())
        assertEquals("reason=${r.reason} paths=$seen", Verdict.PROVEN, r.verdict)
        val before = seen.size
        // The player (media3 takes the base uri from response.request.url): the kept master names the final url.
        val base = client.newCall(Request.Builder().url(url).build()).execute().use { it.request.url }
        assertEquals("/b/master.m3u8", base.encodedPath)
        client.newCall(Request.Builder().url(base.resolve("v.m3u8")!!).build()).execute().use { assertTrue(it.isSuccessful) }
        client.newCall(Request.Builder().url(base.resolve("s0.ts")!!).build()).execute().use { assertEquals(ts.size, it.body!!.bytes().size) }
        assertEquals("nothing fetched twice: $seen", before, seen.size)
    }

    // F3: a race verdict is for this play only and never blocks a hand pick.
    @Test fun f3_aRaceRefusalSinksTheRowButAHandPickPlaysIt() {
        val a = row("a", "castletv", listOf("Telugu")); val b = row("b", "vidrift", listOf("Telugu")); val c = row("c", "mapple", listOf("Telugu"))
        val results = mapOf("b" to RowRace.Result(Verdict.PROVEN, length = RowRace.Length.MISMATCH))
        val refused = RowRace.refusedIds(results)
        assertEquals(setOf("b"), refused)
        val list = listOf(a, b, c)
        assertFalse("the row itself is not marked", list[1].bytesRefused)
        assertEquals(PlayPolicy.Pick.Play(b), PlayPolicy.manualPick(b, current = a, framed = true, sources = list, tried = emptySet(), lang = "Telugu", height = null))
        assertEquals("sinks inside its language for failover", listOf("a", "c", "b"), PlayPolicy.ordered(list, emptySet(), "Telugu", null, refused = refused).map { it.id })
        val note = body(vmText(), "noteRace")
        assertFalse("noteRace must not set bytesRefused", note.contains("markRefused"))
        assertTrue("race marks end with the title", body(vmText(), "start").contains("raceRefused.clear()"))
    }

    // F4: low memory frees the kept segments; bytes landing after a clear are dropped; a shorter row frees them too.
    @Test fun f4_trimClearsSegmentsAndLateBytesAfterAClearAreDropped() {
        val c = PlaylistCache()
        c.segments.put("https://x/s0.ts", ByteArray(8 * 1024 * 1024), "video/mp2t", c.segments.ticket())
        assertTrue(c.trim(15) >= 0)
        assertEquals(0L, c.segments.size())
        val old = c.segments.ticket()
        c.segments.clear()
        assertFalse("a probe still in flight when the player cleared", c.segments.put("https://x/s1.ts", ByteArray(2048), null, old))
        assertEquals(0L, c.segments.size())
        assertTrue(c.segments.put("https://x/s2.ts", ByteArray(2048), null, c.segments.ticket()))
        assertTrue("a shorter version that plays on frees them", body(vmText(), "playShorter").contains("freeKeptSegments()"))
        assertTrue(body(vmText(), "confirmOk").contains("freeKeptSegments()"))
    }

    @Test fun f4_aProbeInFlightDuringLowMemoryKeepsNothing() {
        srv.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/m.m3u8" -> MockResponse().setHeader("Content-Type", "application/vnd.apple.mpegurl").setBody("#EXTM3U\n#EXTINF:6,\ns0.ts\n#EXT-X-ENDLIST\n")
                else -> MockResponse().setBody(Buffer().write(ts))
            }
        }
        srv.start()
        val cache = PlaylistCache()
        val client = PlaylistInterceptor.attach(OkHttpClient(), cache) { listOf("tel") }
        val ticket = cache.segments.ticket()
        cache.trim(15) // onTrimMemory(RUNNING_CRITICAL) lands while the probe is out
        val r = RowRace.fetchRow(client, srv.url("/m.m3u8").toString(), false, System.currentTimeMillis() + 4000, record = ticket)
        assertEquals(Verdict.PROVEN, r.verdict)
        assertEquals(0L, cache.segments.size())
    }

    // F5: a certificate failure on a segment host also blocks the row's own direct host.
    @Test fun f5_aCertFailureOnTheSegmentHostBlocksTheRowsDirectTry() {
        DirectRoute.resetCertForTest()
        val s = row("a", "castletv", listOf("Telugu"), host = "master.example")
        DirectRoute.noteCertFailed(s, "https://cdn-seg.example/s0.ts")
        assertFalse(DirectRoute.isDirect(DirectRoute.forPlay(s, emptySet())))
        assertTrue(DirectRoute.certBlocked("castletv", "https://cdn-seg.example/x.ts"))
        assertTrue(body(vmText(), "onCertError").contains("DirectRoute.noteCertFailed(s, uri)"))
    }

    // F6: a proven direct row at 10 s with no frame: the next row, not the proxy (RACE-SPEC "no repeats").
    @Test fun f6_aProvenDirectRowLeavesForTheNextRowNotItsProxy() {
        assertTrue(RowRace.directTimerYields(provenNoFrameMs = RowRace.PROVEN_NO_FRAME_MS, why = "no-first-frame-10s"))
        assertFalse("no bytes at all: the proxy try stays", RowRace.directTimerYields(RowRace.PROVEN_NO_FRAME_MS, "no-first-segment-6s"))
        assertFalse("the last playable row keeps today's path", RowRace.directTimerYields(provenNoFrameMs = null, why = "no-first-frame-10s"))
        val vm = vmText()
        assertTrue(vm.contains("RowRace.directTimerYields(RowRace.provenNoFrameMs("))
    }

    // F7: capped playlist reads, the web's verdict classes, #EXTM3U on the level playlist, no stash for live.
    @Test fun f7_playlistVerdictsMatchTheWebAndLiveIsNotKept() {
        val big = "#EXTM3U\n" + "#EXTINF:6,\nseg.ts\n".repeat(PlaylistCache.MAX_BODY / 14 + 10) + "#EXT-X-ENDLIST\n"
        srv.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/err.m3u8" -> MockResponse().setResponseCode(502)
                "/html.m3u8" -> MockResponse().setBody("<html>blocked</html>")
                "/lvl.m3u8" -> MockResponse().setBody("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nbad.m3u8\n")
                "/bad.m3u8" -> MockResponse().setBody("{\"error\":\"denied\"}")
                "/novar.m3u8" -> MockResponse().setBody("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n")
                "/noseg.m3u8" -> MockResponse().setBody("#EXTM3U\n#EXT-X-ENDLIST\n")
                "/big.m3u8" -> MockResponse().setBody(big)
                "/live.m3u8" -> MockResponse().setBody("#EXTM3U\n#EXTINF:6,\nlive0.ts\n")
                "/live0.ts" -> MockResponse().setBody(Buffer().write(ts))
                else -> MockResponse().setResponseCode(404)
            }
        }
        srv.start()
        val cache = PlaylistCache()
        val client = PlaylistInterceptor.attach(OkHttpClient(), cache) { listOf("tel") }
        fun f(p: String) = RowRace.fetchRow(client, srv.url(p).toString(), false, System.currentTimeMillis() + 4000, record = cache.segments.ticket())
        assertEquals(Verdict.REFUSED to "master http 502", f("/err.m3u8").let { it.verdict to it.reason })
        assertEquals(Verdict.REFUSED, f("/html.m3u8").verdict)
        assertEquals(Verdict.REFUSED to "playlist not hls", f("/lvl.m3u8").let { it.verdict to it.reason })
        assertEquals(Verdict.REFUSED to "no variants", f("/novar.m3u8").let { it.verdict to it.reason })
        assertEquals(Verdict.REFUSED to "no segments", f("/noseg.m3u8").let { it.verdict to it.reason })
        assertEquals(Verdict.UNKNOWN to "playlist too large", f("/big.m3u8").let { it.verdict to it.reason })
        val live = f("/live.m3u8")
        assertEquals(Verdict.PROVEN, live.verdict)
        assertFalse(live.kept)
        assertEquals("a live playlist's segment is not kept", 0L, cache.segments.size())
    }

    // F8: an old row's playlist load (no period) whose start event lands after reset() is not this play's.
    @Test fun f8_anOldPlaylistLoadStartedBeforeResetIsNeverOurs() {
        var next = 100L
        val loads = PlayLoads { next++ }
        val old = 57L                 // created by the old row before play()
        loads.reset()                 // play(): floor 100
        loads.started(old, inCurrent = null)
        assertFalse(loads.ours(old, inCurrent = null))
        loads.started(140, inCurrent = null)
        assertTrue(loads.ours(140, inCurrent = null))
        assertTrue("periods still decide when there is one", loads.ours(5, inCurrent = true))
    }

    // ---- Main thread: the StreamCache write after a failed play, failover merges ----

    @Test fun droppingKeptRowsChangesMemoryAtOnceAndWritesLater() {
        val kv = MemoryKeyValue()
        val cache = StreamCache(kv)
        val key = StreamCache.key("movie", 1, 0, 0)
        val r = row("a", "castletv", listOf("Telugu"))
        cache.putDevice(key, "castle", "Telugu", listOf(r))
        cache.putDevice(StreamCache.key("movie", 2, 0, 0), "castle", "Telugu", listOf(r))
        val before = kv.get(StreamCache.KV_KEY)
        val writes = ArrayList<() -> Unit>()
        cache.evictDevice(key, "castle") { writes += it }
        assertNull("every reader sees the drop at once", cache.device(key, "castle", "Telugu"))
        assertEquals("nothing encoded on the caller", before, kv.get(StreamCache.KV_KEY))
        assertEquals(1, writes.size)
        writes.single()()
        assertNull(StreamCache(kv).device(key, "castle", "Telugu"))
        assertNotNull(StreamCache(kv).device(StreamCache.key("movie", 2, 0, 0), "castle", "Telugu"))
    }

    @Test fun aStaleDeferredWriteNeverOverwritesANewerOne() {
        val kv = MemoryKeyValue()
        val cache = StreamCache(kv)
        val k1 = StreamCache.key("movie", 1, 0, 0)
        val k3 = StreamCache.key("movie", 3, 0, 0)
        val r = row("a", "castletv", listOf("Telugu"))
        cache.putDevice(k1, "castle", "Telugu", listOf(r))
        val writes = ArrayList<() -> Unit>()
        cache.evictDevice(k1, "castle") { writes += it }
        cache.putDevice(k3, "castle", "Telugu", listOf(r)) // written now, newer
        writes.single()()                                   // the old snapshot comes late
        assertNotNull("the newer write stands", StreamCache(kv).device(k3, "castle", "Telugu"))
        assertNull(StreamCache(kv).device(k1, "castle", "Telugu"))
    }

    @Test fun thePlayerWritesTheCacheAndMergesFailoverRowsOffMain() {
        val vm = vmText()
        assertTrue("dropKept hands the write to a background thread", body(vm, "dropKept").contains("StreamCache.background"))
        for (f in listOf("reresolve", "toDevice")) {
            val b = body(vm, f)
            assertFalse("$f merges on Main", Regex("""putSources\(Ranking\.merge""").containsMatchIn(b))
            // Each rank or merge line runs inside withContext(Dispatchers.Default) or a joinSources compute.
            val onMain = b.lines().filter { (it.contains("Ranking.rank(") || it.contains("Ranking.merge(")) && !it.contains("withContext(Dispatchers.Default)") && !it.contains("joinSources(r)") }
            assertEquals("$f ranks or merges on Main", emptyList<String>(), onMain)
            assertTrue("$f joins through joinSources", b.contains("joinSources(r)"))
        }
    }
}
