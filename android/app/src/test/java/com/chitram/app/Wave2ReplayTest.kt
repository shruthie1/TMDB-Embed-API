package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.data.ShippedEngineRecords
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineRecords
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import okhttp3.ResponseBody.Companion.toResponseBody
import java.util.zip.GZIPInputStream

/**
 * Wave 2 vidrift: the compiled VidriftResolver (old) against the served engine 3 record (new),
 * replayed from cassette.kotlin.json.gz (no network). The served record is clientDoc.publicRecord
 * of S/moves/wave2/vidrift.record.draft.json (test resource wave2/vidrift.served.json).
 * Subtitles compare by url and language; a label counts only when the old row had one.
 * The table goes to build/wave2-kotlin-table.md. Skips when ~/.chitram-fixtures/wave2 is missing.
 */
class Wave2ReplayTest {
    private fun dir(): File? = (System.getProperty("chitram.wave2") ?: System.getenv("CHITRAM_WAVE2")
        ?: File(System.getProperty("user.home"), ".chitram-fixtures/wave2").path).let(::File).takeIf { it.isDirectory }

    private fun served(): JsonObject = Json.parseToJsonElement(Wave1Replay.resource("wave2/vidrift.served.json")).jsonObject
    private fun record(entry: JsonObject = served()): EngineRecord {
        val r = SourceSpec.check(entry)
        assertSame("served vidrift record does not pass SourceSpec.check: $r", Checked.Ok::class.java, r.javaClass)
        return (r as Checked.Ok).record
    }

    /** meta.kotlinCase first (the gate case has no season or episode in meta.case). */
    private fun titleOf(c: Wave1Replay.Cassette): EngineTitle {
        val m = c.root["meta"] as JsonObject
        val k = ((m["kotlinCase"] ?: m["case"]) as JsonPrimitive).content.split(':')
        return if (k[1] == "movie") EngineTitle("movie", k[2].toLong()) else EngineTitle("tv", k[2].toLong(), k[3].toInt(), k[4].toInt())
    }

    data class Row(val url: String, val languages: Set<String>, val audio: Set<String>, val subtitles: Set<String>, val labels: Map<String, String?>,
                   val qualities: Set<Int>, val headers: Map<String, String>, val codec: String?, val incomplete: Boolean)
    class Ran(val outcome: String, val message: String?, val rows: List<Row>, val requests: List<String>, val misses: List<String>)

    private fun project(r: Resolved) = Row(r.url, (r.languages + r.catalogLanguages).toSet(), r.audio.mapNotNull { it.language }.toSet(),
        r.subtitles.map { "${it.url} ${it.lang}" }.toSet(), r.subtitles.associate { it.url to it.label }, r.levels.map { it.height }.toSet(),
        r.headers, r.videoCodec, r.incomplete)

    /** The saved answer of the app's former compiled Vidrift resolver for [case] (SavedRows), projected as the engine side is. */
    private fun runOld(suite: String, case: String): Ran = SavedRows.load(suite, case).let { s -> Ran(s.outcome, s.message, s.rows.map { project(it.r) }, s.requests, s.misses) }

    private fun runNew(c: Wave1Replay.Cassette, rec: EngineRecord, t: EngineTitle, runtime: Int? = c.runtime): Ran {
        val rp = Wave1Replay.Replay(c)
        val deps = EngineDeps(imdbOf = { _, _ -> c.imdb }, runtimeMinutes = { runtime }, now = { c.startMs }, titleInfo = { _, _ -> c.titleYear })
        val r = try { runBlocking { JsonSourceEngine(rp.client, deps).resolve(rec, t) } }
            catch (e: Throwable) { return Ran("threw", e.toString().take(200), emptyList(), rp.requests, rp.misses) }
        return when (r) {
            // No rows = the old resolver's empty list ("notListed" in runOld).
            is EngineResult.Rows -> Ran(if (r.rows.isEmpty()) "notListed" else "rows", null, r.rows.map(::project), rp.requests, rp.misses)
            is EngineResult.NotListed -> Ran("notListed", r.why, emptyList(), rp.requests, rp.misses)
            is EngineResult.Failed -> Ran(if (r.titleEmpty) "skip" else if (r.throttled) "failed+throttled" else "failed", r.message, emptyList(), rp.requests, rp.misses)
            EngineResult.WrongFilm -> Ran("wrongFilm", null, emptyList(), rp.requests, rp.misses)
        }
    }

    class Diff(old: Ran, new: Ran) {
        private val byUrl = new.rows.associateBy { it.url }
        val lostRows = old.rows.filter { it.url !in byUrl }.map { it.url }
        private val pairs = old.rows.mapNotNull { o -> byUrl[o.url]?.let { o to it } }
        val lostLanguages = pairs.flatMap { (o, n) -> (o.languages - n.languages) + (o.audio - n.audio).map { "audio:$it" } }
        val lostSubtitles = pairs.flatMap { (o, n) -> (o.subtitles - n.subtitles) + o.labels.filter { (u, l) -> l != null && n.labels[u] != l }.map { "label ${it.value}" } }
        val lostQualities = pairs.flatMap { (o, n) -> o.qualities - n.qualities }
        val lostHeaders = pairs.flatMap { (o, n) -> o.headers.filter { (k, v) -> n.headers[k] != v }.map { (k, v) -> "$k=$v" } }
        val lostCodec = pairs.filter { (o, n) -> o.codec != null && o.codec != n.codec }.map { (o, n) -> "${o.codec}->${n.codec}" }
        val gained = new.rows.filter { n -> old.rows.none { it.url == n.url } }.map { "row ${it.url.substringBefore('?')}" } +
            pairs.flatMap { (o, n) -> (n.languages - o.languages).map { "lang $it" } + (n.audio - o.audio).map { "audio $it" } +
                (n.headers.keys - o.headers.keys).map { "header $it" } + (n.qualities - o.qualities).map { "quality $it" } +
                (n.subtitles - o.subtitles).map { "subtitle" } + listOfNotNull("codec ${o.codec}->${n.codec}".takeIf { o.codec == null && n.codec != null }) }
        val lost = lostRows.size + lostLanguages.size + lostSubtitles.size + lostQualities.size + lostHeaders.size + lostCodec.size
    }

    @Test fun oldAgainstNew() {
        val d0 = dir()
        assumeTrue("no wave 2 cassettes", d0 != null)
        val rec = record()
        val out = StringBuilder("| case | old | new | rows old/new | lost rows | lost langs | lost subs | lost qualities | lost headers | lost codec | gained | requests old/new | misses old/new |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|\n")
        val detail = StringBuilder()
        var lost = 0
        var mismatch = 0
        var n = 0
        val cases = d0!!.listFiles { f -> f.isDirectory && f.name.startsWith("vidrift-") }!!.sortedBy { it.name }
        for (case in cases) {
            val file = File(case, "cassette.kotlin.json.gz").takeIf { it.isFile } ?: continue
            n++
            val c = Wave1Replay.Cassette(file)
            val t = titleOf(c)
            val old = runOld(d0.name, case.name)
            val new = runNew(c, rec, t)
            val d = Diff(old, new)
            lost += d.lost
            if (old.outcome != new.outcome) mismatch++
            fun k(x: List<Any>) = if (x.isEmpty()) "0" else "${x.size}"
            out.append("| ${case.name} | ${old.outcome} | ${new.outcome} | ${old.rows.size}/${new.rows.size} | ${k(d.lostRows)} | ${k(d.lostLanguages)} | ${k(d.lostSubtitles)} | ${k(d.lostQualities)} | ${k(d.lostHeaders)} | ${k(d.lostCodec)} | ${d.gained.size} | ${old.requests.size}/${new.requests.size} | ${old.misses.size}/${new.misses.size} |\n")
            detail.append("\n### ${case.name} (${t.type} ${t.tmdbId} ${t.season}:${t.episode})\n- old: ${old.outcome} ${old.message.orEmpty()}\n- new: ${new.outcome} ${new.message.orEmpty()}\n")
            for (r in old.rows) detail.append("- old row ${r.url.substringBefore('?').takeLast(60)} langs=${r.languages} audio=${r.audio} q=${r.qualities.sorted()} subs=${r.subtitles.size} codec=${r.codec} headers=${r.headers}\n")
            for (r in new.rows) detail.append("- new row ${r.url.substringBefore('?').takeLast(60)} langs=${r.languages} audio=${r.audio} q=${r.qualities.sorted()} subs=${r.subtitles.size} codec=${r.codec} headers=${r.headers}\n")
            val telOld = old.rows.flatMap { r -> r.subtitles.filter { it.endsWith(" Telugu") } }
            val telNew = new.rows.flatMap { r -> r.subtitles.filter { it.endsWith(" Telugu") } }
            detail.append("- Telugu subtitles old/new: ${telOld.size}/${telNew.size}\n")
            if (d.lost > 0) detail.append("- LOST: rows=${d.lostRows} langs=${d.lostLanguages} subs=${d.lostSubtitles.take(5)} q=${d.lostQualities} headers=${d.lostHeaders} codec=${d.lostCodec}\n")
            if (d.gained.isNotEmpty()) detail.append("- gained: ${d.gained.groupingBy { it }.eachCount()}\n")
            for (m in old.requests) detail.append("- old req: ${m.substringBefore(' ', m).let { _ -> m.split(' ').take(2).joinToString(" ").substringBefore('?') }}\n")
            for (m in new.requests) detail.append("- new req: ${m.split(' ').take(2).joinToString(" ").substringBefore('?')}\n")
            for (m in old.misses) detail.append("- old miss: ${m.substringBefore('?')}\n")
            for (m in new.misses) detail.append("- new miss: ${m.substringBefore('?')}\n")
        }
        val table = "# Wave 2 Kotlin: VidriftResolver against the engine record (cassette replay)\n\ncases: $n\n\n$out\n## Detail\n$detail"
        File("build/wave2-kotlin-table.md").apply { parentFile?.mkdirs() }.writeText(table)
        println(table)
        assertEquals("cases", 8, n)
        assertEquals("outcome differs (see build/wave2-kotlin-table.md)", 0, mismatch)
        assertEquals("lost rows, languages, subtitles, qualities, headers or codec (see build/wave2-kotlin-table.md)", 0, lost)
    }

    /** A TMDB runtime on the device never costs a row or a request: the served record must not run a length read here. */
    @Test fun runtimeCostsNoRowAndNoRequest() {
        val d0 = dir()
        assumeTrue("no wave 2 cassettes", d0 != null)
        // The served record has no checks block (publicRecord drops it), so the app takes checks.runtime as on.
        // lengthProof.onDevice: false (wave 1 K14) keeps the length read on the server. The draft must carry it.
        val asServed = record()
        val src = served().getValue("source").jsonObject
        val rec = record(JsonObject(served() + ("source" to JsonObject(src + ("lengthProof" to Json.parseToJsonElement("""{"onDevice":false}"""))))))
        val out = StringBuilder()
        var extra = 0
        var lostRows = 0
        for (name in listOf("vidrift-rrr", "vidrift-krack", "vidrift-pushpa2")) {
            val c = Wave1Replay.Cassette(File(d0, "$name/cassette.kotlin.json.gz"))
            val t = titleOf(c)
            val none = runNew(c, rec, t, runtime = null)
            val withRt = runNew(c, rec, t, runtime = 180)
            val short = runNew(c, rec, t, runtime = 400)
            extra += (withRt.requests.size - none.requests.size) + (short.requests.size - none.requests.size)
            lostRows += Diff(none, withRt).lostRows.size + Diff(none, short).lostRows.size
            val servedRt = runNew(c, asServed, t, runtime = 180)
            out.append("$name: as served today, runtime 180: requests ${servedRt.requests.size} (none: ${runNew(c, asServed, t, runtime = null).requests.size})\n")
            out.append("$name: with lengthProof.onDevice false: requests none=${none.requests.size} rt180=${withRt.requests.size} rt400=${short.requests.size}; rows ${none.rows.size}/${withRt.rows.size}/${short.rows.size}\n")
        }
        // A late TMDB answer never holds the start: rows come before a 5 s runtime lookup ends.
        run {
            val c = Wave1Replay.Cassette(File(d0, "vidrift-rrr/cassette.kotlin.json.gz"))
            val rp = Wave1Replay.Replay(c)
            val deps = EngineDeps(imdbOf = { _, _ -> kotlinx.coroutines.delay(5_000); c.imdb }, runtimeMinutes = { kotlinx.coroutines.delay(5_000); 180 },
                now = { c.startMs }, titleInfo = { _, _ -> kotlinx.coroutines.delay(5_000); c.titleYear })
            val t0 = System.currentTimeMillis()
            val r = runBlocking { JsonSourceEngine(rp.client, deps).resolve(rec, titleOf(c)) }
            val ms = System.currentTimeMillis() - t0
            out.append("late TMDB (5 s): ${r.javaClass.simpleName} in $ms ms\n")
            assertSame(EngineResult.Rows::class.java, r.javaClass)
            assertEquals("late TMDB held the start ($ms ms)", true, ms < 2_000)
        }
        File("build/wave2-kotlin-runtime.txt").apply { parentFile?.mkdirs() }.writeText(out.toString())
        println(out)
        assertEquals("extra requests from a runtime (build/wave2-kotlin-runtime.txt)", 0, extra)
        assertEquals("rows lost to a runtime", 0, lostRows)
    }

    /**
     * Mutation gate: broken copies of each vidrift cassette (S/moves/tool/mut.js) through both paths.
     * Report only: every difference is explained in S/moves/wave2/kotlin/mutations.md. Fails only when a path throws.
     */
    @Test fun mutations() = mutationGate(false)
    @Test fun mutationsSuggestedRecord() = mutationGate(true)

    private fun mutationGate(variant: Boolean) {
        val m = (System.getProperty("chitram.wave2mut") ?: System.getenv("CHITRAM_WAVE2MUT")
            ?: File(System.getProperty("user.home"), ".chitram-fixtures/wave2-kmut").path).let(::File).takeIf { it.isDirectory }
        assumeTrue("no wave 2 mutated cassettes", m != null)
        val src = served().getValue("source").jsonObject
        // "suggested": the served record plus statuses.throttled [] and lengthProof.onDevice false (record fixes this gate asks for).
        val rec = if (!variant) record() else record(JsonObject(served() + ("source" to JsonObject(src +
            ("statuses" to Json.parseToJsonElement("""{"throttled":[]}""")) + ("lengthProof" to Json.parseToJsonElement("""{"onDevice":false}"""))))))
        val out = StringBuilder("record: ${if (variant) "served + statuses.throttled [] + lengthProof.onDevice false" else "served"}\n\n| mutation | old | new | rows old/new | lost | gained | same |\n|---|---|---|---|---|---|---|\n")
        val detail = StringBuilder()
        var threw = 0; var differ = 0; var n = 0
        for (case in m!!.listFiles { f -> f.isDirectory && f.name.startsWith("vidrift-") }!!.sortedBy { it.name }) {
            val file = File(case, "cassette.json.gz").takeIf { it.isFile } ?: continue
            n++
            val c = Wave1Replay.Cassette(file)
            val t = titleOf(c)
            val old = runOld(m.name, case.name)
            val new = runNew(c, rec, t)
            val d = Diff(old, new)
            if (new.outcome == "threw" || old.outcome == "threw") threw++
            val same = old.outcome == new.outcome && d.lost == 0
            if (!same) differ++
            out.append("| ${case.name} | ${old.outcome} | ${new.outcome} | ${old.rows.size}/${new.rows.size} | ${d.lost} | ${d.gained.size} | ${if (same) "yes" else "NO"} |\n")
            if (!same) {
                detail.append("\n### ${case.name}\n- old: ${old.outcome} ${old.message.orEmpty().take(300)}\n- new: ${new.outcome} ${new.message.orEmpty().take(300)}\n")
                if (d.lost > 0) detail.append("- LOST: rows=${d.lostRows.map { it.substringBefore('?') }} langs=${d.lostLanguages} subs=${d.lostSubtitles.take(4)} q=${d.lostQualities} headers=${d.lostHeaders} codec=${d.lostCodec}\n")
                for (r in old.rows) detail.append("- old row ${r.url.substringBefore('?').takeLast(50)} langs=${r.languages} audio=${r.audio} subs=${r.subtitles.size}\n")
                for (r in new.rows) detail.append("- new row ${r.url.substringBefore('?').takeLast(50)} langs=${r.languages} audio=${r.audio} subs=${r.subtitles.size}\n")
                detail.append("- requests old/new: ${old.requests.size}/${new.requests.size}\n")
            }
        }
        val table = "# Wave 2 Kotlin mutation gate (vidrift)\n\ncases: $n, differ: $differ, threw: $threw\n\n$out\n## Differences\n$detail"
        File(if (variant) "build/wave2-kotlin-mutations-suggested.md" else "build/wave2-kotlin-mutations.md").apply { parentFile?.mkdirs() }.writeText(table)
        println("mutations: $n differ: $differ threw: $threw")
        assertEquals("a path threw (build/wave2-kotlin-mutations.md)", 0, threw)
    }

    /** A hand-made page: two Orion sources and BigBang. [broken] master urls answer [brokenStatus] with [brokenBody]. */
    private fun fakeClient(broken: Set<String>, brokenStatus: Int = 200, brokenBody: String = ""): Pair<okhttp3.OkHttpClient, MutableList<String>> {
        val asked = mutableListOf<String>()
        val master = { lang: String? -> "#EXTM3U\n" + (lang?.let { "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" } ?: "") +
            "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080${if (lang != null) ",AUDIO=\"a\"" else ""}\nv1080.m3u8\n" }
        val meta = """{"orionStreams":[{"name":"Orion · Telugu","url":"/orion/0123456789abcdef01/master.m3u8","type":"hls"},""" +
            """{"name":"Orion · Hindi","url":"/orion/fedcba987654321001/master.m3u8","type":"hls"}],""" +
            """"bigbangUrl":"https://bb.example.top/p/1/index.m3u8","bigbangFallback":"https://bb.example.top/p/1/index.m3u8?cdn=b","bigbangCodec":"h264","bigbangSubtitles":[]}"""
        val page = """<html><script>var subtitleTracks = [{"code":"x28","label":"Telugu","lang":"","url":"/api/subtitles/movie/1/x28"}];var embedMeta = $meta;</script></html>"""
        val client = okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); val u = req.url.toString()
            synchronized(asked) { asked += u }
            val (code, body) = when {
                u.contains("/embed/movie/1") -> 200 to page
                broken.any { u.contains(it) } -> brokenStatus to brokenBody
                u.contains("/orion/0123") -> 200 to master("te")
                u.contains("/orion/fedc") -> 200 to master("hi")
                u.contains("bb.example.top") -> 200 to master(null)
                else -> 404 to "no"
            }
            okhttp3.Response.Builder().request(req).protocol(okhttp3.Protocol.HTTP_1_1).code(code).message("fake")
                .body(body.toByteArray().toResponseBody(null)).build()
        }.build()
        return client to asked
    }

    /**
     * An empty or failed answer from one source never fails the title while another source answers.
     * Expected: the rows the former compiled VidriftResolver gave on the same fake answers (19aaf9a),
     * every field this file projects (URL, languages, audio, subtitles and labels, qualities, headers,
     * codec, incomplete), saved in fixtures/vidrift/sources-expected.json (synthetic addresses only).
     */
    private val sourcesExpected: Map<String, List<Row>?> by lazy {
        val cases = Json.parseToJsonElement(Fixtures.read("vidrift/sources-expected.json")).jsonObject.getValue("cases").jsonObject
        fun strs(e: kotlinx.serialization.json.JsonElement?) = (e as kotlinx.serialization.json.JsonArray).map { it.jsonPrimitive.content }
        cases.mapValues { (_, v) ->
            (v as? kotlinx.serialization.json.JsonArray)?.map { it.jsonObject }?.map { o ->
                val subs = (o.getValue("subtitles") as kotlinx.serialization.json.JsonArray).map { it.jsonObject }
                Row(o.getValue("url").jsonPrimitive.content, strs(o["languages"]).toSet(), strs(o["audio"]).toSet(),
                    subs.map { "${it.getValue("url").jsonPrimitive.content} ${it["lang"]?.jsonPrimitive?.contentOrNull}" }.toSet(),
                    subs.associate { it.getValue("url").jsonPrimitive.content to it["label"]?.jsonPrimitive?.contentOrNull },
                    strs(o["levels"]).map { it.toInt() }.toSet(),
                    o.getValue("headers").jsonObject.mapValues { it.value.jsonPrimitive.content },
                    o["videoCodec"]?.jsonPrimitive?.contentOrNull, o.getValue("incomplete").jsonPrimitive.boolean)
            }
        }
    }

    @Test fun oneEmptySourceDoesNotFailTheTitle() {
        val rec = record()
        val t = EngineTitle("movie", 1)
        val out = StringBuilder()
        for ((name, broken) in listOf("none" to emptySet(), "orion telugu empty" to setOf("/orion/0123"), "bigbang empty" to setOf("bb.example.top"),
                "both orion empty" to setOf("/orion/"))) {
            for (status in listOf(200, 404, 503)) {
                if (name == "none" && status != 200) continue
                val old = sourcesExpected.getValue("$name|$status")
                assertNotNull("$name ($status): saved rows exist and the compiled resolver gave rows", old)
                val (c2, _) = fakeClient(broken, status)
                val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { 1_798_361_526_017L }, titleInfo = { _, _ -> null })
                val r = runBlocking { JsonSourceEngine(c2, deps).resolve(rec, t) }
                val new = (r as? EngineResult.Rows)?.rows?.map(::project)
                out.append("$name ($status): old ${old!!.size} rows incomplete=${old.map { it.incomplete }} langs=${old.map { it.languages + it.audio }}; " +
                    "new ${new?.size ?: r.javaClass.simpleName} rows incomplete=${new?.map { it.incomplete }} langs=${new?.map { it.languages + it.audio }}\n")
                assertNotNull("$name ($status): engine failed the title: $r", new)
                assertEquals("$name ($status): row count", old.size, new!!.size)
                assertEquals("$name ($status): incomplete", old.map { it.incomplete }.toSet(), new.map { it.incomplete }.toSet())
                assertEquals("$name ($status): languages per row", old.map { it.languages + it.audio }, new.map { it.languages + it.audio })
                val lost = Diff(Ran("rows", null, old, emptyList(), emptyList()), Ran("rows", null, new, emptyList(), emptyList()))
                assertEquals("$name ($status): lost ${lost.lostRows} ${lost.lostLanguages} ${lost.lostSubtitles} ${lost.lostHeaders}", 0, lost.lost)
            }
        }
        File("build/wave2-kotlin-sources.txt").apply { parentFile?.mkdirs() }.writeText(out.toString())
        println(out)
    }

    @Test fun vidriftSwitchIsTheServedRecord() {
        val e3 = record()
        assertSame("a new app runs the served engine 3 record", e3, OnDeviceResolver.engineFor("vidrift", listOf(e3)))
        assertNull("no record served: no device rows (our server is the fallback)", OnDeviceResolver.engineFor("vidrift", emptyList<EngineRecord>()))
        val legacy = JsonObject(served().filterKeys { it != "source" })
        assertNull("a legacy record (no source) does not pass as an engine record", (SourceSpec.check(legacy) as? Checked.Ok)?.record?.let { OnDeviceResolver.engineFor("vidrift", listOf(it)) })
        val src = served().getValue("source").jsonObject
        val older = JsonObject(served() + ("source" to JsonObject(src + ("engine" to JsonPrimitive(2)))))
        // An engine 2 source is never run for vidrift: the record shipped in the app (engine 3) runs instead,
        // on the app's own path (EngineRecords picks the served list, engineFor picks the record that runs).
        val picked = EngineRecords.select(JsonArray(listOf(older)), ShippedEngineRecords.VERSION)
        val shipped = OnDeviceResolver.engineFor("vidrift", picked)
        assertNotNull("an engine 2 source falls back to the shipped record", shipped)
        assertTrue("the fallback is an engine 3 record", JsonSourceEngine.versionOf(shipped!!.source) >= 3)
        (SourceSpec.check(older) as? Checked.Ok)?.record?.let { olderRec ->
            val direct = OnDeviceResolver.engineFor("vidrift", listOf(olderRec))
            assertTrue("a checked engine 2 record also runs as the shipped engine 3 one", direct != null && JsonSourceEngine.versionOf(direct.source) >= 3)
        }
    }
}
