package com.chitram.app.pvh

import java.io.BufferedInputStream
import java.io.Closeable
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * A HubCloud-shaped host on a real loopback socket (no request leaves the machine).
 * The player reaches it through every app interceptor (Harness routes *.lan here).
 *
 * Shape (live 2026-12-27): every file at /range/<token>.<disguise> with a content type
 * that does not say HLS: the master .js (application/javascript), the video playlist
 * .html (text/html), audio playlists .css (text/css), segments .jpg / .png (image/...).
 * [langs] audio playlists of 397 to 471 KB each (padded with ignored comment lines,
 * because the test film has 15 segments, 30 s). All bytes share one [bytesPerSec] pipe.
 * [silent]: connections are accepted, requests read, and nothing is ever sent.
 */
class HubHost(private val bytesPerSec: Int = 78_000, val silent: Boolean = false, val langs: List<Pair<String, String>> = LANGS,
              /** A real HubCloud master shape (test resource pvh/hubreal-<id>.m3u8 + .sizes), or null for the stand-in. */
              val real: String? = null) : Closeable {
    private val server = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    val host = "hub.lan"
    val port: Int get() = server.localPort
    val masterUrl: String get() = "http://$host:$port/range/Zk81qX0m.js"
    /** Body bytes sent on every connection. */
    val bytesSent = java.util.concurrent.atomic.AtomicLong()
    /** Requested child playlists in order, as "<kind>" (audio:te:6, video:1080p, subs). */
    val requested = ConcurrentLinkedQueue<String>()
    private val kinds = HashMap<String, String>()
    /** "<ms since start> <path> <bytes sent>/<size>" per finished or cut response. */
    val log = ConcurrentLinkedQueue<String>()
    val audioStarted = AtomicInteger()
    val audioDone = AtomicInteger()
    private val audioPaths = ConcurrentLinkedQueue<String>()
    private val t0 = System.currentTimeMillis()
    @Volatile private var closed = false
    private val sockets = ConcurrentLinkedQueue<Socket>()

    private val files: Map<String, Pair<String, ByteArray>> = build()

    init {
        thread(isDaemon = true, name = "hubhost-accept") {
            while (!closed) {
                val s = runCatching { server.accept() }.getOrNull() ?: break
                sockets += s
                thread(isDaemon = true, name = "hubhost-conn") { serve(s) }
            }
        }
    }

    fun audioLoaded(): List<String> = audioPaths.toList()

    private fun res(name: String): ByteArray = HubHost::class.java.getResourceAsStream("/pvh/$name")!!.readBytes()

    private fun build(): Map<String, Pair<String, ByteArray>> = if (real != null) buildReal(real) else buildStandIn()

    /**
     * The real master's lines and attributes (CODECS, DEFAULT, AUTOSELECT, CHANNELS, group ids, order, variants)
     * with fake names, and each child padded to its live size. Child contents are the test film's
     * 15 segments; segments are the small test files, not the live 35-66 KB ones.
     * Children with no live size (never fetched live): video 316,317 B, subtitles 50,000 B (guesses).
     */
    private fun buildReal(id: String): Map<String, Pair<String, ByteArray>> {
        val m = HashMap<String, Pair<String, ByteArray>>()
        m["/range/Zk81qX0m.js"] = "application/javascript" to res("hubreal-$id.m3u8")
        String(res("hubreal-$id.sizes")).lines().filter { it.isNotBlank() }.forEach { line ->
            val (path, kind, size0) = line.split('\t')
            kinds[path] = kind
            val base = path.substringBeforeLast('.')
            val type = when (path.substringAfterLast('.')) { "js" -> "application/javascript"; "css" -> "text/css"; "html" -> "text/html"; "png" -> "image/png"; else -> "image/jpeg" }
            when {
                kind == "subs" -> {
                    m[path] = type to pad("#EXTM3U\n#EXT-X-TARGETDURATION:30\n#EXTINF:30.0,\n${base}_00.png\n#EXT-X-ENDLIST\n", 50_000)
                    m["${base}_00.png"] = "image/png" to "WEBVTT\n\n".toByteArray()
                }
                kind.startsWith("audio:") -> {
                    val src = if (kind.startsWith("audio:hi:")) "a_hi" else "a_te"
                    val segs = String(res("$src.m3u8")).replace(Regex("""${src}_(\d+)\.ts""")) { "${base}_${it.groupValues[1]}.png" }
                    m[path] = type to pad(segs, size0.toInt().takeIf { it > 0 } ?: 300_000)
                    for (n in 0..15) {
                        val f = "${src}_%02d.ts".format(n)
                        HubHost::class.java.getResource("/pvh/$f") ?: continue
                        m["${base}_%02d.png".format(n)] = "image/png" to res(f)
                    }
                }
                else -> {
                    val video = String(res("v.m3u8")).replace(Regex("""v(\d+)\.ts""")) { "${base}_${it.groupValues[1]}.jpg" }
                    m[path] = type to pad(video, size0.toInt().takeIf { it > 0 } ?: 316_317)
                    for (n in 0..14) m["${base}_%02d.jpg".format(n)] = "image/jpeg" to res("v%02d.ts".format(n))
                }
            }
        }
        return m
    }

    private fun buildStandIn(): Map<String, Pair<String, ByteArray>> {
        val m = HashMap<String, Pair<String, ByteArray>>()
        val master = StringBuilder("#EXTM3U\n#EXT-X-INDEPENDENT-SEGMENTS\n")
        langs.forEachIndexed { i, (code, name) ->
            master.append("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aud\",LANGUAGE=\"$code\",NAME=\"$name\",DEFAULT=${if (i == 0) "YES" else "NO"},AUTOSELECT=YES,CHANNELS=\"2\",URI=\"Qa$i.css\"\n")
            val src = if (code.startsWith("hi")) "a_hi" else "a_te"
            val segs = String(res("$src.m3u8")).replace(Regex("""${src}_(\d+)\.ts""")) { "Qa${i}_${it.groupValues[1]}.png" }
            val size = 397_000 + (if (langs.size > 1) i * (471_000 - 397_000) / (langs.size - 1) else 0)
            m["/range/Qa$i.css"] = "text/css" to pad(segs, size)
            for (n in 0..15) {
                val f = "${src}_%02d.ts".format(n)
                HubHost::class.java.getResource("/pvh/$f") ?: continue
                m["/range/Qa${i}_%02d.png".format(n)] = "image/png" to res(f)
            }
        }
        master.append("#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=160x90,CODECS=\"avc1.42c00c,mp4a.40.2\",AUDIO=\"aud\"\nVd.html\n")
        m["/range/Zk81qX0m.js"] = "application/javascript" to master.toString().toByteArray()
        val video = String(res("v.m3u8")).replace(Regex("""v(\d+)\.ts""")) { "Vd_${it.groupValues[1]}.jpg" }
        m["/range/Vd.html"] = "text/html" to pad(video, 430_000)
        for (n in 0..14) m["/range/Vd_%02d.jpg".format(n)] = "image/jpeg" to res("v%02d.ts".format(n))
        return m
    }

    /** [text] padded to [size] bytes with comment lines after #EXTM3U (players ignore them). */
    private fun pad(text: String, size: Int): ByteArray {
        val head = "#EXTM3U\n"
        val rest = text.removePrefix(head)
        val sb = StringBuilder(head)
        val line = "#EXT-X-HUB-PAD:" + "0".repeat(84) + "\n" // 100 bytes
        while (sb.length + line.length + rest.length <= size) sb.append(line)
        while (sb.length + rest.length < size) sb.append('\n')
        return (sb.toString() + rest).toByteArray()
    }

    private fun serve(s: Socket) {
        runCatching {
            val input = BufferedInputStream(s.getInputStream())
            val out = s.getOutputStream()
            while (!closed) {
                val head = readHead(input) ?: return
                val path = head.lineSequence().first().split(' ').getOrNull(1)?.let { p -> if (p.startsWith("http")) java.net.URI(p).rawPath else p.substringBefore('?') } ?: return
                if (silent) { while (!closed && input.read() != -1) {}; return }
                val f = files[path]
                if (f == null) { out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".toByteArray()); out.flush(); continue }
                kinds[path]?.let { requested += it }
                val audio = path.matches(Regex("""/range/Qa\d+\.css""")) || kinds[path]?.startsWith("audio:") == true
                if (audio) { audioStarted.incrementAndGet(); audioPaths += path }
                val sent = send(out, f.first, f.second)
                log += "${System.currentTimeMillis() - t0} $path $sent/${f.second.size}"
                if (audio && sent == f.second.size) audioDone.incrementAndGet()
                if (sent < f.second.size) return
            }
        }
        runCatching { s.close() }
    }

    private fun readHead(input: BufferedInputStream): String? {
        val b = StringBuilder()
        while (true) {
            val c = input.read()
            if (c == -1) return null
            b.append(c.toChar())
            if (b.endsWith("\r\n\r\n")) return b.toString()
        }
    }

    /** Writes the response through the shared pipe; returns the body bytes sent before the client left. */
    private fun send(out: OutputStream, type: String, body: ByteArray): Int {
        out.write("HTTP/1.1 200 OK\r\nContent-Type: $type\r\nContent-Length: ${body.size}\r\nConnection: keep-alive\r\n\r\n".toByteArray())
        out.flush()
        var at = 0
        while (at < body.size) {
            val n = minOf(CHUNK, body.size - at)
            pace(n)
            try { out.write(body, at, n); out.flush() } catch (e: java.io.IOException) { return at }
            at += n
            bytesSent.addAndGet(n.toLong())
        }
        return at
    }

    private val lock = Object()
    private var free = 0L

    /** One pipe for every connection: each chunk reserves its slot of [bytesPerSec]. */
    private fun pace(n: Int) {
        val wait: Long
        synchronized(lock) {
            val now = System.nanoTime()
            val start = maxOf(now, free)
            free = start + n * 1_000_000_000L / bytesPerSec
            wait = free - now
        }
        if (wait > 0) Thread.sleep(wait / 1_000_000, (wait % 1_000_000).toInt())
    }

    override fun close() {
        closed = true
        runCatching { server.close() }
        sockets.forEach { runCatching { it.close() } }
    }

    companion object {
        private const val CHUNK = 1024
        /** 13 tagged audio languages, Telugu first, ISO 639-2 codes. */
        val LANGS = listOf("tel" to "Telugu", "hin" to "Hindi", "tam" to "Tamil", "mal" to "Malayalam", "kan" to "Kannada", "eng" to "English",
            "ben" to "Bengali", "mar" to "Marathi", "guj" to "Gujarati", "pan" to "Punjabi", "ori" to "Odia", "urd" to "Urdu", "spa" to "Spanish")
    }
}
