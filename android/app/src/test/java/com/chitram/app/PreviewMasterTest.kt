package com.chitram.app

import android.net.Uri
import androidx.media3.exoplayer.hls.playlist.HlsMultivariantPlaylist
import androidx.media3.exoplayer.hls.playlist.HlsPlaylistParser
import com.chitram.app.player.PreviewMaster
import okhttp3.Interceptor
import okio.buffer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The seek-preview master: no audio or subtitle renditions, lowest variant first, only the row's master rewritten. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PreviewMasterTest {
    private val real = String(javaClass.getResourceAsStream("/pvh/hubreal-579974.m3u8")!!.readBytes())

    private fun parse(text: String) =
        HlsPlaylistParser().parse(Uri.parse("http://h.lan/m.m3u8"), text.byteInputStream()) as HlsMultivariantPlaylist

    @Test fun realMasterLosesAudioAndSubtitlesAndKeepsEveryVariant() {
        val before = parse(real)
        assertEquals(12, before.audios.size)
        val after = parse(PreviewMaster.videoOnly(real)!!)
        assertEquals(0, after.audios.size)
        assertEquals(0, after.subtitles.size)
        assertEquals(before.variants.size, after.variants.size)
        assertEquals(before.variants.map { it.url }.toSet(), after.variants.map { it.url }.toSet())
        assertEquals(after.variants.map { it.format.bitrate }.sorted(), after.variants.map { it.format.bitrate })
        after.variants.forEach { assertNull(it.audioGroupId); assertNull(it.subtitleGroupId); assertTrue(it.format.width > 0) }
    }

    @Test fun aMediaPlaylistIsNotRewritten() {
        assertNull(PreviewMaster.videoOnly("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\na.ts\n#EXT-X-ENDLIST\n"))
    }

    @Test fun interceptorRewritesOnlyTheMaster() {
        val master = "http://h.lan/range/m.js"
        val seg = byteArrayOf(0x47, 1, 2, 3)
        val fake = Interceptor { c ->
            val body = if (c.request().url.toString() == master) real.toByteArray() else seg
            Response.Builder().request(c.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .header("Content-Length", body.size.toString()).body(body.toResponseBody("application/javascript".toMediaType())).build()
        }
        val client = OkHttpClient.Builder().addInterceptor(PreviewMaster.interceptor(master)).addInterceptor(fake).build()
        val m = client.newCall(Request.Builder().url(master).build()).execute().use { it.body!!.string() }
        assertEquals(0, parse(m).audios.size)
        val s = client.newCall(Request.Builder().url("http://h.lan/range/a_01.jpg").build()).execute().use { it.body!!.bytes() }
        assertArrayEquals(seg, s)
        // The text the main play parses is untouched.
        assertEquals(12, parse(real).audios.size)
    }

    // ---- bounded read (review 2026-12-27): the interceptor runs on an OkHttp thread, where an OutOfMemoryError kills the app ----

    /** A body made by [gen] (byte at index, or -1 at the end; null forever), counting what is pulled; [failAt] throws as a stand-in for no end. */
    private class Gen(val gen: (Long) -> Int, val failAt: Long = Long.MAX_VALUE) : okio.Source {
        var pulled = 0L
        override fun read(sink: okio.Buffer, byteCount: Long): Long {
            if (pulled >= failAt) throw java.io.IOException("endless body: $pulled bytes pulled")
            var n = 0L
            while (n < byteCount) { val b = gen(pulled); if (b < 0) break; sink.writeByte(b); pulled++; n++ }
            return if (n == 0L) -1L else n
        }
        override fun timeout() = okio.Timeout.NONE
        override fun close() {}
    }

    private fun call(master: String, g: Gen, length: Long, type: String = "application/javascript"): Pair<Response, okhttp3.ResponseBody> {
        val body = object : okhttp3.ResponseBody() {
            val src = g.buffer()
            override fun contentType() = type.toMediaType()
            override fun contentLength() = length
            override fun source() = src
        }
        val fake = Interceptor { c -> Response.Builder().request(c.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(body).build() }
        val client = OkHttpClient.Builder().addInterceptor(PreviewMaster.interceptor(master)).addInterceptor(fake).build()
        val res = client.newCall(Request.Builder().url(master).build()).execute()
        return res to body
    }

    @Test fun aLargeAnswerThatIsNotAPlaylistPassesUnreadAndIntact() {
        val master = "http://h.lan/range/m.js"
        val size = 8L * 1024 * 1024
        val g = Gen({ i -> if (i < size) (0x47 + (i % 7).toInt()) else -1 })
        val (res, _) = call(master, g, size, "image/jpeg")
        assertTrue("read before the player asked: ${g.pulled}", g.pulled <= 64 * 1024)
        val got = res.use { it.body!!.bytes() }
        assertEquals(size, got.size.toLong())
        assertTrue((0 until 1000).all { got[it] == (0x47 + it % 7).toByte() })
    }

    @Test fun anEndlessPlaylistBodyIsNotReadToTheEnd() {
        val master = "http://h.lan/range/m.js"
        val head = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=2x2,AUDIO=\"a\"\nv.m3u8\n".toByteArray()
        val pad = "#EXT-X-PAD\n".toByteArray()
        val g = Gen({ i -> if (i < head.size) head[i.toInt()].toInt() and 0xFF else pad[((i - head.size) % pad.size).toInt()].toInt() }, failAt = 16L * 1024 * 1024)
        val (res, _) = call(master, g, -1L)
        assertTrue("pulled ${g.pulled}", g.pulled <= com.chitram.app.resolve.PlaylistCache.MAX_BODY + 64 * 1024)
        val first = res.use { it.body!!.source().readByteArray(head.size.toLong()) }
        assertArrayEquals("passed intact", head, first)
    }

    @Test fun anOversizedPlaylistPassesIntact() {
        val master = "http://h.lan/range/m.js"
        val size = com.chitram.app.resolve.PlaylistCache.MAX_BODY + 1L
        val text = (real.trimEnd() + "\n").toByteArray()
        val g = Gen({ i -> if (i < size) (if (i < text.size) text[i.toInt()].toInt() and 0xFF else '\n'.code) else -1 })
        val (res, _) = call(master, g, size)
        val got = res.use { it.body!!.bytes() }
        assertEquals(size, got.size.toLong())
        assertArrayEquals("not rewritten", text, got.copyOf(text.size))
    }
}
