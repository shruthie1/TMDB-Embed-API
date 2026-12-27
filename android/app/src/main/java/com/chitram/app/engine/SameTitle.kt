package com.chitram.app.engine

import com.chitram.app.resolve.TitleMatch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 `find.titleSearch` + `pageProof.sameTitle` (engine3 SPEC 2.6): which catalogue
 * rows name the asked title. Twin of Node utils/titleMatch.js matchCatalogueRows.
 *
 * Passes A = the 9 passes of Node findTitleMatch with `joined: false` (exact, loose, no
 * article, same part, two prefix-noise passes, three trailing-alt-title passes); B = the
 * same letters with spaces ignored, 4 letters or more. Each with year gate d = 0, then
 * d = 1 when yearSlack is 1. TitleMatch.findAll is not used: its passes differ from Node.
 */
object SameTitle {
    /** A hit: every row index the winning pass accepts (row order), and the pass number (1 to 10). */
    data class Hit(val indexes: List<Int>, val pass: Int)

    private val ALT_TITLE = Regex("""^(.*?)\s*[\(\[]([^\(\)\[\]]*)[\)\]]\s*$""")
    private val YEAR_IN = Regex("""\b(?:19|20)\d{2}\b""")

    /** Node stripTrailingAltTitle: a trailing bracket without a year, removed for comparison only. */
    fun stripTrailingAltTitle(v: String): String {
        val m = ALT_TITLE.find(v) ?: return v
        if (m.groupValues[1].trim().isEmpty() || YEAR_IN.containsMatchIn(m.groupValues[2])) return v
        return m.groupValues[1].trim()
    }

    /** Every index the winning pass accepts, in row order; empty when none. */
    fun <T> matches(rows: List<T?>, title: String, year: Int?, yearSlack: Int, getTitle: (T) -> String, getYear: (T) -> Int?): List<Int> =
        match(rows, title, year, yearSlack, getTitle, getYear)?.indexes.orEmpty()

    fun <T> match(rows: List<T?>, title: String, year: Int?, yearSlack: Int, getTitle: (T) -> String, getYear: (T) -> Int?): Hit? {
        val live = rows.indices.filter { rows[it] != null }
        fun gate(d: Int) = live.filter { i ->
            val y = getYear(rows[i]!!)
            year == null || y == null || kotlin.math.abs(y - year) <= d
        }
        val slacks = if (yearSlack == 1) listOf(0, 1) else listOf(0)
        for (d in slacks) passA(gate(d), title) { getTitle(rows[it]!!) }?.let { return it }
        val joined = TitleMatch.compact(title)
        if (joined.length >= 4) for (d in slacks) {
            val hits = gate(d).filter { TitleMatch.compact(getTitle(rows[it]!!)) == joined }
            if (hits.isNotEmpty()) return Hit(hits, 10)
        }
        return null
    }

    /** Node findTitleMatch(all: true, joined: false) over [pool] (row indexes), no year option. */
    private fun passA(pool: List<Int>, title: String, read: (Int) -> String): Hit? {
        val want = TitleMatch.normalize(title)
        if (pool.isEmpty() || title.isEmpty() || want.isEmpty()) return null
        val wantLoose = TitleMatch.loose(title)
        val wantBare = TitleMatch.withoutArticle(want)
        fun rowNorm(i: Int) = TitleMatch.normalize(TitleMatch.stripLanguageTag(read(i)))
        fun rowLoose(i: Int) = TitleMatch.loose(TitleMatch.stripLanguageTag(read(i)))
        fun altOff(i: Int) = stripTrailingAltTitle(TitleMatch.stripLanguageTag(read(i)))
        val passes: List<(Int) -> Boolean> = listOf(
            { i -> rowNorm(i) == want },
            { i -> rowLoose(i) == wantLoose },
            { i -> TitleMatch.withoutArticle(rowNorm(i)) == wantBare },
            { i -> TitleMatch.samePart(rowNorm(i), want) },
            { i -> !TitleMatch.conflictingParts(rowNorm(i), want) && TitleMatch.isPrefixWithSuffixNoise(rowNorm(i), want) },
            { i -> !TitleMatch.conflictingParts(rowLoose(i), wantLoose) && TitleMatch.isPrefixWithSuffixNoise(rowLoose(i), wantLoose) },
            { i -> TitleMatch.normalize(altOff(i)) == want },
            { i -> TitleMatch.loose(altOff(i)) == wantLoose },
            { i -> TitleMatch.withoutArticle(TitleMatch.normalize(altOff(i))) == wantBare },
        )
        for ((n, p) in passes.withIndex()) {
            val hits = pool.filter(p)
            if (hits.isNotEmpty()) return Hit(hits, n + 1)
        }
        return null
    }

    private val FOUR_DIGITS = Regex("^\\d{4}$")
    private val ISO_DAY = Regex("^(\\d{4})-\\d{2}-\\d{2}")

    /**
     * A catalogue row's year (SPEC 2.6, open question 13): a 4-digit string or number; another
     * number is epoch seconds below 1e11, else ms (UTC year); a string starting YYYY-MM-DD
     * gives YYYY; anything else is unknown, and so is a year outside 1900..(UTC year of now) + 2.
     */
    fun year(v: JsonElement?, now: Long): Int? {
        val p = v as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        val y: Int? = if (p.isString) {
            val t = p.content
            when {
                FOUR_DIGITS.matches(t) -> t.toInt()
                else -> ISO_DAY.find(t)?.groupValues?.get(1)?.toInt()
            }
        } else {
            if (p.content == "true" || p.content == "false") return null
            val d = p.content.toDoubleOrNull()?.takeIf { it.isFinite() } ?: return null
            when {
                d == Math.floor(d) && d >= 1000 && d <= 9999 -> d.toInt()
                d > 0 -> utcYear(if (d < 1e11) (d * 1000).toLong() else d.toLong())
                else -> null
            }
        }
        return y?.takeIf { it in 1900..(utcYear(now) + 2) }
    }

    private fun utcYear(ms: Long) = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply { timeInMillis = ms }.get(java.util.Calendar.YEAR)
}
