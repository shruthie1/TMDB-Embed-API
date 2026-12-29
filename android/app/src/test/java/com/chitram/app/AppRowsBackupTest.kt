package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.StartRace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * app-rows-1 (2026-12-29), the open gaps of app-dedupe-2:
 * 1. A device row's VM backup is tried on every failure path (error, no frame, no answer,
 *    refused segment), never the same file again where that only repeats the wait.
 * 2. Cast sends the VM backup's cast-ready url when the device row leads.
 * 3. A server row with no serverLabel is compared by its record label, so it does not show twice.
 */
class AppRowsBackupTest {
    @Before fun shipped() = com.chitram.app.engine.EngineRecords.use(null)

    private fun row(
        id: String, provider: String, label: String, device: Boolean, serverLabel: String? = null,
        url: String = "https://$id.example/$id/master.m3u8", langs: List<String> = listOf("Telugu"),
    ) = Source(id, provider, label, url, false, "1080p", emptyList(), langs, false, false, emptyList(), null, null, false,
        onDevice = if (device) provider else null, audioLanguages = langs, serverLabel = serverLabel)

    private fun vmSrc() = SourceText.app("player/PlayerVm.kt")
    private fun bodyOf(src: String, fn: String): String {
        val i = src.indexOf("private fun $fn(")
        assertTrue("no $fn in PlayerVm", i >= 0)
        val j = src.indexOf("\n    private fun ", i + 1).let { if (it < 0) src.length else it }
        return src.substring(i, j)
    }

    // ---- gap 3: a server row with no serverLabel ----

    @Test fun aServerRowWithNoServerLabelIsTheTwinOfItsDeviceRow() {
        val d = row("d", "castletv", "CastleTV", true, serverLabel = "CastleTV")
        val v = row("v", "castletv", "CastleTV 1080p [Telugu]", false)
        assertTrue(StartRace.sameForViewer(d, v))
        val lead = StartRace.deviceLeads(listOf(v), listOf(d))
        assertEquals(listOf("d"), (lead.vm + lead.device).map { it.id })
        assertEquals("v", lead.backups["d"]?.id)
    }

    @Test fun anotherServiceOfAHandOverServerStaysWhenTheServerRowHasNoLabel() {
        val d = row("d", "gdmirror", "GD mirror", true, serverLabel = "GD mirror / VidBolt")
        val v = row("v", "gdmirror", "GD mirror 1080p", false)
        assertFalse(StartRace.sameForViewer(d, v))
        val lead = StartRace.deviceLeads(listOf(v), listOf(d))
        assertEquals(setOf("d", "v"), (lead.vm + lead.device).map { it.id }.toSet())
    }

    @Test fun aDeviceRowWithNoServerLabelMatchesTheServerRowsRecordLabel() {
        val d = row("d", "castletv", "CastleTV Telugu", true)
        val v = row("v", "castletv", "CastleTV 1080p", false, serverLabel = "CastleTV")
        assertTrue(StartRace.sameForViewer(d, v))
    }

    // ---- gap 1: the backup on every failure path ----

    @Test fun backupForGivesTheBackupOnce() {
        val d = row("d", "castletv", "CastleTV", true, serverLabel = "CastleTV")
        val v = row("v", "castletv", "CastleTV", false, serverLabel = "CastleTV")
        val backups = mapOf("d" to v)
        assertEquals("v", StartRace.backupFor(d, backups, emptySet())?.id)
        assertNull("tried already", StartRace.backupFor(d, backups, setOf("v")))
        assertNull("outside the language trial", StartRace.backupFor(d, backups, emptySet()) { false })
        assertNull("a server row has no backup", StartRace.backupFor(v, mapOf("v" to d), emptySet()))
    }

    @Test fun theSameFileIsNeverPlayedAgainThroughOurServer() {
        val d = row("d", "castletv", "CastleTV", true, serverLabel = "CastleTV", url = "https://cdn.example/f/master.m3u8?sig=dev")
        val proxied = "https://vm.example/m3u8-proxy?url=" + java.net.URLEncoder.encode("https://cdn.example/f/master.m3u8?sig=vm", "UTF-8")
        val v = row("v", "castletv", "CastleTV", false, serverLabel = "CastleTV", url = proxied)
        assertTrue(StartRace.sameFile(d, v))
        assertNull(StartRace.backupFor(d, mapOf("d" to v), emptySet()))
        // The same after a player error (R4): the device asks the source again, never our server.
        val err = bodyOf(vmSrc(), "handleError")
        assertTrue(err.indexOf("toBackup(") in 0 until err.indexOf("reresolve(cur, pos,"))
    }

    @Test fun everyFailurePathOfADeviceRowTriesItsBackup() {
        val src = vmSrc()
        assertTrue("judgeDead", bodyOf(src, "judgeDead").contains("toBackup("))
        assertTrue("onSegmentRefused", bodyOf(src, "onSegmentRefused").contains("toBackup("))
        assertTrue("handleError", bodyOf(src, "handleError").contains("toBackup("))
    }

    @Test fun aPlayedBackupEndsTheDeviceSideAndKeepsAHandPick() {
        val body = bodyOf(vmSrc(), "toBackup")
        // A failed backup goes to the next row, not back to the device row that failed (no loop between twins).
        assertTrue(body.contains("twinTried += s.provider.lowercase()"))
        // A hand-picked device row whose backup fails goes back to the row before (backFromPick).
        assertTrue(body.contains("if (manualPickId == s.id) manualPickId = b.id"))
    }

    // ---- gap 2: cast ----

    @Test fun castSendsTheBackupOfALeadingDeviceRow() {
        val d = row("d", "castletv", "CastleTV", true, serverLabel = "CastleTV")
        val v = row("v", "castletv", "CastleTV", false, serverLabel = "CastleTV")
        val o = row("o", "vidrock", "VidRock", false)
        val (list, now) = StartRace.castRows(listOf(d, o), d, mapOf("d" to v))
        assertEquals("v", now.id)
        assertEquals(listOf("v", "o"), list.map { it.id })
        // No backup: the device row as before (the phone's LAN proxy).
        assertEquals("d", StartRace.castRows(listOf(d), d, emptyMap()).second.id)
    }

    @Test fun castSpecUsesCastRows() {
        val src = vmSrc()
        val i = src.indexOf("suspend fun castSpec()")
        assertTrue(src.substring(i, src.indexOf("\n    }", i)).contains("StartRace.castRows(sources, playing, backups)"))
    }
}
