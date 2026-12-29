package com.chitram.app

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Installed app 1.2.112 must see no change. 1.2.112 was built at 53ec1ae (ENGINE_VERSION 2, no ENGINE_MAY_TAKE);
 * its record reader is frozen in old53ec (a copy, package renamed). A served record that reader skips is logged and
 * the title keeps today's VM rows, so a skip = no change on that app.
 */
class OldAppRuleTest {
    @After fun clear() { com.chitram.app.old53ec.EngineRecords.use(null) }

    /** The record as the server serves it to apps (resolveOn device, on, apk), read by 1.2.112's EngineRecords.use. */
    private fun oldSkips(id: String): String {
        val r = StepPartsReplay.record(id)
        val entry = JsonObject(r - "config" + ("resolveOn" to JsonPrimitive("device")) + ("state" to JsonPrimitive("on")) +
            ("surfaces" to JsonObject(mapOf("apk" to JsonPrimitive(true)))))
        val logs = ArrayList<String>()
        com.chitram.app.old53ec.EngineRecords.log = { logs += it }
        com.chitram.app.old53ec.EngineRecords.use(JsonArray(listOf(entry)))
        assertTrue("1.2.112 runs $id: $logs", com.chitram.app.old53ec.EngineRecords.device().none { it.id == id })
        val why = com.chitram.app.old53ec.EngineRecords.skipped()[id]
        assertTrue("$id: 1.2.112 must skip it, logs=$logs", why != null)
        println("e-old-$id: $why")
        return why!!
    }

    @Test fun oldAppStillSkipsShowsst() { oldSkips("showsst") }

    @Test fun oldAppStillSkipsOnetouchtv() {
        val why = oldSkips("onetouchtv")
        // Engine 3 or served secrets: skipped before any field check.
        assertTrue(why, why.contains("secrets") || why.contains("needs engine"))
    }

    /** VidBolt as served (phased parts): 1.2.112 skips it, so its compiled VidBolt resolver runs as before. */
    @Test fun oldAppStillSkipsMultimovies() {
        val why = oldSkips("multimovies")
        assertTrue(why, why.contains("needs engine") || why.contains("source.") || why.contains("secrets"))
    }

    @Test fun oldAppStillSkipsCastletv() {
        val why = oldSkips("castletv")
        assertTrue(why, why.contains("secrets") || why.contains("needs engine"))
    }

    // GD mirror and Cineverse are served to apps from configVersion 19 (engine 3 hand-over):
    // 1.2.112 knows no engine 3 and must skip both before any field check.
    @Test fun oldAppStillSkipsGdmirror() {
        val why = oldSkips("gdmirror")
        assertTrue(why, why.contains("needs engine"))
    }

    @Test fun oldAppStillSkipsCineverse() {
        val why = oldSkips("cineverse")
        assertTrue(why, why.contains("needs engine"))
    }

}
