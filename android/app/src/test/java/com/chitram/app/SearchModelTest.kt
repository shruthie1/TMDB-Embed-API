package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.Field
import com.chitram.app.ui.common.SearchBack
import com.chitram.app.ui.common.SearchModel
import com.chitram.app.ui.common.SearchPhase
import com.chitram.app.ui.common.SearchStop
import com.chitram.app.ui.common.SearchVm
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File

/**
 * Search rework (2026-12-25 spec, "keep it simple"): field, one line of recent
 * chips, trending grid; results are one line of people over one poster grid in
 * the API's order. Pins the state model, the D-pad order and the copy, on phone
 * and TV. Web twin: the web search tests.
 */
class SearchModelTest {
    private fun t(id: Long, type: String = "movie", name: String = "Title $id") = Title(id, mediaType = type, title = name)
    private fun p(id: Long, name: String, rank: Int?) = SearchPerson(id, name, "/p$id.jpg", "Acting",
        listOf(KnownTitle(10, "movie", "Baahubali")), rank)
    private fun read(vararg paths: String) = paths.map(::File).first { it.exists() }.readText()
    private val src = "src/main/java/com/chitram/app/ui"
    private fun phoneSearch(): String {
        val s = read("$src/phone/PhoneApp.kt", "app/$src/phone/PhoneApp.kt")
        return s.substring(s.indexOf("private fun PhoneSearch("), s.indexOf("private fun PhoneMyList("))
    }
    private fun phoneSearchFile() = read("$src/phone/PhoneApp.kt", "app/$src/phone/PhoneApp.kt")
    private fun tvFile() = read("$src/tv/TvApp.kt", "app/$src/tv/TvApp.kt")
    private fun tvSearch(): String {
        val s = read("$src/tv/TvApp.kt", "app/$src/tv/TvApp.kt")
        return s.substring(s.indexOf("private fun TvSearch("), s.indexOf("private fun TvGrid("))
    }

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

    @Test fun peopleLineIsAtMostThreeInServerRank() {
        val line = SearchModel.people(listOf(p(1, "Late", null), p(2, "Third", 4), p(3, "First", 0), p(4, "Second", 2), p(5, "Fourth", 6)))
        assertEquals(listOf("First", "Second", "Third"), line.map { it.name })
        assertEquals(3, SearchModel.MAX_PEOPLE)
        // Unranked people keep the server's order, after the ranked ones.
        assertEquals(listOf("A", "B"), SearchModel.people(listOf(p(1, "A", null), p(2, "B", null))).map { it.name })
        assertTrue(SearchModel.people(emptyList()).isEmpty())
    }

    @Test fun recentShowsNewestSixAndHidesWhenEmpty() {
        val all = (1..8).map { "q$it" }
        assertEquals(listOf("q1", "q2", "q3", "q4", "q5", "q6"), SearchModel.recentChips(all))
        assertEquals(6, SearchModel.MAX_RECENT)
        assertTrue(SearchModel.recentChips(emptyList()).isEmpty())
    }

    /** One line, never two: as many chips as fit before the Clear button, which always shows. */
    @Test fun recentLineFitsChipsBeforeClearOnOneLine() {
        // Width 300, gap 10, Clear 50: chips of 80 fit twice (80+10+80+10+50 = 230), a third does not (320).
        assertEquals(2, SearchModel.chipsThatFit(listOf(80, 80, 80), clear = 50, gap = 10, width = 300))
        assertEquals(3, SearchModel.chipsThatFit(listOf(80, 80, 80), clear = 50, gap = 10, width = 320))
        // A long chip is not skipped for a shorter one after it: order stays newest first.
        assertEquals(1, SearchModel.chipsThatFit(listOf(80, 400, 20), clear = 50, gap = 10, width = 300))
        // The newest chip always shows, ellipsized to the room left before Clear.
        assertEquals(1, SearchModel.chipsThatFit(listOf(400), clear = 50, gap = 10, width = 300))
        assertEquals(1, SearchModel.chipsThatFit(listOf(400, 20), clear = 50, gap = 10, width = 300))
        assertEquals(240, SearchModel.firstChipRoom(clear = 50, gap = 10, width = 300))
        assertEquals(0, SearchModel.firstChipRoom(clear = 50, gap = 10, width = 40))
        assertEquals(0, SearchModel.chipsThatFit(emptyList(), clear = 50, gap = 10, width = 300))
    }

    /** A long newest term is cut with an ellipsis on one line, never wrapped or dropped. */
    @Test fun longNewestChipIsEllipsizedOnOneLine() {
        val layout = read("src/main/java/com/chitram/app/ui/common/Common.kt", "app/src/main/java/com/chitram/app/ui/common/Common.kt")
            .substringAfter("fun OneLineChips(").substringBefore("\n}\n")
        assertTrue(layout.contains("SearchModel.firstChipRoom("))
        assertTrue(layout.contains("maxIntrinsicWidth("))
        val chip = phoneSearchFile().substringAfter("private fun Chip(").substringBefore("\n}\n")
        assertTrue(chip.contains("maxLines = 1") && chip.contains("TextOverflow.Ellipsis"))
        val tvChip = tvFile().substringAfter("private fun TvChip(").substringBefore("\n}\n")
        assertTrue(tvChip.contains("maxLines = 1") && tvChip.contains("TextOverflow.Ellipsis"))
    }

    @Test fun gridShowsResultsOrTrendingInTheirOwnOrder() {
        val results = listOf(t(3, "tv"), t(1), t(2, "tv"))
        val trending = listOf(t(10), t(11))
        assertEquals(results, SearchModel.grid(SearchPhase.RESULTS, results, trending))
        assertEquals(results, SearchModel.grid(SearchPhase.ERROR, results, trending)) // partial answer stays
        assertEquals(trending, SearchModel.grid(SearchPhase.IDLE, results, trending))
        assertEquals(trending, SearchModel.grid(SearchPhase.EMPTY, emptyList(), trending))
        assertTrue(SearchModel.grid(SearchPhase.LOADING, results, trending).isEmpty())
        assertEquals(12, SearchModel.grid(SearchPhase.IDLE, emptyList(), (1L..20L).map { t(it) }).size)
        // Back from a title page lands on the same card: its index in the grid.
        assertEquals(2, SearchModel.gridIndex(results, "tv:2"))
        assertEquals(-1, SearchModel.gridIndex(results, "tv:9"))
        assertEquals(-1, SearchModel.gridIndex(results, null))
    }

    @Test fun gridLabelOnlyOverTrending() {
        assertEquals("Trending now", SearchModel.gridLabel(SearchPhase.IDLE))
        assertEquals("Trending now", SearchModel.gridLabel(SearchPhase.EMPTY))
        assertNull(SearchModel.gridLabel(SearchPhase.RESULTS))
        assertNull(SearchModel.gridLabel(SearchPhase.LOADING))
        assertNull(SearchModel.gridLabel(SearchPhase.ERROR))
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
    }

    // ---- D-pad: field > recent > people > grid, straight Down/Up ----

    @Test fun stopsFollowWhatIsShownInEveryState() {
        val F = SearchStop.FIELD; val R = SearchStop.RECENT; val P = SearchStop.PEOPLE; val G = SearchStop.GRID; val X = SearchStop.RETRY
        assertEquals(listOf(F, R, G), SearchModel.stops(SearchPhase.IDLE, recent = 3, people = 0, titles = 0, trending = 12))
        assertEquals(listOf(F, G), SearchModel.stops(SearchPhase.IDLE, 0, 0, 0, 12))
        assertEquals(listOf(F, R), SearchModel.stops(SearchPhase.IDLE, 3, 0, 0, 0))
        assertEquals(listOf(F), SearchModel.stops(SearchPhase.IDLE, 0, 0, 0, 0))
        // Results hide recent: people, then the grid.
        assertEquals(listOf(F, P, G), SearchModel.stops(SearchPhase.RESULTS, 3, 2, 5, 12))
        assertEquals(listOf(F, G), SearchModel.stops(SearchPhase.RESULTS, 3, 0, 5, 12))
        assertEquals(listOf(F, P), SearchModel.stops(SearchPhase.RESULTS, 0, 2, 0, 12))
        // Loading: the skeleton is not a stop.
        assertEquals(listOf(F), SearchModel.stops(SearchPhase.LOADING, 3, 2, 5, 12))
        // No results: the trending grid under the message.
        assertEquals(listOf(F, G), SearchModel.stops(SearchPhase.EMPTY, 3, 0, 0, 12))
        // Error: Retry first, then whatever partial answer came back.
        assertEquals(listOf(F, X), SearchModel.stops(SearchPhase.ERROR, 3, 0, 0, 12))
        assertEquals(listOf(F, X, P, G), SearchModel.stops(SearchPhase.ERROR, 0, 1, 4, 12))
    }

    @Test fun downFromFieldLandsOnTheFirstThingShown() {
        assertEquals(SearchStop.RECENT, SearchModel.downFromField(SearchModel.stops(SearchPhase.IDLE, 2, 0, 0, 12)))
        assertEquals(SearchStop.GRID, SearchModel.downFromField(SearchModel.stops(SearchPhase.IDLE, 0, 0, 0, 12)))
        assertEquals(SearchStop.PEOPLE, SearchModel.downFromField(SearchModel.stops(SearchPhase.RESULTS, 0, 1, 3, 0)))
        assertEquals(SearchStop.GRID, SearchModel.downFromField(SearchModel.stops(SearchPhase.RESULTS, 0, 0, 3, 0)))
        assertEquals(SearchStop.RETRY, SearchModel.downFromField(SearchModel.stops(SearchPhase.ERROR, 0, 0, 0, 0)))
        assertEquals(SearchStop.GRID, SearchModel.downFromField(SearchModel.stops(SearchPhase.EMPTY, 0, 0, 0, 12)))
        // Nothing below: Down stays in the field (no dead move, no trap).
        assertEquals(SearchStop.FIELD, SearchModel.downFromField(SearchModel.stops(SearchPhase.LOADING, 0, 0, 0, 0)))
    }

    @Test fun downThenUpWalksTheSameStopsWithoutWrap() {
        val stops = SearchModel.stops(SearchPhase.RESULTS, 0, 2, 6, 0)
        val down = generateSequence(SearchStop.FIELD) { SearchModel.next(stops, it, +1) }.toList()
        assertEquals(listOf(SearchStop.FIELD, SearchStop.PEOPLE, SearchStop.GRID), down)
        val up = generateSequence(SearchStop.GRID) { SearchModel.next(stops, it, -1) }.toList()
        assertEquals(listOf(SearchStop.GRID, SearchStop.PEOPLE, SearchStop.FIELD), up)
        // Up from the field and Down from the grid go nowhere: no wrap.
        assertNull(SearchModel.next(stops, SearchStop.FIELD, -1))
        assertNull(SearchModel.next(stops, SearchStop.GRID, +1))
        // A stop that is not shown has no neighbours.
        assertNull(SearchModel.next(stops, SearchStop.RECENT, +1))
    }

    // ---- People in the body ----

    @Test fun searchBodyWithPeopleDecodesAndOldBodyStillDecodes() {
        val withPeople = Api.json.decodeFromString(CatalogTitles.serializer(),
            """{"titles":[{"tmdbId":2,"mediaType":"movie","title":"Baahubali"}],"people":[{"tmdbId":1,"mediaType":"person","title":"Prabhas","name":"Prabhas","profile":"/a.jpg","knownFor":"Acting","knownForTitles":[{"tmdbId":2,"mediaType":"movie","title":"Baahubali","year":2015}],"rank":0}],"status":"success"}""")
        assertEquals(listOf("Prabhas"), SearchModel.people(withPeople.people).map { it.name })
        val old = Api.json.decodeFromString(CatalogTitles.serializer(), """{"titles":[{"tmdbId":2,"mediaType":"movie","title":"Baahubali"}]}""")
        assertTrue(old.people.isEmpty())
    }

    // ---- VM state ----

    @Test fun vmKeepsServerOrderAndSplitsPeopleIntoTheirLine() = runBlocking {
        var calls = 0
        val asked = mutableListOf<List<String>>()
        var langs = listOf("te", "ta")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val vm = SearchVm(
            searchApi = { _, _, _ -> CatalogTitles(listOf(t(1, "tv"), t(2), t(3, "tv")), people = listOf(p(9, "Star", 0), p(8, "Two", 3), p(7, "Three", null), p(6, "Four", 5))) },
            prefs = { langs }, recents = RecentSearchStore(MemoryKeyValue()), scope = scope,
            trendingApi = { l -> calls++; asked += l; listOf(t(10, name = "DNK"), t(11, name = "Coolie")) },
        )
        try {
            assertEquals(SearchPhase.IDLE, vm.phase)
            vm.loadTrending(); vm.loadTrending()
            assertEquals(1, calls)
            assertEquals(listOf(10L, 11L), vm.trending.map { it.tmdbId })
            assertFalse(vm.trendingLoading)
            langs = listOf("te")
            vm.refreshPreferences()
            assertEquals(2, calls)
            assertEquals(listOf("te"), asked.last())

            vm.onQuery("pushpa")
            assertEquals(SearchPhase.LOADING, vm.phase)
            vm.submit(); yield()
            assertEquals(SearchPhase.RESULTS, vm.phase)
            // One grid, the API's order: no top result, no Movies/Series groups.
            assertEquals(listOf("tv:1", "movie:2", "tv:3"), vm.results.map { it.key })
            assertEquals(listOf("Star", "Two", "Four"), vm.people.map { it.name })
            vm.onQuery("")
            assertEquals(SearchPhase.IDLE, vm.phase)
            assertTrue(vm.people.isEmpty())
        } finally { scope.cancel() }
    }

    @Test fun peopleOnlyAnswerIsAResultNotNoResults() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val vm = SearchVm(searchApi = { _, _, _ -> CatalogTitles(emptyList(), people = listOf(p(1, "Prabhas", 0))) },
            prefs = { listOf("te") }, recents = RecentSearchStore(MemoryKeyValue()), scope = scope, trendingApi = { emptyList() })
        try {
            vm.onQuery("prabas"); vm.submit(); yield()
            assertEquals(SearchPhase.RESULTS, vm.phase)
            assertTrue(vm.results.isEmpty())
            assertEquals(listOf("Prabhas"), vm.people.map { it.name })
        } finally { scope.cancel() }
    }

    @Test fun recentClearsAllAndHasNoPerChipRemove() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val store = RecentSearchStore(MemoryKeyValue())
        val vm = SearchVm(searchApi = { _, _, _ -> CatalogTitles(listOf(t(1))) }, prefs = { listOf("te") },
            recents = store, scope = scope, trendingApi = { emptyList() })
        try {
            vm.onQuery("vikram"); vm.submit(); yield()
            vm.onQuery("leo"); vm.submit(); yield()
            assertEquals(listOf("leo", "vikram"), vm.recent)
            vm.clearRecent()
            assertTrue(vm.recent.isEmpty())
            assertTrue(store.all().isEmpty())
            assertFalse("no per-chip remove", SearchVm::class.java.methods.any { it.name == "forget" })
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

    @Test fun copyMatchesTheSpec() {
        assertEquals("Search movies, shows and people", SearchModel.PLACEHOLDER)
        assertEquals("Recent", SearchModel.RECENT)
        assertEquals("Clear", SearchModel.CLEAR)
        assertEquals("Trending now", SearchModel.TRENDING)
        assertEquals("No results for “vikrm”", SearchModel.noResults("vikrm"))
        assertEquals("Check the spelling or try fewer words.", SearchModel.NO_RESULTS_HINT)
    }

    @Test fun searchCopyHasNoEmOrEnDashes() {
        val model = read("$src/common/SearchModel.kt", "app/$src/common/SearchModel.kt")
        for ((name, text) in listOf("model" to model, "phone" to phoneSearch(), "tv" to tvSearch())) {
            val strings = Regex("\"[^\"\\n]*\"").findAll(text).map { it.value }.filter { it.contains('\u2013') || it.contains('\u2014') }.toList()
            assertEquals(name, emptyList<String>(), strings)
        }
    }

    // ---- Source guards: both surfaces draw the simple layout ----

    @Test fun bothSurfacesDropTheOldLayout() {
        for ((name, s) in listOf("phone" to phoneSearch(), "tv" to tvSearch())) {
            for (gone in listOf("Browse", "TOP RESULT", "Top result", "TopResult", "Trending searches", "Try one of these",
                    "Clear all", "sections", "SearchGroup", "trendingTerms", "onRemove", "forget(")) {
                assertFalse("$name still has $gone", s.contains(gone))
            }
            for (kept in listOf("SearchModel.PLACEHOLDER", "SearchModel.RECENT", "SearchModel.CLEAR", "SearchModel.recentChips(",
                    "OneLineChips(", "SearchModel.gridLabel(", "SearchModel.NO_RESULTS_HINT", "SearchModel.noResults(",
                    "showType = true")) {
                assertTrue("$name lacks $kept", s.contains(kept))
            }
        }
    }

    /** People photo size mirrors web .search-person-photo on phone and TV (tokens.css --control-h - --space-2). */
    @Test fun peoplePhotoMatchesWebTokens() {
        val css = read("../../web/app/search.css", "../web/app/search.css")
        assertTrue(css.contains("width:calc(var(--control-h) - var(--space-2));height:calc(var(--control-h) - var(--space-2))"))
        val tokens = read("../../web/app/tokens.css", "../web/app/tokens.css")
        fun px(block: String, name: String) = Regex("$name:(\\d+)px").find(block)!!.groupValues[1].toInt()
        val root = tokens.substringBefore("\n@media")
        val tv = tokens.substring(tokens.indexOf("[data-tv=\"true\"]{"))
        assertEquals(px(root, "--control-h") - px(root, "--space-2"), SearchModel.PERSON_PHOTO_PHONE)
        assertEquals((px(tv, "--control-h") - px(root, "--space-2")).toFloat(), com.chitram.app.ui.tv.TvWeb.SEARCH_PERSON, 0.001f)
    }

    /** The field has one focus style: web's one white inset frame (no underline, no pill ring). */
    @Test fun fieldHasOneFocusStyle() {
        for ((name, s) in listOf("phone" to phoneSearch(), "tv" to tvSearch())) {
            assertFalse("$name field draws an underline", s.contains("selMarkHeight"))
            assertTrue("$name field uses the shared frame", s.contains("fieldFrame("))
        }
        assertFalse(phoneSearch().substringAfter("private fun PhoneSearchField(").substringBefore("\n}\n").contains("FocusTarget.Chip"))
    }

    /** Field box values live in Field (Common.kt) and match web .search-field and its focus rule. */
    @Test fun fieldBoxMatchesWeb() {
        val tokens = read("../../web/app/tokens.css", "../web/app/tokens.css")
        val css = read("../../web/app/globals.css", "../web/app/globals.css")
        assertEquals(Regex("--radius-md:(\\d+)px").find(tokens)!!.groupValues[1].toFloat(), Field.RADIUS, 0.001f)
        assertEquals(Regex("--color-border-hover:rgb\\(var\\(--rgb-white\\) / ([.\\d]+)\\)").find(tokens)!!.groupValues[1].toFloat(), Field.BORDER_ALPHA, 0.001f)
        assertTrue(css.contains("border:1px solid var(--color-border-hover);border-radius:var(--radius-md);"))
        assertEquals(1f, Field.BORDER, 0.001f)
        val box = css.substringAfter("border:1px solid var(--color-border-hover);border-radius:var(--radius-md);").substringBefore("}")
        assertTrue("web field fill is transparent", box.contains("background:transparent"))
        assertEquals(androidx.compose.ui.graphics.Color.Transparent, Field.fill)
        // Focus: the hairline goes, one inset frame of --focus-ring-w in --focus-ring-color.
        assertTrue(css.contains(".search-field:has(.search-input:focus-visible){border-color:transparent;box-shadow:inset 0 0 0 var(--focus-ring-w) var(--focus-ring-color)}"))
        val common = read("$src/common/Common.kt", "app/$src/common/Common.kt").substringAfter("fun Modifier.fieldFrame(")
        assertTrue(common.contains("if (focused) Focus.Ring.spec(isTv).width else Field.dp(Field.BORDER, isTv)"))
        assertTrue(common.contains("if (focused) Focus.Ring.color else Field.border"))
    }

    /** Clear in the field: only the X at rest (web .icon-btn transparent), the icon-button focus when focused. */
    @Test fun fieldClearIsPlainAtRest() {
        val css = read("../../web/app/globals.css", "../web/app/globals.css")
        assertTrue(css.contains(".search-page .search-field .icon-btn:not(:focus-visible):not(:hover){background:transparent}"))
        val phone = phoneSearch().substringAfter("private fun FieldClear(").substringBefore("\n}\n")
        assertTrue(phone.contains("if (focused) Btn.bgFocus else Color.Transparent"))
        assertTrue(phone.contains("FocusTarget.IconButton"))
        val tv = tvSearch().substringAfter("private fun TvFieldClear(").substringBefore("\n}\n")
        assertTrue(tv.contains("containerColor = Color.Transparent") && tv.contains("focusedContainerColor = Btn.bgFocus"))
        assertTrue(tv.contains("FocusTarget.IconButton"))
        assertFalse("no Clear chip beside the field", tvSearch().contains("TvChip(SearchModel.CLEAR"))
    }

    /** People names are never cut: the line scrolls sideways on phone; on TV a LazyRow brings the focused person into view. */
    @Test fun peopleLineScrollsAndNeverCutsNames() {
        val phone = phoneSearch()
        assertTrue(phone.substringAfter("full(\"people\")").substringBefore("full(\"label\")").contains("horizontalScroll("))
        assertFalse(phone.substringAfter("private fun PhonePersonChip(").substringBefore("\n}\n").contains("Ellipsis"))
        val tv = tvSearch()
        assertTrue(tv.substringAfter("full(\"people\")").substringBefore("full(\"label\")").contains("LazyRow("))
        assertFalse(tv.substringAfter("private fun TvPersonChip(").substringBefore("\n}\n").contains("Ellipsis"))
        val css = read("../../web/app/search.css", "../web/app/search.css")
        assertTrue(css.contains("overflow-x:auto"))
    }
}
