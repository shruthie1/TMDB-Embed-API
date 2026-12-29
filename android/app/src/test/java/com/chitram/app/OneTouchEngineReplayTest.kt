package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.OneTouchTvResolver
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.TitleMatch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import okhttp3.ResponseBody.Companion.toResponseBody
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * GAPS step 8: the served onetouchtv record on the app engine against the compiled
 * OneTouchTvResolver, on every recorded case (~/.chitram-fixtures/wave3-onetouch: cases, cases-h,
 * mut, mut-h). The record and its config section come from the served document
 * (web/public/resolve-config.json); no VM host is asked. Both paths get the same title facts
 * and the same title cross-check (the cassette's own TMDB search answer). Writes
 * REPLAY-onetouchtv.md at the worktree root (not committed).
 */
class OneTouchEngineReplayTest {
    private val dirs = listOf("cases", "cases-h", "mut", "mut-h")

    data class Row(val url: String, val languages: Set<String>, val subtitles: Set<String>, val quality: String, val progressive: Boolean, val headers: Map<String, String>)
    class Ran(val outcome: String, val message: String?, val rows: List<Row>, val requests: List<String>)

    private fun row(r: Resolved, quality: String, progressive: Boolean) = Row(r.url, (r.languages + r.catalogLanguages + r.audio.mapNotNull { it.language }).toSet(),
        r.subtitles.map { "${it.url} ${it.lang} ${it.label}" }.toSet(), quality, progressive, r.headers)

    /** The TMDB id the cassette's own TMDB search gives for a catalogue row's title (the cross-check both paths share). */
    private fun titleIdOf(c: Wave1Replay.Cassette): suspend (String, Int?, String) -> Long? = { title, year, type ->
        val kind = if (type == "tv") "tv" else "movie"
        c.entries.filter { it.url.startsWith("https://api.tmdb.org/3/search/$kind") && it.o["status"]?.let { s -> (s as JsonPrimitive).content } == "200" && !it.hangs }
            .firstNotNullOfOrNull { e ->
                val body = runCatching { Json.parseToJsonElement(c.bodyOf(e).toString(Charsets.UTF_8)).jsonObject }.getOrNull() ?: return@firstNotNullOfOrNull null
                val rows = (body["results"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
                fun s(o: JsonObject, k: String) = (o[k] as? JsonPrimitive)?.content
                val y = { o: JsonObject -> (s(o, "release_date") ?: s(o, "first_air_date"))?.take(4)?.toIntOrNull() }
                val same = if (year == null) rows else rows.filter { y(it) == null || y(it) == year }
                TitleMatch.find(same.ifEmpty { rows }, title) { s(it, "title") ?: s(it, "name") ?: "" }?.let { s(it, "id")?.toLongOrNull() }
            }
    }

    private fun compiled(c: Wave1Replay.Cassette, t: EngineTitle, wrap: (okhttp3.OkHttpClient) -> okhttp3.OkHttpClient = { it }): Ran {
        val rp = Wave1Replay.Replay(c)
        val client = wrap(rp.client)
        val cfg = com.chitram.app.resolve.ResolveConfig.parse(AppServersReplay.doc.toString()).onetouchtv
        val ty = c.titleYear
        val title = ty?.first?.takeIf { it.isNotBlank() } ?: return Ran("notListed", "no title", emptyList(), rp.requests)
        return try {
            val rows = runBlocking {
                OneTouchTvResolver(client).resolveAll(t.type, t.tmdbId, title, ty.second?.toIntOrNull(), if (t.type == "tv") c.imdb else null,
                    t.season, t.episode, cfg, verify = { a, b, series -> titleIdOf(c)(a, b, if (series) "tv" else "movie") })
            }
            Ran(if (rows.isEmpty()) "notListed" else "rows", null, rows.map { row(it.resolved, it.quality, it.progressive) }, rp.requests)
        } catch (e: Throwable) { Ran("failed", (e.message ?: e.javaClass.simpleName).take(120), emptyList(), rp.requests) }
    }

    private fun engine(c: Wave1Replay.Cassette, rec: EngineRecord, t: EngineTitle, wrap: (okhttp3.OkHttpClient) -> okhttp3.OkHttpClient = { it },
                       idOf: (suspend (String, Int?, String) -> Long?)? = null): Ran {
        val rp = Wave1Replay.Replay(c)
        val client = wrap(rp.client)
        val deps = EngineDeps(imdbOf = { _, _ -> c.imdb }, runtimeMinutes = { c.runtime }, now = { c.startMs }, titleInfo = { _, _ -> c.titleYear },
            config = { id, f -> AppServersReplay.section(id)[f] }, titleIdOf = idOf ?: titleIdOf(c))
        val r = try { runBlocking { JsonSourceEngine(client, deps).resolve(rec, t) } } catch (e: Throwable) { return Ran("threw", e.toString().take(120), emptyList(), rp.requests) }
        return when (r) {
            is EngineResult.Rows -> Ran("rows", null, r.rows.map { row(it, it.quality ?: "Auto", it.progressive) }, rp.requests)
            is EngineResult.NotListed -> Ran("notListed", r.why, emptyList(), rp.requests)
            is EngineResult.Failed -> Ran("failed", r.message.take(120), emptyList(), rp.requests)
            EngineResult.WrongFilm -> Ran("wrongFilm", null, emptyList(), rp.requests)
        }
    }

    class Diff(old: Ran, new: Ran) {
        private val byUrl = new.rows.associateBy { it.url }
        private val pairs = old.rows.mapNotNull { o -> byUrl[o.url]?.let { o to it } }
        val lostRows = old.rows.filter { it.url !in byUrl }.map { it.url }
        val lostLanguages = pairs.flatMap { (o, n) -> o.languages - n.languages }
        val lostSubtitles = pairs.flatMap { (o, n) -> o.subtitles - n.subtitles }
        val lostQualities = pairs.filter { (o, n) -> o.quality != n.quality || o.progressive != n.progressive }.map { (o, n) -> "${o.quality}/${o.progressive}->${n.quality}/${n.progressive}" }
        val lostHeaders = pairs.flatMap { (o, n) -> o.headers.filter { (k, v) -> n.headers[k] != v }.keys }
        val gained = new.rows.count { n -> old.rows.none { it.url == n.url } } +
            pairs.sumOf { (o, n) -> (n.languages - o.languages).size + (n.subtitles - o.subtitles).size + (n.headers.keys - o.headers.keys).size }
        val lost = lostRows.size + lostLanguages.size + lostSubtitles.size + lostQualities.size + lostHeaders.size
    }

    private fun served(): JsonObject = AppServersReplay.served("onetouchtv")

    @Test fun servedRecordPassesTheAppCheck() {
        val c = SourceSpec.check(served())
        assertTrue("onetouchtv: $c", c is Checked.Ok)
    }

    /** App risk 4 and 5 (AppRiskTest): engine rows carry only the User-Agent; a row whose own title gives another TMDB id is not taken and no detail is read. */
    @Test fun appRiskHeadersAndOtherTmdbId() {
        val root = File(System.getProperty("user.home"), ".chitram-fixtures/wave3-onetouch")
        assumeTrue("no onetouchtv cassettes", root.isDirectory)
        val rec = (SourceSpec.check(served()) as Checked.Ok).record
        var rows = 0; var checked = 0
        val bad = ArrayList<String>()
        for (d in listOf("cases", "cases-h")) for (dir in File(root, d).listFiles().orEmpty().filter { File(it, "cassette.json.gz").isFile }.sortedBy { it.name }) {
            val c = Wave1Replay.Cassette(File(dir, "cassette.json.gz"))
            val base = engine(c, rec, c.title)
            for (x in base.rows) { rows++; if (x.headers != mapOf("User-Agent" to "Mozilla/5.0")) bad += "$d/${dir.name} ${x.headers}" }
            if (base.rows.isEmpty()) continue
            val other = engine(c, rec, c.title, idOf = { _, _, _ -> c.title.tmdbId + 1 })
            println("RISK5 onetouch $d/${dir.name}: rows ${base.rows.size}, other id -> ${other.outcome} rows ${other.rows.size}, detail reads ${other.requests.count { "/detail" in it }}")
            assertTrue("$d/${dir.name}: ${other.outcome}", other.rows.isEmpty() && other.outcome == "notListed")
            assertEquals("$d/${dir.name}: no detail read", 0, other.requests.count { "/detail" in it })
            checked++
        }
        println("RISK4 onetouch rows=$rows bad=$bad checked=$checked")
        assertTrue("rows seen", rows > 0 && checked > 0)
        assertTrue(bad.joinToString("\n"), bad.isEmpty())
    }

    @Test fun engineEqualsCompiledOnEveryCase() {
        val root = File(System.getProperty("user.home"), ".chitram-fixtures/wave3-onetouch")
        assumeTrue("no onetouchtv cassettes", root.isDirectory)
        val rec = (SourceSpec.check(served()) as Checked.Ok).record
        val cases = dirs.flatMap { d -> File(root, d).listFiles().orEmpty().filter { File(it, "cassette.json.gz").isFile }.sortedBy { it.name }.map { "$d/${it.name}" to it } }
        val pool = Executors.newFixedThreadPool(8)
        val results = try {
            cases.map { (name, dir) ->
                name to pool.submit<Triple<Ran, Ran, Diff>> {
                    val c = Wave1Replay.Cassette(File(dir, "cassette.json.gz"))
                    val t = c.title
                    val old = compiled(c, t); val new = engine(c, rec, t)
                    Triple(old, new, Diff(old, new))
                }
            }.map { (n, f) -> n to f.get(10, TimeUnit.MINUTES) }
        } finally { pool.shutdownNow() }
        val sb = StringBuilder("# REPLAY onetouchtv: compiled OneTouchTvResolver vs app engine (served record)\n\n")
        sb.append("Command: `./gradlew --no-watch-fs --no-build-cache -q :app:testReleaseUnitTest --tests com.chitram.app.OneTouchEngineReplayTest`\n")
        sb.append("Cases: ${results.size} (~/.chitram-fixtures/wave3-onetouch: ${dirs.joinToString(", ")}). Same title facts and the same title cross-check for both.\n\n")
        val lost = results.sumOf { it.second.third.lost }
        val outcomeDiff = results.filter { it.second.first.outcome != it.second.second.outcome }
        val vm = results.sumOf { r -> r.second.second.requests.count { Regex("sslip\\.io|chtrm2?\\.vercel\\.app").containsMatchIn(it) } }
        val rowsCases = results.count { it.second.first.rows.isNotEmpty() }
        sb.append("Totals: lost $lost; outcome differences ${outcomeDiff.size}; cases with compiled rows $rowsCases; engine requests to our server (VM or Vercel) $vm.\n\n")
        sb.append("case | compiled outcome | engine outcome | rows compiled/engine | lost rows | lost langs | lost subs | lost qualities | lost headers | gained\n---|---|---|---|---|---|---|---|---|---\n")
        for ((name, r) in results) {
            val (a, b, d) = r
            sb.append("$name | ${a.outcome} | ${b.outcome} | ${a.rows.size}/${b.rows.size} | ${d.lostRows.size} | ${d.lostLanguages.size} | ${d.lostSubtitles.size} | ${d.lostQualities.size} | ${d.lostHeaders.size} | ${d.gained}\n")
        }
        sb.append("\n## Rows per base case (engine, compiled in brackets)\n\nrow | quality | kind | languages | subtitles | header names\n---|---|---|---|---|---\n")
        for ((name, r) in results.filter { it.first.startsWith("cases") }) {
            for ((i, row) in r.second.rows.withIndex()) {
                val o = r.first.rows.getOrNull(i)
                sb.append("$name #$i | ${row.quality} (${o?.quality}) | ${if (row.progressive) "file" else "hls"} | ${row.languages.joinToString(",").ifEmpty { "none" }} (${o?.languages?.joinToString(",")?.ifEmpty { "none" }}) | ${row.subtitles.size} (${o?.subtitles?.size}) | ${row.headers.keys.sorted().joinToString(",")} (${o?.headers?.keys?.sorted()?.joinToString(",")})\n")
            }
        }
        if (outcomeDiff.isNotEmpty()) {
            sb.append("\n## Outcome differences\n\n")
            for ((n, r) in outcomeDiff) sb.append("- $n: compiled ${r.first.outcome} (${clean(r.first.message)}) / engine ${r.second.outcome} (${clean(r.second.message)})\n")
        }
        val lostCases = results.filter { it.second.third.lost > 0 }
        if (lostCases.isNotEmpty()) {
            sb.append("\n## Lost detail\n\n")
            for ((n, r) in lostCases) { val d = r.third; sb.append("- $n: rows ${d.lostRows.size} langs ${d.lostLanguages} subs ${d.lostSubtitles.size} qualities ${d.lostQualities} headers ${d.lostHeaders}\n") }
        }
        File(StepPartsReplay.root(), "REPLAY-onetouchtv.md").writeText(sb.toString())
        println("[onetouchtv replay] cases ${results.size} lost $lost outcomeDiff ${outcomeDiff.size} rowsCases $rowsCases vm $vm")
        assertTrue("cases replayed", results.size > 6)
        assertTrue("some cases give rows", rowsCases > 0)
        assertEquals("engine asked our server", 0, vm)
        assertEquals("lost against the compiled resolver (see REPLAY-onetouchtv.md)", 0, lost)
    }

    /**
     * Review rev-app 4 (R9): one empty HTTP 200 search answer, then the recorded one. The compiled resolver asks
     * again (decrypt failure, RETRIES 2); the record's opt-in find.retry.on 'empty' does the same on the engine.
     */
    @Test fun oneEmptyAnswerIsAskedAgainAsTheCompiledResolverDoes() {
        val f = File(System.getProperty("user.home"), ".chitram-fixtures/wave3-onetouch/cases-h/vm-20261225_run_onetouchtv-579974/cassette.json.gz")
        assumeTrue("no onetouchtv cassettes", f.isFile)
        val c = Wave1Replay.Cassette(f)
        val rec = (SourceSpec.check(served()) as Checked.Ok).record
        val firstEmpty: (okhttp3.OkHttpClient) -> okhttp3.OkHttpClient = { inner ->
            var emptied = false
            inner.newBuilder().apply {
                interceptors().add(0, okhttp3.Interceptor { chain ->
                    val req = chain.request()
                    if (!emptied && req.url.encodedPath.endsWith("/vod/search")) {
                        emptied = true
                        okhttp3.Response.Builder().request(req).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("ok")
                            .body(ByteArray(0).toResponseBody(null)).build()
                    } else chain.proceed(req)
                })
            }.build()
        }
        val old = compiled(c, c.title, firstEmpty)
        val new = engine(c, rec, c.title, firstEmpty)
        assertEquals("compiled after one empty answer: ${old.message}", "rows", old.outcome)
        assertEquals("engine after one empty answer: ${new.message}", "rows", new.outcome)
        assertEquals(old.rows.map { it.url }, new.rows.map { it.url })
    }

    private fun clean(m: String?) = m.orEmpty().replace(Regex("https?://\\S+"), "<url>").take(140)
}
