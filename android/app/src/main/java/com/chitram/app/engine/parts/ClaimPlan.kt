package com.chitram.app.engine.parts

import com.chitram.app.data.Level
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.shared.ClaimWinner
import com.chitram.app.resolve.shared.SourceKey
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Engine part for `languages.statedText`, `languages.stated.oneRendition`, `languages.oneClaimWins`
 * and `media.route.mpdToHls.fallbackOwnTag` (Node steps/3proof.js, proofMpd.js, proofStated.js).
 * Every value comes from the record: the claimed language, the evidence codes, the MPD host and its
 * signing parameters, the generic rendition names. The rule is the one the app's compiled resolver for
 * the first server that used it runs; [ClaimPlanTest] checks both give the same plan on its fixtures.
 * No server names here.
 */
class ClaimPlan(
    /** oneClaimWins.language: the language one claim per title wins ("Telugu"). */
    val language: String,
    /** oneClaimWins.evidence.mpd.codes: an own tag code -> the language it proves. */
    val codes: Map<String, String>,
    /** oneClaimWins.evidence.mpd.host: the host whose signed folder holds the MPD; null = no MPD evidence. */
    val mpdHost: String? = null,
    /** oneClaimWins.evidence.mpd.signParams: query names that sign the folder. */
    val signParams: List<String> = emptyList(),
    /** languages.statedText.none: stated words that name no language ("Original"). */
    val noneWords: List<String> = emptyList(),
    /** languages.statedText.noSubtitleWords: "<lang> sub/subs/subbed/subtitles" names no audio. */
    val noSubtitleWords: Boolean = false,
    /** languages.stated.oneRendition.genericNames: a rendition NAME that says nothing about language. */
    genericNames: String? = null,
) {
    private val generic = genericNames?.let { Regex(it, RegexOption.IGNORE_CASE) }

    /** One own-tag read: an MPD or a file header. [header] "mp4": a file's own header, not an MPD. */
    class Evidence(val ok: Boolean, val lang: String? = null, val error: String? = null,
                   val levels: List<Level> = emptyList(), val codecs: String? = null,
                   val durationSec: Double? = null, val header: String? = null)

    class Source(val listed: String?, var language: String?, var drop: Boolean = false, var reason: String? = null, var mpd: String? = null)

    class Plan(val fallback: Boolean, val why: String?, val claims: Int, val proven: Int, val fixed: Int, val sources: Map<String, Source>,
               /** Fallback only: the unproven claim that keeps the language ("" none, null nothing to drop). */
               val winner: String? = null)

    /** The stated language when it names a known audio language; a none word or a subtitle phrase names none. */
    fun statedLanguage(raw: String?): String? {
        val v = raw?.trim().orEmpty()
        if (v.isEmpty()) return null
        if (noSubtitleWords && SUBTITLE_WORDS.containsMatchIn(v)) return null
        if (noneWords.any { it.equals(v, true) }) return null
        return com.chitram.app.data.Ranking.knownLanguageName(v)
    }

    /**
     * The stated language is stamped only on exactly ONE audio rendition that is untagged (or a
     * no-language code) and has a generic or no NAME. Anything else keeps its own tag. Nothing dropped.
     */
    fun stamp(audio: List<AudioTrack>, stated: String?): List<AudioTrack> {
        if (stated == null || audio.size != 1) return audio
        val a = audio.single()
        val code = a.language?.trim().orEmpty()
        val name = cleanName(a.name)
        val tagged = code.isNotEmpty() && !NO_LANGUAGE_CODE.matches(code)
        val plain = name.isEmpty() || generic?.matches(name) == true
        return if (!tagged && plain) listOf(a.copy(language = stated)) else audio
    }

    fun proven(e: Evidence?): Boolean = e != null && e.ok && e.lang?.let { codes[it] } == language
    fun contradictsClaim(e: Evidence?): Boolean = e != null && e.ok && e.lang?.let { codes[it] }.let { it != null && it != language }
    fun contradicts(e: Evidence?, label: String): Boolean = e != null && e.ok && e.lang?.let { codes[it] }.let { it != null && !it.equals(label, true) }
    /** A later plan may move a row from [was] to [now] only when each label it loses is contradicted by its own tag. */
    fun mayRelabel(was: List<String>, now: List<String>, own: Evidence?): Boolean =
        was.filter { w -> now.none { it.equals(w, true) } }.all { contradicts(own, it) }

    /** The last claim in the first answer listing two or more stands; [out] claims never win. */
    fun winner(lists: List<List<Pair<String, String?>>>, out: (String) -> Boolean = { false }): String? =
        ClaimWinner.lastClaimWins(lists, { statedLanguage(it.second) == language }, { p, _ -> SourceKey.of(p.first) }, "", out)

    /** keepQualityTwins "file": the winning file's other-quality claims in the same answer keep the language. */
    fun fileTwins(lists: List<List<Pair<String, String?>>>, winner: String?, files: Map<String, String?>): Set<String> {
        if (winner.isNullOrEmpty() || winner !in files) return emptySet()
        val out = HashSet<String>()
        for (l in lists) {
            if (l.none { SourceKey.of(it.first) == winner }) continue
            l.forEach { (u, raw) -> SourceKey.of(u).let { k -> if (k in files && statedLanguage(raw) == language && files[k] != files[winner]) out += k } }
        }
        return out
    }

    /**
     * The title's plan. [lists]: each answer's (url, stated language) in arrival order; [evidence]: key -> own
     * tag read (no entry: none); [files]: key -> listed quality of every file source.
     * - own tag proves the language: that language, whatever was stated.
     * - stated the language with another or no tag: dropped, unverified.
     * - a stated language contradicted by a known code: the code's language.
     * Any read failed, or a claim without one: one claim wins for the whole title (proven claims never drop).
     */
    fun plan(lists: List<List<Pair<String, String?>>>, evidence: Map<String, Evidence>, files: Map<String, String?> = emptyMap()): Plan {
        val sources = LinkedHashMap<String, Source>()
        for ((url, raw) in lists.flatten()) SourceKey.of(url).let { k -> if (k !in sources) statedLanguage(raw).let { sources[k] = Source(it, it) } }
        val claims = sources.values.count { it.listed == language }
        val failed = sources.keys.filter { evidence[it]?.ok == false }
        val unsigned = sources.filter { (k, s) -> s.listed == language && (k !in evidence || (evidence[k]?.header == "mp4" && !proven(evidence[k]))) }.keys
        if (failed.isNotEmpty() || unsigned.isNotEmpty()) {
            fun contradicted(k: String) = sources[k]?.listed == language && contradictsClaim(evidence[k])
            val open = lists.map { l -> l.filter { !contradicted(SourceKey.of(it.first)) } }
            val win = winner(lists, ::contradicted)
            val twins = fileTwins(open, win, files)
            val others = sources.count { (k, s) -> s.listed == language && !contradicted(k) }
            sources.forEach { (k, s) ->
                if (s.listed != language || proven(evidence[k])) return@forEach
                if (contradicted(k)) { if (others > 0) { s.language = null; s.drop = true; s.reason = "mpd"; s.mpd = evidence[k]?.lang } }
                else if (win != null && win != k && k !in twins) { s.language = null; s.drop = true; s.reason = "duplicate" }
            }
            val why = listOfNotNull(
                failed.takeIf { it.isNotEmpty() }?.joinToString(",", "own tag read failed ") { "$it(${evidence[it]?.error})" },
                unsigned.takeIf { it.isNotEmpty() }?.joinToString(",", "no own tag for claim "),
            ).joinToString("; ")
            return Plan(true, why, claims, 0, 0, sources, win)
        }
        var proven = 0
        var fixed = 0
        sources.forEach { (k, s) ->
            val code = evidence[k]?.lang
            s.mpd = code
            val said = code?.let { codes[it] }
            when {
                said == language -> { proven++; if (s.listed != language) { s.language = language; fixed++ } }
                s.listed == language -> { s.language = null; s.drop = true; s.reason = "mpd"; fixed++ }
                said != null && s.listed != null && said != s.listed -> { s.language = said; fixed++ }
            }
        }
        return Plan(false, null, claims, proven, fixed, sources)
    }

    /**
     * The signed MPD beside a source in [mpdHost]'s `/dash/<id>/` folder, from any `?url=` wrapper, signed with
     * the [signParams] of the innermost layer that holds them all. Null when not that host or unsigned.
     */
    fun mpdUrlOf(url: String): String? {
        val host = mpdHost ?: return null
        if (signParams.isEmpty()) return null
        val layers = mutableListOf<okhttp3.HttpUrl>()
        var u = url
        for (i in 0 until 4) {
            val h = u.toHttpUrlOrNull() ?: break
            layers += h
            u = h.queryParameter("url")?.takeIf { it.startsWith("http") } ?: break
        }
        val target = layers.lastOrNull() ?: return null
        if (target.host != host || !DASH_FOLDER.containsMatchIn(target.encodedPath)) return null
        val from = layers.asReversed().firstOrNull { l -> signParams.all { l.queryParameter(it) != null } } ?: return null
        val q = signParams.joinToString("&") { "$it=" + java.net.URLEncoder.encode(from.queryParameter(it)!!, "UTF-8").replace("+", "%20").replace("%7E", "~") }
        return "https://$host" + target.encodedPath.substringBeforeLast('/') + "/index.mpd" + "?" + q
    }

    companion object {
        private val SUBTITLE_WORDS = Regex("""\bsub(s|bed|titles?)?$""", RegexOption.IGNORE_CASE)
        private val NO_LANGUAGE_CODE = Regex("^(und|unk|mul|zxx)$", RegexOption.IGNORE_CASE)
        private val DASH_FOLDER = Regex("^/dash/[^/]+/")
        private val REPRESENTATION = Regex("""<Representation\b[^>]*>""")

        /** "[4] Telugu", "1. English", "Hindi (Original)" -> "Telugu", "English", "Hindi". */
        fun cleanName(name: String?): String =
            (name ?: "").replace(Regex("""^\s*(\[\d+]|\d+[.)])\s*"""), "").replace(Regex("""\s*\(.*\)\s*$"""), "").trim()

        /** The one audio AdaptationSet `lang`, lower case, or null (none or several). */
        fun mpdAudioLang(text: String): String? =
            Regex("""<AdaptationSet\b[^>]*>""").findAll(text).map { it.value }
                .filter { Regex("""contentType="audio"|mimeType="audio/""").containsMatchIn(it) }
                .mapNotNull { Regex("""\slang="([^"]*)"""").find(it)?.groupValues?.get(1)?.trim()?.lowercase()?.takeIf(String::isNotEmpty) }
                .toSet().singleOrNull()

        private fun attr(tag: String, name: String) = Regex("""\s$name="([^"]*)"""").find(tag)?.groupValues?.get(1)

        /** A 200 MPD body: alive with a Representation; video heights are levels; audio lang is evidence. */
        fun mpdInfo(text: String): Evidence {
            val reps = REPRESENTATION.findAll(text).map { it.value }.toList()
            if (reps.isEmpty()) return Evidence(false, error = "no Representation")
            val video = reps.filter { attr(it, "height") != null }
            val levels = video.mapNotNull { r ->
                val h = attr(r, "height")?.toIntOrNull() ?: return@mapNotNull null
                Level(height = h, quality = "${h}p", bandwidth = attr(r, "bandwidth")?.toLongOrNull() ?: 0, codecs = attr(r, "codecs"))
            }
            val codecs = (video + reps.filter { it !in video }).mapNotNull { attr(it, "codecs") }.distinct().joinToString(",").ifEmpty { null }
            val total = Regex("""<MPD\b[^>]*>""").find(text)?.value?.let { attr(it, "mediaPresentationDuration") }
            return Evidence(true, lang = mpdAudioLang(text), levels = levels, codecs = codecs,
                durationSec = com.chitram.app.player.MpdHls.isoSeconds(total)?.takeIf { it > 0 })
        }

        private val LISTED_HEIGHT = Regex("\\b(2160|1440|1080|720|480|360)p\\b", RegexOption.IGNORE_CASE)
        /** The height a listed quality names ("1080p"), else 0. */
        fun listedHeight(quality: String?): Int = LISTED_HEIGHT.find(quality.orEmpty())?.groupValues?.get(1)?.toIntOrNull() ?: 0
    }
}
