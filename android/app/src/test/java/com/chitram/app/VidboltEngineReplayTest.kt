package com.chitram.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore

/**
 * VidBolt (record `multimovies`): the compiled MultiMoviesResolver, twice, against the app engine
 * (JsonSourceEngine.resolve on the shipped record), on the 114 recorded cases. Each side of each case
 * runs in its own class loader (fresh statics). Multi-call cases run their calls in order on one
 * resolver / engine, with real waits (waitMs) and a virtual clock moved by advanceMs.
 * Writes REPLAY-multimovies.md at the worktree root.
 * Env VIDBOLT_CASES (regex on the case name) narrows the run.
 */
class VidboltEngineReplayTest {
    @Test fun compiledIsStableAndEngineLosesNothing() {
        // Clean checkout: no recordings, a clear skip. Recordings present: the case list must be there too,
        // so a moved or deleted list fails instead of skipping.
        assumeTrue("no VidBolt recordings at ${VidboltReplay.recordings} (clean checkout): replay skipped", VidboltReplay.recordings.isDirectory)
        assertTrue("VidBolt recordings exist but the case list ${VidboltReplay.list} is missing", VidboltReplay.list.isFile)
        val only = System.getenv("VIDBOLT_CASES")?.takeIf { it.isNotBlank() }?.let(::Regex)
        val cases = VidboltReplay.cases().filter { only == null || only.containsMatchIn(it.name) }
        val record = StepPartsReplay.record("multimovies")
        // Memory: a case holds its parsed cassette while its three runs go; weight = compressed MB.
        val budget = Semaphore(48)
        val outer = Executors.newFixedThreadPool(16)
        val inner = Executors.newCachedThreadPool()
        val t0 = System.currentTimeMillis()
        val results = cases.sortedByDescending { File(it, "cassette.json.gz").length() }.map { d ->
            outer.submit<Array<Any>> {
                val w = (File(d, "cassette.json.gz").length() / 1_000_000 + 1).toInt().coerceAtMost(48)
                budget.acquire(w)
                try {
                    val c = VidboltReplay.cassette(d); val s = VidboltReplay.spec(d)
                    // The compiled side is the saved answer of the former MultiMoviesResolver (SavedRows); run once, so it is its own twin.
                    val saved = inner.submit<VidboltReplay.Ran> { VidboltReplay.parse(SavedRows.loadRaw("w4-multimovies", d.name)) }
                    val engine = inner.submit<VidboltReplay.Ran> { VidboltReplay.parse(VidboltReplay.run("engine", c, s, record)) }
                    arrayOf(d.name, saved.get(), saved.get(), engine.get())
                } finally { budget.release(w) }
            }
        }.map { it.get() }.sortedBy { it[0] as String }
        outer.shutdown(); inner.shutdown()
        val wallS = (System.currentTimeMillis() - t0) / 1000

        fun a(r: Array<Any>) = r[1] as VidboltReplay.Ran
        fun b(r: Array<Any>) = r[2] as VidboltReplay.Ran
        fun e(r: Array<Any>) = r[3] as VidboltReplay.Ran
        val stability = results.associate { (it[0] as String) to VidboltReplay.Diff(a(it), b(it)) }
        val diffs = results.associate { (it[0] as String) to VidboltReplay.Diff(a(it), e(it)) }
        val unstable = stability.filterValues { it.any > 0 }
        val engineRan = results.filter { e(it).ran }
        val lostTotal = engineRan.sumOf { diffs.getValue(it[0] as String).lost }
        val threw = results.filter { r -> e(r).phases.any { it.outcome == "threw" } }
        fun outcomeCount(f: (Array<Any>) -> VidboltReplay.Ran) = results.flatMap { r -> f(r).phases.filter { it.outcome != "skipped" }.map { it.outcome } }.groupingBy { it }.eachCount().toSortedMap()
        fun finalCount(f: (Array<Any>) -> VidboltReplay.Ran) = results.map { r -> f(r).phases.lastOrNull { it.outcome != "skipped" }?.outcome ?: "none" }.groupingBy { it }.eachCount().toSortedMap()

        val sb = StringBuilder()
        sb.append("# REPLAY multimovies (VidBolt): compiled MultiMoviesResolver vs app engine (JsonSourceEngine, record multimovies)\n\n")
        sb.append("Command: `./gradlew --no-watch-fs --no-build-cache -q :app:testReleaseUnitTest --tests com.chitram.app.VidboltEngineReplayTest`\n")
        sb.append("Cases: ${results.size} (list ~/.chitram-fixtures/work/vidbolt/lists-all.txt). Wall time ${wallS} s. Each side runs in its own class loader.\n")
        sb.append("Compiled is called as OnDevice does (budget 15 s, backstop 17 s, onLate rows kept as late rows). Engine: JsonSourceEngine(client, deps).resolve(record, title).\n")
        sb.append("Multi-call cases: calls in order on one resolver/engine; waitMs is a real wait; advanceMs moves the virtual clock (engine deps.now, compiled `now`) and moves the compiled resolver's stored 429/server-list/cooldown times back by reflection (it reads System.currentTimeMillis()).\n")
        sb.append("Not modelled: gdmirror calls (skipped, no device resolver); refresh=false (resolver has no cache, it resolves again); heal playerPath (compiled has no such setting; engine sees it in deps.config).\n\n")
        sb.append("Compiled outcome per call: ${outcomeCount(::a)}. Last call per case: ${finalCount(::a)}.\n")
        sb.append("Compiled run 1 vs run 2: ${unstable.size} cases differ, ${unstable.values.sumOf { it.any }} differences.\n")
        sb.append("Engine outcome per call: ${outcomeCount(::e)}. Cases the engine ran: ${engineRan.size}; refused: ${results.count { e(it).refused }}.\n")
        results.firstOrNull { e(it).refused }?.let { r -> sb.append("Engine refusal: ${e(r).phases.first { it.outcome == "refused" }.message}\n") }
        val ds = engineRan.map { diffs.getValue(it[0] as String) }
        fun sum(f: (VidboltReplay.Diff) -> Int) = ds.sumOf(f)
        sb.append("Real losses (engine vs compiled run 1, cases the engine ran): $lostTotal = outcomes with fewer engine rows ${sum { it.outcomeLost.size }}, rows ${sum { it.lostRows.size }}, langs ${sum { it.lostLanguages.size }}, subs ${sum { it.lostSubtitles.size }}, qualities ${sum { it.lostQualities.size }}, headers ${sum { it.lostHeaders.size }}; of these Telugu ${sum { it.lostTelugu.size }}.\n")
        sb.append("Engine gained (not counted): outcomes with more engine rows ${sum { it.outcomeGained.size }}, rows/langs/subtitles/headers ${sum { it.gained.size }}.\n")
        sb.append("Changed, same row or same row count (not counted as lost): ${sum { it.changed.size + it.outcomeSame.size }} = outcome ${sum { it.outcomeSame.size }}, label ${sum { it.changedBy("label") }}, kind ${sum { it.changedBy("kind") }}, sinks ${sum { it.changedBy("sinks") }}, incomplete ${sum { it.changedBy("incomplete") }}, healed ${sum { it.changedBy("healed") }}.\n")
        sb.append("Replay misses (requests refused, nothing sent): compiled ${results.sumOf { a(it).misses.size }}, engine ${results.sumOf { e(it).misses.size }}.\n\n")
        sb.append("case | compiled outcome | engine outcome | rows compiled/engine | lost rows | lost langs | lost subs | lost qualities | lost headers | changed | gained | Telugu rows c/e (lost)\n")
        sb.append("---|---|---|---|---|---|---|---|---|---|---|---\n")
        for (r in results) {
            val d = diffs.getValue(r[0] as String)
            val tc = a(r).phases.sumOf { p -> p.rows.count { it.telugu } }; val te = e(r).phases.sumOf { p -> p.rows.count { it.telugu } }
            val lostTel = if (e(r).ran && d.lostTelugu.isNotEmpty()) " LOST ${d.lostTelugu.size}" else ""
            if (!e(r).ran) sb.append("${r[0]} | ${a(r).outcomes} | ${e(r).outcomes} | ${a(r).rowCounts}/- | - | - | - | - | - | - | - | $tc/-\n")
            else sb.append("${r[0]} | ${a(r).outcomes} | ${e(r).outcomes} | ${a(r).rowCounts}/${e(r).rowCounts} | ${d.lostRows.size} | ${d.lostLanguages.size} | ${d.lostSubtitles.size} | ${d.lostQualities.size} | ${d.lostHeaders.size} | ${d.changed.size} | ${d.gained.size} | $tc/$te$lostTel\n")
        }
        sb.append("\n## Compiled run 1 vs run 2\n\n")
        if (unstable.isEmpty()) sb.append("No difference on any case (outcome per call, rows by master key, languages, subtitles, qualities, headers, label, kind, sinks, incomplete, late, healed).\n")
        else for ((k, d) in unstable) sb.append("- $k: outcomes ${d.outcomeDiffs} rows ${d.lostRows} langs ${d.lostLanguages} qualities ${d.lostQualities} changed ${d.changed} gained ${d.gained}\n").also {
            val r = results.first { it[0] == k }
            sb.append("  run 1 asks: ${a(r).timeline.filter { "only=" in it || "/api/" in it }.joinToString(" | ")}\n")
            sb.append("  run 2 asks: ${b(r).timeline.filter { "only=" in it || "/api/" in it }.joinToString(" | ")}\n")
        }
        sb.append("\n## Compiled rows per case (run 1)\n\ncase | call | row | qualities | languages | subtitles | header names | flags\n---|---|---|---|---|---|---|---\n")
        for (r in results) for (p in a(r).phases) for (row in p.rows)
            sb.append("${r[0]} | ${p.name} | ${row.key.substringBefore('?').takeLast(56)} | ${row.qualities.joinToString(",")} | ${row.languages.joinToString(",").ifEmpty { "none" }} | ${row.subtitles.size} | ${row.headers.keys.sorted().joinToString(",")} | ${listOfNotNull("mp4".takeIf { row.progressive }, "dash".takeIf { row.dash }, "sinks".takeIf { row.sinks }, "incomplete".takeIf { row.incomplete }, "late".takeIf { row.late }).joinToString(",")}\n")
        sb.append("\n## Failures and not-listed, compiled message / engine message (count)\n\n")
        // Signed paths and queries are never printed: method, host and the first path segment only.
        fun shortUrl(m: String) = Regex("^(\\S+) https?://([^/?]+)(/[^/?]{0,12})?").find(m)?.let { "${it.groupValues[1]} ${it.groupValues[2]}${it.groupValues[3]}…" } ?: m.take(40)
        fun clean(m: String?) = (m ?: "").replace(Regex("https?://\\S+"), "<url>").replace(Regex("\\d{3,}"), "N").take(110)
        results.flatMap { r -> a(r).phases.mapIndexedNotNull { i, p -> if (p.outcome == "rows" || p.outcome == "skipped") null else "${p.outcome}: ${clean(p.message)} / ${e(r).phases.getOrNull(i)?.let { "${it.outcome}: ${clean(it.message).take(60)}" }}" } }
            .groupingBy { it }.eachCount().entries.sortedByDescending { it.value }.forEach { sb.append("- ${it.key} (${it.value})\n") }
        val notes = results.flatMap { r -> a(r).notes.map { "${r[0]} $it" } }
        if (notes.isNotEmpty()) { sb.append("\n## Notes (compiled)\n\n"); notes.forEach { sb.append("- $it\n") } }
        val missCases = results.filter { a(it).misses.isNotEmpty() }
        if (missCases.isNotEmpty()) { sb.append("\n## Replay misses (compiled run 1)\n\n"); missCases.forEach { r -> sb.append("- ${r[0]}: ${a(r).misses.size} (${a(r).misses.distinct().take(3).joinToString("; ") { shortUrl(it) }})\n") } }
        val labels = ds.flatMap { it.labelChanges }.groupingBy { it }.eachCount().entries.sortedByDescending { it.value }
        if (labels.isNotEmpty()) {
            sb.append("\n## Label changes, compiled -> engine (count)\n\n")
            labels.forEach { (p, n) -> sb.append("- \"${p.first}\" -> \"${p.second}\" ($n)\n") }
        }
        val gainedOutcomes = engineRan.filter { diffs.getValue(it[0] as String).outcomeGained.isNotEmpty() }
        if (gainedOutcomes.isNotEmpty()) {
            sb.append("\n## Engine-gained outcomes (engine has more rows; not counted as lost)\n\n")
            gainedOutcomes.forEach { r -> sb.append("- ${r[0]}: ${diffs.getValue(r[0] as String).outcomeGained}\n") }
        }
        val sameOutcomes = engineRan.filter { diffs.getValue(it[0] as String).outcomeSame.isNotEmpty() }
        if (sameOutcomes.isNotEmpty()) {
            sb.append("\n## Outcome changed, same row count\n\n")
            sameOutcomes.forEach { r -> sb.append("- ${r[0]}: ${diffs.getValue(r[0] as String).outcomeSame}\n") }
        }
        val lostCases = engineRan.filter { diffs.getValue(it[0] as String).lost > 0 }
        if (lostCases.isNotEmpty()) {
            sb.append("\n## Lost detail (engine)\n\n")
            for (r in lostCases) { val d = diffs.getValue(r[0] as String); sb.append("- ${r[0]}: outcomes ${d.outcomeLost} rows ${d.lostRows} langs ${d.lostLanguages} qualities ${d.lostQualities} subs ${d.lostSubtitles.size} headers ${d.lostHeaders} changed ${d.changed} Telugu ${d.lostTelugu}\n") }
        }
        File(StepPartsReplay.root(), "REPLAY-multimovies.md").writeText(sb.toString())
        // Env VIDBOLT_TIMELINE=<file>: every compiled run's request timeline and call times (debugging timing).
        System.getenv("VIDBOLT_TIMELINE")?.takeIf { it.isNotBlank() }?.let { path ->
            File(path).writeText(results.joinToString("\n") { r -> listOf(a(r), b(r)).mapIndexed { i, x -> "${r[0]} run${i + 1} calls ${x.phases.joinToString(" ") { "${it.name}:${it.outcome}:${it.rows.size}:${it.ms}ms" }}\n  " + x.timeline.joinToString("\n  ") }.joinToString("\n") })
        }

        assertEquals("compiled run 1 vs run 2 (see REPLAY-multimovies.md): ${unstable.keys}", 0, unstable.size)
        assertTrue("engine threw on ${threw.map { it[0] }}", threw.isEmpty())
        assertEquals("engine lost against the compiled resolver (see REPLAY-multimovies.md)", 0, lostTotal)
        // Not a pass by refusal: every case listed is run by the engine, and rows were really compared.
        if (only == null) assertEquals("cases replayed (VidboltReplay.list)", 114, results.size)
        assertEquals("engine refused cases (see REPLAY-multimovies.md)", 0, results.count { e(it).refused })
        assertEquals("cases the engine ran", results.size, engineRan.size)
        val compiledRows = results.sumOf { r -> a(r).phases.sumOf { it.rows.size } }
        val engineRows = engineRan.sumOf { r -> e(r).phases.sumOf { it.rows.size } }
        assertTrue("rows compared: compiled $compiledRows, engine $engineRows", compiledRows > 0 && engineRows > 0)
    }
}
