package com.chitram.app

import com.chitram.app.engine.EngineRecords
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File

/**
 * A record this app cannot run is skipped alone (review clients.md F5): the other
 * records stay, the skip is logged once, and it is not a provider failure.
 */
class EngineRecordsTest {
    private val dir = listOf(File("../test/fixtures/engine-shared"), File("../../test/fixtures/engine-shared")).first { it.isDirectory }
    private val records: List<JsonObject> = Json.parseToJsonElement(File(dir, "records.json").readText()).jsonObject
        .getValue("cases").jsonArray.map { it.jsonObject }
    private fun record(name: String) = records.first { it.getValue("name").jsonPrimitive.content == name }.getValue("record").jsonObject

    private val files = record("files-telugu-original-dub")   // fx-files
    private val master = record("master-tagged-audio")        // fx-master
    private val future = record("engine-99-skipped")          // fx-future, engine 99

    private val lines = ArrayList<String>()
    private lateinit var oldLog: (String) -> Unit

    @Before fun setUp() { oldLog = EngineRecords.log; EngineRecords.log = { lines.add(it) } }
    @After fun tearDown() { EngineRecords.use(null); EngineRecords.log = oldLog }

    private fun ids() = EngineRecords.device().map { it.id }
    private fun set(o: JsonObject, k: String, v: JsonElement) = JsonObject(o + (k to v))
    private fun setSource(o: JsonObject, k: String, v: JsonElement) = set(o, "source", JsonObject(o.getValue("source").jsonObject + (k to v)))

    @Test fun newerEngineRecordIsSkippedAloneAndLoggedOnce() {
        assertEquals(99, future.getValue("source").jsonObject.getValue("engine").jsonPrimitive.content.toInt())
        val list = JsonArray(listOf(files, future, master))
        EngineRecords.use(list)
        println("device=${ids()} skipped=${EngineRecords.skipped()} log=$lines")
        assertEquals(listOf("fx-files", "fx-master"), ids())
        assertEquals(mapOf("fx-future" to "needs engine 99, app has 3"), EngineRecords.skipped())
        assertEquals(listOf("[engine] skip fx-future: needs engine 99, app has 3"), lines)
        // The same document again (cached copy, refetch): no second log line.
        EngineRecords.use(list)
        assertEquals(listOf("fx-files", "fx-master"), ids())
        assertEquals(1, lines.size)
    }

    @Test fun invalidRecordIsSkippedAlone() {
        val bad = setSource(set(files, "id", JsonPrimitive("fx-bad")), "secrets", Json.parseToJsonElement("""{"k":"SOME_REF"}"""))
        EngineRecords.use(JsonArray(listOf(files, bad, master)))
        println("device=${ids()} skipped=${EngineRecords.skipped()} log=$lines")
        assertEquals(listOf("fx-files", "fx-master"), ids())
        assertEquals(setOf("fx-bad"), EngineRecords.skipped().keys)
        assertEquals("server only (secrets)", EngineRecords.skipped().getValue("fx-bad"))
        assertEquals(1, lines.size)
        assertEquals("[engine] skip fx-bad: server only (secrets)", lines[0])
    }

    @Test fun onlyDeviceRecordsThatAreOnForTheApk() {
        val server = set(set(files, "id", JsonPrimitive("fx-server")), "resolveOn", JsonPrimitive("server"))
        val off = set(set(files, "id", JsonPrimitive("fx-off")), "state", JsonPrimitive("off"))
        val noApk = set(set(files, "id", JsonPrimitive("fx-noapk")), "surfaces", Json.parseToJsonElement("""{"server":true,"apk":false}"""))
        val device = set(set(master, "id", JsonPrimitive("fx-device")), "resolveOn", JsonPrimitive("device"))
        val other = Json.parseToJsonElement("""{"id":"vidout","type":"embed-hls","resolveOn":"device"}""")
        EngineRecords.use(JsonArray(listOf(server, off, noApk, device, other, JsonPrimitive("junk"))))
        assertEquals(listOf("fx-device"), ids())
        assertEquals(emptyMap<String, String>(), EngineRecords.skipped())
        assertEquals(emptyList<String>(), lines)
    }

    @Test fun noServedRecordsMeansNothingRuns() {
        // No served list: the records the APK ships run (data/ShippedEngineRecords.kt).
        EngineRecords.use(null)
        assertTrue(ids().containsAll(listOf("vidrift", "vidout")))
        // A current served list with no json-source record: none runs on the device.
        val v = com.chitram.app.data.ShippedEngineRecords.VERSION
        EngineRecords.use(EngineRecords.providersOf("""{"version":$v,"providers":[{"id":"mapple","state":"on"}]}"""), v)
        assertEquals(emptyList<String>(), ids())
        assertEquals(null, EngineRecords.providersOf("not json"))
    }

    // ---- fingerprint (brief: an edited engine record clears the rows the app kept) ----------

    private fun cfg(providers: List<JsonElement>?, version: Int = 11): com.chitram.app.resolve.ResolveConfig {
        val doc = buildMap<String, JsonElement> {
            put("version", JsonPrimitive(version)); put("mapple", JsonObject(emptyMap()))
            if (providers != null) put("providers", JsonArray(providers))
        }
        return com.chitram.app.resolve.ResolveConfig.parse(JsonObject(doc).toString())
    }
    private val sourceOf = { o: JsonObject -> o.getValue("source").jsonObject }

    @Test fun anEditedEngineRecordChangesItsFingerprintOnly() {
        val edited = set(files, "source", JsonObject(sourceOf(files) + ("base" to JsonPrimitive("https://api2.example"))))
        val a = cfg(listOf(files, master))
        val b = cfg(listOf(edited, master))
        assertTrue("edit changes fx-files", a.fingerprint("fx-files") != b.fingerprint("fx-files"))
        assertEquals("same record, same fingerprint", a.fingerprint("fx-files"), cfg(listOf(files, master)).fingerprint("fx-files"))
        assertEquals("other record unchanged", a.fingerprint("fx-master"), b.fingerprint("fx-master"))
        // Turning the record's limits or checks also counts as an edit.
        val limits = set(files, "limits", JsonObject(mapOf("budgetMs" to JsonPrimitive(5000))))
        assertTrue(a.fingerprint("fx-files") != cfg(listOf(limits, master)).fingerprint("fx-files"))
        for (p in listOf("mapple", "vaplayer", "netmirror", "castletv", "multimovies", "vidout", "hubcloud", "showsst", "vidrift", "onetouchtv"))
            assertEquals(p, a.fingerprint(p), b.fingerprint(p))
    }

    /**
     * The engine record the app runs for an id is part of that id's fingerprint, so an edited record
     * clears the rows kept for it. With no `providers` list served, the record run is the shipped one.
     */
    @Test fun theRecordTheAppRunsIsInTheFingerprint() {
        // sha256("$provider|${enabled}|${route}|${served section text, or -}|engine:${record text}").
        fun hash(c: com.chitram.app.resolve.ResolveConfig, p: String, record: String?) = java.security.MessageDigest.getInstance("SHA-256")
            .digest("$p|${c.enabled(p)}|${c.routeTable.providers[p]?.apk}|${c.sections[p] ?: "-"}${record?.let { "|engine:$it" } ?: ""}".toByteArray())
            .joinToString("") { "%02x".format(it) }
        val shipped = cfg(null)
        // An id with no record: its served section text only ("{}" for mapple here, "-" when not served).
        assertEquals(hash(shipped, "mapple", null), shipped.fingerprint("mapple"))
        assertEquals(hash(shipped, "fx-files", null), shipped.fingerprint("fx-files"))
        // No providers served: the shipped records run, and the record's text joins the section.
        assertEquals(com.chitram.app.resolve.ResolveConfig.engineEntries(null, null), shipped.engineEntries)
        val entry = shipped.engineEntries.getValue("vidrift")
        assertEquals(hash(shipped, "vidrift", entry), shipped.fingerprint("vidrift"))
        assertTrue("the record counts", hash(shipped, "vidrift", null) != shipped.fingerprint("vidrift"))

        val vidrift = Json.parseToJsonElement(com.chitram.app.data.ShippedEngineRecords.LIST.first { "\"id\":\"vidrift\"" in it }).jsonObject
        // Served at a version newer than the shipped records, so the served record is the one run.
        val newer = com.chitram.app.data.ShippedEngineRecords.VERSION + 1
        // Direction 1: the shipped record served unchanged keeps the fingerprint, so kept rows stay.
        val served = cfg(listOf(vidrift), newer)
        assertEquals(shipped.fingerprint("vidrift"), served.fingerprint("vidrift"))
        // Direction 2: an edited record changes it, so kept rows are cleared; an id with no record keeps its own.
        val edited = cfg(listOf(setSource(vidrift, "base", JsonPrimitive("https://embed.vidrift.example"))), newer)
        assertTrue("the edited record is the one run", "embed.vidrift.example" in edited.engineEntries.getValue("vidrift"))
        assertTrue("edit changes vidrift", edited.fingerprint("vidrift") != served.fingerprint("vidrift"))
        assertEquals(served.fingerprint("mapple"), edited.fingerprint("mapple"))
    }
}
