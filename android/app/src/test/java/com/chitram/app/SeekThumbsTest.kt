package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawStream
import com.chitram.app.data.Thumbnails
import com.chitram.app.player.ThumbVtt
import com.chitram.app.player.ThumbnailFetch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList

/** Seek-bar thumbnails (docs/api/thumbnails.md): VTT parsing, lookup, the row field and the direct loader. */
class SeekThumbsTest {
    // The O.M shape: 60 s cues into one 10x18 sprite of 238x132 tiles.
    private fun vtt(sprite: String) = listOf("WEBVTT", "",
        "00:00:00.000 --> 00:01:00.000", "$sprite#xywh=1,1,238,132", "",
        "00:01:00.000 --> 00:02:00.000", "$sprite#xywh=241,1,238,132", "",
        "02:57:00.000 --> 02:57:02.443", "$sprite#xywh=1681,2279,238,132", "").joinToString("\n")

    @Test fun parsesTimesSpriteUrlAndXywh() {
        val cues = ThumbVtt.parse(vtt("https://neopulse.vip/range/s.html"), "https://neopulse.vip/range/t.css")
        assertEquals(3, cues.size)
        assertEquals(ThumbVtt.Cue(0, 60_000, "https://neopulse.vip/range/s.html", 1, 1, 238, 132), cues[0])
        assertEquals(10_620_000L, cues[2].startMs)
        assertEquals(10_622_443L, cues[2].endMs)
        assertEquals(1681 to 2279, cues[2].x to cues[2].y)
        val rel = ThumbVtt.parse("WEBVTT\n\n1\n00:01.500 --> 00:02.000\nsheet.jpg#xywh=0,134,238,132\n", "https://h.example/t/a.vtt")
        assertEquals(ThumbVtt.Cue(1_500, 2_000, "https://h.example/t/sheet.jpg", 0, 134, 238, 132), rel.single())
        assertTrue(ThumbVtt.parse("<html>", "https://h.example/").isEmpty())
        assertFalse(ThumbVtt.parse("WEBVTT\n\n00:01.000 --> 00:02.000\nno-tile.jpg\n", "https://h.example/").single().hasTile)
    }

    @Test fun cueLookupByTime() {
        val cues = ThumbVtt.parse(vtt("https://h.example/s.jpg"), "https://h.example/t.vtt")
        assertEquals(1, ThumbVtt.cueAt(cues, 0)?.x)
        assertEquals(1, ThumbVtt.cueAt(cues, 59_999)?.x)
        assertEquals(241, ThumbVtt.cueAt(cues, 60_000)?.x)
        assertEquals(1681, ThumbVtt.cueAt(cues, 99_999_999)?.x)
        assertNull(ThumbVtt.cueAt(cues, -1))
        assertNull(ThumbVtt.cueAt(emptyList(), 5))
    }

    @Test fun serverRowThumbnailsReachTheSourceAndABadValueNeverFailsTheParse() {
        val json = Json { ignoreUnknownKeys = true }
        val raw = json.decodeFromString(RawStream.serializer(), """{"url":"https://h.example/m.m3u8","provider":"hubcloud",
            "thumbnails":{"vtt":"https://neopulse.vip/range/t.css","sprite":"https://neopulse.vip/range/s.html",
            "headers":{"Referer":"https://hdplay4u.tv/","Origin":"https://hdplay4u.tv","Cookie":"x","User-Agent":7}}}""")
        val src = Ranking.toSource(raw, 0, CodecSupport { _, _ -> true })!!
        assertEquals(Thumbnails("https://neopulse.vip/range/t.css", "https://neopulse.vip/range/s.html",
            mapOf("Referer" to "https://hdplay4u.tv/", "Origin" to "https://hdplay4u.tv")), src.thumbnails)
        val odd = json.decodeFromString(RawStream.serializer(), """{"url":"https://h.example/m.m3u8","thumbnails":"nope"}""")
        assertNull(Ranking.toSource(odd, 0, CodecSupport { _, _ -> true })!!.thumbnails)
        val http = json.decodeFromString(RawStream.serializer(), """{"url":"https://h.example/m.m3u8","thumbnails":{"vtt":"http://h.example/t.vtt"}}""")
        assertNull(Ranking.toSource(http, 0, CodecSupport { _, _ -> true })!!.thumbnails)
        // Rows round-trip through the stream cache.
        val again = json.decodeFromString(com.chitram.app.data.Source.serializer(), json.encodeToString(com.chitram.app.data.Source.serializer(), src))
        assertEquals(src.thumbnails, again.thumbnails)
    }

    // ---- direct loader --------------------------------------------------------
    private val host = MockWebServer()
    private val other = MockWebServer()
    private val seen = CopyOnWriteArrayList<RecordedRequest>()
    private val client = OkHttpClient()
    private val dir = Files.createTempDirectory("thumbs").toFile()
    private val referer = "https://hdplay4u.tv/"
    private val jpeg = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte()) + ByteArray(2000)
    @Volatile private var vttBody: String? = null
    @Volatile private var spriteBody: ByteArray = jpeg

    private fun serve() {
        val d = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen += request
                // The host's gate: no Referer, a 302 to google.com (measured on neopulse.vip).
                if (request.getHeader("Referer") != referer) return MockResponse().setResponseCode(302).setHeader("Location", "https://www.google.com/")
                val path = request.requestUrl!!.encodedPath
                return when {
                    path == "/t.css" -> MockResponse().setBody(vttBody ?: vtt(host.url("/s.html").toString()))
                    path.startsWith("/s") -> MockResponse().setHeader("Content-Type", "image/jpeg").setBody(Buffer().write(spriteBody))
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        host.dispatcher = d; other.dispatcher = d
    }

    @After fun close() {
        client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll()
        host.shutdown(); other.shutdown(); dir.deleteRecursively()
    }

    private fun thumbs(headers: Map<String, String> = mapOf("Referer" to referer, "User-Agent" to "UA")) =
        Thumbnails(host.url("/t.css").toString(), host.url("/s.html").toString(), headers)

    @Test fun loaderSendsTheRowHeadersDirectAndCachesTheSpriteOnDisk() = runBlocking {
        serve()
        val fetch = ThumbnailFetch(client, dir, maxDiskBytes = 1_000_000)
        val cues = fetch.cues(thumbs())
        assertEquals(3, cues.size)
        assertEquals(host.url("/s.html").toString(), cues[0].url)
        assertEquals("UA", seen[0].getHeader("User-Agent"))
        val file = fetch.sprite(cues[0].url, thumbs())!!
        assertArrayEquals(jpeg, file.readBytes())
        assertEquals(file, fetch.sprite(cues[0].url, thumbs()))
        assertEquals(2, seen.size)
    }

    @Test fun loaderRefusesForeignHostsRedirectsWrongContentAndOversize() = runBlocking {
        serve()
        val fetch = ThumbnailFetch(client, dir, maxDiskBytes = 1_000_000)
        // A sprite on a host the row did not name is never requested.
        assertNull(fetch.sprite(other.url("/s.html").toString(), thumbs()))
        assertEquals(0, other.requestCount)
        // Without the Referer the host answers 302: no cues, no sprite.
        assertTrue(fetch.cues(thumbs(emptyMap())).isEmpty())
        assertNull(fetch.sprite(host.url("/s.html").toString(), thumbs(emptyMap())))
        spriteBody = "<html>no</html>".toByteArray()
        assertNull(fetch.sprite(host.url("/s2.html").toString(), thumbs()))
        spriteBody = jpeg + ByteArray(ThumbnailFetch.SPRITE_MAX_BYTES.toInt())
        assertNull(fetch.sprite(host.url("/s3.html").toString(), thumbs()))
        vttBody = "WEBVTT\n\n" + "x".repeat(ThumbnailFetch.VTT_MAX_BYTES.toInt())
        assertTrue(fetch.cues(thumbs()).isEmpty())
        assertTrue(dir.walkTopDown().none { it.isFile && it.length() > ThumbnailFetch.SPRITE_MAX_BYTES })
    }

    @Test fun diskCacheStaysUnderItsBound() = runBlocking {
        serve()
        val fetch = ThumbnailFetch(client, dir, maxDiskBytes = 5_000)
        for (i in 1..5) assertNotNull(fetch.sprite(host.url("/s$i.html").toString(), thumbs()))
        assertTrue(dir.walkTopDown().filter { it.isFile }.sumOf { it.length() } <= 5_000)
    }

    @Test fun lowRamFireTvDecodesSmallerTiles() {
        assertEquals(2, ThumbVtt.sampleSize(lowRam = true))
        assertEquals(1, ThumbVtt.sampleSize(lowRam = false))
        // Full O.M sprite as ARGB is about 23 MB; one tile at sample 1 in RGB_565 is about 63 KB.
        assertTrue(ThumbVtt.tileCacheBytes(lowRam = true) <= 2 * 1024 * 1024)
        assertTrue(ThumbVtt.tileCacheBytes(lowRam = false) <= 8 * 1024 * 1024)
    }
}
