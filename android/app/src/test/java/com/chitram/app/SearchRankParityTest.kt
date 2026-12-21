package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.SearchVm
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Search ranking lives on the server (web/lib/searchRank.js, served as
 * /api/search). The APK must show that order unchanged. This reads the same
 * ranked fixture the web test web/test/searchFixture.test.js checks, so if
 * either side reorders results one of the two tests fails.
 */
class SearchRankParityTest {
    private val fixture = listOf(
        File("../web/test/fixtures/search/ranked-2026-12-20.json"),
        File("../../web/test/fixtures/search/ranked-2026-12-20.json"),
    ).first { it.exists() }

    private val queries: JsonObject =
        Api.json.parseToJsonElement(fixture.readText()).jsonObject.getValue("queries").jsonObject

    private fun keys(ts: List<Title>) = ts.map { "${it.key} ${it.title}" }

    @Test fun apkShowsServerOrderForEveryCapturedQuery() = runBlocking {
        assertTrue("fixture holds the captured queries", queries.size >= 11)
        for ((q, body) in queries) {
            val server = Api.json.decodeFromString(CatalogTitles.serializer(), body.toString())
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val vm = SearchVm(searchApi = { _, _, _ -> server }, prefs = { listOf("te") },
                recents = RecentSearchStore(MemoryKeyValue()), scope = scope)
            try {
                vm.onQuery(q); vm.submit(); yield()
                // Titles in server order, with each person at its server rank.
                val expected = server.titles.map { "${it.key} ${it.title}" }.toMutableList()
                server.people.sortedBy { it.rank }.forEach { expected.add(it.rank!!, "person:${it.tmdbId} ${it.name}") }
                assertEquals(q, expected, keys(vm.results))
            } finally { scope.cancel() }
        }
    }

    @Test fun prabhasStarFirstThenHisFilms() {
        val body = Api.json.decodeFromString(CatalogTitles.serializer(), queries.getValue("prabhas").toString())
        val merged = com.chitram.app.ui.common.SearchModel.merge(body.titles, body.people)
        assertEquals("person:237045", merged.first().key)
        // Baahubali, Baahubali 2, Salaar right after him.
        assertEquals(listOf("movie:256040", "movie:350312", "movie:770906"), merged.drop(1).take(3).map { it.key })
    }

    @Test fun ramayanaHotTitleFirst() {
        val body = queries.getValue("ramayana").toString()
        val first = Api.json.decodeFromString(CatalogTitles.serializer(), body).titles.first()
        assertEquals("movie:656908", first.key) // Ramayana: Rise of a Legend (2026)
    }
}
