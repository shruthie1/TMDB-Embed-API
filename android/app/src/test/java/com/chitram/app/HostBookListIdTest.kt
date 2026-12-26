package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.HealQuarantined
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.StepException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Client self-heal spec 2.9: a path fix resets the heal ledger; a path miss is not a dead host. */
class HostBookListIdTest {
    private var clock = 1_000_000L
    private val kv = MemoryKeyValue()
    private val book = HostBook(kv) { clock }
    private val hosts = listOf("https://mapple.fun")

    private suspend fun failWalk(pathsId: String, counts: Boolean = true) = runCatching {
        book.heal<Unit>("mapple", hosts, pathsId = pathsId) { HostBook.Probe.Dead(StepException("mapple session", 403, "x"), counts) }
    }

    @Test fun aPathChangeReleasesAQuarantine() = runBlocking {
        repeat(HostBook.QUARANTINE_AFTER) { i -> failWalk("a|b"); if (i < HostBook.QUARANTINE_AFTER - 1) clock += HostBook.healBackoffMs(HostBook.QUARANTINE_AFTER) + 1 }
        assertEquals(HostBook.QUARANTINE_AFTER, book.healFails("mapple"))
        assertTrue(failWalk("a|b").exceptionOrNull() is HealQuarantined)
        // A served or local repair changes the paths: a fresh ledger, the walk runs.
        var probed = 0
        book.heal("mapple", hosts, pathsId = "a2|b") { probed++; HostBook.Probe.Ok(Unit) }
        assertEquals(1, probed)
        assertEquals(0, book.healFails("mapple"))
    }

    @Test fun samePathsKeepTheLedger() = runBlocking {
        failWalk("a|b")
        assertEquals(1, book.healFails("mapple"))
        clock += HostBook.healBackoffMs(1) + 1
        failWalk("a|b")
        assertEquals(2, book.healFails("mapple"))
    }

    @Test fun emptyPathsIdKeepsTheOldListId() = runBlocking {
        // Ledgers written by 1.2.108 and earlier (no paths) still match for providers without paths.
        failWalk("")
        clock += HostBook.healBackoffMs(1) + 1
        failWalk("")
        assertEquals(2, book.healFails("mapple"))
    }

    @Test fun aPathMissOnALiveSiteIsNotCounted() = runBlocking {
        repeat(3) { failWalk("a|b", counts = false); clock += HostBook.healBackoffMs(6) }
        assertEquals(0, book.healFails("mapple"))
    }
}
