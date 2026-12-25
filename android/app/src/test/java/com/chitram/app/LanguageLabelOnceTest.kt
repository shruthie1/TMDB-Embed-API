package com.chitram.app

import com.chitram.app.data.Ranking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

/**
 * Fire TV 1.2.99 (2026-12-25, Leo 949229): Ranking.languageLabel built a Set, a Matcher and,
 * for a code, a Locale and its display name on every call. Ranking.rank's comparator calls it
 * through tier -> sameLanguage for every language of both rows on every comparison; the 33
 * on-device MultiMovies rows carry 29 languages each. A value's label is now worked out once.
 * [legacy] is the 1.2.99 function, word for word.
 */
class LanguageLabelOnceTest {
    private val iso3ToIso2: Map<String, String> = Locale.getISOLanguages().mapNotNull { code ->
        runCatching { Locale(code).isO3Language to code }.getOrNull()
    }.toMap()
    private val knownNames: Map<String, String> = Locale.getISOLanguages().mapNotNull { code -> codeName(code)?.let { it.lowercase(Locale.ROOT) to it } }.toMap()
    private val aliases = mapOf("bengali" to "bn", "bangla" to "bn", "oriya" to "or", "odia" to "or")

    private fun codeName(code: String): String? {
        val iso2 = iso3ToIso2[code] ?: code
        val display = Locale(iso2).getDisplayLanguage(Locale.ENGLISH).let { if (it.equals("Bangla", true)) "Bengali" else it }
        return display.takeUnless { it.isBlank() || it.equals(iso2, true) || it.equals(code, true) }
    }
    private fun known(key: String): String? =
        (if (Regex("^[a-z]{2,3}$").matches(key)) codeName(key) else null) ?: knownNames[key] ?: aliases[key]?.let(::codeName)

    private fun legacy(value: String?): String? {
        val raw = value?.trim()?.takeIf(String::isNotEmpty) ?: return null
        val key = raw.lowercase(Locale.ROOT).replace('_', '-')
        if (key.substringBefore('-') in setOf("und", "mul", "zxx", "unknown")) return null
        if (key in setOf("pt-br")) return raw
        known(key)?.let { return it }
        val sep = key.indexOf('-')
        if (sep > 0 && Regex("^(?:[a-z]{2}|[a-z]{4}|\\d{3})$").matches(key.substring(sep + 1))) known(key.substring(0, sep))?.let { return it }
        return raw
    }

    private fun inputs(): List<String?> {
        val out = ArrayList<String?>()
        for (c in Locale.getISOLanguages()) {
            out += c; out += c.uppercase(); out += "$c-IN"; out += "${c}_in"; out += "$c-Hant"; out += "$c-419"; out += "$c-xyz"
            codeName(c)?.let { out += it; out += it.uppercase(Locale.ROOT); out += " $it " }
        }
        val quoted = Regex("\"([^\"\\\\]{1,40})\"")
        for (name in listOf("streams-949229-full.json", "streams-800383.json", "streams-965489.json", "streams-857598.json")) {
            quoted.findAll(Fixtures.read("lists/$name")).forEach { out += it.groupValues[1] }
        }
        out += LeoList.MM_LANGS
        out += listOf(null, "", " ", "und", "UND-x", "mul", "zxx", "unknown", "Original", "Dual", "Telugu 5.1", "Telugu-Hindi", "pt-BR", "PT_br",
            "Bangla", "odia", "Oriya", "TELUGU", "tel", "Tel-in", "Audio", "Track 2", "eng-sub", "Hindi dubbed")
        return out.distinct()
    }

    @Test fun sameLabelAsBefore() {
        val all = inputs()
        assertTrue("inputs ${all.size}", all.size > 2000)
        // Twice: the first call fills the table, the second reads it.
        repeat(2) { for (v in all) assertEquals("languageLabel($v)", legacy(v), Ranking.languageLabel(v)) }
        for (a in LeoList.MM_LANGS + listOf("te", "tel", "TEL-IN", "Dual", null)) for (b in listOf("Telugu", "te", "Hindi", "Dual", null))
            assertEquals("sameLanguage($a,$b)", legacy(a)?.lowercase(Locale.ROOT)?.replace('_', '-')?.let { x -> x == legacy(b)?.lowercase(Locale.ROOT)?.replace('_', '-') } ?: false,
                Ranking.sameLanguage(a, b))
    }

    /** The ranking comparator's language test no longer allocates per call. */
    @Test fun tierOfAWideRowIsCheap() {
        val mx: Any = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
        val alloc = Class.forName("com.sun.management.ThreadMXBean").getMethod("getThreadAllocatedBytes", Long::class.javaPrimitiveType)
        fun now(): Long = alloc.invoke(mx, Thread.currentThread().id) as Long
        val row = LeoList.shown().first { it.languages.size == LeoList.MM_LANGS.size }
        repeat(50) { Ranking.tier(row, "Telugu") }
        val b0 = now()
        repeat(1000) { Ranking.tier(row, "Telugu") }
        val per = (now() - b0) / 1000
        // 1.2.99: 29,272 B per call on JDK 17 (24 sameLanguage calls before Telugu).
        assertTrue("tier allocates $per B per call", per < 2_000)
    }
}
