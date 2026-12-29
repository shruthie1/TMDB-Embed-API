package com.chitram.app

import com.chitram.app.data.Level
import com.chitram.app.engine.Checked
import com.chitram.app.engine.MasterKeys
import com.chitram.app.engine.SourceSpec
import com.chitram.app.engine.parts.FirstSegment
import com.chitram.app.resolve.AudioTrack
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Wave 2 master keys on the device (MasterKeys, parts/FirstSegment): each key's Node rule, case by case. */
class MasterKeysTest {
    private val root = File(System.getProperty("user.dir")).let { if (File(it, "lib/providers/records.json").isFile) it else it.parentFile.parentFile }
    private fun record(id: String): JsonObject = Json.parseToJsonElement(File(root, "lib/providers/records.json").readText()).jsonObject
        .getValue("providers").jsonArray.map { it.jsonObject }.first { (it["id"] as JsonPrimitive).content == id }

    @Test fun recordKeysAreKnownExceptTheHookAndSecrets() {
        val rec = record("vidrock")
        val src = rec.getValue("source").jsonObject
        // Without its secrets and decode block every remaining key passes the device check.
        val bare = JsonObject(rec + ("source" to served(JsonObject(src - "secrets" - "decode"))) + ("resolveOn" to JsonPrimitive("both")))
        val r = SourceSpec.check(bare)
        assertTrue("$r", r is Checked.Ok)
    }

    @Test fun servedRecordWithItsHookPassesTheDeviceCheck() {
        val rec = record("vidrock")
        val src = rec.getValue("source").jsonObject
        // As served (clientDoc.publicRecord): no config section, no heal.startHost, resolveOn both.
        val r = SourceSpec.check(JsonObject(rec - "config" + ("source" to served(src)) + ("resolveOn" to JsonPrimitive("both"))))
        assertTrue("$r", r is Checked.Ok)
    }

    @Test fun badValuesAreRefused() {
        val rec = record("vidrock")
        val src = rec.getValue("source").jsonObject
        fun with(k: String, v: JsonObject) = JsonObject(rec + ("source" to served(JsonObject(src - "secrets" - "decode" + (k to v)))))
        val media = (src["media"] as JsonObject)
        val bad = SourceSpec.check(with("media", JsonObject(media + ("timeoutMs" to JsonPrimitive(99)))))
        assertTrue("$bad", bad is Checked.Invalid && bad.errors.any { it.startsWith("source.media.timeoutMs") })
        val v = SourceSpec.check(with("verify", Json.parseToJsonElement("""{"firstSegment":{"short":"keep"}}""").jsonObject))
        assertTrue("$v", v is Checked.Invalid && v.errors.any { it.startsWith("source.verify.firstSegment.short") })
    }

    @Test fun entriesKeepTheKeyAndSkipNonObjects() {
        val e = MasterKeys.entriesOf(Json.parseToJsonElement("""{"A":{"url":"x"},"B":"no","C":{"url":""}}"""), "server")!!
        assertEquals(listOf("A", "C"), e.map { (it["server"] as JsonPrimitive).content })
        assertNull(MasterKeys.entriesOf(Json.parseToJsonElement("[]"), "k"))
    }

    @Test fun statedHintNeedsARenditionNamingIt() {
        val row = MasterKeys.mediaRow("https://h.example/a.m3u8", "p", "P", emptyMap())
        assertEquals(emptyList<String>(), MasterKeys.statedHint(row, "Telugu").languages)
        val named = row.copy(audio = listOf(AudioTrack(null, "Telugu", true, tagged = true)))
        assertEquals(listOf("Telugu"), MasterKeys.statedHint(named, "Telugu").languages)
    }

    @Test fun lengthFromAFinishedPlaylistOnly() {
        assertEquals(30.0, MasterKeys.answerSeconds("#EXTM3U\n#EXTINF:10,\na\n#EXTINF:20,\nb\n#EXT-X-ENDLIST\n")!!, 0.01)
        assertNull(MasterKeys.answerSeconds("#EXTM3U\n#EXTINF:10,\na\n"))
    }

    @Test fun widthOrHeightAndTransient() {
        assertEquals(1080, MasterKeys.tierWidthOrHeight(listOf(Level(height = 800, width = 1920, bandwidth = 5), Level(height = 360, bandwidth = 1))))
        assertTrue(MasterKeys.isTransient(503, false)); assertFalse(MasterKeys.isTransient(404, false))
        assertFalse(MasterKeys.isTransient(null, true)); assertTrue(MasterKeys.isTransient(null, false))
    }

    @Test fun firstSegmentVerdicts() {
        val ts = ByteArray(4096).also { b -> for (i in b.indices step 188) b[i] = 0x47 }
        assertTrue(FirstSegment.judge(FirstSegment.Got(206, ts, ""), false).ok)
        val short = FirstSegment.Verdict(false, "segment " + FirstSegment.judge(FirstSegment.Got(200, ByteArray(72), ""), false).reason)
        assertEquals("short", FirstSegment.kindOf(short))
        val page = FirstSegment.Verdict(false, "segment " + FirstSegment.judge(FirstSegment.Got(200, "<html><body>x</body></html>".padEnd(2000).toByteArray(), ""), false).reason)
        assertEquals("page", FirstSegment.kindOf(page))
        assertEquals("dead", FirstSegment.kindOf(FirstSegment.Verdict(false, "segment http 404")))
        assertNull(FirstSegment.kindOf(FirstSegment.Verdict(false, "segment http 503")))
        assertTrue(FirstSegment.inconclusive(FirstSegment.Verdict(false, "timeout")))
    }
}
