package com.chitram.app

import com.chitram.app.player.OpenSubs
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Phone emulator, 2026-12-19: Baahubali 2 (tt4849438, 167 min) played with
 * "Then, 65 million years." and "He said he's an Alpha 5..." on screen.
 * OpenSubtitles lists 8 files named for Baahubali 2 (one tagged Telugu) that
 * hold Power Rangers (2017) text: about 1600 cues ending at 112 min. The good
 * files end at 155-163 min. The web rejects a file whose latest cue is short
 * of 88% of the runtime or that has under 20 cues (web/lib/subtitles.js
 * loadTrack); the APK handed every listed file to the player unchecked.
 */
class OpenSubsWrongFilmTest {
    private fun srt(cues: Int, lastMin: Int): String = buildString {
        for (i in 0 until cues) {
            val m = if (i == cues - 1) lastMin else (lastMin * i) / cues
            val ts = "%02d:%02d:10,000".format(m / 60, m % 60)
            append("${i + 1}\n$ts --> $ts\nline $i\n\n")
        }
    }

    private val json = """{"subtitles":[
      {"id":"6977092","url":"https://s/pr-tel","lang":"tel","subtitleFileName":"www.TamilMV.mx - Baahubali 2 (2017) Telugu DVD-Rip - 720p - x264 - Line Audi.srt","fpsMilli":24000},
      {"id":"6980384","url":"https://s/pr-eng","lang":"eng","subtitleFileName":"Baahubali 2 -The Conclusion.srt","fpsMilli":24000},
      {"id":"7053987","url":"https://s/good-eng","lang":"eng","subtitleFileName":"Baahubali.2.The.Conclusion.2017.BDRip.x264-ROVERS.srt","fpsMilli":23976},
      {"id":"6984334","url":"https://s/part-eng","lang":"eng","subtitleFileName":"Baahubali.2.The.Conclusion.2017.DVDSCR.English.srt","fpsMilli":24000}
    ]}"""

    private val files = mapOf(
        "https://s/pr-tel" to srt(1603, 112),
        "https://s/pr-eng" to srt(1605, 112),
        "https://s/good-eng" to srt(1531, 162),
        "https://s/part-eng" to srt(327, 21),
    )

    @Test fun fitsFilmMatchesTheWebRule() {
        assertFalse(OpenSubs.fitsFilm(srt(1603, 112), 167))  // Power Rangers under Baahubali 2
        assertTrue(OpenSubs.fitsFilm(srt(1531, 162), 167))
        assertTrue(OpenSubs.fitsFilm(srt(433, 155), 167))    // 155 >= 0.88 * 167 = 146.96
        assertFalse(OpenSubs.fitsFilm(srt(19, 160), 167))    // a song file, not a track
        assertTrue(OpenSubs.fitsFilm(srt(400, 60), null))    // no runtime: cue count only
    }

    @Test fun aWrongFilmFileNeverReachesThePlayer() = runBlocking {
        val t = OpenSubs.pickVerified(json, 167) { files[it] }
        assertEquals(listOf("https://s/good-eng"), t.map { it.url })
        assertEquals("en", t.single().lang)
    }

    @Test fun aFileThatCannotBeReadIsKept() = runBlocking {
        // Unknown is not wrong: a failed download keeps the listed order.
        val t = OpenSubs.pickVerified(json, 167) { null }
        assertEquals(4, t.size)
    }
}
