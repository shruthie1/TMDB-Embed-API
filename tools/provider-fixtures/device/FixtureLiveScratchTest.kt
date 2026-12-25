package com.chitram.app

// Scratch only. Copy to android/app/src/test/java/com/chitram/app/, run with
//   CHITRAM_FX_LIVE=1 CHITRAM_FX_CONFIG=<resolve-config json> ./gradlew testDebugUnitTest --tests '*FixtureLiveScratchTest*'
// then delete the copy. It runs the APK's own mapple and vaplayer resolvers
// (they resolve only on the device) against the live sites, one request per
// title, and writes each answer to ~/.chitram-fixtures/device/<name>.json
// (raw, outside git). tools/provider-fixtures/device-clean.js turns those into
// test/fixtures/providers/*.json.

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.ResolveConfig
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.runBlocking
import org.junit.Test
import java.io.File

class FixtureLiveScratchTest {
    private fun q(s: String?): String = if (s == null) "null" else "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\""
    private fun list(xs: List<String>) = xs.joinToString(",", "[", "]") { q(it) }
    private fun json(r: Resolved): String = buildString {
        append("{\"provider\":").append(q(r.provider)).append(",\"label\":").append(q(r.label)).append(",\"url\":").append(q(r.url))
        append(",\"headers\":{").append(r.headers.keys.sorted().joinToString(",") { "${q(it)}:\"\"" }).append("}")
        append(",\"segmentToken\":").append(if (r.segmentToken != null) "\"<set>\"" else "null")
        append(",\"audio\":").append(r.audio.joinToString(",", "[", "]") { "{\"language\":${q(it.language)},\"name\":${q(it.name)},\"default\":${it.isDefault},\"tagged\":${it.tagged},\"channels\":${it.channels},\"codec\":${q(it.codec)}}" })
        append(",\"levels\":").append(r.levels.joinToString(",", "[", "]") { "{\"height\":${it.height},\"width\":${it.width},\"quality\":${q(it.quality)},\"codecs\":${q(it.codecs)}}" })
        append(",\"codecs\":").append(q(r.codecs)).append(",\"muxed\":").append(r.muxed)
        append(",\"subtitles\":").append(r.subtitles.joinToString(",", "[", "]") { "{\"lang\":${q(it.lang)},\"label\":${q(it.label)}}" })
        append(",\"languages\":").append(list(r.languages)).append(",\"audioTagsOnly\":").append(r.audioTagsOnly)
        append(",\"catalogLanguages\":").append(list(r.catalogLanguages)).append(",\"incomplete\":").append(r.incomplete)
        append(",\"dash\":").append(r.dash).append(",\"videoCodec\":").append(q(r.videoCodec))
        append(",\"variantCodecs\":").append(list(r.variantCodecs)).append(",\"segmentRefused\":").append(r.segmentRefused)
        append("}")
    }

    @Test fun live() = runBlocking {
        if (System.getenv("CHITRAM_FX_LIVE") != "1") return@runBlocking
        val cfgFile = File(System.getenv("CHITRAM_FX_CONFIG") ?: "../../routes/resolve-config.json")
        val cfg = ResolveConfig.parse(cfgFile.readText())
        val out = File(System.getProperty("user.home"), ".chitram-fixtures/device").apply { mkdirs() }
        val client = okhttp3.OkHttpClient()
        val kv = MemoryKeyValue()
        val mapple = MappleResolver(client, HostBook(kv), kv)
        val wasm = listOf(File("src/main/assets/va.wasm"), File("app/src/main/assets/va.wasm")).firstOrNull { it.exists() }
        val vaplayer = VaplayerResolver(client, HostBook(kv)) { wasm?.readBytes() }
        fun write(name: String, t0: Long, block: () -> Resolved?) {
            val line = try {
                val r = block()
                "{\"ok\":true,\"notListed\":${r == null},\"ms\":${(System.nanoTime() - t0) / 1_000_000},\"rows\":[${if (r == null) "" else json(r)}]}"
            } catch (e: Throwable) {
                "{\"ok\":false,\"error\":${q(e.javaClass.simpleName + ": " + (e.message ?: ""))},\"ms\":${(System.nanoTime() - t0) / 1_000_000},\"rows\":[]}"
            }
            File(out, "$name.json").writeText(line)
            println("FX $name ${line.take(300)}")
        }
        write("mapple-579974", System.nanoTime()) { runBlocking { mapple.resolve(cfg.mapple, "movie", 579974L, runtimeMin = 187) } }
        write("mapple-1003598", System.nanoTime()) { runBlocking { mapple.resolve(cfg.mapple, "movie", 1003598L) } }
        write("vaplayer-579974", System.nanoTime()) { runBlocking { vaplayer.resolve(cfg.vaplayer, "tt8178634", "movie") } }
        write("vaplayer-1003598", System.nanoTime()) { runBlocking { vaplayer.resolve(cfg.vaplayer, "tt0000001", "movie") } }
    }
}
