package com.chitram.app.ui.common

import com.chitram.app.data.SearchPerson
import com.chitram.app.data.Title

/**
 * Search screen rules, shared by the phone and TV search screens (2026-12-25
 * spec, "keep it simple"). Pure, so the JVM tests (SearchModelTest) cover them
 * without a device.
 *
 * Idle: the field, one line of recent chips, the trending grid. Results: one
 * line of people, then one poster grid in the API's order. Ranking belongs to
 * /api/search; this file never reorders titles.
 */
enum class SearchPhase { IDLE, LOADING, RESULTS, EMPTY, ERROR }

/** What Back does on the search screen, innermost layer first. */
enum class SearchBack { CLOSE_KEYBOARD, CLEAR, EXIT }

/** Focus stops, top to bottom. Down/Up move straight between the ones shown. */
enum class SearchStop { FIELD, RECENT, RETRY, PEOPLE, GRID }

object SearchModel {
    /** Shorter queries do not search (SearchVm). */
    const val MIN_QUERY = 2
    const val MAX_RECENT = 6
    const val MAX_PEOPLE = 3
    /** Phone people line photo, dp: web .search-person-photo, --control-h (phone 32px) - --space-2 (8px). */
    const val PERSON_PHOTO_PHONE = 24
    /** Trending posters on the idle and no-results screens. */
    const val MAX_TRENDING = 12

    const val PLACEHOLDER = "Search movies, shows and people"
    const val RECENT = "Recent"
    const val CLEAR = "Clear"
    const val TRENDING = "Trending now"
    const val NO_RESULTS_HINT = "Check the spelling or try fewer words."
    fun noResults(q: String) = "No results for “$q”"

    fun phase(query: String, resultsFor: String, loading: Boolean, count: Int, failed: Boolean): SearchPhase {
        val q = query.trim()
        return when {
            q.length < MIN_QUERY -> SearchPhase.IDLE
            loading || resultsFor != q -> SearchPhase.LOADING
            failed -> SearchPhase.ERROR
            count > 0 -> SearchPhase.RESULTS
            else -> SearchPhase.EMPTY
        }
    }

    /** The people line: ranked people by server rank, then unranked ones in server order, at most three. */
    fun people(people: List<SearchPerson>): List<SearchPerson> =
        (people.filter { it.rank != null }.sortedBy { it.rank } + people.filter { it.rank == null }).take(MAX_PEOPLE)

    /** Recent chips, newest first. */
    fun recentChips(recent: List<String>): List<String> = recent.take(MAX_RECENT)

    /**
     * How many chips fit on one line before the Clear button, which always shows.
     * Chips keep their order: the first that does not fit ends the line.
     */
    fun chipsThatFit(widths: List<Int>, clear: Int, gap: Int, width: Int): Int {
        var used = clear
        var n = 0
        for (w in widths) {
            if (used + w + gap > width) break
            used += w + gap
            n++
        }
        // The newest chip always shows; when too wide it is ellipsized to firstChipRoom.
        return if (n == 0 && widths.isNotEmpty()) 1 else n
    }

    /** The room the newest chip gets before Clear when it alone is wider than the line. */
    fun firstChipRoom(clear: Int, gap: Int, width: Int): Int = (width - clear - gap).coerceAtLeast(0)

    /** The one poster grid: results in API order, else trending (idle, no results). Empty while loading. */
    fun grid(phase: SearchPhase, results: List<Title>, trending: List<Title>): List<Title> = when (phase) {
        SearchPhase.RESULTS, SearchPhase.ERROR -> results
        SearchPhase.IDLE, SearchPhase.EMPTY -> trending.take(MAX_TRENDING)
        SearchPhase.LOADING -> emptyList()
    }

    /** The grid's label: only the trending grid has one. */
    fun gridLabel(phase: SearchPhase): String? =
        if (phase == SearchPhase.IDLE || phase == SearchPhase.EMPTY) TRENDING else null

    /** Index of a card in the grid; -1 when it is not shown. Back from a title page focuses it. */
    fun gridIndex(grid: List<Title>, key: String?): Int = if (key == null) -1 else grid.indexOfFirst { it.key == key }

    /** Back: close the keyboard, then clear the query, then leave the screen. */
    fun back(keyboardOpen: Boolean, query: String): SearchBack = when {
        keyboardOpen -> SearchBack.CLOSE_KEYBOARD
        query.isNotEmpty() -> SearchBack.CLEAR
        else -> SearchBack.EXIT
    }

    /** The stops shown in this state, top to bottom; FIELD is always first. */
    fun stops(phase: SearchPhase, recent: Int, people: Int, titles: Int, trending: Int): List<SearchStop> = buildList {
        add(SearchStop.FIELD)
        when (phase) {
            SearchPhase.IDLE -> { if (recent > 0) add(SearchStop.RECENT); if (trending > 0) add(SearchStop.GRID) }
            SearchPhase.LOADING -> Unit
            SearchPhase.RESULTS -> { if (people > 0) add(SearchStop.PEOPLE); if (titles > 0) add(SearchStop.GRID) }
            SearchPhase.EMPTY -> if (trending > 0) add(SearchStop.GRID)
            SearchPhase.ERROR -> {
                add(SearchStop.RETRY)
                if (people > 0) add(SearchStop.PEOPLE)
                if (titles > 0) add(SearchStop.GRID)
            }
        }
    }

    /** Down from the field: the first thing shown under it, or the field itself when nothing is. */
    fun downFromField(stops: List<SearchStop>): SearchStop = stops.getOrNull(1) ?: SearchStop.FIELD

    /** The stop above (-1) or below (+1) [from]; null at either end (no wrap) or when [from] is not shown. */
    fun next(stops: List<SearchStop>, from: SearchStop, dir: Int): SearchStop? {
        val i = stops.indexOf(from)
        return if (i < 0) null else stops.getOrNull(i + dir)
    }

}
