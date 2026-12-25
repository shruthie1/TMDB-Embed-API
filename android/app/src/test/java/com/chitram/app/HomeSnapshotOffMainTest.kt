package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.HomeRows
import com.chitram.app.ui.common.HomeVm
import kotlinx.coroutines.*
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The saved catalog (up to 1.5 MB of JSON) is decoded on first read and re-encoded whole on
 * every write. Neither may run on the Home VM's main thread (F4, Fire TV cold start).
 */
class HomeSnapshotOffMainTest {
    private val mainName = "test-main"

    /** A KeyValue that records the thread of every call and can hold the first read. */
    private class SpyKeyValue(val gate: CountDownLatch? = null) : KeyValue {
        val inner = MemoryKeyValue()
        val threads: MutableList<String> = Collections.synchronizedList(ArrayList())
        override fun get(key: String): String? {
            threads += Thread.currentThread().name.substringBefore(" @") // coroutine debug mode appends the coroutine
            gate?.await(3, TimeUnit.SECONDS)
            return inner.get(key)
        }
        override fun put(key: String, value: String?) {
            threads += Thread.currentThread().name.substringBefore(" @")
            inner.put(key, value)
        }
    }

    private fun server(id: (String) -> Long, delayMs: (String) -> Long = { 0 }) = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val kind = request.requestUrl!!.encodedPath.substringAfterLast('/')
                if (request.requestUrl!!.encodedPath.startsWith("/api/similar/")) return MockResponse().setBody("""{"status":"empty","titles":[]}""")
                val n = id(kind)
                return MockResponse().setBody("""{"status":"success","titles":[{"tmdbId":$n,"title":"T$n","backdrop":"/b.jpg"},{"tmdbId":${n + 1},"title":"U","backdrop":"/b.jpg"},{"tmdbId":${n + 2},"title":"V","backdrop":"/b.jpg"},{"tmdbId":${n + 3},"title":"W","backdrop":"/b.jpg"},{"tmdbId":${n + 4},"title":"X","backdrop":"/b.jpg"},{"tmdbId":${n + 5},"title":"Y","backdrop":"/b.jpg"}]}""")
                    .setBodyDelay(delayMs(kind), TimeUnit.MILLISECONDS)
            }
        }
        start()
    }

    private fun mainThread() = Executors.newSingleThreadExecutor { Thread(it, mainName).apply { isDaemon = true } }.asCoroutineDispatcher()

    private suspend fun until(done: () -> Boolean) = withTimeout(10_000) { while (!done()) delay(20) }

    @Test fun snapshotReadsAndWritesNeverRunOnTheMainThread() = runBlocking {
        val srv = server(id = { 100L + it.hashCode().mod(1000) * 10 })
        val main = mainThread()
        val scope = CoroutineScope(main + SupervisorJob())
        val kv = MemoryKeyValue()
        val spy = SpyKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val vm = HomeVm(Api(Api.buildClient(), srv.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), CatalogSnapshotStore(spy), scope)
        try {
            withContext(main) { vm.load() }
            until { vm.rows.any { !it.personal } && vm.rows.filter { !it.personal }.none { it.loading } }
            until { spy.threads.size >= 2 } // one read, then at least one row write
            assertTrue("the store was used", spy.threads.isNotEmpty())
            assertFalse("snapshot decode or encode ran on main: ${spy.threads}", mainName in spy.threads)
        } finally { scope.cancel(); main.close(); srv.shutdown() }
    }

    @Test fun slowSavedCatalogDoesNotBlockMainAndCachedHomeNeverShowsLoadingRows() = runBlocking {
        val srv = server(id = { 9000 })
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        // A fresh saved catalog for every planned pool, written through the real store.
        val gate = CountDownLatch(1)
        val spy = SpyKeyValue(gate)
        val seed = CatalogSnapshotStore(spy.inner)
        val kinds = HomeRows.plan(listOf("te")).filter { !it.personal }.map { it.kind }
        // The hero row (TMDB trending today) is a saved pool too since 2026-12-25; a Home saved
        // by this build holds it. Without it the VM rightly asks for the missing hero.
        for ((i, kind) in (kinds + HomeRows.HERO_KIND).withIndex()) seed.put("$kind|te", CatalogTitles((0 until 8).map { Title(1000L * (i + 1) + it, title = "C$i", backdrop = "/c.jpg") }))
        val main = mainThread()
        val scope = CoroutineScope(main + SupervisorJob())
        val vm = HomeVm(Api(Api.buildClient(), srv.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), CatalogSnapshotStore(spy), scope)
        try {
            val took = withContext(main) { val t = System.nanoTime(); vm.load(); (System.nanoTime() - t) / 1_000_000 }
            assertTrue("load() blocked main for $took ms on the saved catalog", took < 1000)
            // While the catalog is still being read, Home shows no loading rows in front of it.
            val during = withContext(main) { vm.rows }
            assertTrue("loading rows shown before the cache: $during", during.none { !it.personal && it.loading })
            gate.countDown()
            until { vm.rows.any { !it.personal } }
            val first = withContext(main) { vm.rows.filter { !it.personal } }
            assertTrue("first rows after the cache are all loaded", first.none { it.loading })
            assertEquals(kinds.toSet(), first.map { it.kind }.toSet())
            assertTrue("cached titles shown", first.flatMap { it.titles }.all { it.tmdbId >= 1000 && it.tmdbId < 9000 })
            assertEquals("fresh pools are not fetched", 0, srv.requestCount)
        } finally { gate.countDown(); scope.cancel(); main.close(); srv.shutdown() }
    }

    @Test fun rowsAnsweringTogetherAreAllSavedAndANewerAnswerIsNeverOverwritten() = runBlocking {
        val round = AtomicInteger(1)
        // Round 1: every row answers at nearly the same moment. Round 2: "recent" is forced again.
        val srv = server(id = { round.get() * 100_000L + it.hashCode().mod(1000) * 10 }, delayMs = { if (round.get() == 1) 50 else 0 })
        val main = mainThread()
        val scope = CoroutineScope(main + SupervisorJob())
        val kv = MemoryKeyValue()
        val spy = SpyKeyValue()
        val store = CatalogSnapshotStore(spy)
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val vm = HomeVm(Api(Api.buildClient(), srv.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), store, scope)
        val kinds = HomeRows.plan(listOf("te")).filter { !it.personal }.map { it.kind }
        try {
            withContext(main) { vm.load() }
            until { vm.rows.any { !it.personal } && vm.rows.filter { !it.personal }.none { it.loading } }
            val reread = CatalogSnapshotStore(spy.inner)
            assertEquals("no pool lost when rows answer together", kinds.toSet(), kinds.filter { reread.get("$it|te") != null }.toSet())
            round.set(2)
            withContext(main) { vm.load(force = true) }
            until { vm.rows.filter { !it.personal }.all { r -> r.titles.isEmpty() || r.titles.first().tmdbId >= 200_000 } }
            withContext(main) { } // let any queued write finish its hop back to main
            val last = CatalogSnapshotStore(spy.inner)
            for (k in kinds) assertTrue("pool $k keeps the newer answer", last.get("$k|te")!!.titles.first().tmdbId >= 200_000)
        } finally { scope.cancel(); main.close(); srv.shutdown() }
    }
}
