package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.PageScript
import com.chitram.app.engine.SourceSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Wave 2 keys the vidrift record uses, on the device (S/moves/wave2/keys.md): the served record
 * passes, each key refuses a bad value with its own path, server-only values are refused here,
 * and requests[i].extract.assign "any" reads a `var x = {...}` script value.
 */
class Wave2KeysTest {
    private fun served() = Json.parseToJsonElement(Wave1Replay.resource("wave2/vidrift.served.json")).jsonObject
    private fun j(s: String) = Json.parseToJsonElement(s)
    private fun with(entry: JsonObject, path: String, v: JsonElement?): JsonObject {
        fun go(o: JsonObject, keys: List<String>): JsonObject {
            val k = keys.first()
            val m = LinkedHashMap(o)
            if (keys.size == 1) { if (v == null) m.remove(k) else m[k] = v }
            else m[k] = go(o[k] as? JsonObject ?: JsonObject(emptyMap()), keys.drop(1))
            return JsonObject(m)
        }
        return go(entry, listOf("source") + path.split('.'))
    }
    private fun errors(entry: JsonObject): List<String> = when (val c = SourceSpec.check(entry)) {
        is Checked.Invalid -> c.errors
        is Checked.Ok -> emptyList()
        is Checked.Newer -> listOf("newer ${c.needs}")
    }
    private fun refused(path: String, v: JsonElement?, where: String) {
        val e = errors(with(served(), path, v))
        assertTrue("$path=$v: expected an error at $where, got $e", e.any { it.startsWith(where) })
    }

    @Test fun servedRecordPasses() = assertEquals(emptyList<String>(), errors(served()))

    @Test fun eachKeyRefusesABadValue() {
        refused("gate.episodeRequired", JsonPrimitive(true), "source.gate.episodeRequired")
        refused("hosts.walk", j("""{"list":["http://a.example"]}"""), "source.hosts.walk")
        refused("hosts.walk", j("""{}"""), "source.hosts.walk")
        refused("hosts.relays.perHostHeaders", JsonPrimitive("yes"), "source.hosts.relays.perHostHeaders")
        refused("hosts.relays.onlyListedOrigins", JsonPrimitive(1), "source.hosts.relays.onlyListedOrigins")
        refused("pick.notHereWhen", JsonPrimitive("x"), "source.pick.notHereWhen")
        refused("pick.answerHasOne", j("""[]"""), "source.pick.answerHasOne")
        refused("languages.stated", JsonPrimitive("maybe"), "source.languages.stated")
        refused("languages.trackName", JsonPrimitive("maybe"), "source.languages.trackName")
        refused("languages.oneClaimWins", JsonPrimitive("Telugu"), "source.languages.oneClaimWins")
        refused("languages.statedText", JsonPrimitive(true), "source.languages.statedText")
        refused("languages.aliases", JsonPrimitive("x"), "source.languages.aliases")
        refused("fields.url", j("""["a","b","c","d"]"""), "source.fields.url")
        refused("fields.alsoLink", JsonPrimitive("x"), "source.fields.alsoLink")
        refused("subtitles.filesOnly", JsonPrimitive("yes"), "source.subtitles.filesOnly")
        refused("subtitles.fromMaster", JsonPrimitive(1), "source.subtitles.fromMaster")
        refused("requests", j("""[{"name":"page","url":"{base}/embed/movie/{tmdb}","extract":{"from":"script","assign":"global","names":{"meta":"embedMeta"}}}]"""),
            "source.requests")
    }

    // Once server only; the app engine reads them now (MasterKeys, VidRock record). A bad value is still refused.
    @Test fun formerServerOnlyValuesRunHere() {
        for ((path, v) in listOf("languages.stated" to JsonPrimitive("hint"), "languages.trackName" to JsonPrimitive("raw"))) {
            val e = errors(with(served(), path, v))
            assertTrue("$path=$v: $e", e.none { it.startsWith("source.${path.substringBefore('.')}") })
        }
        refused("languages.stated", JsonPrimitive("maybe"), "source.languages.stated")
    }

    @Test fun assignAnyReadsAVarValue() {
        val html = """<script>var a = 1; var embedMeta = {"orionStreams":null,"bigbangUrl":"https://x.example/i.m3u8"};var subtitleTracks = [{"lang":"te"}];</script>"""
        val v = PageScript.values(html, mapOf("meta" to "embedMeta", "tracks" to "subtitleTracks"), assign = "any")
        assertEquals("https://x.example/i.m3u8", (v["meta"] as JsonObject)["bigbangUrl"].let { (it as JsonPrimitive).content })
        assertTrue(v["tracks"].toString().contains("\"te\""))
        val w = PageScript.values(html, mapOf("meta" to "embedMeta"), assign = "window")
        assertTrue("window mode reads only window.x assignments: $w", w["meta"] == null)
    }
}
