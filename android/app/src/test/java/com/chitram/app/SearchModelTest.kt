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
        assertEquals(SearchStop.RECENT, SearchModel.downFromField(SearchPhase.IDLE, 2, 8, none))
        assertEquals(SearchStop.TRENDING, SearchModel.downFromField(SearchPhase.IDLE, 0, 8, none))
        assertEquals(SearchStop.BROWSE, SearchModel.downFromField(SearchPhase.IDLE, 0, 0, none))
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
