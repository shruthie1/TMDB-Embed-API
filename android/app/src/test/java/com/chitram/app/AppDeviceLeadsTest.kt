package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.data.SubtitleRef
import com.chitram.app.player.StartRace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * R1/R3 (app-dedupe-2, 2026-12-29): rows of both sides at one time. A true twin shows the device
 * row (richer facts of the two) and keeps the VM row as its backup; anything else shows both.
 * Servers with record `resolveOn: device` (NetMirror, Mapple, VaPlayer) keep splitTwins exactly.
 */
class AppDeviceLeadsTest {
    @Before fun shipped() = com.chitram.app.engine.EngineRecords.use(null)

    private fun row(
        id: String, provider: String, label: String, langs: List<String>, device: Boolean,
        url: String = "https://$id.example/$id/master.m3u8", quality: String = "1080p", subs: List<SubtitleRef> = emptyList(),
    ) = Source(id, provider, label, url, false, quality, emptyList(), langs, false, false, subs, null, null, false,
        onDevice = if (device) provider else null, audioLanguages = langs)

    /** The first list as PlayerVm builds it (resolve, applyRefresh); by reflection so it also runs on the code before. */
    @Suppress("UNCHECKED_CAST")
    private fun firstList(vm: List<Source>, device: List<Source>): List<Source> {
        val vmSrc = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        if (vmSrc.contains("StartRace.deviceLeads(backend, first.device")) {
            val m = StartRace.Companion::class.java.methods.first { it.name == "deviceLeads" && !it.isSynthetic }
            val args = arrayOf<Any?>(vm, device, false, null, emptySet<String>()).copyOf(m.parameterCount)
            val l = m.invoke(StartRace.Companion, *args)!!
            val lv = l.javaClass.getMethod("getVm").invoke(l) as List<Source>
            val ld = l.javaClass.getMethod("getDevice").invoke(l) as List<Source>
            return Ranking.merge(lv, ld, "Telugu")
        }
        val (shown, _) = StartRace.splitTwins(vm, device)
        return Ranking.merge(vm, shown, "Telugu")
    }

    @Test fun aTrueTwinShowsTheDeviceRow() {
        val d = row("d", "CastleTV", "CastleTV", listOf("Telugu"), true)
        val v = row("v", "CastleTV", "CastleTV", listOf("Telugu"), false)
        assertEquals(listOf("d"), firstList(listOf(v), listOf(d)).map { it.id })
    }

    @Test fun aRowThatIsNotATwinShowsBoth() {
        val d = row("d", "gdmirror", "GD mirror / VidBolt", listOf("Telugu"), true)
        val d2 = row("d2", "gdmirror", "GD mirror / VidBolt", listOf("Telugu"), true, quality = "480p")
        val v = row("v", "gdmirror", "GD mirror / Vidrift", listOf("Telugu"), false)
        assertEquals(setOf("d", "d2", "v"), firstList(listOf(v), listOf(d, d2)).map { it.id }.toSet())
    }

    /** Leo (streams-949229-full): rows shown and the side each came from, VM answered first, device rows ready. */
    @Test fun leoRowsBySide() {
        val codecs = CodecSupport { _, _ -> true }
        val vm = Ranking.fromResponse(Api.json.decodeFromString(StreamsResponse.serializer(), Fixtures.read("lists/streams-949229-full.json")), "Telugu", codecs)
        val onPhone = setOf("gdmirror", "multimovies", "castletv", "vidrock", "showsst")
        fun asDevice(s: Source, i: Int, moved: Boolean) = s.copy(id = "device-$i", url = (s.directUrl ?: s.url).let { if (moved) it.replace("://", "://moved.") else it },
            headers = s.directHeaders, directUrl = null, directHeaders = emptyMap(), onDevice = s.provider.lowercase())
        val phone = vm.filter { it.provider.lowercase() in onPhone }
        fun line(name: String, device: List<Source>): String {
            val l = firstList(vm, device)
            return "$name shown=${l.size} device=${l.count { it.onDevice != null }} vm=${l.count { it.onDevice == null }}"
        }
        val all = phone.mapIndexed { i, s -> asDevice(s, i, false) }
        val moved = phone.mapIndexed { i, s -> asDevice(s, i, true) }
        val first = phone.groupBy { it.provider.lowercase() }.values.map { it.first() }.mapIndexed { i, s -> asDevice(s, i, false) }
        println("leo-side " + line("allSameFile", all))
        println("leo-side " + line("allMoved", moved))
        println("leo-side " + line("firstRowEach", first))
        val l = firstList(vm, all)
        assertEquals(vm.size, l.size)
        assertEquals(phone.size, l.count { it.onDevice != null })
    }

    // ---- new API below (cut for the run on the code before) ----
    @Test fun theVmTwinIsTheDeviceRowsBackup() {
        val d = row("d", "CastleTV", "CastleTV", listOf("Telugu"), true)
        val v = row("v", "CastleTV", "CastleTV", listOf("Telugu"), false)
        val l = StartRace.deviceLeads(listOf(v), listOf(d))
        assertEquals(mapOf("d" to v), l.backups)
        assertTrue(l.vm.isEmpty())
        // Late VM rows (joinVm) and the ?full=1 answer keep it as a backup too.
        assertEquals(mapOf("d" to v), StartRace.dropVmDupes(listOf(d), listOf(v)).backups)
        val (skip, more) = StartRace.fullTwins(listOf(d), listOf(v, row("w", "CastleTV", "CastleTV", listOf("Hindi"), false)))
        assertEquals(setOf(0), skip)
        assertEquals(mapOf("d" to v), more)
        // A failed device row plays its backup next (PlayerVm.toBackup).
        val err = SourceText.read("java/com/chitram/app/player/PlayerVm.kt").substringAfter("private fun handleError(").substringBefore("\n    }\n")
        assertTrue(err.contains("toBackup(cur, pos,"))
    }

    @Test fun theShownRowKeepsTheRicherFacts() {
        val file = "https://cdn.example/f/master.m3u8"
        val d = row("d", "CastleTV", "CastleTV", listOf("Telugu"), true, url = "$file?sig=1", quality = "Auto")
        val v = row("v", "CastleTV", "Leo 1080p", listOf("Telugu", "Tamil"), false, url = "$file?sig=2",
            subs = listOf(SubtitleRef("https://s.example/en.vtt", "English"))).copy(languageSource = "ts-pmt", durationSec = 600.0, lengthSuspect = true)
        val shown = StartRace.deviceLeads(listOf(v), listOf(d)).device.single()
        assertEquals("d", shown.id)
        assertEquals("$file?sig=1", shown.url)
        assertEquals(listOf("Telugu", "Tamil"), shown.languages)
        assertEquals("1080p", shown.quality)
        assertEquals(listOf("English"), shown.subtitles.map { it.lang })
        assertEquals(600.0, shown.durationSec!!, 0.0)
        assertTrue(shown.lengthSuspect)
    }

    /**
     * Device rows that land after the VM rows are on screen: the VM row playing (or picked) stays,
     * and its device twin waits behind it. A VM row not playing gives way (R3, AppOwnRowsWinTest).
     */
    @Test fun lateDeviceRowsNeverHideAPlayingRow() {
        val v = row("v", "CastleTV", "CastleTV", listOf("Telugu"), false)
        val d = row("d", "CastleTV", "CastleTV", listOf("Telugu"), true)
        val other = row("d2", "CastleTV", "CastleTV", listOf("Hindi"), true)
        val l = StartRace.deviceLeads(listOf(v), listOf(d, other), vmShown = true, keep = setOf("v"))
        assertEquals(listOf(v), l.vm)
        assertEquals(listOf("d2"), l.device.map { it.id })
        assertEquals(mapOf("castletv" to d), l.twins)
        val swapped = StartRace.deviceLeads(listOf(v), listOf(d, other), vmShown = true)
        assertTrue(swapped.vm.isEmpty())
        assertEquals(setOf("v"), swapped.replaced)
        assertEquals(mapOf("d" to v), swapped.backups)
        val join = SourceText.read("java/com/chitram/app/player/PlayerVm.kt").substringAfter("private suspend fun joinLate(").substringBefore("\n    }\n")
        assertTrue(join.contains("StartRace.lateDevice("))
    }

    @Test fun netmirrorMappleAndVaplayerRowsDoNotChange() {
        for (p in listOf("NetMirror", "mapple", "vaplayer")) {
            assertFalse(p, com.chitram.app.player.FailPolicy.hasDeviceTwin(p))
            val d = row("d-$p", p, p, listOf("Telugu"), true)
            val v = row("v-$p", p, p, listOf("Telugu"), false)
            val old = StartRace.splitTwins(listOf(v), listOf(d))
            val l = StartRace.deviceLeads(listOf(v), listOf(d))
            assertEquals(p, old.first, l.device)
            assertEquals(p, old.second, l.twins)
            assertEquals(p, listOf(v), l.vm)
            assertTrue(p, l.backups.isEmpty())
        }
    }


}
