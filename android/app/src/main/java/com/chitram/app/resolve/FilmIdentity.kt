package com.chitram.app.resolve

import com.chitram.app.data.Ranking

/**
 * Is this catalogue row the film the viewer asked for? Port of the server's
 * lib/media/filmIdentity.js (scoreCandidate, pickCandidate, lengthVerdict).
 * Shared cases: test/fixtures/same-title/castle-candidates.json, run by
 * FilmIdentityTest.kt and generated from the server code.
 *
 * Leo (TMDB 949229, Vijay, 163 min) shares its name and year with Netflix's
 * animated Leo (102 min). Castle lists both as "Leo" 2023 and the animated row
 * came first (2026-12-24): the device took it and played a 106 min copy.
 *
 * The device has no namesake runtimes (the server's TMDB lookup is not sent),
 * so [Want.namesakeRuntimesSec] is null there: a short file then scores "short"
 * (-1), not "namesake-runtime" (-3), and still loses to a row that fits.
 */
object FilmIdentity {
    /** Same rule as PlayPolicy.RUNTIME_MIN_RATIO and the server LENGTH_RATIO. */
    const val LENGTH_RATIO = 0.82
    const val TOL_RATIO = 0.08
    const val TOL_MIN_SEC = 300.0

    /** Our film, from TMDB (TitleFull runtimeMin, country, originalLang). */
    data class Want(
        val runtimeMin: Int? = null,
        /** production_countries names ("India"). */
        val countries: List<String> = emptyList(),
        /** ISO code ("ta") or a name. */
        val originalLang: String? = null,
        /** Known namesake runtimes, seconds (a null entry: runtime unknown); null: no namesake info. */
        val namesakeRuntimesSec: List<Double?>? = null,
        /**
         * Same-title feature namesakes within 1 year, with language and directors (server
         * info.namesakes). Null on the phone: the device has no namesake lookup and adds no
         * request for one, so "namesake-language" (-3) is the server's there; the server
         * marks such rows lengthSuspect.
         */
        val namesakes: List<Namesake>? = null,
        /** Our film's TMDB director ids (server directorsOf); null: credits unknown. */
        val directors: List<Long>? = null,
    ) {
        val runtimeSec: Double? get() = runtimeMin?.takeIf { it > 0 }?.times(60.0)
    }

    /** A same-title film from the server's lookup. Null fields: unknown. */
    data class Namesake(val runtimeSec: Double? = null, val language: String? = null, val directors: List<Long>? = null)

    /** Server TWIN_RUNTIME_SEC: runtimes within 2 min are one film listed twice. */
    const val TWIN_RUNTIME_SEC = 120.0

    private fun sharesDirector(a: List<Long>?, b: List<Long>?) = a != null && b != null && a.any { it in b }
    private fun apart(a: Double?, b: Double?) = a != null && b != null && a > 0 && b > 0 && kotlin.math.abs(a - b) > TWIN_RUNTIME_SEC

    /** Server twinEntry: proven the same film listed twice (runtime within 2 min, or a shared director). */
    fun twinEntry(n: Namesake, ourRuntimeSec: Double?, ourDirectors: List<Long>?): Boolean =
        (n.runtimeSec != null && n.runtimeSec > 0 && ourRuntimeSec != null && ourRuntimeSec > 0 && !apart(n.runtimeSec, ourRuntimeSec)) ||
            sharesDirector(n.directors, ourDirectors)

    /** Server distinctFilm: runtimes known and apart, directors known on both sides and none shared. */
    fun distinctFilm(n: Namesake, ourRuntimeSec: Double?, ourDirectors: List<Long>?): Boolean =
        apart(n.runtimeSec, ourRuntimeSec) && !n.directors.isNullOrEmpty() && !ourDirectors.isNullOrEmpty() &&
            !sharesDirector(n.directors, ourDirectors)

    /** One catalogue row's facts: length, countries, first audio language. */
    data class Candidate(val durationSec: Double? = null, val countries: List<String> = emptyList(), val language: String? = null)

    data class Score(val score: Int, val why: List<String>)
    data class Pick(val best: Int, val scores: List<Score>, val tie: Boolean)

    fun namesakeTolerance(runtimeSec: Double): Double = maxOf(TOL_MIN_SEC, TOL_RATIO * runtimeSec)

    fun fitsRuntime(sec: Double?, runtimeSec: Double?): Boolean =
        sec != null && runtimeSec != null && sec > 0 && runtimeSec > 0 && kotlin.math.abs(sec - runtimeSec) <= namesakeTolerance(runtimeSec)

    /**
     * Our runtime fits +3; else a namesake's runtime fits -3; else under 0.82 of
     * ours -1. A shared country +1, disjoint -1. The original language +1, else a
 * namesake's language -3 ([namesakeLanguage]).
     */
    fun score(c: Candidate, want: Want): Score {
        var s = 0
        val why = ArrayList<String>()
        val ours = want.runtimeSec
        val d = c.durationSec?.takeIf { it > 0 }
        if (d != null && ours != null) {
            when {
                fitsRuntime(d, ours) -> { s += 3; why += "runtime" }
                want.namesakeRuntimesSec.orEmpty().any { fitsRuntime(d, it) } -> { s -= 3; why += "namesake-runtime" }
                d < LENGTH_RATIO * ours -> { s -= 1; why += "short" }
            }
        }
        val names = want.countries.map { it.trim().lowercase() }.filter { it.isNotEmpty() }.toSet()
        val cc = c.countries.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        if (names.isNotEmpty() && cc.isNotEmpty()) {
            if (cc.any { it in names }) { s += 1; why += "country" } else { s -= 1; why += "other-country" }
        }
        val lang = want.originalLang?.let(Ranking::languageLabel)
        if (lang != null && c.language != null && c.language.trim().equals(lang, ignoreCase = true)) { s += 1; why += "language" }
        else if (namesakeLanguage(c.language, want.originalLang, want.namesakes, want.runtimeSec, want.directors)) { s -= 3; why += "namesake-language" }
        return Score(s, why)
    }

    /**
     * Server filmIdentity.namesakeLanguage: Castle's catalogue language is not ours and is
     * the original language of a same-title namesake proven another film ([distinctFilm]).
     * Kalki 610096: Castle says Malayalam; the ml namesake 619593 is 152 min against 142,
     * other director. Missing language, runtime or credits: false.
     */
    fun namesakeLanguage(catalogueLanguage: String?, ours: String?, namesakes: List<Namesake>?, ourRuntimeSec: Double?, ourDirectors: List<Long>?): Boolean {
        val c = Ranking.languageLabel(catalogueLanguage) ?: return false
        val o = Ranking.languageLabel(ours) ?: return false
        if (c.equals(o, ignoreCase = true)) return false
        return namesakes.orEmpty().any { n ->
            Ranking.languageLabel(n.language)?.equals(c, ignoreCase = true) == true && distinctFilm(n, ourRuntimeSec, ourDirectors)
        }
    }

    /** The best-scoring row; [Pick.tie] when the top score is shared (the caller keeps catalogue order). */
    fun pick(cands: List<Candidate>, want: Want): Pick {
        require(cands.isNotEmpty())
        val scores = cands.map { score(it, want) }
        val top = scores.maxOf { it.score }
        val best = scores.indices.filter { scores[it].score == top }
        return Pick(best.first(), scores, best.size > 1)
    }

    enum class Verdict { SUSPECT, CUT }

    /**
     * The server's lengthVerdict: with a same-name film, a file under 0.82 of our
     * runtime is SUSPECT only when it fits a namesake's KNOWN runtime, else a possible
     * CUT. A namesake with an unknown runtime is no evidence. Null: no verdict.
     * The phone knows no namesake runtimes, so it marks no row itself; the server's
     * lengthSuspect and the play-time runtime check cover phone rows.
     */
    fun lengthVerdict(durationSec: Double?, sameNameFilm: Boolean, runtimeSec: Double?, namesakeRuntimesSec: List<Double?>): Verdict? {
        val sec = durationSec?.takeIf { it > 0 } ?: return null
        val ours = runtimeSec?.takeIf { it > 0 } ?: return null
        if (!sameNameFilm || namesakeRuntimesSec.isEmpty()) return null
        if (sec >= LENGTH_RATIO * ours) return null
        return if (namesakeRuntimesSec.any { it != null && it > 0 && fitsRuntime(sec, it) }) Verdict.SUSPECT else Verdict.CUT
    }
}
