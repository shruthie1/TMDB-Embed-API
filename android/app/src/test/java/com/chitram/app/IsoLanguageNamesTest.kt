package com.chitram.app

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.Tracks
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.engine.Grammar
import com.chitram.app.player.PlayerVm
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File

/**
 * HubCloud 656908 (2026-12-27): a track tagged `bho`. The server's canonicalLanguage now names
 * every ISO code the JVM names (utils/streamSchema.js isoLanguageName, test/isoLanguageNames.test.js).
 * The engine's Grammar.canonicalLanguage is its port and must say the same, through the one
 * code-to-name function the app has (Ranking.isoLanguageName, JVM Locale names).
 * test/fixtures/jvmLanguageNames.json: the 386 codes and names both sides read.
 */
class IsoLanguageNamesTest {
    private val names: Map<String, String?> by lazy {
        val f = listOf(File("../test/fixtures/jvmLanguageNames.json"), File("../../test/fixtures/jvmLanguageNames.json")).first { it.isFile }
        Json.parseToJsonElement(f.readText()).jsonObject.mapValues { (_, v) -> if (v is JsonNull) null else v.jsonPrimitive.content }
    }

    /** ISO 639-2 collective codes and Bihari's bh, plus the special codes: the server's test/isoLanguageNames.test.js lists. */
    private val collective = listOf("afa", "alg", "apa", "art", "ath", "aus", "bad", "bai", "bat", "ber", "bh", "bih", "bnt", "btk", "cai", "cau", "cel",
        "cmc", "cpe", "cpf", "cpp", "crp", "cus", "day", "dra", "fiu", "gem", "him", "ijo", "inc", "ine", "ira", "iro", "kar", "khi", "kro",
        "map", "mkh", "mno", "mun", "myn", "nah", "nai", "nic", "nub", "oto", "paa", "phi", "pra", "roa", "sai", "sal", "sem", "sgn", "sio",
        "sit", "sla", "smi", "son", "ssa", "tai", "tup", "tut", "wak", "wen", "ypk", "znd")
    private val special = listOf("mis", "mul", "und", "zxx", "qaa", "qtz")

    /** The server's isoLanguageName: the fixture's name, none for a code that is not one language. */
    private fun serverIso(code: String): String? = if (code in collective || code in special) null else names[code]
    /** The server's canonicalLanguage on [code]: known, else ISO name, else title-cased. */
    private fun server(code: String): String = Grammar.knownLanguage(code) ?: serverIso(code) ?: (code.substring(0, 1).uppercase() + code.substring(1))

    @Test fun everyIsoCodeGetsTheServersName() {
        assertEquals(386, names.size)
        val diffs = names.keys.filter { Grammar.canonicalLanguage(it) != server(it) }.map { "$it: ${Grammar.canonicalLanguage(it)} vs ${server(it)}" }
        assertEquals(emptyList<String>(), diffs)
    }

    @Test fun theOneCodeToNameFunctionMatchesTheFixture() {
        // twi: the JVM's 3-letter map lacks it; the server pins Twi, the app falls back to title case: also "Twi".
        val diffs = names.keys.filter { Ranking.isoLanguageName(it) != serverIso(it) }.map { "$it: ${Ranking.isoLanguageName(it)} vs ${serverIso(it)}" }
        assertEquals(emptyList<String>(), diffs)
    }

    /** A family or special code is no audio language (76c71ec behaviour), on both sides. */
    @Test fun collectiveAndSpecialCodesGetNoName() {
        for (c in collective + special) {
            assertNull(c, Ranking.isoLanguageName(c))
            for (v in listOf(c, c.uppercase(), "$c-IN")) {
                assertNull(v, Ranking.tagLanguage(v))
                val k = v.lowercase()
                assertEquals(v, if (k in listOf("und", "mul", "zxx")) null else k.substring(0, 1).uppercase() + k.substring(1), Grammar.canonicalLanguage(v))
            }
        }
        assertEquals((collective.filter { it.length == 3 } + special.take(4)).sorted(), Ranking.NOT_ONE_LANGUAGE.sorted())
        assertEquals("Bhojpuri", Ranking.tagLanguage("bho"))
    }

    @Test fun bhojpuriInAnyCaseOrWithARegionAndUnknownCodesStayVisible() {
        for (v in listOf("bho", "BHO", "Bho", "bho-IN", "bho_IN")) assertEquals(v, "Bhojpuri", Grammar.canonicalLanguage(v))
        assertEquals("Xqz", Grammar.canonicalLanguage("xqz"))
        assertEquals("Qaa", Grammar.canonicalLanguage("qaa"))
        for (v in listOf("und", "mul", "zxx")) assertNull(Grammar.canonicalLanguage(v))
        for (v in listOf("te", "tel", "tel-IN", "TELUGU")) assertEquals("Telugu", Grammar.canonicalLanguage(v))
        assertEquals("Chinese", Grammar.canonicalLanguage("zh"))
        assertEquals("Portuguese", Grammar.canonicalLanguage("pt-BR"))
    }

    @Test fun freeTextWordsAreNeverALanguage() {
        // Label, hint and file-name paths use knownLanguage / trackNameLanguage, which stay narrow.
        for (w in listOf("no", "so", "is", "it", "my", "am", "No", "IS")) {
            assertNull(w, Grammar.knownLanguage(w))
            assertNull(w, Ranking.trackNameLanguage("Movie $w 2024"))
        }
        assertNull(Ranking.trackNameLanguage("it is my film"))
    }

    @Test fun tagOnlyRowMenuCountsABhojpuriTagAsTagged() {
        val row = Source(id = "hub", provider = "hubcloud", label = "hubcloud", url = "https://h.test/range/m.js", progressive = false, quality = "1080p",
            levels = emptyList(), languages = listOf("Telugu", "Bhojpuri"), selectableAudio = true, hybrid = false, subtitles = emptyList(),
            videoCodec = null, codecString = null, unsupported = false, audioTagsOnly = true)
        val f = Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage("bho").build()
        val tracks = listOf(Tracks.Group(TrackGroup("a", f), false, intArrayOf(C.FORMAT_HANDLED), booleanArrayOf(true)))
        val item = PlayerVm.audioMenu(tracks, listOf(row), row, unnamed = null, curLang = "Bhojpuri").first { it.key.startsWith("trk:") }
        assertEquals("Bhojpuri", item.label)
        // Was "Language untagged": only a two-letter code counted as a tag.
        assertEquals("", item.detail)
    }
}
