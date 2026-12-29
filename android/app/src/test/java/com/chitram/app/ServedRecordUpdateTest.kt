package com.chitram.app

import com.chitram.app.engine.EngineRecords
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * R6: a newer served record replaces the shipped one for every engine server, also those with public
 * secrets (review rev-app finding 1). A served record with an env or private secret still never runs.
 */
class ServedRecordUpdateTest {
    private fun repo(path: String) = listOf(File("../$path"), File("../../$path")).first { it.exists() }
    private val webCopy: JsonObject = Json.parseToJsonElement(repo("web/public/resolve-config.json").readText()).jsonObject
    private val shipped = webCopy.getValue("providers").jsonArray.map { it.jsonObject }
    private val moved = "https://moved.example.org"

    private val oldLog = EngineRecords.log
    @After fun clear() { EngineRecords.use(null); EngineRecords.log = oldLog }

    private fun withSource(p: JsonObject, k: String, v: JsonElement): JsonObject {
        val src = p["source"] as? JsonObject ?: return p
        return JsonObject(p + ("source" to JsonObject(src + (k to v))))
    }
    private fun bases() = EngineRecords.device().associate { it.id to (it.source["base"] as JsonPrimitive).content }

    @Test fun servedNewerRecordWinsForEveryEngineServer() {
        EngineRecords.log = {}
        EngineRecords.use(JsonArray(shipped.map { withSource(it, "base", JsonPrimitive(moved)) }), com.chitram.app.data.ShippedEngineRecords.VERSION)
        val got = bases()
        assertTrue("no engine record ran", got.isNotEmpty())
        for (id in listOf("hubcloud", "vidrock", "onetouchtv")) assertTrue("$id missing: $got", id in got)
        val stale = got.filterValues { it != moved }
        assertTrue("served records of the shipped version ignored, shipped kept: $stale", stale.isEmpty())
    }

    @Test fun servedRecordWithAnEnvOrPrivateSecretKeepsTheShippedRecord() {
        EngineRecords.log = {}
        val hc = shipped.first { it["id"] == JsonPrimitive("hubcloud") }
        val shippedBase = (hc["source"]!!.jsonObject["base"] as JsonPrimitive).content
        val env = withSource(withSource(hc, "base", JsonPrimitive(moved)), "secrets", Json.parseToJsonElement("""{"seal0":"HUBCLOUD_SEAL"}"""))
        EngineRecords.use(JsonArray(shipped.map { if (it["id"] == hc["id"]) env else it }), com.chitram.app.data.ShippedEngineRecords.VERSION)
        assertEquals(shippedBase, bases()["hubcloud"])
        val priv = withSource(withSource(withSource(hc, "base", JsonPrimitive(moved)), "privateFields",
            Json.parseToJsonElement("""["sealSecrets"]""")), "secrets",
            Json.parseToJsonElement("""{"seal0":{"from":"healField","field":"sealSecrets"}}"""))
        EngineRecords.use(JsonArray(shipped.map { if (it["id"] == hc["id"]) priv else it }), com.chitram.app.data.ShippedEngineRecords.VERSION)
        assertEquals(shippedBase, bases()["hubcloud"])
    }
}
