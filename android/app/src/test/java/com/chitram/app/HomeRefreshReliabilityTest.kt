package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.HomeVm
import kotlinx.coroutines.*
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class HomeRefreshReliabilityTest {
    private suspend fun until(done: () -> Boolean) = withTimeout(10_000) { while (!done()) delay(20) }

    @Test fun preferenceChangeRejectsOldRowsAndNextGenerationLoadsNormally() = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val old = request.requestUrl!!.queryParameter("langs") == "te"
                val id = if (old) 1 else 2
                return MockResponse().setBody("""{"status":"success","titles":[{"tmdbId":$id,"title":"T$id","overview":"Known","backdrop":"/known.jpg"}]}""")
                    .apply { if (old) setBodyDelay(400, TimeUnit.MILLISECONDS) }
            }
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), CatalogSnapshotStore(MemoryKeyValue()), scope)
        try {
            vm.load()
            until { server.requestCount > 0 }
            prefs.save(listOf("hi")); vm.load()
            until { vm.rows.filter { !it.personal }.all { !it.loading } }
            delay(600) // Superseded network bodies have had time to arrive.
            assertFalse(vm.rows.any { it.kind == "te" || it.kind == "series-te" })
            assertTrue(vm.rows.filter { !it.personal }.flatMap { it.titles }.all { it.tmdbId == 2L })
            assertFalse(vm.rows.any { it.error })
            assertEquals(2L, vm.heroTitles!!.first().tmdbId)
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test fun expiredHomeRetainsLastGoodOnFailureThenRetryAndResumeRecover() = runBlocking {
        val server = MockWebServer()
        val mode = AtomicInteger(1)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (mode.get() == 0) return MockResponse().setResponseCode(503)
                val id = mode.get()
                return MockResponse().setBody("""{"status":"success","titles":[{"tmdbId":$id,"title":"T$id","overview":"Known","backdrop":"/known.jpg"}]}""")
            }
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        var clock = System.currentTimeMillis()
        val kv = MemoryKeyValue()
        val cache = CatalogSnapshotStore(MemoryKeyValue()) { clock }
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), cache, scope)
        try {
            vm.load()
            until { vm.rows.any { !it.personal } && vm.rows.filter { !it.personal }.all { !it.loading } }
            assertEquals(1L, vm.rows.first { it.kind == "recent" }.titles.single().tmdbId)
            clock += CatalogSnapshotStore.FRESH_MS + 1
            mode.set(0); vm.load()
            until { vm.rows.filter { !it.personal }.all { it.error } }
            val failed = vm.rows.first { it.kind == "recent" }
            assertTrue(failed.stale); assertEquals(1L, failed.titles.single().tmdbId)
            assertFalse(cache.fresh("recent|te"))
            mode.set(3); vm.retry("recent")
            until { vm.rows.first { it.kind == "recent" }.titles.firstOrNull()?.tmdbId == 3L }
            assertEquals(3L, vm.rows.first { it.kind == "recent" }.titles.single().tmdbId)
            vm.load()
            until { vm.rows.none { it.error } }
            assertTrue(cache.fresh("recent|te"))
        } finally { scope.cancel(); server.shutdown() }
    }
    @Test fun degradedSeeAllRetriesSamePageThenCanLoadFollowingPage() = runBlocking {
        val server = MockWebServer()
        val requests = mutableListOf<Int>()
        var attempt = 0
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val page = request.requestUrl!!.queryParameter("page")!!.toInt()
                synchronized(requests) { requests += page }
                attempt++
                val status = if (attempt == 1) "degraded" else "success"
                val id = attempt
                return MockResponse().setBody("""{"page":$page,"totalPages":2,"totalResults":2,"status":"$status","titles":[{"tmdbId":$id}]}""")
            }
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val vm = com.chitram.app.ui.common.BrowseVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), scope)
        try {
            vm.start(BrowseFilters(row = "series", type = "tv", langs = listOf("te")))
            until { !vm.loading }
            assertNotNull(vm.error); assertEquals(1L, vm.titles.single().tmdbId)
            vm.loadMore(); yield()
            assertEquals(listOf(1), requests) // Automatic pagination cannot silently hammer a failed page.
            vm.retry(); until { !vm.loading }
            assertNull(vm.error); assertEquals(2L, vm.titles.single().tmdbId)
            vm.loadMore(); until { !vm.loading }
            assertEquals(listOf(2L, 3L), vm.titles.map { it.tmdbId })
            assertEquals(listOf(1, 1, 2), requests)
            vm.set(vm.filters.copy(langs = listOf("hi")))
            assertNull(vm.filters.row) // Explicit filters replace the original rail scope.
            until { !vm.loading }
            assertEquals(4L, vm.titles.single().tmdbId)
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test fun savedTitleIsColdStartSeedAndMeaningfulWatchReplacesIt() = runBlocking {
        val server = MockWebServer()
        val seeds = mutableListOf<Long>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.requestUrl!!.encodedPath.startsWith("/api/similar/")) {
                    synchronized(seeds) { seeds += request.requestUrl!!.encodedPath.substringAfterLast('/').toLong() }
                    return MockResponse().setBody("""{"status":"success","titles":[{"tmdbId":1,"originalLang":"te"},{"tmdbId":2,"originalLang":"hi"},{"tmdbId":3,"originalLang":"ta"},{"tmdbId":4,"originalLang":"fr"},{"tmdbId":5,"originalLang":"te"},{"tmdbId":100}]}""")
                }
                return MockResponse().setBody("""{"status":"empty","titles":[]}""")
            }
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        var clock = 100L
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te", "ta", "hi")) }
        val progress = ProgressStore(kv) { clock++ }
        val list = MyListStore(kv).apply { toggle(Title(100, title = "Saved", originalLang = "hi")) }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            progress, list, CatalogSnapshotStore(MemoryKeyValue()), scope)
        try {
            vm.load()
            until { vm.rows.any { it.rec } }
            assertEquals("Inspired by your list Saved", vm.rows.first { it.rec }.label)
            assertEquals(listOf(1L, 5L, 3L, 2L, 4L), vm.rows.first { it.rec }.titles.map { it.tmdbId })
            progress.save(Progress("movie", 5, positionMs = 999_000, durationMs = 1_000_000, title = "Finished", overview = "Known"))
            progress.save(Progress("movie", 200, positionMs = 300_000, durationMs = 1_000_000, title = "Watched", overview = "Known"))
            vm.refreshLocal()
            until { vm.rows.any { it.rec && it.label == "Because you watched Watched" } }
            assertFalse(vm.rows.first { it.rec }.titles.any { it.tmdbId == 5L })
            assertTrue(seeds.contains(100L)); assertTrue(seeds.contains(200L))
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test fun failedForcedRefreshDoesNotPreventRecoveryWhileLastGoodPoolIsStillFresh() = runBlocking {
        val server = MockWebServer()
        val mode = AtomicInteger(1)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = if (mode.get() == 0)
                MockResponse().setResponseCode(503)
            else MockResponse().setBody("""{"status":"success","titles":[{"tmdbId":${mode.get()}}]}""")
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val cache = CatalogSnapshotStore(MemoryKeyValue())
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), cache, scope)
        try {
            vm.load(); until { vm.rows.any { !it.personal } && vm.rows.filter { !it.personal }.none { it.loading } }
            assertTrue(cache.fresh("recent|te"))
            mode.set(0); vm.load(force = true)
            until { vm.rows.filter { !it.personal }.all { it.error } }
            assertTrue(cache.fresh("recent|te"))
            mode.set(3); vm.load()
            until { vm.rows.none { it.error } }
            assertEquals(3L, vm.rows.first { it.kind == "recent" }.titles.single().tmdbId)
        } finally { scope.cancel(); server.shutdown() }
    }

    @Test fun completedMoviesLeaveDiscoveryAndHeroButStayInListAndRestoreAfterHistoryChange() = runBlocking {
        val server = MockWebServer()
        val extra = AtomicInteger(2)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.requestUrl!!.encodedPath.startsWith("/api/similar/"))
                    return MockResponse().setBody("""{"status":"empty","titles":[]}""")
                return MockResponse().setBody("""{"status":"success","titles":[{"tmdbId":1,"title":"Completed","backdrop":"/one.jpg"},{"tmdbId":${extra.get()},"title":"Other","backdrop":"/other.jpg"},{"tmdbId":3,"mediaType":"tv","title":"Series","backdrop":"/series.jpg"}]}""")
            }
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(listOf("te")) }
        val progress = ProgressStore(kv)
        progress.save(Progress("movie", 1, positionMs = 999_000, durationMs = 1_000_000, title = "Completed", overview = "Known"))
        progress.save(Progress("tv", 3, season = 1, episode = 1, positionMs = 999_000, durationMs = 1_000_000,
            title = "Series", backdrop = "/series.jpg", overview = "Known"))
        val list = MyListStore(kv).apply { toggle(Title(1, title = "Completed", backdrop = "/one.jpg")) }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            progress, list, CatalogSnapshotStore(MemoryKeyValue()), scope)
        try {
            vm.load(); until { vm.rows.any { !it.personal } && vm.rows.filter { !it.personal }.none { it.loading } }
            assertFalse(vm.rows.filter { !it.personal }.flatMap { it.titles }.any { it.key == "movie:1" })
            assertFalse(vm.heroTitles.orEmpty().any { it.key == "movie:1" })
            assertTrue(vm.rows.first { it.kind == "list" }.titles.any { it.key == "movie:1" })
            assertTrue(vm.heroTitles.orEmpty().any { it.key == "tv:3" })
            progress.remove("movie", 1); vm.refreshLocal(refreshRecommendations = false)
            assertTrue(vm.rows.filter { !it.personal }.flatMap { it.titles }.any { it.key == "movie:1" })
            assertTrue(vm.heroTitles.orEmpty().any { it.key == "movie:1" })
            extra.set(4); vm.load(force = true)
            until { vm.rows.filter { !it.personal }.flatMap { it.titles }.any { it.key == "movie:4" } }
            assertTrue(vm.rows.first { it.kind == "list" }.titles.any { it.key == "movie:1" })
            assertTrue(vm.heroTitles.orEmpty().any { it.key == "movie:1" })
        } finally { scope.cancel(); server.shutdown() }
    }

}
