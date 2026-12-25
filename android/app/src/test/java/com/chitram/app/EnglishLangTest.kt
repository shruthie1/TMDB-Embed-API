package com.chitram.app

import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.player.AudioChoice
import com.chitram.app.ui.common.SettingsModel
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 2026-12-25: English is the sixth language, last (web lib/prefs.js PREF_LANGS).
 * A saved list of exactly the old five means "all", so it gains English once;
 * any other list stays. English in its default last place stays out of the
 * audio order (web audioLanguageOrder), so an Indian title starts as before.
 */
class EnglishLangTest {
    private val five = listOf("te", "ta", "hi", "ml", "kn")
    private val six = five + "en"

    @Test fun englishIsSixthAndLast() {
        assertEquals(six, LanguagePrefs.LANGS.map { it.code })
        assertEquals("English", LanguagePrefs.label("en"))
        val p = LanguagePrefs(MemoryKeyValue())
        p.seedDefault()
        assertEquals(six, p.langs())
        assertEquals("langs=te,ta,hi,ml,kn,en", p.query())
        assertEquals("Telugu", p.preferredAudio())
    }

    @Test fun oldFiveGainsEnglishOnceAndOtherListsStay() {
        val kv = MemoryKeyValue()
        kv.put(LanguagePrefs.KEY, "te,ta,hi,ml,kn") // saved by an older APK
        assertEquals(six, LanguagePrefs(kv).langs())
        assertEquals("te,ta,hi,ml,kn,en", kv.get(LanguagePrefs.KEY))
        // Chosen without English after the upgrade: stays without it.
        LanguagePrefs(kv).saveChosen(five)
        assertEquals(five, LanguagePrefs(kv).langs())
        for (list in listOf("te", "te,hi", "ta,te,hi,ml", "")) {
            val k = MemoryKeyValue()
            k.put(LanguagePrefs.KEY, list)
            assertEquals(list.split(',').filter { it.isNotEmpty() }, LanguagePrefs(k).langs())
        }
    }

    @Test fun settingsReadsAllSix() {
        val p = LanguagePrefs(MemoryKeyValue())
        p.seedDefault()
        assertEquals("Telugu, Tamil +4", SettingsModel.languagesValue(p))
    }

    @Test fun englishLastStaysOutOfTheAudioOrder() {
        val indian = listOf("Telugu", "Tamil", "Hindi", "Malayalam", "Kannada")
        assertEquals(indian, AudioChoice.order("Telugu", emptyList()))
        assertEquals(indian, AudioChoice.order("Telugu", six))
        assertEquals(listOf("Telugu"), AudioChoice.order("Telugu", listOf("te", "en")))
        assertEquals(listOf("English"), AudioChoice.order("English", listOf("en")))
        // Same as web: with any Indian language saved, English is left out wherever it sits.
        assertEquals(listOf("Telugu", "Hindi", "Malayalam", "Kannada", "Tamil"), AudioChoice.order(null, listOf("te", "hi", "ml", "kn", "en", "ta")))
        assertEquals(listOf("Telugu"), AudioChoice.order(null, listOf("en", "te")))
        val ta = LanguagePrefs(MemoryKeyValue()).also { it.save(listOf("ta", "en")) }
        assertEquals("Tamil", ta.preferredAudio())
    }
}
