package com.chitram.app

import com.chitram.app.player.PlayPolicy
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * The player's watchdog counts only bytes media3 reads (LoadMarks.lastBytesAt).
 * A playlist read ahead by PlaylistInterceptor (HubCloud disguised paths) or an early fetch a
 * load joined gave media3 no byte for 11.6 s at 78 KB/s, and PlayPolicy cut the row at 8 s.
 * PlaylistInterceptor.Flow tells the row's watchdog of those bytes. It must stay silent for a
 * silent host, for an early fetch nobody waits for, and for another row's loads.
 */
class PlaylistFlowTest {
    private val master = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES,AUTOSELECT=YES,URI="/range/a1.jpg"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Telugu",LANGUAGE="te",DEFAULT=NO,AUTOSELECT=YES,URI="/range/a2.css"
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x480,AUDIO="audio"
/range/v2.js
"""
    /** A media playlist of about 200 KB, as HubCloud's (0.4-0.5 MB) but shorter. */
    private val media = buildString {
        append("#EXTM3U\n#EXT-X-TARGETDURATION:6\n")
        var i = 0
        while (length < 200_000) append("#EXTINF:6,\n/range/s${i++}.jpg\n")
        append("#EXT-X-ENDLIST\n")
    }
    private val server = MockWebServer()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/range/m.js" -> MockResponse().setHeader("Content-Type", "application/javascript").setBody(master)
                // Silent: headers, then no body byte for 3 s.
                "/range/silent.css" -> MockResponse().setHeader("Content-Type", "text/css").setBody(media).setBodyDelay(3, TimeUnit.SECONDS)
                // Flowing slowly: 200 KB at 16 KB per 100 ms, about 1.3 s.
                else -> MockResponse().setHeader("Content-Type", "text/css").setBody(media).throttleBody(16_384, 100, TimeUnit.MILLISECONDS)
            }
        }
        server.start()
    }

    @After fun stop() { runCatching { server.shutdown() } }

    private val base = OkHttpClient.Builder().readTimeout(10, TimeUnit.SECONDS).build()
    private fun get(c: OkHttpClient, path: String): String = c.newCall(Request.Builder().url(server.url(path)).build()).execute().use { it.body!!.string() }

    @Test fun readAheadTellsTheRowWhileBytesArrive() {
        val at = CopyOnWriteArrayList<Long>()
        val c = PlaylistInterceptor.withFlow(PlaylistInterceptor.attach(base, PlaylistCache()) { listOf("te") }) { at += System.currentTimeMillis() }
        val t0 = System.currentTimeMillis()
        val body = get(c, "/range/v9.css")
        val done = System.currentTimeMillis()
        assertEquals(media, body)
        val gaps = (listOf(t0) + at).zipWithNext { a, b -> b - a }
        println("[flow] read-ahead ${done - t0} ms, ${at.size} flow calls, first at ${at.first() - t0} ms, longest gap ${gaps.max()} ms")
        assertTrue("flow calls ${at.size}", at.size >= 5)
        assertTrue("first flow at ${at.first() - t0} ms of ${done - t0}", at.first() - t0 < (done - t0) / 2)
        assertTrue("longest gap ${gaps.max()} ms", gaps.max() < PlayPolicy.SWITCH_FLOW_GAP_MS / 4)
    }

    /** A host that sends headers and then nothing is still cut at 8 s: no flow call, no byte. */
    @Test fun aSilentHostIsStillCutAtEightSeconds() {
        val calls = AtomicInteger()
        val last = AtomicLong(0)
        val c = PlaylistInterceptor.withFlow(PlaylistInterceptor.attach(base, PlaylistCache()) { listOf("te") }) { calls.incrementAndGet(); last.set(System.currentTimeMillis()) }
        val t0 = System.currentTimeMillis()
        val load = Thread { runCatching { get(c, "/range/silent.css") } }.apply { start() }
        Thread.sleep(2_500)
        assertEquals("flow calls from a silent host", 0, calls.get())
        // The watchdog with what it got in 2.5 s (nothing), judged as PlayerVm judges it.
        fun verdict(elapsed: Long): PlayPolicy.Switch? {
            val l = last.get()
            val since = if (l > 0) t0 + elapsed - l else null
            val flowing = l > 0 && t0 + elapsed - l < PlayPolicy.SWITCH_FLOW_GAP_MS
            return PlayPolicy.startVerdict(elapsed, false, false, flowing, since, null, null)
        }
        val firstDead = (0L..20_000L step 100).first { verdict(it) == PlayPolicy.Switch.DEAD }
        println("[flow] silent host: 0 flow calls in 2.5 s; watchdog DEAD at $firstDead ms (${PlayPolicy.startReason(firstDead, false, false, null, null, null, PlayPolicy.SWITCH_HARD_MS)})")
        assertEquals(8_000L, firstDead)
        load.join(5_000)
    }

    /** Another row's loads and an early fetch nobody waits for never feed this row's watchdog. */
    @Test fun anUnjoinedEarlyFetchAndAnotherRowDoNotCount() {
        val cache = PlaylistCache()
        val mine = AtomicInteger()
        val other = AtomicInteger()
        val player = PlaylistInterceptor.attach(base, cache) { listOf("te") }
        val rowA = PlaylistInterceptor.withFlow(player) { mine.incrementAndGet() }
        val rowB = PlaylistInterceptor.withFlow(player) { other.incrementAndGet() }
        // Row B's master starts early fetches of v2.js and a2.css (flowing slowly).
        get(rowB, "/range/m.js")
        other.set(0)
        val before = cache.lastProgress(server.url("/range/v2.js").toString())
        // Row A waits on a silent playlist while those early fetches move.
        val load = Thread { runCatching { get(rowA, "/range/silent.css") } }.apply { start() }
        Thread.sleep(1_000)
        val moved = cache.lastProgress(server.url("/range/v2.js").toString()) > before
        println("[flow] early fetch moved=$moved; row A flow calls ${mine.get()}, row B flow calls ${other.get()}")
        assertTrue("the early fetch should be receiving bytes", moved)
        assertEquals("row A heard bytes it does not wait for", 0, mine.get())
        assertEquals("nobody joined row B's early fetches", 0, other.get())
        load.join(5_000)
    }

    /** A load that joins a moving early fetch hears it move, then gets it from that fetch. */
    @Test fun aJoinedEarlyFetchTellsTheRowAsItMoves() {
        val cache = PlaylistCache()
        val calls = AtomicInteger()
        val row = PlaylistInterceptor.withFlow(PlaylistInterceptor.attach(base, cache) { listOf("te") }) { calls.incrementAndGet() }
        get(row, "/range/m.js")
        calls.set(0)
        val t0 = System.currentTimeMillis()
        val body = get(row, "/range/v2.js")
        println("[flow] joined early fetch: ${System.currentTimeMillis() - t0} ms, ${calls.get()} flow calls, requests ${server.requestCount}")
        assertEquals(media, body)
        assertEquals("v2.js asked once (the early fetch), m.js once, a2.css once", 3, server.requestCount)
        assertTrue("flow calls ${calls.get()}", calls.get() >= 3)
    }
}
