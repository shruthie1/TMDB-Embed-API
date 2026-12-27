package com.chitram.app

import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Phone 1.2.108, HubCloud 656908 (2026-12-26 21:55 IST): a 14-audio master with a
 * video-only CODECS. media3 then prepares every audio rendition from its own playlist
 * (HlsMediaPeriod.buildAndPrepareAudioSampleStreamWrappers: chunkless only when the
 * variant CODECS name one audio codec), so all 14 playlists (0.4 to 0.5 MB each) came
 * from a 78 KB/s host before the first frame, and no frame came in 45 s.
 *
 * A local server shares one link of [RATE] bytes/s across every connection. The player
 * client (PlaylistInterceptor) serves the master; the model below asks for what media3
 * asks for before its first frame: the primary and start video playlists and, with no
 * audio codec in CODECS, the playlist of every audio rendition in the master it got.
 * Sizes are the phone log's. [RATE] is 10x the phone's 78 KB/s to keep the test short;
 * times are reported scaled back to 78 KB/s.
 */
class SlowHostAudioLoadTest {
    private companion object {
        const val PHONE_RATE = 78_000L
        const val SCALE = 10L
        const val RATE = PHONE_RATE * SCALE
        const val VIDEO_BYTES = 491_813
        const val AUDIO_BYTES = 450_000
        val LANGS = listOf("hin" to "Hindi", "tel" to "Telugu", "tam" to "Tamil", "mal" to "Malayalam", "kan" to "Kannada", "eng" to "English", "ben" to "Bengali")
    }

    private val requests = AtomicInteger()
    private val paths = java.util.Collections.synchronizedList(ArrayList<String>())
    private val playlistBytes = AtomicLong()
    private val encodings = java.util.Collections.synchronizedList(ArrayList<String>())
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val pool = Executors.newCachedThreadPool()
    private val link = Any()
    private var nextFreeAt = 0L

    /** One shared link: each 8 KB chunk waits for its share of [RATE]. */
    private fun throttle(n: Int) {
        val wait = synchronized(link) {
            val now = System.nanoTime()
            val start = maxOf(now, nextFreeAt)
            nextFreeAt = start + n * 1_000_000_000L / RATE
            nextFreeAt - now
        }
        if (wait > 0) Thread.sleep(wait / 1_000_000, (wait % 1_000_000).toInt())
    }

    private fun mediaPlaylist(size: Int, name: String): ByteArray {
        val sb = StringBuilder("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-PLAYLIST-TYPE:VOD\n")
        var i = 0
        while (sb.length < size - 40) { sb.append("#EXTINF:6.000,\n$name-seg-$i.ts\n"); i++ }
        sb.append("#EXT-X-ENDLIST\n")
        return sb.toString().toByteArray()
    }

    /**
     * Live 2026-12-27: HubCloud serves the same playlists at /range/<token>.js|.html|.css|.jpg|.png
     * with Content-Type application/javascript, text/html, text/css and image types.
     */
    @Volatile private var disguised = false
    private val EXTS = listOf("js", "html", "css", "jpg", "png")
    private fun uri(name: String): String = if (!disguised) "$name.m3u8" else "$name.${EXTS[Math.floorMod(name.hashCode(), EXTS.size)]}"
    /** Every disguised playlist lives under /range/, as on HubCloud. */
    private val dir get() = if (disguised) "range/" else ""
    private fun typeOf(path: String): String = if (!disguised) "application/vnd.apple.mpegurl" else when (path.substringAfterLast('.')) {
        "js" -> "application/javascript; charset=utf-8"; "html" -> "text/html"; "css" -> "text/css"; "jpg" -> "image/jpeg"; else -> "image/png"
    }

    private val master get() = buildString {
        append("#EXTM3U\n#EXT-X-VERSION:4\n")
        for ((code, name) in LANGS) for (ch in listOf(6, 2))
            append("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"$code\",NAME=\"$name ${if (ch == 6) "5.1" else "2.0"}\",CHANNELS=\"$ch\",DEFAULT=${if (code == "hin" && ch == 6) "YES" else "NO"},URI=\"${uri("audio-$code-$ch")}\"\n")
        append("#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x804,AUDIO=\"a\",CODECS=\"avc1.640028\"\n${uri("1080")}\n")
        append("#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x356,AUDIO=\"a\",CODECS=\"avc1.4d001f\"\n${uri("480")}\n")
    }

    private fun body(path: String): ByteArray {
        val name = path.removePrefix("range/").substringBeforeLast('.')
        return when {
            name == "master" -> master.toByteArray()
            name.startsWith("audio-") -> mediaPlaylist(AUDIO_BYTES, name)
            else -> mediaPlaylist(VIDEO_BYTES, name)
        }
    }

    /** Minimal HTTP/1.1 with keep-alive (the Android test classpath has no JDK HttpServer). */
    private fun serve(sock: Socket) = sock.use {
        val input = sock.getInputStream().bufferedReader(Charsets.ISO_8859_1)
        val out = sock.getOutputStream()
        while (true) {
            val line = input.readLine() ?: return
            if (line.isEmpty()) continue
            val headers = generateSequence { input.readLine()?.takeIf { it.isNotEmpty() } }.toList()
            requests.incrementAndGet()
            paths += line.split(' ')[1]
            headers.firstOrNull { it.startsWith("Accept-Encoding:", true) }?.let { encodings += it.substringAfter(':').trim() }
            val path = line.split(' ')[1].substringBefore('?').removePrefix("/")
            val b = body(path)
            out.write("HTTP/1.1 200 OK\r\nContent-Type: ${typeOf(path)}\r\nContent-Length: ${b.size}\r\n\r\n".toByteArray())
            var at = 0
            while (at < b.size) { val n = minOf(8192, b.size - at); throttle(n); out.write(b, at, n); at += n }
            out.flush()
            playlistBytes.addAndGet(b.size.toLong())
        }
    }

    init {
        pool.submit { while (!server.isClosed) { val s = runCatching { server.accept() }.getOrNull() ?: break; pool.submit { runCatching { serve(s) } } } }
    }

    @After fun stop() { server.close(); pool.shutdownNow() }

    private val base get() = "http://127.0.0.1:${server.localPort}/"

    /** What media3 1.5.1 loads before the first frame for [served]: playlists only (segments come after, the same in both). */
    private fun media3PreFrame(served: String, iso: List<String>): List<String> {
        val vs = MasterPlaylist.variants(served)
        val video = listOfNotNull(vs.firstOrNull()?.uri, MasterPlaylist.startVariant(vs, 1_000_000L)?.uri).distinct()
        // No audio codec in any variant CODECS: every audio rendition is prepared from its playlist.
        val audio = MasterPlaylist.audio(served).map { it.uri }
        return video + audio
    }

    private data class Run(val playlistRequests: Int, val bytes: Long, val phoneSeconds: Double, val audioPlaylists: Int)

    private fun run(iso: List<String>): Run {
        val client = PlaylistInterceptor.attach(OkHttpClient.Builder().readTimeout(120, TimeUnit.SECONDS).build(), PlaylistCache()) { iso }
        val t0 = System.nanoTime()
        val served = client.newCall(Request.Builder().url(base + dir + uri("master")).build()).execute().use { it.body!!.string() }
        val loads = media3PreFrame(served, iso)
        val loaders = Executors.newFixedThreadPool(loads.size)
        loads.map { u -> loaders.submit<Unit> { client.newCall(Request.Builder().url(base + dir + u).build()).execute().use { it.body!!.bytes() } } }.forEach { it.get() }
        loaders.shutdown()
        val secs = (System.nanoTime() - t0) / 1e9 * SCALE
        val audio = MasterPlaylist.audio(served).size
        return Run(requests.get(), playlistBytes.get(), secs, audio)
    }

    @Test fun aFourteenAudioMasterLoadsOnlyTheViewersLanguageBeforeTheFirstFrame() {
        val r = run(listOf("te", "Telugu"))
        println("[measure] 14-audio master at 78 KB/s: ${r.playlistRequests} playlist requests, ${r.bytes} B, ${"%.1f".format(r.phoneSeconds)} s at phone speed, ${r.audioPlaylists} audio playlists given to the player; asked: $paths")
        // One Telugu copy (stereo default); the other copy stays a menu entry, not a load.
        assertEquals(1, r.audioPlaylists)
        // A prefetch still running is joined: no path is asked twice.
        assertEquals("repeats in $paths", paths.size, paths.distinct().size)
        assertTrue("playlist requests ${r.playlistRequests} $paths", paths.none { it.contains("audio-") && !it.contains("-tel-") })
        assertTrue("bytes ${r.bytes}", r.bytes < 2_000_000)
        // media3 asks for playlists with gzip allowed (ParsingLoadable FLAG_ALLOW_GZIP); OkHttp sends it.
        assertTrue(encodings.toString(), encodings.isNotEmpty() && encodings.all { it.contains("gzip") })
    }

    @Test fun hubcloudDisguisedPathsAndTypesLoadOnlyTheViewersLanguageToo() {
        disguised = true
        val r = run(listOf("te", "Telugu"))
        println("[measure] disguised 14-audio master at 78 KB/s: ${r.playlistRequests} playlist requests, ${r.bytes} B, ${"%.1f".format(r.phoneSeconds)} s at phone speed, ${r.audioPlaylists} audio playlists given to the player; asked: $paths")
        assertEquals(1, r.audioPlaylists)
        assertEquals("repeats in $paths", paths.size, paths.distinct().size)
        assertTrue("playlist requests ${r.playlistRequests} $paths", paths.none { it.contains("audio-") && !it.contains("-tel-") })
        assertTrue("bytes ${r.bytes}", r.bytes < 2_000_000)
    }
}
