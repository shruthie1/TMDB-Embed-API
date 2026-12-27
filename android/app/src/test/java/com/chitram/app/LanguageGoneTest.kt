package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawStream
import com.chitram.app.player.FailPolicy
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** "No Telugu server left" only when no Telugu-tagged and no untagged row is left to try. */
class LanguageGoneTest {
    private val codecs = CodecSupport { _, _ -> true }
    private fun row(p: String, vararg langs: String) = Ranking.toSource(RawStream(url = "https://fixture/$p.m3u8", provider = p, languages = langs.toList()), 0, codecs)!!

    @Test fun onlyAnotherLanguageLeftSaysTeluguIsGone() {
        val hindi = row("silverline", "Hindi")
        assertTrue(FailPolicy.languageGone(hindi, "Telugu", listOf(hindi, row("vidrock", "Tamil"))))
    }

    @Test fun anUntaggedRowLeftMayBeTelugu() {
        val hindi = row("silverline", "Hindi")
        assertFalse(FailPolicy.languageGone(hindi, "Telugu", listOf(hindi, row("castle"))))
    }

    @Test fun aTeluguRowLeftOrAnUntaggedPickSaysNothing() {
        val hindi = row("silverline", "Hindi")
        assertFalse(FailPolicy.languageGone(hindi, "Telugu", listOf(row("cineverse", "Telugu"))))
        assertFalse(FailPolicy.languageGone(row("castle"), "Telugu", emptyList()))
        assertFalse(FailPolicy.languageGone(row("cineverse", "Telugu"), "Telugu", emptyList()))
    }
}
