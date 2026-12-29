package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineRecords
import com.chitram.app.engine.EngineSecrets
import com.chitram.app.engine.SourceSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Public-secret rule, private fields and {heal.<field>} (EngineSecrets), on the served document
 * (web/public/resolve-config.json, built by tools/build-provider-files.js), and the old app's rule.
 */
class EngineSecretsTest {
    private val doc: JsonObject = Json.parseToJsonElement(listOf(File("../web/public/resolve-config.json"), File("../../web/public/resolve-config.json"))
        .first { it.exists() }.readText()).jsonObject
    private val providers = doc.getValue("providers").jsonArray.map { it.jsonObject }
    private fun served(id: String) = providers.first { (it["id"] as JsonPrimitive).content == id }
    private fun errors(e: JsonObject) = (SourceSpec.check(e) as? Checked.Invalid)?.errors.orEmpty()
    private fun withSource(e: JsonObject, k: String, v: JsonElement) = JsonObject(e + ("source" to JsonObject(e.getValue("source").jsonObject + (k to v))))
    private val config: (String, String) -> JsonElement? = { id, f -> (doc[id] as? JsonObject)?.get(f) }

    /** The app's own reader (compiled constants), put back after each test. */
    private val appValues = EngineSecrets.privateValues
    @After fun tearDown() { EngineSecrets.privateValues = appValues; EngineRecords.use(null) }

    @Test fun hubcloudServedSourcePassesAndReadsItsSecretsFromTheServedSection() {
        val hc = served("hubcloud")
        assertTrue(errors(hc).toString(), errors(hc).isEmpty())
        val rec = (SourceSpec.check(hc) as Checked.Ok).record
        val want = (doc.getValue("hubcloud").jsonObject.getValue("sealSecrets") as JsonArray).map { (it as JsonPrimitive).content }
        assertEquals(want[0], EngineSecrets.secretValue(rec, "seal0", config))
        assertNull("index past the list", EngineSecrets.secretValue(rec, "seal7", config).takeIf { want.size <= 7 })
        EngineRecords.log = {}
        EngineRecords.use(JsonArray(listOf(hc)))
        assertEquals(listOf("hubcloud"), EngineRecords.device().map { it.id })
        // This app lets the served engine record take HubCloud over (replay: 0 lost, REPLAY-hubcloud.md).
        assertEquals("hubcloud", com.chitram.app.resolve.OnDeviceResolver.engineFor("hubcloud", EngineRecords.device())?.id)
        // OneTouchTV is served too and the engine takes it over (replay: 0 lost, REPLAY-onetouchtv.md).
        EngineRecords.use(JsonArray(listOf(served("onetouchtv"))))
        assertEquals("onetouchtv", com.chitram.app.resolve.OnDeviceResolver.engineFor("onetouchtv", EngineRecords.device())?.id)
    }

    @Test fun onetouchtvHasNoSecretDecodeOrHealErrorLeft() {
        val errs = errors(served("onetouchtv"))
        println("onetouchtv errors: $errs")
        assertTrue(errs.toString(), errs.none { "secret" in it || "decode" in it || "heal." in it })
    }

    @Test fun envOnlyOrPrivateSecretStaysServerOnly() {
        val hc = served("hubcloud")
        val env = withSource(hc, "secrets", Json.parseToJsonElement("""{"seal0":"HUBCLOUD_SEAL"}"""))
        assertTrue(errors(env).toString(), errors(env).any { it.contains("server only (secrets)") })
        EngineRecords.log = {}
        EngineRecords.use(JsonArray(listOf(env)))
        // The served env-secret record never runs: the APK's shipped hubcloud record runs instead.
        assertEquals(hc["source"]!!.jsonObject["secrets"], EngineRecords.device().first { it.id == "hubcloud" }.source["secrets"])
        val priv = withSource(withSource(hc, "privateFields", Json.parseToJsonElement("""["sealSecrets"]""")), "secrets",
            Json.parseToJsonElement("""{"seal0":{"from":"healField","field":"sealSecrets"}}"""))
        assertTrue(errors(priv).toString(), errors(priv).any { it.contains("a private field is not served") })
    }

    @Test fun secretValueKeepsIndexBytesAndMinimumLength() {
        val src = Json.parseToJsonElement("""{"engine":3,"secrets":{"a":{"from":"healField","field":"list","index":1},"b":{"from":"healField","field":"one","bytes":16},"c":{"from":"healField","field":"short"}}}""").jsonObject
        val rec = EngineRecord("t", "T", "both", emptyList(), true, com.chitram.app.engine.EngineLimits(), src)
        val cfg: (String, String) -> JsonElement? = { _, f -> when (f) {
            "list" -> Json.parseToJsonElement("""["first-value-x","second-value"]"""); "one" -> JsonPrimitive("0123456789abcdef"); "short" -> JsonPrimitive("abc"); else -> null } }
        assertEquals("second-value", EngineSecrets.secretValue(rec, "a", cfg))
        assertEquals("0123456789abcdef", EngineSecrets.secretValue(rec, "b", cfg))
        assertNull(EngineSecrets.secretValue(rec, "c", cfg))
        assertNull(EngineSecrets.secretValue(rec, "b") { _, _ -> JsonPrimitive("0123456789abcdefXX") })
    }

    @Test fun healFieldIsAnOriginFromTheServedSection() {
        val ott = served("onetouchtv")
        val rec = EngineRecord("onetouchtv", "OneTouchTV", "both", emptyList(), true, com.chitram.app.engine.EngineLimits(), ott.getValue("source").jsonObject)
        assertEquals((doc.getValue("onetouchtv").jsonObject["front"] as JsonPrimitive).content.trimEnd('/'), EngineSecrets.healValue(rec, "front", config))
        assertNull(EngineSecrets.healValue(rec, "front") { _, _ -> JsonPrimitive("http://x.example") })
        assertNull("not in heal.fields", EngineSecrets.healValue(rec, "bases", config))
    }

    @Test fun privateFieldNeedsACompiledValueAndIsNeverInTheRecord() {
        val vo = served("vidout")
        val steps = vo.getValue("source").jsonObject["requests"] as JsonArray
        val first = steps[0].jsonObject
        val headers = JsonObject((first["headers"] as? JsonObject).orEmpty() + ("X-Sign" to JsonPrimitive("{private.signKey}")))
        val e = withSource(withSource(vo, "requests", JsonArray(listOf(JsonObject(first + ("headers" to headers))) + steps.drop(1))),
            "privateFields", Json.parseToJsonElement("""["signKey"]"""))
        assertTrue(errors(e).toString(), errors(e).isEmpty())
        val lines = ArrayList<String>()
        EngineRecords.log = { lines += it }
        EngineRecords.use(JsonArray(listOf(e)))
        // The served record needs a value this app lacks: the shipped vidout record runs (R9), never the served one.
        assertEquals(emptyMap<String, String>(), EngineRecords.skipped())
        assertEquals(null, EngineRecords.device().first { it.id == "vidout" }.source["privateFields"])
        val value = "compiled-" + "v".repeat(12)
        EngineSecrets.privateValues = EngineSecrets.PrivateValues { id, f -> if (id == "vidout" && f == "signKey") value else null }
        EngineRecords.use(JsonArray(listOf(e)))
        assertEquals(listOf("vidout"), EngineRecords.device().map { it.id })
        assertEquals(value, EngineSecrets.privateValue(EngineRecords.device()[0], "signKey"))
        assertTrue("never logged", lines.none { value in it })
        // In a URL it is refused (headers and body fields only).
        val inUrl = withSource(withSource(vo, "requests", JsonArray(listOf(JsonObject(first + ("url" to JsonPrimitive("{base}/x?s={private.signKey}")))) + steps.drop(1))),
            "privateFields", Json.parseToJsonElement("""["signKey"]"""))
        assertTrue(errors(inUrl).toString(), errors(inUrl).any { "private.signKey" in it })
    }

    /**
     * Installed app 1.2.112 (built at 53ec1ae, ENGINE_VERSION 2): its EngineRecords.use (test copy old53ec) skips a
     * served source holding `secrets` or needing engine 3, and its OnDevice never lets a record take a built-in id
     * (BUILT_IN there). Every source this branch newly serves is skipped or built in, so that app keeps today's rows.
     */
    @Test fun oldAppSkipsEverySourceThisBranchNewlyServes() {
        val oldServed = setOf("vidrift", "vidout", "showsst")
        val oldBuiltIn = setOf("mapple", "vaplayer", "castletv", "multimovies", "netmirror", "showsst", "onetouchtv", "vidrift", "vidout", "hubcloud")
        val added = providers.filter { it["source"] != null && (it["id"] as JsonPrimitive).content !in oldServed }
        // multimovies: VidBolt became an engine record on main (e7d28ab); it is built in on the old app.
        // gdmirror, cineverse: hand-over sources served to the app (engine 3), so the old app skips them.
        assertEquals(setOf("hubcloud", "onetouchtv", "vidrock", "atlantic", "silverline", "castletv", "multimovies", "gdmirror", "cineverse"), added.map { (it["id"] as JsonPrimitive).content }.toSet())
        com.chitram.app.old53ec.EngineRecords.log = {}
        try {
            for (e in added) {
                val id = (e["id"] as JsonPrimitive).content
                com.chitram.app.old53ec.EngineRecords.use(JsonArray(listOf(e)))
                val runs = com.chitram.app.old53ec.EngineRecords.device().any { it.id == id }
                assertTrue("$id reaches the old engine: ${com.chitram.app.old53ec.EngineRecords.skipped()}", !runs || id in oldBuiltIn)
            }
        } finally { com.chitram.app.old53ec.EngineRecords.use(null) }
    }
}
