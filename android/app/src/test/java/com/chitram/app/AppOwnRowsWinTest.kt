package com.chitram.app

import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.SubtitleRef
import com.chitram.app.player.StartRace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * R3 (fix3-own, 2026-12-30): when the app's own resolver and our server both find the same
 * server, the app's stream wins and the server's stream is only its fallback. Live, app 1.2.118,
 * film 1322273: Silverline and Cineverse device rows landed after the server rows were on screen
 * and waited hidden behind them, so the plays went out with resolvePath=server.
 *
 * No shown row is removed or re-keyed (review A1-A3): the device row becomes the server row's own
 * stream (Lead.own) and is chosen when that row is opened (StartRace.ownView, PlayerVm.play).
 */
class AppOwnRowsWinTest {
    @Before fun shipped() = com.chitram.app.engine.EngineRecords.use(null)

    private fun row(
        id: String, provider: String, device: Boolean, url: String = "https://$id.example/$id/master.m3u8",
        langs: List<String> = listOf("Telugu"), quality: String = "1080p", subs: List<SubtitleRef> = emptyList(),
        headers: Map<String, String> = emptyMap(),
    ) = Source(id, provider, provider, url, false, quality, emptyList(), langs, false, false, subs, null, null, false,
        onDevice = if (device) provider else null, audioLanguages = langs, headers = headers)

    private val vmSrc by lazy { SourceText.read("java/com/chitram/app/player/PlayerVm.kt") }
    private fun body(start: String) = vmSrc.substringAfter(start).substringBefore("\n    }\n")

    /** PlayerVm.joinLate: the list after device rows land, and the Lead it keeps. */
    private fun joinLate(list: List<Source>, device: List<Source>): Pair<List<Source>, StartRace.Companion.Lead> {
        val lead = StartRace.deviceLeads(list.filter { it.onDevice == null }, device, vmShown = true)
        return Ranking.merge(list, lead.device, "Telugu") to lead
    }

    @Test fun serverFirstThenTheRowOpensOnTheDevice() {
        for (p in listOf("silverline", "cineverse")) {
            val v = row("v-$p", p, false, url = "https://cdn.example/$p/a.m3u8?sig=vm")
            val d = row("d-$p", p, true, url = "https://cdn.example/$p/a.m3u8?sig=own")
            val (list, lead) = joinLate(listOf(v, row("x", "castletv", false)), listOf(d))
            assertEquals(p, setOf("v-$p", "x"), list.map { it.id }.toSet())
            val opened = StartRace.ownView(list.first { it.id == "v-$p" }, lead.own, emptySet(), emptySet())
            assertNotNull(p, opened)
            assertEquals(p, "v-$p", opened!!.id) // the row on screen is the row playing
            assertEquals(p, "device", if (opened.onDevice != null) "device" else "server") // resolvePath
            assertEquals(p, d.url, opened.url)
        }
        assertTrue(body("private suspend fun joinLate(").contains("ownFor = ownFor + lead.own"))
        val play = body("    fun play(row: Source,")
        assertTrue(play.contains("val row = ownOf(opened)"))
        assertTrue(play.contains("backups = backups + (o.id to opened)"))
    }

    @Test fun theFocusedRowStaysInTheListWhenItsTwinLands() {
        val v = row("v", "silverline", false)
        val d = row("d", "silverline", true)
        val (list, lead) = joinLate(listOf(v), listOf(d))
        assertEquals(listOf("v"), list.map { it.id })
        assertEquals(listOf(v), lead.vm)
        assertTrue(lead.device.isEmpty())
    }

    @Test fun aTapJustAfterTheTwinLandsPlaysTheOwnStream() {
        val v = row("v", "silverline", false)
        val d = row("d", "silverline", true)
        val (list, lead) = joinLate(listOf(v), listOf(d))
        val opened = StartRace.ownView(list.single(), lead.own, emptySet(), emptySet())
        assertEquals(d.url, opened?.url)
        assertEquals("v", opened?.id)
    }

    /** No cross-thread read: the merge lambda reads only its list and rows; the twin map is set after, on the caller. */
    @Test fun aTwinThatLandsBetweenComputeAndApplyChangesNoRowThatStarted() {
        val join = body("private suspend fun joinLate(")
        val lambda = join.substringAfter("joinSources(r) { list ->").substringBefore("} ?: return")
        assertFalse(lambda.contains("current"))
        assertFalse(lambda.contains("manualPickId"))
        assertFalse(join.contains("play("))
        // A row already open (current, already the own stream) is never re-opened by ownView.
        val v = row("v", "silverline", false)
        val d = row("d", "silverline", true)
        val opened = StartRace.ownView(v, mapOf("v" to d), emptySet(), emptySet())!!
        assertNull(StartRace.ownView(opened, mapOf("v" to d), emptySet(), emptySet()))
    }

    @Test fun theHedgeProbesTheOwnStream() {
        assertTrue(body("private fun startHedge(").contains("val rows = probed.map { ownOf(it) ?: it }"))
        val v = row("v", "silverline", false)
        val d = row("d", "silverline", true)
        val probed = listOf(v).map { StartRace.ownView(it, mapOf("v" to d), emptySet(), emptySet()) ?: it }
        assertEquals(listOf("v"), probed.map { it.id })
        assertEquals(d.url, probed.single().url)
    }

    @Test fun aFailedOwnStreamTriesTheServerStreamThenNotTheDeviceAgain() {
        val v = row("v", "cineverse", false, url = "https://vm.example/p/master.m3u8")
        val d = row("d", "cineverse", true, url = "https://cdn.example/p/master.m3u8")
        val (_, lead) = joinLate(listOf(v), listOf(d))
        val opened = StartRace.ownView(v, lead.own, emptySet(), emptySet())!!
        val backups = mapOf(opened.id to v) // play() registers it
        assertEquals(v, StartRace.backupFor(opened, backups, tried = emptySet()))
        // toBackup marks the server's device side spent: the backup opens as the server stream.
        assertNull(StartRace.ownView(v, lead.own, tried = setOf("v"), twinTried = setOf("cineverse")))
    }

    @Test fun nothingIsLostInTheOwnStream() {
        val file = "https://cdn.example/f/master.m3u8"
        val h = mapOf("Referer" to "https://src.example/")
        val d = row("d", "silverline", true, url = "$file?sig=1", quality = "Auto", headers = h)
        val v = row("v", "silverline", false, url = "$file?sig=2", langs = listOf("Telugu", "Tamil"),
            subs = listOf(SubtitleRef("https://s.example/en.vtt", "English"))).copy(languageSource = "ts-pmt")
        val opened = StartRace.ownView(v, mapOf("v" to d), emptySet(), emptySet())!!
        assertEquals("v", opened.id)
        assertEquals("$file?sig=1", opened.url)
        assertEquals(listOf("Telugu", "Tamil"), opened.languages)
        assertEquals("1080p", opened.quality)
        assertEquals(listOf("English"), opened.subtitles.map { it.lang })
        assertEquals(h, opened.headers)
    }

    // ---- review A4 (ported from ZzReviewOwnRowsTest) ----

    @Test fun aSecondDeviceMirrorIsNeverLost() {
        val v = row("v", "silverline", false, url = "https://cdn.example/a/master.m3u8?sig=vm")
        val d1 = row("d1", "silverline", true, url = "https://cdn.example/a/master.m3u8?sig=own")
        val d2 = row("d2", "silverline", true, url = "https://mirror.example/b/master.m3u8")
        val (list, lead) = joinLate(listOf(v), listOf(d1, d2))
        assertEquals(setOf("v", "d2"), list.map { it.id }.toSet())
        assertEquals("d1", lead.own["v"]?.id)
    }

    @Test fun anOwnRowPairsWithItsOwnFile() {
        val v1 = row("v1", "silverline", false, url = "https://cdn.example/f1/master.m3u8?sig=vm")
        val v2 = row("v2", "silverline", false, url = "https://cdn.example/f2/master.m3u8?sig=vm")
        val d2 = row("d2", "silverline", true, url = "https://cdn.example/f2/master.m3u8?sig=own")
        val (list, lead) = joinLate(listOf(v1, v2), listOf(d2))
        assertEquals(listOf("v1", "v2"), list.map { it.id }.sorted())
        assertEquals(mapOf("v2" to "d2"), lead.own.mapValues { it.value.id })
        // The first answer pairs by file too: d2 replaces v2, v1 stays.
        val first = StartRace.deviceLeads(listOf(v1, v2), listOf(d2))
        assertEquals(listOf("v1"), first.vm.map { it.id })
        assertEquals("v2", first.backups["d2"]?.id)
    }

    // ---- review round 2: N1 dead tap, N2 re-resolve ----

    /** N1: a pick of v opened its own stream, which gave no answer (silentPicks[v] = the own view); the next tap must play. */
    @Test fun aSecondTapOnASilentOwnStreamPlays() {
        val v = row("v", "silverline", false, url = "https://vm.example/s/master.m3u8")
        val d = row("d", "silverline", true, url = "https://cdn.example/s/master.m3u8?sig=1")
        val list = listOf(v)
        val own = mapOf("v" to d)
        val dead = StartRace.ownView(v, own, emptySet(), emptySet())!!
        // f146556 took the resolver from the tapped row only: a server row has none, so the tap did nothing.
        assertNotNull(StartRace.repickName(v, dead))
        assertEquals(v, StartRace.ownServer(v, own, list))
        // The device gives the same dead target again: the server's own stream plays (the fallback).
        val same = StartRace.freshOwn(v, listOf(d.copy(id = "device-silverline")), list)
        assertTrue(com.chitram.app.player.FailPolicy.unchangedTarget(dead, same.pick!!))
        val choose = vmSrc.substringAfter("silentPicks[row.id]?.let { dead ->").take(60)
        assertTrue(choose.contains("if (repickFresh(row, dead, language)) return"))
        val repick = body("private fun repickFresh(")
        assertTrue(repick.contains("play(server, audioLanguage"))
        // A new device target plays as v's own stream, under v's id.
        val fresh = StartRace.freshOwn(v, listOf(d.copy(id = "device-silverline", url = "https://cdn.example/s/master.m3u8?sig=2")), list).pick!!
        assertEquals("v", fresh.id)
        assertTrue(fresh.onDevice != null)
    }

    /** N2: the own view failed, its server backup is the same file; the re-resolve plays the row that pairs with v. */
    @Test fun aReResolvedOwnStreamPlaysItsOwnFileUnderTheRowsId() {
        val v = row("v", "silverline", false, url = "https://cdn.example/a/master.m3u8?sig=vm")
        val v2 = row("v2", "silverline", false, url = "https://cdn.example/b/master.m3u8?sig=vm", quality = "720p")
        val list = listOf(v, v2)
        val own = mapOf("v" to row("d", "silverline", true, url = "https://cdn.example/a/master.m3u8?sig=1"))
        val playing = StartRace.ownView(v, own, emptySet(), emptySet())!!
        assertEquals(v, StartRace.ownServer(playing, own, list))
        // Fresh rows: another file ranked first, then v's file, then a mirror with no server row.
        val other = row("device-silverline-b", "silverline", true, url = "https://cdn.example/b/master.m3u8?sig=2", quality = "720p")
        val mine = row("device-silverline", "silverline", true, url = "https://cdn.example/a/master.m3u8?sig=2")
        val mirror = row("device-silverline-m", "silverline", true, url = "https://mirror.example/m/master.m3u8", langs = listOf("Hindi"))
        val f = StartRace.freshOwn(v, listOf(other, mine, mirror), list)
        assertEquals("v", f.pick!!.id)
        assertEquals(mine.url, f.pick!!.url)
        assertEquals(mapOf("v" to mine.id, "v2" to other.id), f.own.mapValues { it.value.id })
        assertEquals(listOf(mirror.id), f.add.map { it.id })
        val merged = Ranking.merge(list, f.add, "Telugu")
        assertEquals(setOf("v", "v2", mirror.id), merged.map { it.id }.toSet())
        // A device row already on the list (a failed server row's twin) still gets its fresh link, though it pairs with v2.
        val stale = other.copy(url = "https://cdn.example/b/master.m3u8?sig=old")
        val g = StartRace.freshOwn(v, listOf(other, mine, mirror), list + stale)
        assertEquals(listOf(other.id, mirror.id), g.add.map { it.id })
        assertEquals(other.url, Ranking.merge(list + stale, g.add, "Telugu").single { it.id == other.id }.url)
        val rr = body("private fun reresolve(")
        assertTrue(rr.contains("StartRace.freshOwn(server, rows, listNow, r.runtimeMin)"))
        assertTrue(rr.contains("val add = own?.add ?: rows"))
        assertTrue(rr.contains("ownFor = ownFor + it.own"))
    }
}
