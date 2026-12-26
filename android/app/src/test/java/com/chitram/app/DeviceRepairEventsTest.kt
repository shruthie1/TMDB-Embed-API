package com.chitram.app

import com.chitram.app.data.DeviceEvents
import com.chitram.app.resolve.PathStepException
import com.chitram.app.resolve.RepairTrigger
import com.chitram.app.resolve.StepException
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Client self-heal spec 3.1 (`heal` with `paths`) and 3.2 (`fail` on `provider`). */
class DeviceRepairEventsTest {
    private val paths = mapOf("sessionPath" to "/api/ui/bootstrap", "encryptPath" to "/api/media/prepare")
    private val was = mapOf("sessionPath" to "/api/ui/session", "encryptPath" to "/api/encrypt")

    @Test fun healPathsShape() {
        val e = DeviceEvents.stamp(DeviceEvents.healPaths("Mapple", paths, was, 579974, "id1", 1766731200000)!!, "1.2.109")
        assertEquals("""{"id":"id1","at":1766731200000,"kind":"heal","provider":"mapple","field":"paths","paths":{"encryptPath":"/api/media/prepare","sessionPath":"/api/ui/bootstrap"},"was":{"encryptPath":"/api/encrypt","sessionPath":"/api/ui/session"},"proofTitle":579974,"appVersion":"1.2.109"}""", e.toString())
    }

    @Test fun healPathsRefusesWhatTheServerWouldReject() {
        assertNull(DeviceEvents.healPaths("mapple", emptyMap(), emptyMap(), 1, "i", 1))
        assertNull(DeviceEvents.healPaths("mapple", paths, mapOf("sessionPath" to "/x"), 1, "i", 1))
        assertNull(DeviceEvents.healPaths("mapple", paths, was, 0, "i", 1))
        assertNull(DeviceEvents.healPaths("netmirror", paths, was, 1, "i", 1))
        assertNull(DeviceEvents.healPaths("mapple", mapOf("sessionPath" to "/api/s?t=1"), mapOf("sessionPath" to "/a"), 1, "i", 1))
        assertNull(DeviceEvents.healPaths("mapple", mapOf("sessionPath" to "/api/../x"), mapOf("sessionPath" to "/a"), 1, "i", 1))
        assertNull(DeviceEvents.healPaths("mapple", mapOf("sessionPath" to "/api/abcdefghijklmnopqrstuvwxyz0123"), mapOf("sessionPath" to "/a"), 1, "i", 1))
        assertTrue(DeviceEvents.repairPathOk("/watch/{type}/{id}"))
        assertFalse(DeviceEvents.repairPathOk("//evil.example/x"))
    }

    @Test fun providerFailField() {
        val fail = RepairTrigger.failOf(PathStepException("mapple session", 403, "x", "sessionPath"))!!
        val e = DeviceEvents.provider("mapple", "error", 10, 0, "mapple session: HTTP 403", "movie", 579974, "i", 1, fail = fail)
        val f = e["fail"]!!.jsonObject
        assertEquals("session", f["step"]!!.jsonPrimitive.content)
        assertEquals(403, f["code"]!!.jsonPrimitive.int)
        assertEquals("path", f["cls"]!!.jsonPrimitive.content)
        // Not on an ok event; absent when unknown.
        assertFalse(DeviceEvents.provider("mapple", "ok", 10, 3, null, "movie", 1, "i", 1, fail = fail).containsKey("fail"))
        assertFalse(DeviceEvents.provider("mapple", "error", 10, 0, null, "movie", 1, "i", 1).containsKey("fail"))
    }

    @Test fun failClasses() {
        assertEquals(RepairTrigger.Fail("encrypt", 404, "path"), RepairTrigger.failOf(PathStepException("mapple encrypt", 404, "x", "encryptPath")))
        assertEquals(RepairTrigger.Fail("media", 401, "other"), RepairTrigger.failOf(StepException("mapple session rejected", 401, "x")))
        assertEquals(RepairTrigger.Fail("session", 429, "rate"), RepairTrigger.failOf(StepException("mapple session", 429, "x")))
        assertEquals(RepairTrigger.Fail("watch", 503, "down"), RepairTrigger.failOf(StepException("mapple watch", 503, "x")))
        assertEquals(RepairTrigger.Fail("master", 0, "down"), RepairTrigger.failOf(StepException("mapple master s12", 0, "x")))
        assertEquals("offline", RepairTrigger.failOf(java.io.IOException("x"), offline = true)!!.cls)
        assertNull(RepairTrigger.failOf(java.io.IOException("x")))
        // `other` never goes on the wire (spec 3.2 list); the event leaves it out.
        val e = DeviceEvents.provider("mapple", "error", 1, 0, null, null, null, "i", 1, fail = RepairTrigger.Fail("media", 401, "other"))
        assertFalse(e.containsKey("fail"))
    }
}
