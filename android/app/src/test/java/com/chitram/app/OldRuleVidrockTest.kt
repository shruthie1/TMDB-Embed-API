package com.chitram.app

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Installed app 1.2.112 (built at 53ec1ae, ENGINE_VERSION 2) must see no change when the keyed-link record is served with
 * resolveOn both: its own reader (test copy in old53ec) skips the record, so the title keeps today's VM rows.
 * Two served shapes: with `secrets` (old rule: server only) and with secrets made public (old rule:
 * decode.field and decode.hook unknown).
 */
class OldRuleVidrockTest {
    private val root = File(System.getProperty("user.dir")).let { if (File(it, "lib/providers/records.json").isFile) it else it.parentFile.parentFile }
    private fun rec(): JsonObject = Json.parseToJsonElement(File(root, "lib/providers/records.json").readText()).jsonObject
        .getValue("providers").jsonArray.map { it.jsonObject }.first { (it["id"] as JsonPrimitive).content == "vidrock" }

    private fun oldSkips(entry: JsonObject): String? {
        val logs = ArrayList<String>()
        com.chitram.app.old53ec.EngineRecords.log = { logs += it }
        com.chitram.app.old53ec.EngineRecords.use(JsonArray(listOf(entry)))
        assertTrue("old app runs it: $logs", com.chitram.app.old53ec.EngineRecords.device().none { it.id == "vidrock" })
        return com.chitram.app.old53ec.EngineRecords.skipped()["vidrock"]
    }

    @Test fun oldAppSkipsTheServedRecordWithSecrets() {
        val e = JsonObject(rec() - "config" + ("resolveOn" to JsonPrimitive("both")))
        assertTrue(oldSkips(e)?.contains("secrets") == true)
    }

    @Test fun oldAppSkipsTheServedRecordWithoutSecrets() {
        val r = rec()
        val src = r.getValue("source").jsonObject
        val e = JsonObject(r - "config" + ("resolveOn" to JsonPrimitive("both")) + ("source" to served(JsonObject(src - "secrets"))))
        val why = oldSkips(e)
        // Old rule refuses the record (any reason): the title keeps today's VM rows.
        assertTrue("$why", why != null)
        println("old rule refuses: $why")
    }
}
