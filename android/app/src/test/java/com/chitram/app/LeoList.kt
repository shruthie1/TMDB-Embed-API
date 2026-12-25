package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse

/** The Leo list as the TV had it. Shared by the measurement and the guard tests. */
object LeoList {
    val codecs = CodecSupport { _, _ -> true }
    /** VidBolt master languages, in master order (Fire TV log 12:13:09.045). */
    val MM_LANGS = listOf("Czech", "Danish", "German", "English", "Spanish", "Finnish", "French", "Hebrew", "Hindi", "Croatian",
        "Hungarian", "Indonesian", "Italian", "Japanese", "Korean", "Malay", "Norwegian Bokmål", "Dutch", "Polish", "Portuguese",
        "Romanian", "Swedish", "Tamil", "Telugu", "Thai", "Turkish", "Ukrainian", "Kannada", "Malayalam")

    fun more(name: String = "streams-949229-full.json"): StreamsResponse =
        Api.json.decodeFromString(StreamsResponse.serializer(), Fixtures.read("lists/$name"))

    /** On-device rows before the full answer: each server MultiMovies row as a device row with 29 languages, plus CastleTV, ShowsSt, InsertUnit. */
    fun shown(name: String = "streams-949229-full.json"): List<Source> {
        val rows = Ranking.fromResponse(more(name), "Telugu", codecs)
        var mm = 0
        val device = rows.mapIndexedNotNull { i, s ->
            val file = s.directUrl ?: s.url
            when {
                // The TV log shows 5 length merges per compute: 5 device rows are the same file as a full row, the rest are not.
                s.provider.equals("multimovies", true) -> s.copy(id = "device-mm-$i", url = if (mm++ < 5) file else "https://api.vidbolt.example/d/03/movies/29/949229/v/s$i/master.m3u8", directUrl = null, onDevice = "multimovies",
                    languages = MM_LANGS, audioLanguages = MM_LANGS, selectableAudio = true, durationSec = null, lengthSuspect = false)
                s.provider in setOf("CastleTV", "showsst", "insertunit") -> s.copy(id = "device-$i", url = file, directUrl = null, onDevice = s.provider)
                else -> null
            }
        }
        return Ranking.merge(device, emptyList(), "Telugu", "CastleTV")
    }

    /** [shown] after the ?full=1 answer joined (Ranking.mergeMoreLanguages). */
    fun merged(name: String = "streams-949229-full.json"): List<Source> = Ranking.mergeMoreLanguages(shown(name), more(name), "Telugu", codecs).first
}
