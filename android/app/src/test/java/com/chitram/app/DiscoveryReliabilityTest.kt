package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.HomeRows
import com.chitram.app.ui.common.SearchVm
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class DiscoveryReliabilityTest {
    private fun title(id: Long) = Title(id, title = "Title $id")

    @Test fun lastGoodIsPerPoolBoundedAndOutageDoesNotRenewIt() {
        var clock = 1000L
        val kv = MemoryKeyValue()
        val cache = CatalogSnapshotStore(kv) { clock }
        cache.put("te", CatalogTitles(listOf(title(1))))
        clock += CatalogSnapshotStore.FRESH_MS + 1
        cache.put("hi", CatalogTitles(listOf(title(2))))
        assertFalse(cache.fresh("te")); assertTrue(cache.fresh("hi"))
        cache.put("te", CatalogTitles(listOf(title(3)), status = "degraded"))
        assertEquals(1L, cache.get("te")!!.titles.single().tmdbId)
        assertFalse(cache.fresh("te"))
        assertNotNull(CatalogSnapshotStore(kv) { clock }.get("te")) // survives recreation
        clock += CatalogSnapshotStore.MAX_STALE_MS
        assertNull(cache.get("te"))
        cache.put("te", CatalogTitles(listOf(title(4))))
        assertTrue(cache.fresh("te")); assertEquals(4L, cache.get("te")!!.titles.single().tmdbId)
    }

    @Test fun emptySuccessReplacesOldPoolButErrorDoesNot() {
        val cache = CatalogSnapshotStore(MemoryKeyValue()) { 1000L }
        cache.put("r", CatalogTitles(listOf(title(1))))
        cache.put("r", CatalogTitles(status = "error"))
        assertEquals(1, cache.get("r")!!.titles.size)
        cache.put("r", CatalogTitles(status = "empty"))
        assertTrue(cache.get("r")!!.titles.isEmpty())
    }

    @Test fun cacheBoundsPoolsAndCardCount() {
        val kv = MemoryKeyValue()
        var clock = 0L
        val cache = CatalogSnapshotStore(kv) { clock++ }
        repeat(70) { cache.put("row-$it", CatalogTitles((1L..90L).map(::title))) }
        assertNull(cache.get("row-0"))
        assertEquals(40, cache.get("row-69")!!.titles.size)
        assertTrue(kv.map.values.single().length <= CatalogSnapshotStore.MAX_CHARS)
    }

    @Test fun homeHasTruthfulLabelsSeriesAndExactSeeAllPool() {
        val rows = HomeRows.plan(listOf("te", "hi"))
        assertEquals(listOf("top10", "continue", "recent", "series"), rows.take(4).map { it.kind })
        assertFalse(rows.any { it.label.contains("today") || it.label == "New on OTT" })
        // top10 is the one chart: ranked, so home dedupe never trims it (2026-12-20).
        assertEquals(listOf("top10"), rows.filter { it.ranked }.map { it.kind })
        assertTrue(rows.filter { it.seeAll != null }.all { it.seeAll!!.row == it.kind })
        assertEquals("type=tv&row=series&langs=te,hi&page=2", rows.first { it.kind == "series" }.seeAll!!.apiQuery(2))
    }

    @Test fun lateEarlierRailTakesItsTitleBackAndRemovalReleasesIt() {
        val rows = listOf(com.chitram.app.ui.common.Row("recent", "Recent", thin = 1),
            com.chitram.app.ui.common.Row("genre", "Genre", thin = 1))
        assertEquals(listOf(1L), HomeRows.dedupe(rows, mapOf("genre" to listOf(title(1))))[1].titles.map { it.tmdbId })
        val next = HomeRows.dedupe(rows, mapOf("recent" to listOf(title(1), title(2)), "genre" to listOf(title(1), title(3))))
        assertEquals(listOf(1L, 2L), next[0].titles.map { it.tmdbId }) // plan order, not load order
        assertEquals(listOf(3L), next[1].titles.map { it.tmdbId })
        val removed = HomeRows.dedupe(rows, mapOf("recent" to listOf(title(2)), "genre" to listOf(title(1), title(3))))
        assertEquals(listOf(1L, 3L), removed[1].titles.map { it.tmdbId })
    }

    @Test fun hiddenThinRailClaimsNothingSoLaterRailKeepsItsTitles() {
        val rows = listOf(com.chitram.app.ui.common.Row("recent", "Recent", thin = 1),
            com.chitram.app.ui.common.Row("genre", "Genre", thin = 2, loading = false),
            com.chitram.app.ui.common.Row("te", "Telugu", thin = 1))
        val out = HomeRows.dedupe(rows, mapOf("recent" to listOf(title(1), title(2)),
            "genre" to listOf(title(1), title(3)), "te" to listOf(title(3))))
        assertEquals(listOf(1L, 2L), out[0].titles.map { it.tmdbId })
        assertFalse(out[1].shown)
        assertEquals(listOf(3L), out[2].titles.map { it.tmdbId })
    }

    @Test fun recommendationsRespectLanguageOrderExcludeSeedsAndFinishedMovies() {
        val telugu = title(1).copy(originalLang = "te")
        val hindi = title(2).copy(originalLang = "hi")
        val tamil = title(3).copy(originalLang = "ta")
        val result = DiscoveryRanking.recommendations(listOf(hindi, tamil, telugu, telugu, title(4)),
            listOf("te", "ta", "hi", "ml", "kn"), hindi, setOf("movie:4"))
        assertEquals(listOf(1L, 3L), result.map { it.tmdbId })
    }

    @Test fun searchClearCancelsOldCommitThenNextSearchSucceeds() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val vm = SearchVm(searchApi = { q, _, _ ->
            if (q == "old") withContext(NonCancellable) { started.complete(Unit); release.await() }
            CatalogTitles(listOf(title(if (q == "old") 1 else 2)))
        }, prefs = { listOf("te") }, recents = RecentSearchStore(MemoryKeyValue()), scope = scope)
        try {
            vm.onQuery("old"); vm.submit(); started.await()
            vm.onQuery("")
            assertFalse(vm.loading); assertTrue(vm.results.isEmpty())
            release.complete(Unit); yield()
            assertEquals("", vm.resultsFor); assertTrue(vm.results.isEmpty())
            vm.onQuery("next"); vm.submit(); yield()
            assertEquals("next", vm.resultsFor); assertEquals(2L, vm.results.single().tmdbId)
            assertFalse(vm.loading)
        } finally { scope.cancel() }
    }

    @Test fun searchFailureRetryAndPreferenceChangeAreNewRequests() = runBlocking {
        var attempt = 0
        var langs = listOf("hi")
        val received = mutableListOf<List<String>>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val vm = SearchVm(searchApi = { _, l, refresh ->
            received += l
            if (++attempt == 1) throw java.io.IOException("offline")
            if (attempt == 2) assertTrue(refresh)
            CatalogTitles(listOf(title(attempt.toLong())))
        }, prefs = { langs }, recents = RecentSearchStore(MemoryKeyValue()), scope = scope)
        try {
            vm.onQuery("movie"); vm.submit(); yield()
            assertNotNull(vm.error); assertFalse(vm.loading)
            vm.retry(); yield()
            assertNull(vm.error); assertEquals(2L, vm.results.single().tmdbId)
            langs = listOf("te", "hi"); vm.refreshPreferences(); yield()
            assertEquals(langs, received.last()); assertEquals(3L, vm.results.single().tmdbId)
            vm.onQuery("another")
            assertTrue(vm.loading); assertTrue(vm.results.isEmpty()) // debounce has no stale clickable cards
        } finally { scope.cancel() }
    }
}
