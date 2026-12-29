package com.chitram.app

import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.HandOverAnswer
import com.chitram.app.engine.HandOverRun
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.resolve.MultiMoviesResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * GD mirror and Cineverse on the app engine (HandOverRun) against the Node engine, from the
 * wave 3 linked cassettes (~/.chitram-fixtures/wave3-linked base + mut). The Node rows are the
 * replay of the same cassettes through the Node route at this tree (tool/batch.js, view.json
 * `first`), projected to ~/.chitram-fixtures/work/app-gdcine-out/node-rows/<case>.json.
 * Listed services are handed to this app's own resolvers: the VIDOUT, Vidrift and VidBolt
 * (multimovies) engine records, as OnDevice.handOverRows picks them. No VM host is asked. Raw cassettes never enter the repo.
 */
class HandOverReplayTest {
    private val home = File(System.getProperty("user.home"))
    private val cases = File(home, ".chitram-fixtures/wave3-linked")
    private val nodeRows = File(home, ".chitram-fixtures/work/app-gdcine-out/node-rows")

    private fun deps(c: Wave1Replay.Cassette, rp: Wave1Replay.Replay): EngineDeps {
        lateinit var d: EngineDeps
        d = EngineDeps(imdbOf = { _, _ -> c.imdb }, runtimeMinutes = { c.runtime }, now = System::currentTimeMillis,
            titleInfo = { _, _ -> c.titleYear }, config = { id, f -> AppServersReplay.section(id)[f] },
            handOver = { id, t -> handOver(id, t, rp, d) })
        return d
    }

    /** The app's resolver for each listed service, as OnDevice.handOverRows picks it. */
    private suspend fun handOver(id: String, t: EngineTitle, rp: Wave1Replay.Replay, d: EngineDeps): HandOverAnswer = when (id) {
        // MULTIMOVIES is in OnDevice.ENGINE_MAY_TAKE: its shipped record runs on the engine (PhasedRun), as handOverRows picks it.
        "vidout", "vidrift", "multimovies" -> when (val r = JsonSourceEngine(rp.client, d).resolve(AppServersReplay.record(id), t)) {
            is EngineResult.Rows -> HandOverAnswer(r.rows, partial = r.rows.any { it.incomplete })
            is EngineResult.NotListed, EngineResult.WrongFilm -> HandOverAnswer(emptyList(), notListed = true)
            is EngineResult.Failed -> if (r.titleEmpty) HandOverAnswer(emptyList(), titleEmpty = true) else throw Exception(r.message)
        }
        else -> HandOverAnswer(emptyList())
    }

    private fun runApp(c: Wave1Replay.Cassette, id: String): Wave1Replay.Ran {
        // Each recorded case starts as a fresh app: no page memory, no VidBolt throttle or server list from the case before.
        HandOverRun.forget(); MultiMoviesResolver.resetServerState(); com.chitram.app.engine.PhasedRun.clearState()
        val rp = Wave1Replay.Replay(c)
        val r = try { runBlocking { JsonSourceEngine(rp.client, deps(c, rp)).resolve(AppServersReplay.record(id), c.title) } }
            catch (e: Throwable) { return Wave1Replay.Ran("threw", e.toString().take(200), emptyList(), rp.requests, rp.misses) }
        return when (r) {
            is EngineResult.Rows -> Wave1Replay.Ran(if (r.rows.isEmpty()) "empty" else "rows", null, r.rows.map(Wave1Replay::project), rp.requests, rp.misses)
            is EngineResult.NotListed -> Wave1Replay.Ran("notListed", r.why, emptyList(), rp.requests, rp.misses)
            is EngineResult.Failed -> Wave1Replay.Ran("failed", r.message, emptyList(), rp.requests, rp.misses)
            EngineResult.WrongFilm -> Wave1Replay.Ran("wrongFilm", null, emptyList(), rp.requests, rp.misses)
        }
    }

    private fun node(name: String): Wave1Replay.Ran? {
        val f = File(nodeRows, "$name.json").takeIf { it.isFile } ?: return null
        val o = Json.parseToJsonElement(f.readText()).jsonObject
        fun s(e: kotlinx.serialization.json.JsonElement) = (e as JsonPrimitive).content
        val rows = o.getValue("first").jsonArray.map { it.jsonObject }.map { r ->
            Wave1Replay.Row(s(r.getValue("url")), r.getValue("languages").jsonArray.map(::s).toSet(), r.getValue("audio").jsonArray.map(::s).toSet(),
                r.getValue("subtitles").jsonArray.map(::s).toSet(), r.getValue("qualities").jsonArray.map { s(it).toDouble().toInt() }.toSet(),
                r.getValue("headers").jsonObject.mapValues { s(it.value) }, null, false)
        }
        return Wave1Replay.Ran(if (rows.isEmpty()) "empty" else "rows", null, rows, emptyList(), emptyList())
    }

    /**
     * The hand-over children (VidBolt) were recorded through Node fetch (kind "fetch", body already
     * decoded); Wave1Replay reads kind "http" only. A temp copy names them http and drops their
     * Content-Encoding header, so every recorded answer is served as recorded.
     */
    internal fun httpAndFetch(file: File): File = Companion.httpAndFetch(file)

    companion object {
    internal fun httpAndFetch(file: File): File {
        val root = Json.parseToJsonElement(java.util.zip.GZIPInputStream(file.inputStream()).readBytes().toString(Charsets.UTF_8)).jsonObject
        val entries = root.getValue("entries").jsonArray.map { e ->
            val o = e.jsonObject
            if ((o["kind"] as? JsonPrimitive)?.content != "fetch") e
            else JsonObject(o + mapOf("kind" to JsonPrimitive("http"), "headers" to JsonArray((o["headers"] as? JsonArray).orEmpty()
                .filterNot { h -> ((h as? JsonArray)?.getOrNull(0) as? JsonPrimitive)?.content.equals("content-encoding", true) })))
        }
        val out = File.createTempFile("gdcine", ".json.gz").apply { deleteOnExit() }
        java.util.zip.GZIPOutputStream(out.outputStream()).use { it.write(JsonObject(root + ("entries" to JsonArray(entries))).toString().toByteArray()) }
        return out
    }
    }

    @Test fun gdmirrorAndCineverseGiveTheNodeRowsOnTheAppEngine() {
        assumeTrue("no wave 3 linked cassettes", cases.isDirectory && nodeRows.isDirectory)
        val dirs = listOf("base", "mut").flatMap { k -> File(cases, k).listFiles { f -> f.isDirectory }.orEmpty().map { k to it } }.sortedBy { it.second.name }
        val out = StringBuilder("# GD mirror and Cineverse: Node engine against the app engine (HandOverRun), cassette replay, JVM\n\n" +
            "| case | Node outcome | app outcome | rows Node/app | lost rows | lost langs | lost subs | lost qualities | lost headers | gained | subs kept in the row's master |\n|---|---|---|---|---|---|---|---|---|---|---|\n")
        val detail = StringBuilder()
        var lost = 0; var vm = 0; var compared = 0; var masterSubs = 0
        var nodeRowsSeen = 0; var appRowsSeen = 0; val threw = ArrayList<String>(); val noNode = ArrayList<String>()
        for ((kind, dir) in dirs) {
            val file = File(dir, "cassette.json.gz").takeIf { it.isFile } ?: continue
            val name = "$kind~~${dir.name}"
            val n = node(name) ?: run { noNode += name; null } ?: continue
            val c = Wave1Replay.Cassette(httpAndFetch(file))
            val id = dir.name.substringBefore('-')
            val a = runApp(c, id)
            if (a.outcome == "threw") threw += "$name: ${a.message}"
            nodeRowsSeen += n.rows.size; appRowsSeen += a.rows.size
            // Audio tags: the app keeps the HLS code (en), Node names it (English). Same fact; compare by the
            // app's own canonical name so a code is never counted as a lost language.
            fun named(r: Wave1Replay.Ran) = Wave1Replay.Ran(r.outcome, r.message, r.rows.map { x -> x.copy(audio = x.audio.map { com.chitram.app.engine.Grammar.canonicalLanguage(it) ?: it }.toSet()) }, r.requests, r.misses)
            val diff = Wave1Replay.Diff(named(n), named(a))
            compared++
            // A subtitle Node lists from a row's HLS master (#EXT-X-MEDIA TYPE=SUBTITLES) that the app row does not
            // list beside it: the app row plays that same master, so the player still gets the rendition from it
            // (PlayPolicy.sideloadable). Counted apart, only when the recorded master really carries it.
            val byUrl = a.rows.associateBy { it.url }
            val inMaster = n.rows.sumOf { nr ->
                val ar = byUrl[nr.url] ?: return@sumOf 0
                val master = c.entries.firstOrNull { it.url == nr.url }?.let { String(c.bodyOf(it)) }.orEmpty()
                (nr.subtitles - ar.subtitles).count { sub ->
                    val path = sub.substringBefore(' ').toHttpUrlOrNull()?.encodedPath ?: return@count false
                    master.startsWith("#EXTM3U") && master.lines().any { l -> l.startsWith("#EXT-X-MEDIA:") && "TYPE=SUBTITLES" in l && path in l }
                }
            }
            masterSubs += inMaster
            File(home, ".chitram-fixtures/work/app-gdcine-out/app-requests").apply { mkdirs() }.resolve("$name.txt")
                .writeText(a.requests.joinToString("\n") { it.substringBefore(' ', "") + " " + it.substringAfter(' ').substringBefore(' ').replace(Regex("([?&](key|api_key|token|sign)=)[^&]+"), "$1X") } + "\n")
            File(home, ".chitram-fixtures/work/app-gdcine-out/app-requests/$name.lost.txt").writeText(Wave1Replay.Diff(n, a).let { d -> (d.lostRows + d.lostSubtitles.map { "sub $it" }).joinToString("\n") })
            for (x in a.rows) File(home, ".chitram-fixtures/work/app-gdcine-out/app-requests/$name.rows.txt").appendText("${x.url.take(140)} subs=${x.subtitles}\n")
            lost += diff.lost - inMaster
            vm += a.requests.count { Regex("sslip\\.io|chtrm2?\\.vercel\\.app").containsMatchIn(it) }
            out.append("| $name | ${n.outcome} | ${a.outcome} | ${n.rows.size}/${a.rows.size} | ${diff.lostRows.size} | ${diff.lostLanguages.size} | ${diff.lostSubtitles.size} | ${diff.lostQualities.size} | ${diff.lostHeaders.size} | ${diff.gained.size} | $inMaster |\n")
            detail.append("\n### $name\n- app: ${a.outcome} ${a.message.orEmpty().replace(Regex("https?://\\S+"), "<url>").take(160)} misses=${a.misses.size}\n")
            for (m in a.misses.distinct().take(20)) detail.append("  - miss ${m.replace(Regex("([?&](key|api_key|token|sign)=)[^&]+"), "$1X").take(160)}\n")
            for (x in n.rows) detail.append("- node row langs=${x.languages} audio=${x.audio} q=${x.qualities} subs=${x.subtitles.size} headers=${x.headers.keys.sorted()}\n")
            for (x in a.rows) detail.append("- app row langs=${x.languages} audio=${x.audio} q=${x.qualities} subs=${x.subtitles.size} headers=${x.headers.keys.sorted()}\n")
            if (diff.lost > 0) detail.append("- LOST: rows=${diff.lostRows.map { it.substringBefore('?').replace(Regex("https://[^/ ]+"), "<host>") }} langs=${diff.lostLanguages} subs=${diff.lostSubtitles.size} q=${diff.lostQualities} headers=${diff.lostHeaders.map { it.substringBefore('=') }}\n")
            if (diff.gained.isNotEmpty()) detail.append("- gained: ${diff.gained.map { g -> g.substringBefore('?').replace(Regex("https://[^/ ]+"), "<host>") }}\n")
        }
        out.append("\nCases: $compared. Total lost: $lost (subtitles counted apart as carried in the row's own HLS master: $masterSubs). App requests to our server (VM or Vercel): $vm.\n\n## Per row (languages, subtitle count, header names)\n").append(detail)
        File(AppServersReplay.root, "REPLAY-gdcine.md").writeText(out.toString())
        println("e-gdcine: cases=$compared lost=$lost masterSubs=$masterSubs vm=$vm")
        assertTrue("cases compared: $compared", compared >= 29)
        // Not a pass by refusal: no cassette lacks its Node rows, the app engine never threw (a refused record
        // throws in AppServersReplay.record), and rows were really compared on both sides.
        assertTrue("cassettes with no Node rows: $noNode", noNode.isEmpty())
        assertTrue("app engine threw or refused: $threw", threw.isEmpty())
        assertTrue("rows compared: Node $nodeRowsSeen, app $appRowsSeen", nodeRowsSeen > 0 && appRowsSeen > 0)
        assertEquals("our server asked", 0, vm)
        assertEquals("lost against the Node engine (REPLAY-gdcine.md)", 0, lost)
    }
}
