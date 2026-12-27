package com.chitram.app

import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.SegmentStash
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import okio.buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

/**
 * Live 2026-12-27: HubCloud serves every playlist at /range/<token>.js|.html|.css|.jpg|.png
 * with Content-Type application/javascript, text/html or text/css. A playlist is a playlist
 * by its first bytes (#EXTM3U after an optional BOM and blank space), so the one-language
 * trim, the memory and the early fetch run for it too. A media body is never held or copied:
 * the check stops at its first byte.
 */
class PlaylistByContentTest {
    private val master = """#EXTM3U
#EXT-X-VERSION:6
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Hindi (5.1)",LANGUAGE="hi",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="6",URI="/range/a1.jpg"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Telugu (5.1)",LANGUAGE="te",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="6",URI="/range/a2.css"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Tamil",LANGUAGE="ta",DEFAULT=NO,AUTOSELECT=YES,URI="/range/a3.png"
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,AUDIO="audio"
/range/v1.html
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x480,AUDIO="audio"
/range/v2.js
"""
    private val media = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n/range/s0.jpg\n#EXT-X-ENDLIST\n"
    /** A TS segment (sync byte 0x47) of 64 KB, served at a disguised path. */
    private val segment = ByteArray(64 * 1024) { if (it % 188 == 0) 0x47 else (it and 0x7f).toByte() }

    private val server = MockWebServer()
    private val asked = java.util.Collections.synchronizedList(ArrayList<String>())
    private fun typeOf(path: String) = when (path.substringAfterLast('.')) {
        "js" -> "application/javascript; charset=utf-8"; "html" -> "text/html"; "css" -> "text/css"
        "jpg" -> "image/jpeg"; "png" -> "image/png"; else -> "application/octet-stream"
    }
    private var override: ((String) -> MockResponse?)? = null

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.requestUrl!!.encodedPath
                asked += p
                override?.invoke(p)?.let { return it }
                return when (p) {
                    "/range/m.js" -> MockResponse().setHeader("Content-Type", typeOf(p)).setBody(master)
                    "/range/s0.jpg" -> MockResponse().setHeader("Content-Type", "image/jpeg").setBody(Buffer().write(segment))
                    else -> MockResponse().setHeader("Content-Type", typeOf(p)).setBody(media)
                }
            }
        }
        server.start()
    }

    @After fun stop() = server.shutdown()

    private fun client(cache: PlaylistCache) = PlaylistInterceptor.attach(OkHttpClient(), cache) { listOf("te", "Telugu") }
    private fun get(c: OkHttpClient, path: String, tag: SegmentStash.Record? = null, headers: Map<String, String> = emptyMap()): Response =
        c.newCall(Request.Builder().url(server.url(path)).apply { tag?.let { tag(SegmentStash.Record::class.java, it) }; headers.forEach { (k, v) -> header(k, v) } }.build()).execute()

    private fun waitFor(what: String, ms: Long = 3000, ok: () -> Boolean) {
        val until = System.currentTimeMillis() + ms
        while (!ok()) { if (System.currentTimeMillis() > until) throw AssertionError(what); Thread.sleep(20) }
    }

    @Test fun disguisedMasterIsTrimmedToTheViewersLanguageAndKept() {
        val cache = PlaylistCache()
        val c = client(cache)
        val text = get(c, "/range/m.js").use { it.body!!.string() }
        assertEquals(listOf("/range/a2.css"), MasterPlaylist.audio(text).map { it.uri })
        val url = server.url("/range/m.js").toString()
        assertEquals("Telugu", cache.trimmedKept(url))
        assertEquals(listOf("Hindi", "Telugu", "Tamil"), cache.trimmedLanguages(url))
        // The cache keeps every rendition: a later switch needs no master request.
        assertTrue(cache.has(url))
        val before = asked.count { it == "/range/m.js" }
        get(c, "/range/m.js").use { r -> assertEquals("memory", r.header(PlaylistInterceptor.LOCAL_HEADER)); r.body!!.string() }
        assertEquals(before, asked.count { it == "/range/m.js" })
    }

    @Test fun disguisedChildrenAreFetchedEarlyAndServedFromMemory() {
        val cache = PlaylistCache()
        val c = client(cache)
        get(c, "/range/m.js").use { it.body!!.string() }
        // The start variant (480p under the cap, moved first) and the Telugu audio playlist.
        for (p in listOf("/range/v2.js", "/range/a2.css"))
            waitFor("prefetch of $p, asked $asked") { cache.has(server.url(p).toString()) }
        val n = server.requestCount
        for (p in listOf("/range/v2.js", "/range/a2.css"))
            get(c, p).use { r -> assertEquals(p, "memory", r.header(PlaylistInterceptor.LOCAL_HEADER)); assertEquals(media, r.body!!.string()) }
        assertEquals("no request again: $asked", n, server.requestCount)
        assertFalse("never another language or the 1080p playlist: $asked", asked.any { it == "/range/a1.jpg" || it == "/range/a3.png" || it == "/range/v1.html" })
    }

    @Test fun bomAndBlankLinesBeforeTheHeaderStillMakeAPlaylist() {
        override = { p -> if (p == "/range/m.js") MockResponse().setHeader("Content-Type", "text/html").setBody(Buffer().write(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte())).writeUtf8("\r\n \n\t$master")) else null }
        val cache = PlaylistCache()
        val text = get(client(cache), "/range/m.js").use { it.body!!.string() }
        assertEquals(1, MasterPlaylist.audio(text).size)
        assertEquals("Telugu", cache.trimmedKept(server.url("/range/m.js").toString()))
    }

    @Test fun gzipPlaylistIsReadDecodedAndServedPlain() {
        // A row header asked for gzip itself, so OkHttp leaves the body compressed.
        override = { p -> if (p == "/range/m.js") MockResponse().setHeader("Content-Type", "application/javascript").setHeader("Content-Encoding", "gzip").setBody(gzip(master)) else null }
        val cache = PlaylistCache()
        val r = get(client(cache), "/range/m.js", headers = mapOf("Accept-Encoding" to "gzip"))
        val text = r.use { assertNull(it.header("Content-Encoding")); it.body!!.string() }
        assertEquals(listOf("/range/a2.css"), MasterPlaylist.audio(text).map { it.uri })
        assertTrue(cache.has(server.url("/range/m.js").toString()))
    }

    @Test fun gzipM3u8IsHandledTheSameWay() {
        override = { p -> if (p == "/h/master.m3u8") MockResponse().setHeader("Content-Type", "application/vnd.apple.mpegurl").setHeader("Content-Encoding", "gzip").setBody(gzip(master)) else null }
        val cache = PlaylistCache()
        val text = get(client(cache), "/h/master.m3u8", headers = mapOf("Accept-Encoding" to "gzip")).use { it.body!!.string() }
        assertEquals(1, MasterPlaylist.audio(text).size)
    }

    @Test fun disguisedSegmentPassesThroughUntouched() {
        val cache = PlaylistCache()
        val r = get(client(cache), "/range/s0.jpg")
        r.use {
            assertNull(it.header(PlaylistInterceptor.LOCAL_HEADER))
            assertEquals(segment.size.toString(), it.header("Content-Length"))
            assertEquals(segment.size.toLong(), it.body!!.contentLength())
            assertArrayEquals(segment, it.body!!.bytes())
        }
        assertEquals(0, cache.size())
    }

    @Test fun mediaBodyIsNeverWaitedFor() {
        // A video type, or a body larger than any playlist we keep, is answered at its headers.
        for ((type, len) in listOf("video/mp2t" to 300_000, "image/jpeg" to PlaylistCache.MAX_BODY + 1)) {
            override = { p -> if (p == "/range/big.jpg") MockResponse().setHeader("Content-Type", type).setBody(Buffer().write(ByteArray(len) { 0x47 })).setBodyDelay(1500, TimeUnit.MILLISECONDS) else null }
            val t0 = System.currentTimeMillis()
            val r = get(client(PlaylistCache()), "/range/big.jpg")
            val ms = System.currentTimeMillis() - t0
            r.close()
            assertTrue("$type answered after ${ms}ms", ms < 1000)
        }
    }

    @Test fun firstByteOnlyIsReadAheadOfADisguisedSegment() {
        val counting = CountingSource(Buffer().write(segment))
        val buf = counting.buffer()
        val res = Response.Builder().request(Request.Builder().url("https://h.test/range/s0.jpg").build()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
            .header("Content-Type", "image/jpeg").body(object : okhttp3.ResponseBody() {
                override fun contentType() = "image/jpeg".toMediaType()
                override fun contentLength() = segment.size.toLong()
                override fun source() = buf
            }).build()
        assertFalse(PlaylistInterceptor.looksLikePlaylist("https://h.test/range/s0.jpg".toHttpUrl(), res))
        // okio pulls one segment (8 KB) from a source at a time; never the whole body.
        assertTrue("read ahead ${counting.read} B", counting.read <= 8192)
        assertArrayEquals(segment, res.body!!.bytes())
    }

    @Test fun stashKeepsADisguisedSegmentButNeverADisguisedPlaylist() {
        val cache = PlaylistCache()
        val c = client(cache)
        get(c, "/range/v2.js", cache.segments.ticket()).use { it.body!!.string() }
        assertFalse(cache.segments.has(server.url("/range/v2.js").toString()))
        get(c, "/range/s0.jpg", cache.segments.ticket()).use { it.body!!.bytes() }
        assertTrue(cache.segments.has(server.url("/range/s0.jpg").toString()))
    }

    @Test fun headOfABodyDecidesWhenNameAndTypeSayNothing() {
        fun res(type: String, body: ByteArray) = Response.Builder().request(Request.Builder().url("https://h.test/range/x.css").build())
            .protocol(Protocol.HTTP_1_1).code(200).message("OK").header("Content-Type", type).body(body.toResponseBody(type.toMediaType())).build()
        val url = "https://h.test/range/x.css".toHttpUrl()
        assertTrue(PlaylistInterceptor.looksLikePlaylist(url, res("text/css", "#EXTM3U\n".toByteArray())))
        assertTrue(PlaylistInterceptor.looksLikePlaylist(url, res("text/css", byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + "\n#EXTM3U".toByteArray())))
        assertFalse(PlaylistInterceptor.looksLikePlaylist(url, res("text/css", "body { color: red }".toByteArray())))
        assertFalse(PlaylistInterceptor.looksLikePlaylist(url, res("text/css", "#EXTINF".toByteArray())))
        assertFalse(PlaylistInterceptor.looksLikePlaylist(url, res("image/jpeg", segment)))
        assertFalse(PlaylistInterceptor.looksLikePlaylist(url, res("text/css", ByteArray(0))))
    }

    private fun gzip(s: String): Buffer {
        val out = Buffer()
        okio.GzipSink(out).buffer().use { it.writeUtf8(s) }
        return out
    }
}

/** Counts the bytes read from [inner]. */
class CountingSource(inner: okio.Source) : okio.ForwardingSource(inner) {
    @Volatile var read = 0L
    override fun read(sink: Buffer, byteCount: Long): Long = super.read(sink, byteCount).also { if (it > 0) read += it }
}
