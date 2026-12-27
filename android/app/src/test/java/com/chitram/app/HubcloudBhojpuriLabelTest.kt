package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.resolve.AudioTrack
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * HubCloud 656908 (live 2026-12-27): the server row lists seven tagged languages, one of
 * them Bhojpuri (`bho`, ISO 639-2 only, no two-letter code). A tag-only row kept a tag only
 * when it had a two-letter code, so the row said six languages while the menu had seven.
 */
class HubcloudBhojpuriLabelTest {
    private val codecs = CodecSupport { _, _ -> null }
    private val langs = listOf("hi" to "Hindi", "en" to "English", "ta" to "Tamil", "te" to "Telugu", "kn" to "Kannada", "bho" to "Bho", "ml" to "Malayalam")

    @Test fun tagOnlyRowKeepsBhojpuri() {
        val audio = listOf(6, 2).flatMap { ch -> langs.map { (code, lang) ->
            val name = (if (lang == "Bho") "Bhojpuri" else lang) + if (ch == 6) " (5.1)" else ""
            """{"language":"$lang","name":"$name","tagged":true,"languageCode":"$code","uri":"https://h.test/range/$code$ch.jpg","channels":$ch}"""
        } }.joinToString(",")
        val json = """{"success":true,"streams":[{"url":"https://h.test/range/m.js","provider":"hubcloud","container":"hls","quality":"1080p","selectableAudio":true,"audioTagsOnly":true,
            "languages":${langs.joinToString(",", "[", "]") { "\"${it.second}\"" }},"audio":[$audio]}]}"""
        val row = Ranking.fromResponse(Json { ignoreUnknownKeys = true }.decodeFromString(StreamsResponse.serializer(), json), "Telugu", codecs).single()
        assertEquals(listOf("Hindi", "English", "Tamil", "Telugu", "Kannada", "Bhojpuri", "Malayalam"), row.languages)
        assertEquals("Bhojpuri", Ranking.playableAudioLanguages(row)[5])
    }

    @Test fun deviceTaggedRenditionKeepsBhojpuri() {
        assertEquals("Bhojpuri", AudioTrack("bho", "Bhojpuri (5.1)", isDefault = false, tagged = true).label)
        // Placeholders and codes the platform cannot name still say nothing.
        assertEquals(null, AudioTrack("und", "Telugu", isDefault = false, tagged = true).label)
        assertEquals(null, AudioTrack("qaa", "Telugu", isDefault = false, tagged = true).label)
    }
}
