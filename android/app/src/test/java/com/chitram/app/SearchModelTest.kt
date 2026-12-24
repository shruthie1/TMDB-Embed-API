package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.Focus
import com.chitram.app.ui.common.SearchBack
import com.chitram.app.ui.common.SearchModel
import com.chitram.app.ui.common.SearchPhase
import com.chitram.app.ui.common.SearchSections
import com.chitram.app.ui.common.SearchStop
import com.chitram.app.ui.common.SearchVm
import com.chitram.app.ui.tv.TvWeb
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Search redesign (2026-12-20): the state model, the D-pad focus order and the
 * web parity of the wide-card lift. Web twin: web/test/components/searchExperience.test.jsx.
 */
class SearchModelTest {
    private fun t(id: Long, type: String = "movie", name: String = "Title $id") = Title(id, mediaType = type, title = name)
    private fun read(vararg paths: String) = paths.map(::File).first { it.exists() }.readText()

    // ---- State model ----

    @Test fun phaseNeverShowsOldAnswersOrNoResultsDuringDebounce() {
        assertEquals(SearchPhase.IDLE, SearchModel.phase("", "", false, 0, false))
        assertEquals(SearchPhase.IDLE, SearchModel.phase("d", "d", false, 0, false))
        assertEquals(SearchPhase.LOADING, SearchModel.phase("devara", "dev", false, 3, false))
        assertEquals(SearchPhase.LOADING, SearchModel.phase("devara", "devara", true, 3, false))
        assertEquals(SearchPhase.RESULTS, SearchModel.phase("devara ", "devara", false, 3, false))
        assertEquals(SearchPhase.EMPTY, SearchModel.phase("zzqx", "zzqx", false, 0, false))
        assertEquals(SearchPhase.ERROR, SearchModel.phase("devara", "devara", false, 0, true))
    }

    @Test fun topResultLeavesItsGroupAndGroupsFollowTheBestRank() {
        val s = SearchModel.sections(listOf(t(1, "tv"), t(2), t(3, "tv"), t(4)))
        assertEquals(1L, s.top!!.tmdbId)
        assertEquals(listOf("Movies" to listOf(2L, 4L), "Shows" to listOf(3L)), s.groups.map { g -> g.label to g.items.map { it.tmdbId } })
        // Best non-top match is a series: Shows comes first.
        assertEquals(listOf("Shows", "Movies"), SearchModel.sections(listOf(t(1), t(2, "tv"), t(3))).groups.map { it.label })
        assertEquals(SearchSections(null, emptyList()), SearchModel.sections(emptyList()))
        assertNull(SearchModel.sections(listOf(t(1))).firstCard)
    }

    @Test fun gridIndexCountsGroupLabels() {
        val s = SearchModel.sections(listOf(t(1), t(2), t(3), t(4, "tv")))
        // 0 top, 1 "Movies", 2 movie:2, 3 movie:3, 4 "Shows", 5 tv:4
        assertEquals(0, SearchModel.gridIndex(s, "movie:1"))
        assertEquals(2, SearchModel.gridIndex(s, "movie:2"))
        assertEquals(3, SearchModel.gridIndex(s, "movie:3"))
        assertEquals(5, SearchModel.gridIndex(s, "tv:4"))
        assertEquals(-1, SearchModel.gridIndex(s, "tv:9"))
        assertEquals(-1, SearchModel.gridIndex(s, null))
    }

    @Test fun teluguLeadsWhenNoLanguageIsChosen() {
        assertEquals("Telugu", SearchModel.firstLanguage(emptyList()).label)
        assertEquals("Tamil", SearchModel.firstLanguage(listOf("ta", "te")).label)
        assertEquals("Trending now", SearchModel.trendingLabel(LanguagePrefs.LANGS.map { it.code }))
        assertEquals("Trending in Telugu", SearchModel.trendingLabel(listOf("te")))
        assertEquals(listOf("A", "B"), SearchModel.trendingTerms(listOf(t(1, name = "A"), t(2, name = "a"), t(3, name = "B"))))
    }

    // ---- Back: innermost layer first ----

    @Test fun backClosesKeyboardThenClearsThenExits() {
        var keyboard = true
        var query = "devara"
        val seen = mutableListOf<SearchBack>()
        repeat(3) {
            val b = SearchModel.back(keyboard, query)
            seen += b
            when (b) { SearchBack.CLOSE_KEYBOARD -> keyboard = false; SearchBack.CLEAR -> query = ""; SearchBack.EXIT -> Unit }
        }
        assertEquals(listOf(SearchBack.CLOSE_KEYBOARD, SearchBack.CLEAR, SearchBack.EXIT), seen)
        assertEquals(SearchBack.EXIT, SearchModel.back(false, ""))
    }

    // ---- D-pad focus order (TV) ----

    @Test fun downFromFieldReachesTheFirstThingBelowInEveryState() {
        val results = SearchModel.sections(listOf(t(1), t(2), t(3, "tv")))
        val none = SearchSections(null, emptyList())
        // Empty search: "Browse all" is the first row under the field (2026-12-24 Settings spec).
        assertEquals(SearchStop.BROWSE_ALL, SearchModel.downFromField(SearchPhase.IDLE, 2, 8, none))
        assertEquals(SearchStop.BROWSE_ALL, SearchModel.downFromField(SearchPhase.IDLE, 0, 8, none))
        assertEquals(SearchStop.BROWSE_ALL, SearchModel.downFromField(SearchPhase.IDLE, 0, 0, none))
        assertEquals(SearchStop.TOP, SearchModel.downFromField(SearchPhase.RESULTS, 2, 8, results))
        assertEquals(SearchStop.TOP, SearchModel.downFromField(SearchPhase.ERROR, 0, 0, results)) // partial answer
        assertEquals(SearchStop.RETRY, SearchModel.downFromField(SearchPhase.ERROR, 0, 0, none))
        assertEquals(SearchStop.BROWSE, SearchModel.downFromField(SearchPhase.EMPTY, 0, 0, none))
        // Loading: stay put; the screen hands focus to the top result once it is placed.
        assertEquals(SearchStop.FIELD, SearchModel.downFromField(SearchPhase.LOADING, 2, 8, none))
    }

    @Test fun fieldDownTopDownFirstPosterUpTopUpField() {
        val s = SearchModel.sections(listOf(t(1), t(2), t(3, "tv")))
        // The remote's path: field -> top result -> first poster, and back up.
        val path = mutableListOf(SearchStop.FIELD)
        path += SearchModel.downFromField(SearchPhase.RESULTS, 0, 0, s)
        path += SearchModel.downFromTop(s)!!
        path += SearchModel.upFromTop()
        assertEquals(listOf(SearchStop.FIELD, SearchStop.TOP, SearchStop.FIRST_CARD, SearchStop.FIELD), path)
        assertEquals(2L, s.firstCard!!.tmdbId)
        // A single result: Down from it goes nowhere (no dead key into empty space).
        assertNull(SearchModel.downFromTop(SearchModel.sections(listOf(t(1)))))
    }

    // ---- People (2026-12-21) ----

    private fun p(id: Long, name: String, rank: Int?) = SearchPerson(id, name, "/p$id.jpg", "Acting",
        listOf(KnownTitle(10, "movie", "Baahubali"), KnownTitle(11, "movie", "Salaar")), rank)

    @Test fun mergeRebuildsServerOrderFromTitlesAndRankedPeople() {
        val merged = SearchModel.merge(listOf(t(1, name = "A"), t(2, name = "B"), t(3, name = "C")),
            listOf(p(9, "Star", 0), p(8, "Namesake", 3), p(7, "Late", null)))
        assertEquals(listOf("Star", "A", "B", "Namesake", "C", "Late"), merged.map { it.title })
        val star = merged.first()
        assertEquals("person:9", star.key)
        assertEquals("/p9.jpg", star.poster)
        assertEquals("Acting. Known for Baahubali, Salaar", star.overview)
        assertEquals("Acting", SearchModel.personRole(star))
        assertNull(SearchModel.personRole(merged[1]))
        assertEquals(listOf("person"), SearchModel.merge(emptyList(), listOf(p(9, "Only", 0))).map { it.mediaType })
    }

    @Test fun dpadReachesPeopleGroupInVisualOrder() {
        // prabhas: person top, his films, then the People group. Grid order (TV LazyVerticalGrid)
        // is the visual order the D-pad walks: top, Movies label, posters, People label, people.
        val s = SearchModel.sections(SearchModel.merge(listOf(t(2), t(3)), listOf(p(1, "Prabhas", 0), p(4, "Sreenu", 3), p(5, "Sumanth", 4))))
        assertEquals("person:1", s.top!!.key)
        assertEquals(listOf("Movies", "People"), s.groups.map { it.label })
        assertEquals(SearchStop.TOP, SearchModel.downFromField(SearchPhase.RESULTS, 0, 0, s))
        assertEquals(SearchStop.FIRST_CARD, SearchModel.downFromTop(s))
        assertEquals("movie:2", s.firstCard!!.key)
        assertEquals(listOf(2, 3, 5, 6), listOf("movie:2", "movie:3", "person:4", "person:5").map { SearchModel.gridIndex(s, it) })
        // Back from a person page returns to that person's card.
        assertEquals(6, SearchModel.gridIndex(s, "person:5"))
        // People only: Down from the top person lands on the first person card.
        val only = SearchModel.sections(SearchModel.merge(emptyList(), listOf(p(1, "Prabhas", 0), p(4, "Sreenu", 1))))
        assertEquals("person:4", only.firstCard!!.key)
    }

    @Test fun searchBodyWithPeopleDecodesAndOldBodyStillDecodes() {
        val withPeople = Api.json.decodeFromString(CatalogTitles.serializer(),
            """{"titles":[{"tmdbId":2,"mediaType":"movie","title":"Baahubali"}],"people":[{"tmdbId":1,"mediaType":"person","title":"Prabhas","name":"Prabhas","profile":"/a.jpg","knownFor":"Acting","knownForTitles":[{"tmdbId":2,"mediaType":"movie","title":"Baahubali","year":2015}],"rank":0}],"status":"success"}""")
        assertEquals(listOf("person:1", "movie:2"), SearchModel.merge(withPeople.titles, withPeople.people).map { it.key })
        val old = Api.json.decodeFromString(CatalogTitles.serializer(), """{"titles":[{"tmdbId":2,"mediaType":"movie","title":"Baahubali"}]}""")
        assertTrue(old.people.isEmpty())
    }

    // ---- Tokens: same lift as web search.css ----

    @Test fun wideCardLiftIsHalfTheControlLiftOnBothSurfacesAndMatchesWeb() {
        assertEquals(1.02f, SearchModel.wideCardScale(Focus.Phone), 1e-4f)
        assertEquals(1f + (TvWeb.CONTROL_SCALE - 1f) / 2f, SearchModel.wideCardScale(Focus.Tv), 1e-4f)
        assertEquals(1.04f, SearchModel.wideCardScale(Focus.Tv), 1e-4f)
        val css = read("../../web/app/search.css", "../web/app/search.css")
        assertTrue("web search.css must use the same half-lift formula",
            css.contains("transform:scale(calc(1 + (var(--focus-scale) - 1) / 2))"))
    }

    // ---- VM state ----

    @Test fun vmLoadsTrendingOncePerLanguageSetAndExposesPhaseAndSections() = runBlocking {
        var calls = 0
        val asked = mutableListOf<List<String>>()
        var langs = listOf("te", "ta")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val vm = SearchVm(
            searchApi = { _, _, _ -> CatalogTitles(listOf(t(1, "tv"), t(2), t(3, "tv"))) },
            prefs = { langs }, recents = RecentSearchStore(MemoryKeyValue()), scope = scope,
            trendingApi = { l -> calls++; asked += l; listOf(t(10, name = "DNK"), t(11, name = "Coolie")) },
        )
        try {
            assertEquals(SearchPhase.IDLE, vm.phase)
            vm.loadTrending(); vm.loadTrending()
            assertEquals(1, calls)
            assertEquals(listOf("DNK", "Coolie"), SearchModel.trendingTerms(vm.trending))
            assertFalse(vm.trendingLoading)
            langs = listOf("te")
            vm.refreshPreferences()
            assertEquals(2, calls)
            assertEquals(listOf("te"), asked.last())

            vm.onQuery("pushpa")
            assertEquals(SearchPhase.LOADING, vm.phase)
            vm.submit(); yield()
            assertEquals(SearchPhase.RESULTS, vm.phase)
            assertEquals(1L, vm.sections.top!!.tmdbId)
            assertEquals(listOf("Movies", "Shows"), vm.sections.groups.map { it.label })
            vm.onQuery("")
            assertEquals(SearchPhase.IDLE, vm.phase)
        } finally { scope.cancel() }
    }

    @Test fun trendingFailureLeavesAnEmptyListNotASpinner() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val vm = SearchVm(searchApi = { _, _, _ -> CatalogTitles(emptyList()) }, prefs = { listOf("te") },
            recents = RecentSearchStore(MemoryKeyValue()), scope = scope,
            trendingApi = { throw java.io.IOException("offline") })
        try {
            vm.loadTrending()
            assertTrue(vm.trending.isEmpty())
            assertFalse(vm.trendingLoading)
        } finally { scope.cancel() }
    }

    // ---- Copy ----

    @Test fun searchCopyHasNoEmOrEnDashes() {
        val src = "src/main/java/com/chitram/app/ui"
        val model = read("$src/common/SearchModel.kt", "app/$src/common/SearchModel.kt")
        val phone = read("$src/phone/PhoneApp.kt", "app/$src/phone/PhoneApp.kt")
        val tv = read("$src/tv/TvApp.kt", "app/$src/tv/TvApp.kt")
        val phoneSearch = phone.substring(phone.indexOf("private fun PhoneSearch("), phone.indexOf("private fun PhoneMyList("))
        val tvSearch = tv.substring(tv.indexOf("private fun TvSearch("), tv.indexOf("private fun TvGrid("))
        for ((name, text) in listOf("model" to model, "phone" to phoneSearch, "tv" to tvSearch)) {
            val strings = Regex("\"[^\"\\n]*\"").findAll(text).map { it.value }.filter { it.contains('\u2013') || it.contains('\u2014') }.toList()
            assertEquals(name, emptyList<String>(), strings)
        }
    }
}
