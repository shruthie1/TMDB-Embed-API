package com.chitram.app

import com.chitram.app.resolve.ResolveConfig
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * App settings read from the records and the served sections (clean-app-2 C2-C6). The literal
 * values below were recorded from the typed-class code at 7475724 (before the change), so each
 * test proves the new code gives the same answer for the shipped doc and the static web copy.
 */
class SettingsFromRecordsTest {
    private fun repo(path: String) = listOf(File("../$path"), File("../../$path")).first { it.exists() }
    private val webText = repo("web/public/resolve-config.json").readText()
    private val builtinText = repo("routes/resolve-config.json").readText()
    private val docs: Map<String, ResolveConfig> by lazy {
        linkedMapOf("shipped" to ResolveConfig(), "web" to ResolveConfig.parse(webText), "builtin" to ResolveConfig.parse(builtinText))
    }
    private val ids = listOf("mapple", "vaplayer", "netmirror", "castletv", "multimovies", "vidout", "hubcloud", "showsst", "vidrift",
        "onetouchtv", "vidrock", "gdmirror", "cineverse", "atlantic", "silverline")
    /** The ten sections the typed code read `enabled` and `prewarm` from. */
    private val typedTen = listOf("mapple", "vaplayer", "netmirror", "castletv", "multimovies", "vidrift", "showsst", "onetouchtv", "vidout", "hubcloud")

    // C6: the routes word comes from RouteTable only.
    @Test fun everyRouteWordGivesTheSameOnOffAsTheOldRoutesMap() {
        val old = mapOf("off" to false, "none" to false, "OFF" to false, "direct" to true, "proxy" to true, "device" to true,
            "on-device" to true, "bad" to true, "" to true)
        for ((w, on) in old) for (p in listOf("vidout", "vidrock", "mapple"))
            assertEquals("$p '$w'", on, ResolveConfig.parse("""{"version":20,"routes":{"$p":{"apk":"$w"}}}""").enabled(p))
        val missing = ResolveConfig.parse("""{"version":20,"routes":{}}""")
        for (p in ids) assertTrue("missing route: $p on", missing.enabled(p))
        // The baked table never says off, so a provider the served block leaves out stays on as before.
        assertTrue(com.chitram.app.player.RouteTable.BAKED.providers.values.none { it.apk == "off" })
    }

    // C4: on/off for the shipped doc and the static copy; a section `enabled:false` still turns a provider off.
    @Test fun onOffIsTheSameForTheShippedDocAndTheStaticCopy() {
        for ((n, c) in docs) assertEquals(n, emptyList<String>(), ids.filter { !c.enabled(it) })
        for (p in ids) {
            assertFalse("$p section off", ResolveConfig.parse("""{"version":20,"$p":{"enabled":false}}""").enabled(p))
            assertTrue("$p section on", ResolveConfig.parse("""{"version":20,"$p":{"enabled":true}}""").enabled(p))
        }
    }

    /**
     * Why the section read stays: a server that retired a provider sends `{enabled:false}` and no
     * `providers` entry for it (clientDoc.js configDoc), so this app's shipped record stays on.
     */
    @Test fun aRetiredSectionWithNoServedRecordStillTurnsTheShippedRecordOff() {
        val web = Json.parseToJsonElement(webText).jsonObject
        val list = (web["providers"] as kotlinx.serialization.json.JsonArray).filter { (it.jsonObject["id"] as JsonPrimitive).content != "vidout" }
        val doc = JsonObject(web + ("providers" to kotlinx.serialization.json.JsonArray(list)) + ("vidout" to JsonObject(mapOf("enabled" to JsonPrimitive(false)))))
        val c = ResolveConfig.parse(doc.toString())
        assertTrue("the shipped record is still on", c.providers["vidout"]?.on == true)
        assertFalse(c.enabled("vidout"))
    }

    // C5: prewarm from every section with a record.
    @Test fun prewarmSetIsTheSameForTheShippedDocAndTheStaticCopy() {
        val want = listOf("castletv", "mapple", "multimovies", "netmirror", "vidrift")
        for ((n, c) in docs) assertEquals(n, want, c.prewarm.sorted())
        assertEquals(listOf(false, true, true), docs.values.map { it.prewarmExplicit })
    }

    @Test fun aServedPrewarmFlagIsReadForEveryServerWithARecord() {
        val web = Json.parseToJsonElement(webText).jsonObject
        fun with(id: String, v: Boolean) = ResolveConfig.parse(JsonObject(web + (id to JsonObject(
            ((web[id] as? JsonObject) ?: JsonObject(emptyMap())) + ("prewarm" to JsonPrimitive(v))))).toString())
        assertTrue("vidrock" in with("vidrock", true).prewarm)
        assertFalse("mapple" in with("mapple", false).prewarm)
        assertFalse("no record, no prewarm", "nosuchserver" in with("nosuchserver", true).prewarm)
    }

    // C2: warm-up hosts from the records; nothing the typed code warmed is lost.
    @Test fun warmUpHostsKeepEveryHostTheTypedCodeWarmed() {
        val old = listOf("mapple.fun", "vaplayer.ru", "streamdata.vaplayer.ru", "nextgencloudfabric.com", "api.hlowb.com", "vidbolt.xyz",
            "vidbolt.pro", "mobiledetects.com", "vidout.pages.dev", "hdplay4u.net", "q.vidgold.vip", "vidqueen.st", "m.vidgold.vip",
            "player.vidmario.net", "api3.devcorp.me", "onetouchtv.xyz", "embed.vidrift.net", "embed.vidrift.in")
        for ((n, c) in docs) {
            val hosts = c.hosts()
            assertTrue("$n lost ${old - hosts.toSet()}", hosts.containsAll(old))
            assertEquals("$n: one NetMirror domain", 1, hosts.count { it.startsWith("mobiledetect") || it.startsWith("mobidetect") })
            assertEquals(hosts.distinct(), hosts)
            // Engine-only servers the typed code skipped are warmed now.
            assertTrue(n, hosts.containsAll(listOf("vidrock.net", "streams.theneozen.com", "stream.hls.lol", "player.silverlinehub.org")))
        }
        // A served host field the record reads (castletv heal.startHost.seedField bases) is warmed; a server that is off is not.
        val web = Json.parseToJsonElement(webText).jsonObject
        val moved = ResolveConfig.parse(JsonObject(web + ("castletv" to JsonObject((web["castletv"] as JsonObject) +
            ("bases" to kotlinx.serialization.json.JsonArray(listOf(JsonPrimitive("https://castle.moved.example"))))))).toString())
        assertTrue("castle.moved.example" in moved.hosts())
        val off = ResolveConfig.parse(JsonObject(web + ("hubcloud" to JsonObject(mapOf("enabled" to JsonPrimitive(false))))).toString())
        assertFalse("hdplay4u.net" in off.hosts())
    }

    // C3: the fingerprint follows the served section text.
    @Test fun aServedSectionEditChangesThatServersFingerprintOnly() {
        val web = Json.parseToJsonElement(webText).jsonObject
        fun edited(id: String, field: String, v: String) = ResolveConfig.parse(JsonObject(web + (id to JsonObject(
            ((web[id] as? JsonObject) ?: JsonObject(emptyMap())) + (field to JsonPrimitive(v))))).toString())
        val base = ResolveConfig.parse(webText)
        assertEquals("same doc, same fingerprint", ids.map { base.fingerprint(it) }, ids.map { ResolveConfig.parse(webText).fingerprint(it) })
        for ((id, field) in listOf("vidrock" to "bases", "castletv" to "extra", "mapple" to "encryptEndpoint")) {
            val e = edited(id, field, "x-" + id)
            assertNotEquals(id, base.fingerprint(id), e.fingerprint(id))
            for (o in ids - id) assertEquals("$id edit leaves $o", base.fingerprint(o), e.fingerprint(o))
        }
    }

    // C1: every field the typed classes held reaches the engine through ServedConfig, served first, else shipped.
    @Test fun everyFieldTheTypedClassesHeldReachesTheEngineFromTheServedSection() {
        val held = mapOf("castletv" to listOf("bases", "keySuffix", "apiVersions"), "multimovies" to listOf("bases", "resolvePath"),
            "vidout" to listOf("base", "catalogue", "userAgent", "budgetMs", "stepTimeoutMs"), "hubcloud" to listOf("base", "userAgent", "budgetMs", "sealSecrets"),
            "showsst" to listOf("mirrors"), "vidrift" to listOf("bases", "moviePath", "tvPath"), "onetouchtv" to listOf("bases", "front", "key", "iv"))
        val web = Json.parseToJsonElement(webText).jsonObject
        try {
            com.chitram.app.engine.ServedConfig.use(webText)
            for ((id, fields) in held) for (f in fields) {
                val served = (web[id] as? JsonObject)?.get(f)
                val want = served ?: com.chitram.app.engine.ServedConfig.shippedField(id, f)
                assertTrue("$id.$f equal", want == com.chitram.app.engine.ServedConfig.field(id, f))
            }
            val moved = JsonObject(web + ("castletv" to JsonObject((web["castletv"] as JsonObject) + ("bases" to kotlinx.serialization.json.JsonArray(listOf(JsonPrimitive("https://castle.moved.example")))))))
            com.chitram.app.engine.ServedConfig.use(moved.toString())
            assertTrue(com.chitram.app.engine.ServedConfig.field("castletv", "bases").toString().contains("castle.moved.example"))
        } finally { com.chitram.app.engine.ServedConfig.use("{}") }
    }

    // C1: a document is a config when it carries a section of a record this app knows.
    @Test fun configShapeStillAcceptsEverySectionTheTypedCodeAccepted() {
        for (p in typedTen) assertTrue(p, ResolveConfig.hasConfigShape("""{"$p":{}}"""))
        assertFalse(ResolveConfig.hasConfigShape("""{"error":"x"}"""))
        assertFalse(ResolveConfig.hasConfigShape("""{"mapple":"x"}"""))
        assertFalse(ResolveConfig.hasConfigShape("""[]"""))
        assertTrue(ResolveConfig.hasConfigShape(webText))
    }
}
