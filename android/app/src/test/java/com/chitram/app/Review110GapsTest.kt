package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.ConnectBook
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.Source
import com.chitram.app.player.LateMove
import com.chitram.app.player.LoadMarks
import com.chitram.app.player.PlayerVm
import com.chitram.app.player.SourceJoin
import com.chitram.app.resolve.FileTags
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamCache
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.InetAddress
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext

/**
 * App 1.2.110, the last gaps of the repair review:
 * each repair works in its real call site, and a test fails when it is taken out.
 * PlayerVm cannot be built in a JVM test (ExoPlayer, Application), so its call sites are
 * small functions tested here plus one source line each where nothing else can reach.
 */
class Review110GapsTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val codecs = CodecSupport { _, _ -> null }
    private val vm get() = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")

    @Before fun fresh() { MultiMoviesResolver.resetServerState(); FileTags.clearCache() }
    @After fun stop() { server.shutdown(); FileTags.clearCache() }

    private fun fileOf(lang: String) = TestMp4.build("vide" to "und", "soun" to lang, pad = 100_000)

    /** [answer]: the plain answer's sources. [files]: path+query -> bytes, the header read waits [headDelayMs]; masters answer after [masterMs]. */
    private fun serve(answer: String, files: Map<String, ByteArray>, headDelayMs: Long, masterMs: Long = 0, onHeaderRead: () -> Unit = {}) {
        val media = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:13\n#EXTINF:4.0,\n/s/seg0.mp4\n#EXT-X-ENDLIST\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                val file = files.entries.firstOrNull { path == it.key || path.startsWith(it.key + "?") || path.startsWith(it.key + "&") }?.value
                return when {
                    path.startsWith("/api/resolve") -> MockResponse().setBody(
                        if ("only=" in path) """{"stream":null}""" else """{"stream":{"server":"luna","noReferrer":true,"sources":[$answer]}}""")
                    file != null -> {
                        val m = Regex("bytes=(\\d+)-(\\d+)").find(request.getHeader("Range").orEmpty())
                        val st = m?.groupValues?.get(1)?.toInt() ?: 0
                        val e = minOf(file.size - 1, m?.groupValues?.get(2)?.toInt() ?: (file.size - 1))
                        val r = MockResponse().setResponseCode(206).setBody(okio.Buffer().write(file.copyOfRange(st, e + 1)))
                        if (st == 0 && e > 15) onHeaderRead()
                        if (headDelayMs > 0 && st == 0 && e > 15) r.setHeadersDelay(headDelayMs, TimeUnit.MILLISECONDS) else r
                    }
                    path.startsWith("/m/") -> MockResponse().setBody(media).setBodyDelay(masterMs, TimeUnit.MILLISECONDS)
                    path == "/s/seg0.mp4" -> MockResponse().setBody("G".repeat(188))
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    /** A dispatcher that holds every task given while [paused], until [resume]. */
    private class Gate : CoroutineDispatcher() {
        @Volatile var paused = false
        private val held = ConcurrentLinkedQueue<Runnable>()
        private val pool = Executors.newCachedThreadPool()
        override fun dispatch(context: CoroutineContext, block: Runnable) { if (paused) held += block else pool.execute(block) }
        fun resume() { paused = false; while (true) pool.execute(held.poll() ?: break) }
    }

    private fun wide(lateScope: CoroutineScope? = null) = OkHttpClient.Builder().dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 64; maxRequests = 64 }).build().let { c ->
        if (lateScope == null) MultiMoviesResolver(c, origin = base, segmentCheckMs = 10_000)
        else MultiMoviesResolver(c, origin = base, segmentCheckMs = 10_000, lateScope = lateScope)
    }

    private fun device(mm: MultiMoviesResolver, cache: StreamCache? = null): OnDeviceResolver {
        val client = OkHttpClient()
        val kv = MemoryKeyValue()
        return OnDeviceResolver(null, ResolveConfigStore(client, "http://127.0.0.1:9/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> null }, imdbFor = { _, _ -> null }, multimovies = mm, cache = cache)
    }

    private fun tel(s: Source) = s.languages.any { it.equals("Telugu", true) }
    private val hlsC get() = """{"url":"$base/m/teC?f=.m3u8","kind":"hls","quality":"720p","language":"Telugu"}"""
    private val fileA get() = """{"url":"$base/d/teA.mp4?sign=a","kind":"mp4","quality":"1080p","language":"Telugu"}"""

    // ---- Gap 1: a late header relabel is never lost ----

    /**
     * Review fault 1: A's tam header lands at 0.3 s, after the plan, while C's master is still
     * being built (1.2 s). The rows must leave the device resolver with it: A loses Telugu, C
     * gets it, at return and on the kept copy. The later relabel work is held (Gate) until the
     * rows are back, so only a relabel done before return can pass. The rows never wait for it.
     */
    @Test fun `1 a header that lands while masters build is on the rows when they return`() = runBlocking {
        val gate = Gate()
        // The header read starts with C's master; its answer is in by 0.6 s, the master at 1.2 s.
        serve("$hlsC,$fileA", mapOf("/d/teA.mp4" to fileOf("tam")), headDelayMs = 300, masterMs = 1_200,
            onHeaderRead = { Thread { Thread.sleep(700); gate.paused = true }.start() })
        val mm = wide(CoroutineScope(SupervisorJob() + gate))
        val od = device(mm, StreamCache(MemoryKeyValue()))
        val t0 = System.currentTimeMillis()
        val rows = od.resolveAll(OnDeviceResolver.MULTIMOVIES, "movie", 990101, 0, 0, codecs, "Telugu")
        val ms = System.currentTimeMillis() - t0
        try {
            assertTrue("held work never ran before return: paused=${gate.paused} after ${ms}ms", gate.paused)
            // Masters 1.2 s, then the first-segment checks: the 0.3 s header is never waited on.
            assertTrue("rows waited: ${ms}ms", ms < 4_000)
            val a = rows.first { "/d/teA" in it.url }
            val c = rows.first { "/m/teC" in it.url }
            assertFalse("A's own header says tam: ${rows.map { it.url.substringAfterLast('/') to it.languages }}", tel(a))
            assertTrue("C gets Telugu", tel(c))
            assertEquals(FileTags.PLAN_SOURCE, a.languageSource)
            // The kept copy (cache hit) carries it too.
            val again = od.resolveAll(OnDeviceResolver.MULTIMOVIES, "movie", 990101, 0, 0, codecs, "Telugu")
            assertFalse(tel(again.first { "/d/teA" in it.url }))
            assertTrue(tel(again.first { "/m/teC" in it.url }))
        } finally { gate.resume() }
    }

    private fun row(id: String, provider: String, langs: List<String>, device: String? = null) = Source(
        id = id, provider = provider, label = provider, url = "https://h-$id.example/$id.mp4", progressive = true, quality = "1080p",
        levels = emptyList(), languages = langs, selectableAudio = false, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = false, onDevice = device)

    /** Review fault 1, player side: a plan that landed before a row joined is applied as the list is put on screen, and re-ranks it. */
    @Test fun `1 every list put on screen takes a plan that landed before its rows joined`() {
        val a = row("mm-a", "multimovies", listOf("Telugu"), device = MultiMoviesResolver.NAME)
        val b = row("castle-b", "castletv", listOf("Telugu"), device = "castletv")
        FileTags.replan(a.url, listOf("Tamil"))
        val p = SourceJoin.prepare(listOf(a, b), SourceJoin.Snap(emptyList(), emptyMap(), emptyMap(), emptySet(), Triple("Telugu", null, false)))
        assertEquals(listOf("castle-b", "mm-a"), p.sources.map { it.id })
        assertEquals(listOf("Tamil"), p.sources.first { it.id == "mm-a" }.languages)
        assertEquals(FileTags.PLAN_SOURCE, p.sources.first { it.id == "mm-a" }.languageSource)
        // Languages the player found in the tracks win over a plan.
        val found = SourceJoin.prepare(listOf(a, b), SourceJoin.Snap(emptyList(), emptyMap(), mapOf("mm-a" to listOf("Telugu")), emptySet(), Triple("Telugu", null, false)))
        assertEquals(listOf("Telugu"), found.sources.first { it.id == "mm-a" }.languages)
        // Every put and every join goes through prepare with the running rank; a plan change re-puts.
        assertTrue(vm.contains("applyPrepared(SourceJoin.prepare(list, snap()), loadedFor)"))
        assertTrue(vm.contains("compute = { s -> val (list, extra) = change(s.sources); SourceJoin.prepare(list, s) to extra }"))
        assertTrue(vm.contains("SourceJoin.Snap(sources, labels, HashMap(discoveredAudio), HashSet(muxedIds), rankCtx ?: "))
        assertTrue(vm.contains("FileTags.planVersion.collect { applyPlan() }"))
    }

    @Test fun `1 a late plan removes a label only on contrary proof of its own`() {
        fun mpd(lang: String?) = lang?.let { MultiMoviesResolver.Companion.MpdResult(true, it, header = "mp4") }
        assertFalse(MultiMoviesResolver.mayRelabel(listOf("Telugu"), emptyList(), null))
        assertTrue(MultiMoviesResolver.mayRelabel(listOf("Telugu"), listOf("Tamil"), mpd("tam")))
        assertFalse("eng is no evidence", MultiMoviesResolver.mayRelabel(listOf("Telugu"), emptyList(), mpd("eng")))
        assertFalse("a Hindi label goes only on proof too", MultiMoviesResolver.mayRelabel(listOf("Hindi"), emptyList(), null))
        assertTrue(MultiMoviesResolver.mayRelabel(listOf("Hindi"), listOf("Telugu"), mpd("tel")))
        assertTrue("gaining a label needs no proof", MultiMoviesResolver.mayRelabel(emptyList(), listOf("Telugu"), null))
    }

    // ---- Gap 2: call sites the review found untested ----

    /** checkCopy: the copy loaded joins the tried set for good, so 5.1 -> 2.0 never goes back to 5.1. */
    @Test fun `2 an undecodable copy never comes back after the other copy fails`() {
        val tried = HashSet<String>()
        val first = PlayerVm.copyCheck(1, 0, listOf("Telugu 2.0"), tried, kept = "Telugu 5.1", loaded = emptyList(), wholeTried = false)
        assertEquals(PlayerVm.CopyStep.Copy("Telugu 2.0"), first)
        tried += "Telugu 2.0" // playCopy
        // 2.0 loaded and undecodable too: its menu lists 5.1 as the other copy.
        assertEquals(PlayerVm.CopyStep.Whole, PlayerVm.copyCheck(1, 0, listOf("Telugu 5.1"), tried, kept = "Telugu 2.0", loaded = emptyList(), wholeTried = false))
        assertEquals(PlayerVm.CopyStep.None, PlayerVm.copyCheck(1, 0, listOf("Telugu 5.1"), tried, kept = "Telugu 2.0", loaded = emptyList(), wholeTried = true))
        assertTrue(vm.contains("copyCheck(audio.size, supported, alts, altTried, g.playlists.trimmedKeptCopy(s.url), loaded,"))
    }

    /** LoadMarks: a body start is keyed by its uri, so a media segment owes only what the first frame needs. */
    @Test fun `2 a body start owes only the share its uri needs`() {
        val m = LoadMarks()
        m.progress.need("https://h/seg0.ts", 0.15)
        m.started("seg", 6_000_000, emptyMap(), "https://h/seg0.ts", 1_000)
        assertEquals(900_000L, m.progress.remaining())
        m.started("pl", -1, mapOf("content-length" to listOf("1000")), "https://h/a.m3u8", 1_000)
        assertEquals(901_000L, m.progress.remaining())
        // An answer from memory has no length to owe.
        m.started("mem", 500, mapOf(PlaylistInterceptor.LOCAL_HEADER to listOf("memory")), "https://h/b.m3u8", 1_000)
        assertNull(m.progress.remaining())
        assertTrue(vm.contains("started(source, dataSpec.length, h, dataSpec.uri.toString(), System.currentTimeMillis())"))
        assertTrue(vm.contains("loadMarks.progress.need(loadEventInfo.dataSpec.uri.toString(),"))
    }

    /** ConnectBook.watch (every socket of the factory): a connect is in flight while it runs, so hostDown waits for it. */
    @Test fun `2 a socket still connecting holds off hostDown`() {
        var t = 0L
        val book = ConnectBook(now = { t })
        val host = "lossy.test"
        val ips = (1..3).map { InetAddress.getByAddress(host, byteArrayOf(10, 0, 0, it.toByte())) }
        val other = InetAddress.getByAddress("other.test", byteArrayOf(10, 1, 0, 1))
        book.order(host, ips); book.order("other.test", listOf(other))
        val a = ips.map { it.hostAddress!! }
        t = 2_500; book.failed(a[0], "no answer", 1_500)
        t = 4_000; book.failed(a[1], "no answer", 1_500)
        t = 4_200; book.connected(other.hostAddress!!, 80)
        assertTrue("two failed, the network works: down", book.hostDown(host))
        var during: Boolean? = null
        book.watch(a[2], 10_000) { during = book.hostDown(host) }
        assertEquals("the third address is connecting", false, during)
        assertFalse("it connected", book.hostDown(host))
        val src = SourceText.read("java/com/chitram/app/data/ConnectBook.kt")
        assertTrue(src.contains("watch(ip, timeout) { ms -> super.connect(endpoint, ms) }"))
    }

    // ---- Gap 3: the late move ends once its target lands ----

    @Test fun `3 a late move ends when its target shows a frame`() {
        val head = row("atl-0", "atlantic", listOf("Telugu"))
        val move = LateMove()
        move.moved(head, "nm-0")
        assertSame(head, move.failed("nm-0", listOf(head), emptySet(), framed = false, handPick = false))
        move.moved(head, "nm-0")
        move.landed("other-0")
        assertTrue("another row's frame leaves it", move.move != null)
        move.landed("nm-0")
        assertNull(move.move)
        assertNull("landed, then failed: the normal failover", move.failed("nm-0", listOf(head), emptySet(), framed = false, handPick = false))
        val frame = vm.substringAfter("override fun onRenderedFirstFrame() {").substringBefore("\n            }\n")
        assertTrue(frame.contains("lateMove.landed(current?.id)"))
        val go = vm.substringAfter("    private fun lateGo(r: PlayRequest) {").substringBefore("\n    }\n")
        assertTrue(go.contains("lateMove.moved(head, direct.id)"))
    }

    // ---- Gap 4: the header memo key ----

    @Test fun `4 the header memo keeps a re-signed file and parts files named by their query`() {
        assertEquals(MultiMoviesResolver.headerKey("https://cdn.test/d/te.mp4?sign=a&t=1"), MultiMoviesResolver.headerKey("https://cdn.test/d/te.mp4?sign=b&t=2"))
        val x = MultiMoviesResolver.headerKey("https://cdn.test/api/file?d=AAA&token=1")
        assertTrue(x != MultiMoviesResolver.headerKey("https://cdn.test/api/file?d=BBB&token=1"))
        assertEquals(x, MultiMoviesResolver.headerKey("https://cdn.test/api/file?d=AAA&token=1"))
    }

    /** Two titles served by one dot-less endpoint: the second file's header is its own, not the first's memo. */
    @Test fun `4 a file named by its query never takes another file's header`() = runBlocking {
        val first = """{"url":"$base/api/file?d=AAA","kind":"mp4","quality":"1080p","language":"Telugu"}"""
        val second = """{"url":"$base/api/file?d=BBB","kind":"mp4","quality":"1080p","language":"Telugu"}"""
        val files = mapOf("/api/file?d=AAA" to fileOf("tam"), "/api/file?d=BBB" to fileOf("tel"))
        serve(first, files, headDelayMs = 0)
        val mm = wide()
        mm.resolveAll("movie", 990201, 0, 0)
        Thread.sleep(500) // AAA's tam header is in the memo
        // The second title lists an HLS claim, then BBB (tel header): BBB keeps Telugu; AAA's tam would give it to C.
        serve("$hlsC,$second", files, headDelayMs = 0)
        val rows = mm.resolveAll("movie", 990202, 0, 0)
        Thread.sleep(500) // a late relabel, if any, is in
        val b = FileTags.applyPlan(OnDeviceResolver.toSource(rows.first { "d=BBB" in it.url }, codecs))
        val c = FileTags.applyPlan(OnDeviceResolver.toSource(rows.first { "/m/teC" in it.url }, codecs))
        assertTrue("BBB keeps its Telugu: B ${b.languages}, C ${c.languages}", tel(b))
        assertFalse(tel(c))
    }

    // ---- Gap 5: a prefetch that finishes as it is joined ----

    @Test fun `5 a finished prefetch drops its progress mark only after its answer`() {
        val cache = PlaylistCache({ 0L })
        val url = "https://h.test/v.m3u8"
        val f = cache.begin(url)!!
        var markAtAnswer = -1L
        f.whenComplete { _, _ -> markAtAnswer = cache.lastProgress(url) }
        cache.finish(url, PlaylistCache.Entry("#EXTM3U".toByteArray(), null, Long.MAX_VALUE, url))
        assertTrue("the mark was gone before the answer: $markAtAnswer", markAtAnswer > 0)
        assertEquals(0L, cache.lastProgress(url))
        assertNull(cache.pending(url))
    }

    @Test fun `5 a joiner takes an answer that lands while it reads the mark`() {
        val f = CompletableFuture<PlaylistCache.Entry?>()
        val e = PlaylistCache.Entry("#EXTM3U".toByteArray(), null, Long.MAX_VALUE, "u")
        // The prefetch finishes between the joiner's wait and its read of the mark (now gone).
        assertSame(e, PlaylistInterceptor.joinPrefetch(f, { f.complete(e); 0L }))
        // A prefetch with no byte for WAIT_MS is still given up.
        val hung = CompletableFuture<PlaylistCache.Entry?>()
        val t0 = System.currentTimeMillis()
        assertNull(PlaylistInterceptor.joinPrefetch(hung, { t0 - PlaylistInterceptor.WAIT_MS }))
    }
}
