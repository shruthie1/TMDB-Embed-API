package com.chitram.app

import com.chitram.app.data.*
import com.chitram.app.ui.common.HomeRows
import com.chitram.app.ui.common.HomeVm
import com.chitram.app.ui.common.Row
import kotlinx.coroutines.*
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * A title belongs to the first row in PLAN order that has it, whatever order
 * the rows load in. Before the fix, sticky owners gave `top10` 0 titles when it
 * answered after the language and genre rows (Ramayana only in `hi`).
 * Fixture: real prod rows, default languages (docs/diagnostics/2026-12-19-home-missing-titles.md).
 */
class HomeDedupeRaceTest {
    private val ramayana = "movie:656908"
    private val fixture = Json.parseToJsonElement(listOf(
        File("../web/test/fixtures/home-rows-2026-12-19.json"), File("../../web/test/fixtures/home-rows-2026-12-19.json"),
    ).first { it.exists() }.readText()).jsonObject
    private val langs = fixture["langs"]!!.jsonArray.map { it.jsonPrimitive.content }
    private val raw: Map<String, List<Title>> = fixture["rows"]!!.jsonObject.mapValues { (_, keys) ->
        keys.jsonArray.map { val (type, id) = it.jsonPrimitive.content.split(':'); Title(id.toLong(), type) }
    }
    private val plan = HomeRows.plan(langs).map { it.copy(loading = false) }
    private val kinds = plan.filter { !it.personal && it.kind in raw }.map { it.kind }
    private fun keys(rows: List<Row>) = rows.filter { !it.personal }.associate { r -> r.kind to r.titles.map { it.key } }
    private val planned = keys(HomeRows.dedupe(plan, raw))

    @Test fun planOrderKeepsRamayanaInTop10() {
        assertEquals(27, planned["top10"]!!.size) // 3 of its 30 are in recent/series above it
        assertEquals(listOf("top10"), planned.filterValues { ramayana in it }.keys.toList())
    }

    @Test fun reverseArrivalEqualsPlanOrder() {
        val loaded = HashMap<String, List<Title>>()
        var out = emptyList<Row>()
        for (kind in kinds.reversed()) { loaded[kind] = raw.getValue(kind); out = HomeRows.dedupe(plan, loaded) }
        assertEquals(planned, keys(out))
    }

    /** The VM path: rows answer in reverse plan order, `top10` last. */
    @Test fun homeVmRowsArrivingInReverseOrderEqualPlanOrder() = runBlocking {
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val kind = request.requestUrl!!.encodedPath.substringAfterLast('/')
                val titles = raw[kind].orEmpty().joinToString(",") { """{"tmdbId":${it.tmdbId},"mediaType":"${it.mediaType}"}""" }
                val at = kinds.indexOf(kind)
                val delayMs = if (kind == "top10") 1500L else if (at < 0) 0L else (kinds.size - at) * 40L
                return MockResponse().setBody("""{"status":"success","titles":[$titles]}""")
                    .setBodyDelay(delayMs, TimeUnit.MILLISECONDS)
            }
        }
        server.start()
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val kv = MemoryKeyValue()
        val prefs = LanguagePrefs(kv).apply { save(langs) }
        val vm = HomeVm(Api(Api.buildClient(), server.url("").toString().trimEnd('/'), catalogHedgeMs = 0), prefs,
            ProgressStore(kv), MyListStore(kv), CatalogSnapshotStore(MemoryKeyValue()), scope)
        try {
            vm.load()
            withTimeout(15_000) { while (vm.rows.isEmpty() || vm.rows.filter { !it.personal }.any { it.loading }) delay(20) }
            val got = keys(vm.rows).filterKeys { it in planned }
            assertEquals(27, got["top10"]!!.size)
            assertEquals(listOf("top10"), got.filterValues { ramayana in it }.keys.toList())
            assertEquals(planned.filterKeys { it in got }, got)
        } finally { scope.cancel(); server.shutdown() }
    }
}
