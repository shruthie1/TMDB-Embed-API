package com.chitram.app.player

import com.chitram.app.data.Ranking

/**
 * The language line on a Servers row: at most three names, no "+N".
 *
 * Asked for on 2026-12-24: a MultiMovies row for Leo listed 27 languages and
 * grew the row to six lines on a phone. Order: the language playing or picked
 * ([of] lead), then the preferred language (Telugu), then Hindi, then English
 * ([FIXED]; user: "Telugu, Hindi, English must be fine"), then the viewer's
 * language order ([AudioChoice.order]), then the row's own order. So a
 * 27-language row with nothing picked reads "Telugu, Hindi, English". No
 * visible "+N" (2026-12-24, user: "we don't have to show external, keep it
 * compact slim"): its room goes to the names. The row draws it on one line
 * ([line]). Display only: [all] keeps every language and [label] names all of
 * them for TalkBack (MenuItem.a11y). The Audio menu still offers every language
 * (CLAUDE.md rule 1).
 * Mirrors web/lib/player/languageSummary.js; both run
 * web/test/fixtures/language-summary-cases.json.
 */
internal data class LanguageSummary(val all: List<String>, val shown: List<String>, val more: Int) {
    val shownText: String get() = shown.joinToString(", ")
    /** Same text as web `text`: the names only, no "+N". */
    val text: String get() = shownText
    /** What the row draws; the same as [text]. */
    val displayText: String get() = shownText
    /** Added to the row's TalkBack text when names are not drawn: every language, never only the hidden ones. */
    val label: String get() = if (more > 0) "${all.size} audio languages: ${all.joinToString(", ")}" else ""

    companion object {
        const val MAX = 3
        /** Named right after the picked and the preferred language. Web SUMMARY_FIXED. */
        val FIXED = listOf("Hindi", "English")

        fun of(languages: List<String>, lead: String?, preferred: String?, order: List<String>, max: Int = MAX): LanguageSummary {
            val unique = languages.filter { Ranking.isKnownAudioLanguage(it) && Ranking.canonLang(it) != null }.distinctBy { Ranking.canonLang(it) }
            val rank = (listOf(lead, preferred) + FIXED + order).mapNotNull { Ranking.canonLang(it) }.distinct()
            fun position(value: String) = rank.indexOf(Ranking.canonLang(value)).let { if (it < 0) rank.size else it }
            // sortedBy is stable: equal ranks keep the row's own order.
            val all = unique.sortedBy(::position)
            val shown = all.take(max.coerceAtLeast(0))
            return LanguageSummary(all, shown, all.size - shown.size)
        }

        /**
         * A server card's detail ("1080p · Telugu, Hindi, English · VidBolt"), split so
         * the card draws it on one line: only [Line.names] gives way, with an
         * ellipsis; [Line.before] and [Line.after] stay whole. The names are the
         * first " · " part made only of known language names
         * (Ranking.knownLanguageName; "1080p" is not one). With none, the whole
         * detail is [Line.before]. The parts joined are always the detail.
         */
        fun line(detail: String): Line {
            val parts = detail.split(" · ")
            val i = parts.indexOfFirst { p -> p.isNotEmpty() && p.split(", ").all { Ranking.knownLanguageName(it) != null } }
            if (i < 0) return Line(detail, "", "")
            val before = parts.take(i).joinToString("") { "$it · " }
            val after = parts.drop(i + 1).joinToString("") { " · $it" }
            return Line(before, parts[i], after)
        }
    }

    /** One meta line of a server card; see [line]. */
    data class Line(val before: String, val names: String, val after: String)
}
