package com.chitram.app

import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.player.LoadingModel
import com.chitram.app.player.SourceJoin
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.Executors

/**
 * tv-freeze 2026-12-24: rows joining after the start are merged, ranked and labelled
 * off Main (SourceJoin), applied in order, never lost, and dropped when the viewer left.
 */
class SourceJoinTest {
    private val mainExec = Executors.newSingleThreadExecutor { Thread(it, "fake-main") }
    private val main = mainExec.asCoroutineDispatcher()
    @After fun stop() { main.close() }

    private val langs = listOf("Telugu", "Hindi", "Tamil", "English", "Malayalam", "Kannada")
    private val provs = listOf("castletv", "vidrift", "mapple", "showsst", "multimovies", "hubcloud", "gdmirror", "vidrock")
    private fun row(i: Int) = Source("r$i", provs[i % 8], "P$i", "https://h$i.example/m.m3u8", i % 5 == 0, "1080p", emptyList(),
        listOf(langs[i % 6], langs[(i + 1) % 6]), false, false, emptyList(), null, null, false, onDevice = if (i % 2 == 0) provs[i % 8] else null)

    /** The PlayerVm state the joins read and write, owned by the fake Main thread. */
    private class State { var sources = emptyList<Source>(); var labels = emptyMap<String, String>(); var alive = true; var writes = 0 }
    private fun snap(s: State) = SourceJoin.Snap(s.sources, s.labels, emptyMap(), emptySet())

    private suspend fun join(o: SourceJoin.Ordered<SourceJoin.Snap>, st: State, onCompute: () -> Unit = {}, change: (List<Source>) -> List<Source>) =
        o.run(read = { snap(st) }, same = SourceJoin::same, alive = { st.alive },
            compute = { s -> onCompute(); SourceJoin.prepare(change(s.sources), s) },
            apply = { p -> st.sources = p.sources; st.labels = p.labels; st.writes++ })

    @Test fun mergeRunsOffTheCallerAndAppliesOnIt() = runBlocking(main) {
        val st = State()
        var computeThread = ""; var applyThread = ""
        val o = SourceJoin.Ordered<SourceJoin.Snap>()
        o.run(read = { snap(st) }, same = SourceJoin::same, alive = { true },
            compute = { s -> computeThread = Thread.currentThread().name; SourceJoin.prepare(Ranking.merge(s.sources, listOf(row(1)), "Telugu"), s) },
            apply = { p -> applyThread = Thread.currentThread().name; st.sources = p.sources })
        assertFalse(computeThread, computeThread.startsWith("fake-main"))
        assertTrue(applyThread, applyThread.startsWith("fake-main"))
    }

    @Test fun sixtyFourJoinsKeepTheSerialOrderWithOneWriteEach() = runBlocking(main) {
        val st = State()
        val o = SourceJoin.Ordered<SourceJoin.Snap>()
        // Joins asked in this order (Mutex is fair): the same as 64 merges on Main one after another.
        val jobs = (0 until 64).map { i -> launch { join(o, st) { Ranking.merge(it, listOf(row(i)), "Telugu") } } }
        jobs.forEach { it.join() }
        var serial = emptyList<Source>(); var labels = emptyMap<String, String>()
        for (i in 0 until 64) { serial = Ranking.merge(serial, listOf(row(i)), "Telugu"); labels = LoadingModel.labelRows(labels, serial) }
        assertEquals(serial.map { it.id }, st.sources.map { it.id })
        assertEquals(serial, st.sources)
        assertEquals(labels, st.labels)
        assertEquals(64, st.sources.size)
        // One list write per join: bounded, no repeats.
        assertEquals(64, st.writes)
        assertEquals(64, o.applied)
    }

    @Test fun aWriteOnMainDuringTheMergeIsKept() = runBlocking(main) {
        val st = State()
        st.sources = listOf(row(0))
        val o = SourceJoin.Ordered<SourceJoin.Snap>()
        val started = CompletableDeferred<Unit>(); val go = CompletableDeferred<Unit>()
        var first = true
        val j = async { join(o, st, onCompute = { if (first) { first = false; started.complete(Unit); runBlocking { go.await() } } }) { Ranking.merge(it, listOf(row(1)), "Telugu") } }
        started.await()
        // Another Main writer (recordAudio, a failover) changes the list while the join computes.
        st.sources = Ranking.merge(st.sources, listOf(row(2)), "Telugu")
        go.complete(Unit)
        j.await()
        assertEquals(setOf("r0", "r1", "r2"), st.sources.map { it.id }.toSet())
    }

    @Test fun backDuringTheMergeAppliesNothing() = runBlocking(main) {
        val st = State()
        val o = SourceJoin.Ordered<SourceJoin.Snap>()
        val started = CompletableDeferred<Unit>(); val go = CompletableDeferred<Unit>()
        val j = async { join(o, st, onCompute = { started.complete(Unit); runBlocking { go.await() } }) { Ranking.merge(it, (0 until 64).map(::row), "Telugu") } }
        started.await()
        st.alive = false // PlayerVm.leave(): request = null
        go.complete(Unit)
        assertNull(j.await())
        assertTrue(st.sources.isEmpty())
        assertEquals(0, st.writes)
        // Joins still queued behind it are dropped too.
        val later = (0 until 8).map { i -> async { join(o, st) { Ranking.merge(it, listOf(row(i)), "Telugu") } } }.awaitAll()
        assertTrue(later.all { it == null })
        assertEquals(0, st.writes)
    }

    @Test fun prepareKeepsFoundLanguagesLikePutSources() {
        val a = row(1).copy(id = "a"); val b = row(2).copy(id = "b")
        val s = SourceJoin.Snap(emptyList(), emptyMap(), mapOf("a" to listOf("Telugu", "Hindi"), "b" to listOf("Telugu")), setOf("b"))
        val p = SourceJoin.prepare(listOf(a, b), s)
        assertEquals(listOf("Telugu", "Hindi"), p.sources[0].languages)
        assertEquals(listOf("Telugu", "Hindi"), p.sources[0].audioLanguages)
        assertTrue(p.sources[0].selectableAudio)
        // A muxed row takes the languages only.
        assertEquals(listOf("Telugu"), p.sources[1].languages)
        assertEquals(b.audioLanguages, p.sources[1].audioLanguages)
        assertEquals(setOf("a", "b"), p.labels.keys)
    }

    /** Static guard: the late-join paths in PlayerVm never merge or rank on Main again. */
    @Test fun playerJoinsUseTheOffMainPath() {
        val root = listOf(File("src/main/java/com/chitram/app"), File("app/src/main/java/com/chitram/app")).first { it.isDirectory }
        val text = File(root, "player/PlayerVm.kt").readText()
        fun body(name: String): String {
            val at = text.indexOf("fun $name(")
            assertTrue("$name not found", at >= 0)
            val end = Regex("""\n    (private |internal |override )?(suspend )?fun """).find(text, at + 10)?.range?.first ?: text.length
            return text.substring(at, end)
        }
        for (f in listOf("joinVm", "followFull", "joinLate")) {
            val b = body(f)
            assertTrue("$f must merge through joinSources", "joinSources(r)" in b)
            assertFalse("$f calls putSources on Main", "putSources(" in b)
        }
        assertTrue("followFull reads the StreamCache off Main", Regex("""withContext\(Dispatchers\.IO\) \{ g\.api\.streamsFull""").containsMatchIn(body("followFull")))
        assertTrue("the VM answer is built off Main", Regex("""withContext\(Dispatchers\.Default\) \{ Ranking\.fromResponse""").containsMatchIn(text))
    }
}
