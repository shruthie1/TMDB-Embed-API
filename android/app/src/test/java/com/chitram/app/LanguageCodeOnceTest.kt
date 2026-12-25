package com.chitram.app

import com.chitram.app.data.Ranking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

/**
 * Fire TV 1.2.99 (2026-12-25, Leo 949229): Ranking.languageCode walked every ISO 639 code
 * (about 188), building a Locale and its English display name for each, on every call.
 * Ranking.toSource calls it for each language of each row, twice per ?full=1 merge.
 * The name -> code table is now built once; [legacy] is the 1.2.99 scan, word for word.
 */
class LanguageCodeOnceTest {
    private val iso3ToIso2: Map<String, String> = Locale.getISOLanguages().mapNotNull { code ->
        runCatching { Locale(code).isO3Language to code }.getOrNull()
    }.toMap()

    private fun codeName(code: String): String? {
        val iso2 = iso3ToIso2[code] ?: code
        val display = Locale(iso2).getDisplayLanguage(Locale.ENGLISH).let { if (it.equals("Bangla", true)) "Bengali" else it }
        return display.takeUnless { it.isBlank() || it.equals(iso2, true) || it.equals(code, true) }
    }

    private fun legacy(value: String?): String? {
        val name = Ranking.languageLabel(value) ?: return null
        return Locale.getISOLanguages().firstOrNull { codeName(it)?.equals(name, true) == true }
    }

    /** Every code, every English name in three casings, every string in the saved lists, and odd values. */
    private fun inputs(): List<String?> {
        val out = ArrayList<String?>()
        for (c in Locale.getISOLanguages()) {
            out += c; out += c.uppercase(); out += "$c-IN"; out += "${c}_in"
            iso3ToIso2.entries.firstOrNull { it.value == c }?.key?.let { out += it }
            codeName(c)?.let { out += it; out += it.uppercase(Locale.ROOT); out += it.lowercase(Locale.ROOT); out += " $it " }
        }
        val quoted = Regex("\"([^\"\\\\]{1,40})\"")
        for (name in listOf("streams-949229-full.json", "streams-800383.json", "streams-965489.json", "streams-857598.json")) {
            quoted.findAll(Fixtures.read("lists/$name")).forEach { out += it.groupValues[1] }
        }
        out += LeoList.MM_LANGS
        out += listOf(null, "", " ", "und", "mul", "zxx", "unknown", "Original", "Dual", "Telugu 5.1", "Telugu-Hindi", "pt-BR", "PT-br",
            "zh-Hant", "es-419", "Bangla", "bengali", "odia", "Oriya", "İngilizce", "TELUGU", "tel", "Tel-in", "Norwegian Bokmål", "NORWEGIAN BOKMÅL",
            "Volapük", "Audio", "Track 2", "Commentary", "eng-sub", "Hindi dubbed")
        return out.distinct()
    }

    @Test fun sameCodeAsTheScan() {
        val all = inputs()
        assertTrue("inputs ${all.size}", all.size > 1500)
        for (v in all) assertEquals("languageCode($v)", legacy(v), Ranking.languageCode(v))
    }

    /** One call no longer walks the ISO list: a known name costs a map lookup. */
    @Test fun knownNameIsALookup() {
        val mx: Any = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
        val alloc = Class.forName("com.sun.management.ThreadMXBean").getMethod("getThreadAllocatedBytes", Long::class.javaPrimitiveType)
        fun now(): Long = alloc.invoke(mx, Thread.currentThread().id) as Long
        repeat(50) { Ranking.languageCode("Telugu"); Ranking.languageCode("Dual") }
        val b0 = now()
        repeat(1000) { Ranking.languageCode("Telugu"); Ranking.languageCode("Dual") }
        val per = (now() - b0) / 2000
        // 1.2.99: Telugu 33,400 B and Dual 38,736 B per call on JDK 17.
        assertTrue("languageCode allocates $per B per call", per < 2_000)
    }
}
