package com.chitram.app

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.Tracks
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawStream
import com.chitram.app.player.PlayerVm
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/**
 * Bug 2026-12-21 (O.M 1384528, web): picking Hindi made the bar read "Default".
 * HubCloud carries every language twice (5.1 and stereo). The APK menu keeps one
 * row per language, so when media3 selects the second Hindi (stereo) track no row
 * was checked and the top chip fell back to the SAVED language (Telugu), naming a
 * language that was not playing. Rule 1: show what plays.
 * Fixtures are the web ones: the real track list and the real row.
 */
class AudioLabelTest {
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false; isLenient = true }
    private fun web(path: String) = listOf(File("../web/test/fixtures/$path"), File("../../web/test/fixtures/$path")).first { it.exists() }.readText()

    private val renditions = Json.parseToJsonElement(web("player-audio/om-hubcloud-tracks.json")).jsonObject["hlsAudioRenditions"]!!.jsonArray
        .map { it.jsonObject }
    private val formats = renditions.map {
        Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage(it["lang"]!!.jsonPrimitive.content)
            .setLabel(it["name"]!!.jsonPrimitive.content).setChannelCount(it["channels"]!!.jsonPrimitive.content.toInt()).build()
    }
    private val hubcloud = Json.parseToJsonElement(web("player-preview/om.json")).jsonObject["rows"]!!.jsonArray
        .map { json.decodeFromJsonElement<RawStream>(it) }
        .first { it.provider == "hubcloud" }
        .let { Ranking.toSource(it, 0, CodecSupport { _, _ -> true })!! }

    private fun index(lang: String, channels: Int) = renditions.indexOfFirst { it["lang"]!!.jsonPrimitive.content == lang && it["channels"]!!.jsonPrimitive.content == "$channels" }

    /** One group per rendition, or one group per language (5.1 + stereo; a group holds one language). */
    private fun layouts(selected: Int): List<List<Tracks.Group>> = listOf(
        formats.mapIndexed { i, f -> Tracks.Group(TrackGroup("a$i", f), false, intArrayOf(C.FORMAT_HANDLED), booleanArrayOf(i == selected)) },
        formats.indices.groupBy { formats[it].language }.values.map { idx ->
            Tracks.Group(TrackGroup("l${idx[0]}", *idx.map { formats[it] }.toTypedArray()), false, IntArray(idx.size) { C.FORMAT_HANDLED }, BooleanArray(idx.size) { idx[it] == selected })
        },
    )

    @Test fun fixtureCarriesEveryLanguageTwice() {
        assertEquals(10, formats.size)
        assertEquals(0, index("hi", 6))
        assertEquals(5, index("hi", 2))
    }

    @Test fun theCheckFollowsTheSelectedTrackWhicheverCopyPlays() {
        for ((lang, name) in listOf("hi" to "Hindi", "te" to "Telugu")) for (ch in listOf(6, 2)) for (tracks in layouts(index(lang, ch))) {
            val items = PlayerVm.audioMenu(tracks, listOf(hubcloud), hubcloud, unnamed = "Telugu", curLang = "Telugu")
            assertEquals("$lang $ch ch, ${tracks.size} groups", listOf(name), items.filter { it.selected }.map { it.label })
            assertEquals("one row per language", 1, items.count { it.label == name && it.group == PlayerVm.IN_STREAM })
        }
    }

    @Test fun chipNamesThePlayingLanguageThenThePickNeverTheSavedOne() {
        val hindi = PlayerVm.audioMenu(layouts(index("hi", 2))[0], listOf(hubcloud), hubcloud, unnamed = "Telugu", curLang = "Telugu")
        assertEquals("Hindi", PlayerVm.audioLabel(hindi, hubcloud, desired = "Telugu"))
        // Nothing selected yet (tracks not known): the viewer's pick, if the row carries it.
        assertEquals("Hindi", PlayerVm.audioLabel(emptyList(), hubcloud, desired = "Hindi"))
        // "Default" is never a language; a row with no languages and no tracks names none.
        val bare = hubcloud.copy(languages = emptyList())
        assertEquals(null, PlayerVm.audioLabel(listOf(com.chitram.app.player.MenuItem("cur", "Default", selected = true)), bare, desired = "Hindi"))
    }
}
