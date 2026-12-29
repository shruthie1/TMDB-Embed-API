package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.InlinePlaylists
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.ShowsstResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.Executors

/**
 * GAPS step 10: the served showsst record on the app engine against the compiled ShowsstResolver,
 * on every recorded case (~/.chitram-fixtures/w4-showsst/cases, base, syn and mut). Writes
 * REPLAY-showsst.md at the worktree root (not committed). Inline playlist rows compare by their
 * playlist name: compiled serves them from the VM (/showsst/m/<name>), the engine from the device
 * (InlinePlaylists, /media/inline/<scope>~<name>); each engine inline row is fetched through the
 * app's own client with no network and must return the answer's playlist text.
 */
class ShowsstEngineReplayTest {
    private val entry = StepPartsReplay.record("showsst")

    private fun norm(url: String): String = Regex("/showsst/m/([^/]+)\\.m3u8$").find(url)?.let { "inline:${it.groupValues[1]}" }
        ?: Regex("^https://${Regex.escape(InlinePlaylists.HOST)}/media/inline/[a-z0-9-]+~([^/]+)\\.m3u8$").find(url)?.let { "inline:${it.groupValues[1]}" }
        ?: url

    private fun row(r: Resolved, quality: String, progressive: Boolean) = StepPartsReplay.Row(norm(r.url), r.label, quality, progressive,
        (r.languages + r.catalogLanguages).toSet(), r.subtitles.map { "${it.url} ${it.lang} ${it.id}" }.toSet(), r.headers)

    private fun compiled(c: StepPartsReplay.Cassette): StepPartsReplay.Ran {
        val rp = StepPartsReplay.Replay(c)
        val mirrors = ((entry["config"] as JsonObject)["mirrors"] as JsonArray).map { m ->
            m as JsonObject; ShowsstResolver.Mirror((m["api"] as JsonPrimitive).content, (m["player"] as JsonPrimitive).content)
        }
        val t = c.title
        return try {
            val rows = runBlocking { ShowsstResolver(rp.client, mirrors).resolveAll(t.type, t.tmdbId, t.season, t.episode) }
            StepPartsReplay.Ran(if (rows.isEmpty()) "notListed" else "rows", null, rows.map { row(it.resolved, it.quality, it.progressive) })
        } catch (e: Throwable) { StepPartsReplay.Ran("failed", (e.message ?: e.javaClass.simpleName).take(120), emptyList()) }
    }

    /** Engine rows, plus the inline rows that could not be fetched on the device (must be none). */
    private fun engine(c: StepPartsReplay.Cassette, rec: com.chitram.app.engine.EngineRecord): Pair<StepPartsReplay.Ran, List<String>> {
        val rp = StepPartsReplay.Replay(c)
        val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null })
        val r = try { runBlocking { JsonSourceEngine(rp.client, deps).resolve(rec, c.title) } } catch (e: Throwable) { return StepPartsReplay.Ran("threw", e.toString().take(120), emptyList()) to emptyList() }
        return when (r) {
            is EngineResult.Rows -> {
                val local = com.chitram.app.data.Api.buildClient()
                val unplayable = r.rows.filter { it.url.contains(InlinePlaylists.HOST) }.filter { row ->
                    val text = runCatching { local.newCall(okhttp3.Request.Builder().url(row.url).build()).execute().use { it.takeIf { x -> x.code == 200 }?.body?.string() } }.getOrNull()
                    text == null || !InlinePlaylists.usable(text)
                }.map { it.url }
                StepPartsReplay.Ran("rows", null, r.rows.map { row(it, it.quality ?: "Auto", it.progressive) }) to unplayable
            }
            is EngineResult.NotListed -> StepPartsReplay.Ran("notListed", r.why, emptyList()) to emptyList()
            is EngineResult.Failed -> StepPartsReplay.Ran("failed", r.message.take(120), emptyList()) to emptyList()
            EngineResult.WrongFilm -> StepPartsReplay.Ran("wrongFilm", null, emptyList()) to emptyList()
        }
    }

    @Test fun servedRecordPassesTheAppCheck() {
        val c = SourceSpec.check(entry)
        assertTrue("showsst: $c", c is Checked.Ok)
    }

    @Test fun engineEqualsCompiledOnEveryCase() {
        val dir = StepPartsReplay.dir("w4-showsst/cases")
        assumeTrue("no showsst cassettes", dir != null)
        val rec = (SourceSpec.check(entry) as Checked.Ok).record
        val cases = (dir!!.listFiles().orEmpty().filter { File(it, "cassette.json.gz").isFile } +
            File(dir, "mut").listFiles().orEmpty().filter { File(it, "cassette.json.gz").isFile }).sortedBy { it.path }
        val pool = Executors.newFixedThreadPool(8)
        val results = cases.map { d ->
            pool.submit<Array<Any>> {
                val c = StepPartsReplay.Cassette(File(d, "cassette.json.gz"))
                val old = compiled(c)
                val (new, unplayable) = engine(c, rec)
                arrayOf(d.relativeTo(dir).path, old, new, StepPartsReplay.Diff(old, new), unplayable)
            }
        }.map { it.get() }
        pool.shutdown()
        val sb = StringBuilder()
        sb.append("# REPLAY showsst: compiled ShowsstResolver vs app engine (StepPartsRun)\n\n")
        sb.append("Command: `./gradlew --no-watch-fs --no-build-cache -q :app:testReleaseUnitTest --tests com.chitram.app.ShowsstEngineReplayTest`\n")
        sb.append("Cases: ${results.size} (~/.chitram-fixtures/w4-showsst/cases, base + syn + mut). Inline rows compare by playlist name (compiled: VM /showsst/m/, engine: device InlinePlaylists).\n\n")
        val lostTotal = results.sumOf { (it[3] as StepPartsReplay.Diff).lost }
        val unplayTotal = results.sumOf { (it[4] as List<*>).size }
        val outcomeDiff = results.filter { (it[1] as StepPartsReplay.Ran).outcome != (it[2] as StepPartsReplay.Ran).outcome }
        sb.append("Totals: lost $lostTotal, engine inline rows not served on the device $unplayTotal, outcome differences ${outcomeDiff.size}.\n\n")
        sb.append("case | compiled outcome | engine outcome | rows compiled/engine | lost rows | lost langs | lost subs | lost qualities | lost headers | changed | gained\n")
        sb.append("---|---|---|---|---|---|---|---|---|---|---\n")
        for (r in results) {
            val (name, old, new, diff) = listOf(r[0], r[1], r[2], r[3])
            old as StepPartsReplay.Ran; new as StepPartsReplay.Ran; diff as StepPartsReplay.Diff
            sb.append("$name | ${old.outcome} | ${new.outcome} | ${old.rows.size}/${new.rows.size} | ${diff.lostRows.size} | ${diff.lostLanguages.size} | ${diff.lostSubtitles.size} | ${diff.lostQualities.size} | ${diff.lostHeaders.size} | ${diff.changed.joinToString(",").ifEmpty { "0" }} | ${diff.gained.size}\n")
        }
        sb.append("\n## Rows per base and syn case (engine)\n\nrow | quality | kind | languages | subtitles | header names\n---|---|---|---|---|---\n")
        for (r in results.filter { !(it[0] as String).startsWith("mut") }) {
            for (row in (r[2] as StepPartsReplay.Ran).rows) sb.append("${r[0]}: ${row.url.take(70)} | ${row.quality} | ${if (row.progressive) "file" else "hls"} | ${row.languages.joinToString(",").ifEmpty { "none" }} | ${row.subtitles.size} | ${row.headers.keys.sorted().joinToString(",")}\n")
        }
        if (outcomeDiff.isNotEmpty()) {
            sb.append("\n## Outcome differences\n\n")
            for (r in outcomeDiff) sb.append("- ${r[0]}: compiled ${(r[1] as StepPartsReplay.Ran).outcome} (${(r[1] as StepPartsReplay.Ran).message}) / engine ${(r[2] as StepPartsReplay.Ran).outcome} (${(r[2] as StepPartsReplay.Ran).message})\n")
        }
        val lostCases = results.filter { (it[3] as StepPartsReplay.Diff).lost > 0 }
        if (lostCases.isNotEmpty()) {
            sb.append("\n## Lost detail\n\n")
            for (r in lostCases) { val d = r[3] as StepPartsReplay.Diff; sb.append("- ${r[0]}: rows ${d.lostRows.map { it.take(80) }} qualities ${d.lostQualities} subs ${d.lostSubtitles.size} headers ${d.lostHeaders} changed ${d.changed}\n") }
        }
        File(StepPartsReplay.root(), "REPLAY-showsst.md").writeText(sb.toString())
        assertEquals("engine inline rows not served on the device", 0, unplayTotal)
        assertEquals("lost against the compiled resolver (see REPLAY-showsst.md)", 0, lostTotal)
    }
}
