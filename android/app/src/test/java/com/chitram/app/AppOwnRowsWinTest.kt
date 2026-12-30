package com.chitram.app

import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.SubtitleRef
import com.chitram.app.player.StartRace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * R3 (fix3-own, 2026-12-30): when the app's own resolver and our server both find the same
 * server, the app's row wins and the server's row is only its fallback. Live, app 1.2.118, film
 * 1322273: Silverline and Cineverse device rows landed after the server rows were on screen and
 * waited hidden behind them, so the plays went out with resolvePath=server.
 */
class AppOwnRowsWinTest {
    @Before fun shipped() = com.chitram.app.engine.EngineRecords.use(null)

    private fun row(
        id: String, provider: String, device: Boolean, url: String = "https://$id.example/$id/master.m3u8",
        langs: List<String> = listOf("Telugu"), quality: String = "1080p", subs: List<SubtitleRef> = emptyList(),
        headers: Map<String, String> = emptyMap(),
    ) = Source(id, provider, provider, url, false, quality, emptyList(), langs, false, false, subs, null, null, false,
        onDevice = if (device) provider else null, audioLanguages = langs, headers = headers)

    /** What PlayerVm.joinLate does with device rows that land after the server rows are listed. */
    private fun joinLate(list: List<Source>, device: List<Source>, keep: Set<String>): Pair<List<Source>, StartRace.Companion.Lead> {
        val (base, lead) = StartRace.lateDevice(list, device, keep)
        return Ranking.merge(base, lead.device, "Telugu") to lead
    }

    @Test fun serverFirstThenOwnRowsWin() {
        for (p in listOf("silverline", "cineverse")) {
            val v = row("v-$p", p, false, url = "https://cdn.example/$p/a.m3u8?sig=vm")
            val d = row("d-$p", p, true, url = "https://cdn.example/$p/a.m3u8?sig=own")
            val other = row("x", "castletv", false)
            val (list, lead) = joinLate(listOf(v, other), listOf(d), keep = emptySet())
            assertEquals(p, setOf("d-$p", "x"), list.map { it.id }.toSet())
            assertEquals(p, "device", if (list.first { it.provider == p }.onDevice != null) "device" else "server")
            assertEquals(p, v, lead.backups["d-$p"])
        }
        val join = SourceText.read("java/com/chitram/app/player/PlayerVm.kt").substringAfter("private suspend fun joinLate(").substringBefore("\n    }\n")
        assertTrue(join.contains("StartRace.lateDevice("))
        assertTrue(join.contains("backups = lead.backups + backups"))
    }

    @Test fun aRowAlreadyPlayingIsNotSwapped() {
        val v = row("v", "silverline", false)
        val d = row("d", "silverline", true)
        val (list, lead) = joinLate(listOf(v), listOf(d), keep = setOf("v"))
        assertEquals(listOf("v"), list.map { it.id })
        assertEquals(mapOf("silverline" to d), lead.twins)
        assertTrue(lead.backups.isEmpty())
        val join = SourceText.read("java/com/chitram/app/player/PlayerVm.kt").substringAfter("private suspend fun joinLate(").substringBefore("\n    }\n")
        assertTrue(join.contains("setOfNotNull(current?.id, manualPickId)"))
    }

    @Test fun aFailedOwnRowStillTriesTheServerRow() {
        val v = row("v", "cineverse", false, url = "https://vm.example/p/master.m3u8")
        val d = row("d", "cineverse", true, url = "https://cdn.example/p/master.m3u8")
        val (_, lead) = joinLate(listOf(v), listOf(d), keep = emptySet())
        assertEquals(v, StartRace.backupFor(lead.device.single(), lead.backups, tried = emptySet()))
    }

    @Test fun nothingIsLostInTheSwap() {
        val file = "https://cdn.example/f/master.m3u8"
        val h = mapOf("Referer" to "https://src.example/")
        val d = row("d", "silverline", true, url = "$file?sig=1", quality = "Auto", headers = h)
        val v = row("v", "silverline", false, url = "$file?sig=2", langs = listOf("Telugu", "Tamil"),
            subs = listOf(SubtitleRef("https://s.example/en.vtt", "English"))).copy(languageSource = "ts-pmt")
        val (list, _) = joinLate(listOf(v), listOf(d), keep = emptySet())
        val shown = list.single()
        assertEquals("d", shown.id)
        assertEquals(listOf("Telugu", "Tamil"), shown.languages)
        assertEquals("1080p", shown.quality)
        assertEquals(listOf("English"), shown.subtitles.map { it.lang })
        assertEquals(h, shown.headers)
    }
}
