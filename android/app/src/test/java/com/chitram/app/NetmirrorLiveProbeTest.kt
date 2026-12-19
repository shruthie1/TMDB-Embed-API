package com.chitram.app

import com.chitram.app.resolve.NetmirrorConfig
import com.chitram.app.resolve.NetmirrorResolver
import com.chitram.app.resolve.Hls
import com.chitram.app.resolve.StreamInterceptor
import okhttp3.Request
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

/** Explicit opt-in, one title, one provider chain. Never part of ordinary CI traffic. */
class NetmirrorLiveProbeTest {
    @Test fun hanumanAnshOneResolve() = runBlocking {
        assumeTrue("Live provider requests require explicit opt-in", System.getenv("CHITRAM_LIVE_NETMIRROR") == "1")
        val client = OkHttpClient.Builder().callTimeout(10, TimeUnit.SECONDS)
            .addInterceptor { chain ->
                val r = chain.request()
                val start = System.nanoTime()
                try {
                    chain.proceed(r).also {
                        // No query strings, credentials, response bodies or full media paths.
                        val stage = r.url.encodedPath.substringAfterLast('/').substringBefore('?')
                        println("NM_LIVE host=${r.url.host} stage=$stage status=${it.code} ms=${(System.nanoTime()-start)/1_000_000}")
                    }
                } catch (e: Exception) {
                    println("NM_LIVE host=${r.url.host} failure=${e.javaClass.simpleName} ms=${(System.nanoTime()-start)/1_000_000}")
                    throw e
                }
            }.build()
        val resolver = NetmirrorResolver(client, log = { println(it) })
        try {
            val rows = withTimeout(55_000) {
                resolver.resolve(NetmirrorConfig(domains = listOf("https://mobiledetects.com")),
                    "movie", "Hanuman Ansh", 2026, 0, 0)
            }
            println("NM_LIVE result rows=${rows.size} throttled=${resolver.throttled}")
            rows.forEach { println("NM_LIVE row provider=${it.provider} languages=${it.languages} audio=${it.audio.size} levels=${it.levels.size}") }
            if (System.getenv("CHITRAM_LIVE_MEDIA") == "1") rows.firstOrNull()?.let { row ->
                val media = StreamInterceptor.playerClient(client, row.headers, row.segmentToken, null)
                fun playlist(url: String): String = media.newCall(Request.Builder().url(url).build()).execute().use {
                    check(it.isSuccessful) { "playlist HTTP ${it.code}" }
                    it.body!!.string()
                }
                val master = playlist(row.url)
                val video = Hls.parse(master, row.url).firstVariant
                val audio = master.lineSequence().filter { it.startsWith("#EXT-X-MEDIA:") }
                    .map(Hls::attrs).firstOrNull { it["TYPE"] == "AUDIO" &&
                        (it["LANGUAGE"] in listOf("te", "tel") || it["NAME"].orEmpty().contains("Telugu", true)) }
                    ?.get("URI")?.let { Hls.resolve(it, row.url) }
                for ((kind, url) in listOf("video" to video, "telugu-audio" to audio)) {
                    if (url == null) { println("NM_LIVE $kind missing"); continue }
                    val body = playlist(url)
                    println("NM_LIVE $kind playlist valid=${body.trimStart().startsWith("#EXTM3U")} encrypted=${body.contains("#EXT-X-KEY:")}")
                    val segment = Hls.firstSegment(body, url) ?: continue
                    media.newCall(Request.Builder().url(segment).header("Range", "bytes=0-2097151").build()).execute().use {
                        val bytes = it.body!!.byteStream().use { stream -> stream.readNBytes(2 * 1024 * 1024) }
                        println("NM_LIVE $kind segment status=${it.code} mime=${it.header("Content-Type")} bytes=${bytes.size} prefix=${bytes.take(8).joinToString("") { b -> "%02x".format(b.toInt() and 255) }}")
                        if (it.isSuccessful) {
                            val file = java.nio.file.Files.createTempFile("chitram-$kind-", ".bin").toFile()
                            val output = java.nio.file.Files.createTempFile("chitram-probe-", ".txt").toFile()
                            var process: Process? = null
                            try {
                                file.writeBytes(bytes)
                                process = ProcessBuilder(System.getenv("CHITRAM_FFPROBE") ?: "ffprobe", "-v", "error", "-show_entries", "stream=codec_name,codec_type,width,height,sample_rate,channels", "-of", "json", file.absolutePath)
                                    .redirectErrorStream(true).redirectOutput(output).start()
                                check(process.waitFor(12, TimeUnit.SECONDS)) { "ffprobe timed out" }
                                println("NM_LIVE $kind probe=" + output.inputStream().bufferedReader().use { reader ->
                                    val chars = CharArray(1600); val count = reader.read(chars)
                                    if (count > 0) String(chars, 0, count) else ""
                                })
                            } finally { process?.destroyForcibly(); file.delete(); output.delete() }
                        }
                    }
                }
            }
        } catch (e: Exception) {
            println("NM_LIVE result failure=${e.javaClass.simpleName} throttled=${resolver.throttled}")
            throw e
        } finally { client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
    }
}
