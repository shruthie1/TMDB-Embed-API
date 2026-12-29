package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.GoodHosts
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/**
 * App 1.2.115 against the published 1.2.112, two gaps of the engine path:
 * - A. VidBolt (multimovies) and ShowSST ran 12 s on the app engine (no limits served). 1.2.112 gave each 15 s
 *   (MULTIMOVIES_BUDGET_MS, SHOWSST_BUDGET_MS). client.engineLimits now serves the app engine 15 s; our server
 *   keeps its own record.limits.
 * - B. ShowSST (a step-parts record: hosts.pairs, hosts.walk) kept its good host in GoodHosts but always asked
 *   its first listed host first. Now it asks the kept host first, as PhasedRun and CatalogueRun do.
 */
class App115FixesTest {
    @Before fun fresh() { PhasedRun.clearState(); GoodHosts.use(null) }
    @After fun clear() { PhasedRun.clearState(); GoodHosts.use(null) }

    private fun shipped(id: String): EngineRecord {
        val entry = com.chitram.app.data.ShippedEngineRecords.LIST.map { Json.parseToJsonElement(it).jsonObject }.first { (it["id"] as JsonPrimitive).content == id }
        return (SourceSpec.check(entry) as Checked.Ok).record
    }

    @Test fun `A VidBolt and ShowSST run 15 s on the app engine, as 1_2_112`() {
        val vb = shipped("multimovies")
        val sst = shipped("showsst")
        val served = AppServersReplay.record("multimovies")
        println("APP115-A multimovies=${vb.limits} showsst=${sst.limits} served multimovies=${served.limits}")
        assertEquals(15_000L, vb.limits.budgetMs)
        assertEquals("1.2.112 RESOLVE_STEP_MS", 12_000L, vb.limits.stepTimeoutMs)
        assertEquals(15_000L, sst.limits.budgetMs)
        assertEquals("the engine step it ran before, longer than 1.2.112's 5.5 s", 10_000L, sst.limits.stepTimeoutMs)
    }

    // ---- B. ShowSST asks its good host first ---------------------------------------------------------

    private val manifest = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://seg.example.net/a.ts\n#EXT-X-ENDLIST\n"
    private val answer = """{"source":{"url":"https://v.example.net/api?d=x","label":"Bloodstone","h":1012,"qualities":[],"manifest":${JsonPrimitive(manifest)}},"subtitles":[{"label":"Telugu","file":"https://s.example.net/te.vtt"}]}"""

    /** A fake ShowSST: every host but [dead] gives the answer; [asked] keeps the answer hosts in order. */
    private inner class Site(val dead: Set<String>) {
        val asked = CopyOnWriteArrayList<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val u = req.url
            fun ok(code: Int, body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
                .body(body.toResponseBody("application/json".toMediaType())).build()
            when {
                u.encodedPath == "/movie" -> { asked += u.host; if (u.host in dead) throw java.net.ConnectException("refused ${u.host}") else ok(200, answer) }
                else -> ok(404, "")
            }
        }.build()
    }

    private fun run(site: Site, rec: EngineRecord, id: Long): EngineResult = runBlocking {
        try { JsonSourceEngine(site.client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null })).resolve(rec, EngineTitle("movie", id)) }
        catch (e: Throwable) { EngineResult.Failed(null, false, null, "threw $e") }
    }
    private fun rows(r: EngineResult) = (r as? EngineResult.Rows)?.rows.orEmpty()

    @Test fun `B ShowSST asks the host that gave rows first, also after an app start`() {
        val rec = shipped("showsst")
        val first = Site(emptySet()).also { run(it, rec, 1) }.asked.first()
        PhasedRun.clearState()
        val kv = MemoryKeyValue()
        GoodHosts.use(kv)
        // The first listed host is dead: the walk finds rows on the next one and keeps it.
        val dead = Site(setOf(first))
        assertTrue("rows on the second host: ${dead.asked}", rows(run(dead, rec, 2)).isNotEmpty())
        val good = dead.asked.last()
        assertTrue("walked past $first: ${dead.asked}", good != first && dead.asked.first() == first)
        assertEquals("kept for the heal hint", "https://$good", GoodHosts.healed("showsst"))

        // The same process, next title: the good host first, the dead one not asked.
        val next = Site(setOf(first))
        assertTrue(rows(run(next, rec, 3)).isNotEmpty())
        // After an app start (process memory gone, the store kept): the same.
        PhasedRun.clearState(); GoodHosts.use(kv)
        val after = Site(setOf(first))
        assertTrue(rows(run(after, rec, 4)).isNotEmpty())
        // Without the store (the engine before this fix asked the same order every time): the dead host first.
        PhasedRun.clearState(); GoodHosts.use(null)
        val noStore = Site(setOf(first))
        run(noStore, rec, 5)
        println("APP115-B first=$first good=$good next=${next.asked} after start=${after.asked} no store=${noStore.asked}")
        assertEquals("next title asks the good host first", good, next.asked.first())
        assertEquals("next title asks the dead host no more", 0, next.asked.count { it == first })
        assertEquals("after a start the good host first", good, after.asked.first())
        assertEquals(0, after.asked.count { it == first })
        assertEquals("no store: the listed order", first, noStore.asked.first())

        // The first host answers again and wins when asked: the kept host is forgotten.
        PhasedRun.clearState(); GoodHosts.use(kv)
        GoodHosts.forget("showsst")
        assertTrue(rows(run(Site(emptySet()), rec, 6)).isNotEmpty())
        assertEquals("a win on the first host keeps nothing", null, GoodHosts.healed("showsst"))
    }
}
