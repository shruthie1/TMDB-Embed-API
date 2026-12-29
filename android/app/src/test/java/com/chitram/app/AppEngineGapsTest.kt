package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.SourceSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Read-only probe: SourceSpec.check on every records.json json-source record, as served and with secrets removed. */
class AppEngineGapsTest {
    private fun variant(r: JsonObject, dropSecrets: Boolean): JsonObject {
        val src = r["source"] as JsonObject
        val s2 = buildJsonObject {
            for ((k, v) in src) {
                if (dropSecrets && (k == "secrets" || k == "privateFields")) continue
                if (k == "heal" && v is JsonObject) {
                    val h = v.filterKeys { it != "startHost" }
                    if (h.isNotEmpty()) put(k, JsonObject(h))
                    continue
                }
                put(k, v)
            }
        }
        return JsonObject(r + mapOf("source" to s2, "resolveOn" to JsonPrimitive("device")))
    }

    @Test fun everyRecord() {
        val f = listOf(File("../lib/providers/records.json"), File("../../lib/providers/records.json")).first { it.exists() }
        val list = Json.parseToJsonElement(f.readText()).jsonObject.getValue("providers").jsonArray.map { it.jsonObject }
        val out = StringBuilder()
        for (r in list) {
            val id = (r["id"] as JsonPrimitive).content
            if ((r["type"] as? JsonPrimitive)?.content != "json-source" || r["source"] !is JsonObject) { out.append("$id\tSKIP not json-source\n"); continue }
            for (drop in listOf(false, true)) {
                val res = runCatching { SourceSpec.check(variant(r, drop)) }.getOrElse { Checked.Invalid(id, listOf("threw ${it.javaClass.simpleName}: ${it.message}")) }
                val tag = if (drop) "noSecrets" else "asIs"
                when (res) {
                    is Checked.Ok -> out.append("$id\t$tag\tOK\n")
                    is Checked.Newer -> out.append("$id\t$tag\tNEWER ${res.needs}\n")
                    is Checked.Invalid -> { out.append("$id\t$tag\tINVALID ${res.errors.size}\n"); res.errors.forEach { out.append("    $it\n") } }
                }
            }
        }
        val dest = System.getenv("GAPS_OUT") ?: "build/app-engine-gaps.txt"
        File(dest).writeText(out.toString())
        println(out)
        // GAPS step 10: showsst now runs on the app engine as served.
        assertTrue("showsst asIs OK", out.contains("showsst\tasIs\tOK\n"))
        // GAPS step 11: castletv runs on the app engine as served (catalogue parts, CatalogueRun).
        assertTrue("castletv asIs OK", out.contains("castletv\tasIs\tOK\n"))
        // VidBolt (multimovies) runs on the app engine as served (phased parts, PhasedRun).
        assertTrue("multimovies asIs OK", out.contains("multimovies\tasIs\tOK\n"))
    }

    /** Servers moved to the app engine run their served record as is (no secrets dropped). */
    @Test fun movedServersPassAsServed() {
        val f = listOf(File("../lib/providers/records.json"), File("../../lib/providers/records.json")).first { it.exists() }
        val list = Json.parseToJsonElement(f.readText()).jsonObject.getValue("providers").jsonArray.map { it.jsonObject }
        for (id in listOf("hubcloud", "vidrock", "onetouchtv", "castletv", "multimovies")) {
            val r = list.first { (it["id"] as JsonPrimitive).content == id }
            val res = SourceSpec.check(variant(r, false))
            org.junit.Assert.assertTrue("$id: $res", res is Checked.Ok)
        }
    }
}
