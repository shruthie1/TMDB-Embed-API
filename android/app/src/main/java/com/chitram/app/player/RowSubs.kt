package com.chitram.app.player

import com.chitram.app.data.SubtitleRef

/**
 * The playing row's own subtitles (row.subtitles), cut to what the player offers.
 *
 * Same language rule as [OpenSubs] (owner rule since 1.2.1): Telugu first, then
 * English; other languages are not offered. Providers list up to 215 files
 * (ShowsSt), and the first 12 in upstream order cut Telugu when it sat late in an
 * alphabetic list (Vidrift RRR 579974: 69 files). So the language is chosen first,
 * then at most [PER_LANGUAGE] per language. Web twin: web/lib/rowSubtitles.js;
 * web/test/rowSubtitles.test.js guards that both keep the same rule and labels.
 */
object RowSubs {
    data class Lang(val iso: String, val name: String, val words: Set<String>)

    /** Files kept per language from one row. */
    const val PER_LANGUAGE = 3

    /** Menu order. Words match the first word of lang or label ("English2", "en-US", "tel"). */
    val LANGUAGES = listOf(
        Lang("te", "Telugu", setOf("te", "tel", "telugu")),
        Lang("en", "English", setOf("en", "eng", "english")),
    )

    // "English - English (forced)": only the foreign-language lines (vidrock v2 RRR, 2026-12-23).
    private val FORCED = Regex("""\bforced\b""", RegexOption.IGNORE_CASE)
    private val WORD = Regex("""^[a-z]+""")

    private fun word(v: String?) = v?.trim()?.lowercase()?.let { WORD.find(it)?.value }.orEmpty()

    /** "te", "en" or null for one row subtitle. */
    fun language(sub: SubtitleRef): String? {
        for (v in listOf(sub.lang, sub.label)) {
            val w = word(v)
            LANGUAGES.firstOrNull { w in it.words }?.let { return it.iso }
        }
        return null
    }

    /** "Telugu · server", "Telugu · server 2": told apart from the catalogue's "Telugu". */
    fun label(name: String, index: Int) = if (index == 0) "$name · server" else "$name · server ${index + 1}"

    private fun mime(url: String) =
        if (url.contains(".srt", ignoreCase = true)) "application/x-subrip" else "text/vtt"

    /** Row subtitles -> tracks: sideloadable, Telugu then English, [PER_LANGUAGE] each, no url twice. */
    fun pick(subs: List<SubtitleRef>): List<OpenSubs.Track> {
        val usable = PlayPolicy.sideloadable(subs)
        val seen = HashSet<String>()
        val out = ArrayList<OpenSubs.Track>()
        for (l in LANGUAGES) {
            var n = 0
            for (s in usable) {
                if (n >= PER_LANGUAGE) break
                val url = s.url.trim()
                if (!url.startsWith("http://", true) && !url.startsWith("https://", true)) continue
                if (url in seen) continue
                if (FORCED.containsMatchIn("${s.label.orEmpty()} ${s.lang.orEmpty()}")) continue
                if (language(s) != l.iso) continue
                seen += url
                out += OpenSubs.Track(url, l.iso, label(l.name, n), mime(url))
                n++
            }
        }
        return out
    }

    /** Telugu first (catalogue, then row), then English (catalogue, then row). */
    fun merge(catalogue: List<OpenSubs.Track>, row: List<OpenSubs.Track>): List<OpenSubs.Track> {
        val te = { t: OpenSubs.Track -> t.lang == "te" }
        return catalogue.filter(te) + row.filter(te) + catalogue.filterNot(te) + row.filterNot(te)
    }

    /**
     * Index in [merged] that starts on its own: the first catalogue track (its cues were checked
     * against the film, OpenSubs.pickVerified), else the first row track. Row files are not
     * checked here: VidRock's Telugu file for RRR is a song (2026-12-23). Web checks on load.
     */
    fun startIndex(merged: List<OpenSubs.Track>, catalogue: List<OpenSubs.Track>): Int =
        merged.indexOfFirst { it in catalogue }.coerceAtLeast(0)
}
