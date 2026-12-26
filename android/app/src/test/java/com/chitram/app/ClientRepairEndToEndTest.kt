package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.PathFailure
import com.chitram.app.resolve.RepairBook
import com.chitram.app.resolve.RepairRunner
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Client self-heal, end to end on the JVM: a device with the OLD mapple paths
 * (/api/ui/session, /api/encrypt) fails, finds the new ones in the site's scripts,
 * resolves with them, and builds the spec 3.1 report only after a proven play.
 */
class ClientRepairEndToEndTest {
    private val site = MappleRepairSite()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val noCodecs = CodecSupport { _, _ -> null }

    @Before fun start() { site.start() }
    @After fun stop() { scope.cancel(); site.stop() }

    private class Rig(val od: OnDeviceResolver, val book: RepairBook, val runner: RepairRunner, val failures: MutableList<PathFailure>, val kv: MemoryKeyValue)

    private fun rig(): Rig {
        val client = site.client()
        val kv = MemoryKeyValue()
        val hosts = HostBook(kv)
        val store = ResolveConfigStore(client, "https://vm.test" + ResolveConfigStore.PATH, kv)
        val book = RepairBook(kv)
        val mapple = MappleResolver(client, hosts, kv)
        lateinit var od: OnDeviceResolver
        od = OnDeviceResolver(null, store, mapple, VaplayerResolver(client, hosts) { null }, { _, _ -> null }, repairs = book)
        val runner = RepairRunner(scope, book, client, kv, config = { store.current() }, refreshConfig = { store.refresh() },
            onTrial = { od.repairReady(it) })
        // A player is open: the test runs the search by hand (runPending).
        runner.playerOpened()
        val failures = java.util.concurrent.CopyOnWriteArrayList<PathFailure>()
        mapple.onPathFailure = { f -> failures += f; runner.onPathFailure(f) }
        return Rig(od, book, runner, failures, kv)
    }

    @Test fun oldPathsRepairFromTheSiteScriptsAndReportOnlyAfterAProvenPlay() = runBlocking {
        val r = rig()
        // 1. The play with the old paths: no mapple row, one path failure, no added request.
        val first = r.od.resolveOne(OnDeviceResolver.MAPPLE, "movie", 579974, 0, 0, noCodecs)
        assertNull(first)
        assertEquals(1, site.count("/api/ui/session"))
        assertEquals(0, site.countPrefix("/_next/static/chunks/"))
        val f = r.failures.single()
        assertEquals("session", f.step); assertEquals("sessionPath", f.field); assertEquals(403, f.code)
        assertEquals("/api/ui/session", f.values["sessionPath"])
        // A path miss on a live site is not a failed host heal (spec 2.9).
        assertEquals(0, HostBook(r.kv).healFails("mapple"))

        // 2. The background search (first frame or player close).
        val before = site.seen.size
        val out = r.runner.runPending()
        val result = out.getValue("mapple")
        assertTrue(result, result.startsWith("trial"))
        val spent = site.seen.size - before
        assertTrue("requests $spent", spent <= 45)
        val repair = r.book.get("mapple")!!
        assertEquals(mapOf("sessionPath" to "/api/ui/bootstrap", "encryptPath" to "/api/media/prepare"), repair.fields)
        assertEquals(mapOf("sessionPath" to "/api/ui/session", "encryptPath" to "/api/encrypt"), repair.was)
        assertEquals("https://mapple.test", repair.host)
        assertEquals("45d933d0-2557-400e-bf1c-7e33cd3a11d2", repair.dpl)
        assertEquals(RepairBook.TRIAL, repair.state)
        assertTrue(site.count("/api/media/prepare") >= 1)

        // 3. The next play resolves with the trial repair; the row carries its id.
        val row = r.od.resolveOne(OnDeviceResolver.MAPPLE, "movie", 579974, 0, 0, noCodecs)
        assertNotNull(row)
        assertEquals(repair.id, row!!.repairId)
        assertTrue(row.url.endsWith("/master.m3u8"))
        assertTrue(row.languages.toString(), row.languages.first().equals("Telugu", true))
        // Still a trial: nothing to report yet.
        assertEquals(RepairBook.TRIAL, r.book.get("mapple")!!.state)
        assertEquals(false, r.book.get("mapple")!!.reported)

        // 4. confirmOk on that row (PlayerVm.reportRepair): proven, and the spec 3.1 event, once.
        val e: JsonObject = r.book.proven(row.repairId!!, 579974, report = true, eventId = "ev1", at = 1766731200000)!!
        assertEquals("heal", e["kind"]!!.jsonPrimitive.content)
        assertEquals("mapple", e["provider"]!!.jsonPrimitive.content)
        assertEquals("paths", e["field"]!!.jsonPrimitive.content)
        assertEquals("/api/ui/bootstrap", e["paths"]!!.jsonObject["sessionPath"]!!.jsonPrimitive.content)
        assertEquals("/api/media/prepare", e["paths"]!!.jsonObject["encryptPath"]!!.jsonPrimitive.content)
        assertEquals("/api/ui/session", e["was"]!!.jsonObject["sessionPath"]!!.jsonPrimitive.content)
        assertEquals("/api/encrypt", e["was"]!!.jsonObject["encryptPath"]!!.jsonPrimitive.content)
        assertEquals(579974L, e["proofTitle"]!!.jsonPrimitive.long)
        assertEquals(setOf("id", "at", "kind", "provider", "field", "paths", "was", "proofTitle"), e.keys)
        assertEquals(RepairBook.PROVEN, r.book.get("mapple")!!.state)
        assertNull("one report per repair", r.book.proven(row.repairId!!, 579974, report = true, eventId = "ev2", at = 1))
    }

    @Test fun servedFixDropsTheLocalRepair() = runBlocking {
        val r = rig()
        r.od.resolveOne(OnDeviceResolver.MAPPLE, "movie", 579974, 0, 0, noCodecs)
        assertTrue(r.runner.runPending().getValue("mapple").startsWith("trial"))
        // The server now serves the same values: the server owns it.
        site.served = """{"bases":["https://mapple.test"],"sessionPath":"/api/ui/bootstrap","encryptPath":"/api/media/prepare","fronts":["s12"]}"""
        val store = ResolveConfigStore(site.client(), "https://vm.test" + ResolveConfigStore.PATH, r.kv)
        store.refresh()
        val row = r.od.resolveOne(OnDeviceResolver.MAPPLE, "movie", 579974, 0, 0, noCodecs)
        // The rig's own store still has the old copy in memory; the book is checked against a fresh one.
        assertNull(r.book.active("mapple", MappleResolver.pathValues(store.current().mapple), "https://mapple.test", store.current().deviceRepair))
        assertNull(r.book.get("mapple"))
        assertNotNull(row)
    }

    @Test fun servedOffSwitchStopsAttempts() = runBlocking {
        site.deviceRepair = """{"enabled":false}"""
        val r = rig()
        r.od.resolveOne(OnDeviceResolver.MAPPLE, "movie", 579974, 0, 0, noCodecs)
        // Not armed at all: the served block said no.
        assertTrue(r.runner.runPending().isEmpty())
        assertEquals(0, site.countPrefix("/_next/static/chunks/"))
    }
}
