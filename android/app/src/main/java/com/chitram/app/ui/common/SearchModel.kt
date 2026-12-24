package com.chitram.app.ui.common

import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.SearchPerson
import com.chitram.app.data.Title

/**
 * Search screen rules, shared by the phone and TV search screens and mirrored
 * from web/components/search/searchModel.js (2026-12-20 redesign). Pure, so the
 * JVM tests (SearchModelTest) cover them without a device.
 *
 * Ranking belongs to /api/search. This file only arranges the ranked list: the
 * first title is the top result, the rest are grouped by kind in the order the
 * ranking first reached each kind.
 */
enum class SearchPhase { IDLE, LOADING, RESULTS, EMPTY, ERROR }

data class SearchGroup(val key: String, val label: String, val items: List<Title>)

data class SearchSections(val top: Title?, val groups: List<SearchGroup>) {
    /** The first poster under the top result: where Down from it lands. */
    val firstCard: Title? get() = groups.firstOrNull()?.items?.firstOrNull()
}

/** What Back does on the search screen, innermost layer first. */
enum class SearchBack { CLOSE_KEYBOARD, CLEAR, EXIT }

/** Focus stops the TV search screen moves between with Down and Up. */
enum class SearchStop { FIELD, BROWSE_ALL, RECENT, TRENDING, TOP, FIRST_CARD, RETRY, BROWSE }

object SearchModel {
    /** Shorter queries do not search (SearchVm). */
    const val MIN_QUERY = 2

    /** The empty state's first row: opens Browse. Names only filters Browse has. */
    const val BROWSE_ALL = "Browse all"
    const val BROWSE_ALL_SUB = "By language, genre or decade"

    private val GROUPS = listOf("movie" to "Movies", "tv" to "Shows", "person" to "People")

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

    /**
     * One ranked list from the /api/search body (web searchModel.mergeRanked). Titles
     * come in rank order; each person carries its place in the merged order. A person
     * is a Title with mediaType "person": poster = profile photo, overview = [personLine].
     */
    fun merge(titles: List<Title>, people: List<SearchPerson>): List<Title> {
        val ranked = ArrayDeque(people.filter { it.rank != null }.sortedBy { it.rank })
        val out = ArrayList<Title>(titles.size + people.size)
        var ti = 0
        while (ti < titles.size || ranked.isNotEmpty()) {
            val next = ranked.firstOrNull()
            if (next != null && (next.rank!! <= out.size || ti >= titles.size)) out += asTitle(ranked.removeFirst())
            else out += titles[ti++]
        }
        people.filter { it.rank == null }.forEach { out += asTitle(it) }
        return out
    }

    fun asTitle(p: SearchPerson) = Title(tmdbId = p.tmdbId, mediaType = "person", title = p.name, poster = p.profile, overview = personLine(p).ifEmpty { null })

    /** "Acting. Known for Baahubali, Salaar": the line under a person's name (web personLine). */
    fun personLine(p: SearchPerson): String {
        val known = p.knownForTitles.map { it.title }.filter { it.isNotBlank() }.take(2)
        return listOfNotNull(p.knownFor?.takeIf { it.isNotBlank() }, if (known.isNotEmpty()) "Known for ${known.joinToString(", ")}" else null).joinToString(". ")
    }

    /** The department of a person result ("Acting"), from its [personLine]; null for titles. */
    fun personRole(t: Title): String? =
        if (t.mediaType != "person") null else t.overview?.takeUnless { it.startsWith("Known for") }?.substringBefore(". ")

    /** Top result removed from its group; groups follow the rank of their best member. */
    fun sections(titles: List<Title>): SearchSections {
        if (titles.isEmpty()) return SearchSections(null, emptyList())
        val top = titles.first()
        val byKey = LinkedHashMap<String, MutableList<Title>>()
        for (t in titles.drop(1)) {
            val key = if (GROUPS.any { it.first == t.mediaType }) t.mediaType else "movie"
            byKey.getOrPut(key) { mutableListOf() } += t
        }
        return SearchSections(top, byKey.map { (k, v) -> SearchGroup(k, GROUPS.first { it.first == k }.second, v) })
    }

    /** Names for the trending chips: unique, short enough for a chip. */
    fun trendingTerms(titles: List<Title>, max: Int = 8): List<String> {
        val seen = HashSet<String>()
        val out = ArrayList<String>()
        for (t in titles) {
            val name = t.title.trim()
            if (name.isEmpty() || name.length > 32 || !seen.add(name.lowercase())) continue
            out += name
            if (out.size >= max) break
        }
        return out
    }

    /** The language search ranks first; Telugu when none is chosen. */
    fun firstLanguage(langs: List<String>): LanguagePrefs.Lang =
        LanguagePrefs.LANGS.firstOrNull { it.code == langs.firstOrNull() } ?: LanguagePrefs.LANGS.first()

    /** "Trending in Telugu" for one chosen language, else "Trending now". */
    fun trendingLabel(langs: List<String>): String =
        if (langs.size == 1) "Trending in ${firstLanguage(langs).label}" else "Trending now"

    /** Back: close the keyboard, then clear the query, then leave the screen. */
    fun back(keyboardOpen: Boolean, query: String): SearchBack = when {
        keyboardOpen -> SearchBack.CLOSE_KEYBOARD
        query.isNotEmpty() -> SearchBack.CLEAR
        else -> SearchBack.EXIT
    }

    /** Down from the field: the first thing under it in the current state. */
    fun downFromField(phase: SearchPhase, recent: Int, trending: Int, sections: SearchSections): SearchStop = when (phase) {
        // The empty state's first row is "Browse all", above recent and trending.
        SearchPhase.IDLE -> SearchStop.BROWSE_ALL
        SearchPhase.RESULTS -> if (sections.top != null) SearchStop.TOP else SearchStop.FIELD
        SearchPhase.ERROR -> if (sections.top != null) SearchStop.TOP else SearchStop.RETRY
        SearchPhase.EMPTY -> SearchStop.BROWSE
        SearchPhase.LOADING -> SearchStop.FIELD
    }

    /** Down from the top result: the first poster, or nowhere when it is the only result. */
    fun downFromTop(sections: SearchSections): SearchStop? = if (sections.firstCard != null) SearchStop.FIRST_CARD else null

    /**
     * Index of a title in the results grid: the top result at 0, then each group
     * as a label item followed by its posters. -1 when it is not shown. Back from
     * a title page scrolls here and focuses that card.
     */
    fun gridIndex(sections: SearchSections, key: String?): Int {
        if (key == null || sections.top == null) return -1
        if (sections.top.key == key) return 0
        var i = 1
        for (g in sections.groups) {
            i++ // the group label
            val at = g.items.indexOfFirst { it.key == key }
            if (at >= 0) return i + at
            i += g.items.size
        }
        return -1
    }

    /** Up from the top result always returns to the field. */
    fun upFromTop(): SearchStop = SearchStop.FIELD

    /**
     * Focus lift of the wide top-result card: half the control lift (1.02 phone,
     * 1.04 TV), the same formula as web search.css
     * `scale(calc(1 + (var(--focus-scale) - 1) / 2))`.
     */
    fun wideCardScale(spec: FocusSpec): Float = 1f + (spec.controlScale - 1f) / 2f
}
