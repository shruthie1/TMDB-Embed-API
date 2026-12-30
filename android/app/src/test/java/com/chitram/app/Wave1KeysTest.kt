package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.OnDeviceResolver
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Wave 1 keys K1-K6 on the device (S/moves/wave1/keys.md): the three drafts pass, each key's
 * validation text, the fixed check order (wave 0 review fix 1), the VIDOUT switch, and a drift
 * guard against lib/providers/records.json. Run behaviour is proved on the cassettes
 * (Wave1ReplayTest) and on the shared engine 3 cases (EngineShared3Test).
 */
class Wave1KeysTest {
    private fun rec(id: String, which: String = "new") = Json.parseToJsonElement(Wave1Replay.resource("wave1/$id.$which.json")).jsonObject

    /** [entry] with source path [path] (dot separated) set to [v], or removed when [v] is null. */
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
    private fun j(s: String) = Json.parseToJsonElement(s)
    private fun errors(entry: JsonObject): List<String> = when (val c = SourceSpec.check(entry)) {
        is Checked.Invalid -> c.errors
        is Checked.Ok -> emptyList()
        is Checked.Newer -> listOf("newer ${c.needs}")
    }
    private fun refused(entry: JsonObject, text: String) {
        val e = errors(entry)
        assertTrue("expected '$text' in $e", e.any { it.contains(text) })
    }

    @Test fun draftsAndOldRecordsPass() {
        // vidout.old is the catalogue-hls record (compiled VidoutResolver), not a json-source record.
        for ((id, w) in listOf("silverline" to "old", "atlantic" to "old", "silverline" to "new", "atlantic" to "new", "vidout" to "new"))
            assertEquals("$id.$w", emptyList<String>(), errors(rec(id, w)))
    }

    @Test fun k1AddressProofValidation() {
        val a = rec("atlantic")
        refused(with(a, "pageProof.idInAddress", j("""{"on":"x"}""")), "source.pageProof.idInAddress: an empty object")
        refused(with(a, "requestUrls.tv", JsonPrimitive("{base}/mbox?type=tv&seasonId={season}&episodeId={episode}")),
            "source.pageProof.idInAddress: the last step's tv address needs {tmdb}")
        // Without any proof the films need checks.runtime; the address proof is enough on its own.
        assertEquals(emptyList<String>(), errors(a))
    }

    @Test fun k2LengthRuleValidation() {
        refused(with(rec("atlantic"), "lengthProof.rule", JsonPrimitive("threeLevel")), "source.lengthProof.rule: one of 'oneLevel', 'twoLevel'")
        assertEquals(emptyList<String>(), errors(with(rec("atlantic"), "lengthProof.rule", JsonPrimitive("twoLevel"))))
    }

    @Test fun k14OnDeviceValidation() {
        refused(with(rec("atlantic"), "lengthProof.onDevice", JsonPrimitive("no")), "source.lengthProof.onDevice: true or false")
        refused(with(rec("atlantic"), "lengthProof.onDevice", JsonPrimitive(0)), "source.lengthProof.onDevice: true or false")
        for (b in listOf(true, false)) assertEquals(emptyList<String>(), errors(with(rec("atlantic"), "lengthProof.onDevice", JsonPrimitive(b))))
        // vidout keeps today's app behaviour: the device never drops its row for its length.
        assertEquals(JsonPrimitive(false), rec("vidout").getValue("source").jsonObject.getValue("lengthProof").jsonObject["onDevice"])
    }

    @Test fun k3ExtractFromValidation() {
        val v = rec("vidout")
        val step = v.getValue("source").jsonObject.getValue("requests").jsonArray[0].jsonObject
        fun withFrom(from: String) = with(v, "requests", kotlinx.serialization.json.JsonArray(listOf(JsonObject(step + ("extract" to j("""{"from":$from}"""))))))
        refused(withFrom("\"yaml\""), "extract.from: one of 'json', 'text', 'script', or { movie, tv } of 'json' | 'text'")
        refused(withFrom("""{"movie":"text","tv":"script"}"""), "extract.from: one of 'json', 'text', 'script', or { movie, tv } of 'json' | 'text'")
        assertEquals(emptyList<String>(), errors(withFrom("\"text\"")))
    }

    @Test fun k4FieldTokensValidation() {
        refused(with(rec("vidout"), "fields.url", j("""{"movie":"text","tv":"{imdb}"}""")), "only {season} and {episode} here")
    }

    @Test fun k5DropWhenValidation() {
        val v = rec("vidout")
        val p = "pick.dropWhen"
        refused(with(v, p, j("[]")), "source.pick.dropWhen: 1 to 8 entries")
        refused(with(v, p, j("""[{"match":"#","in":"hash","then":"skip"}]""")), "source.pick.dropWhen.0.in: one of 'link', 'path', 'query'")
        refused(with(v, p, j("""[{"match":"#","when":"is","then":"skip"}]""")), "source.pick.dropWhen.0.when: one of 'matches', 'notMatches'")
        refused(with(v, p, j("""[{"match":"#","then":"keep"}]""")), "source.pick.dropWhen.0.then: one of 'skip', 'drop'")
        refused(with(v, p, j("""[{"match":"#","then":"drop"}]""")), "source.pick.dropWhen.0.reason: required with drop")
        refused(with(v, p, j("""[{"match":"#","then":"skip","reason":"shape"}]""")), "source.pick.dropWhen.0.reason: only with drop")
        refused(with(v, p, j("""[{"match":"#","then":"drop","reason":"ugly"}]""")), "source.pick.dropWhen.0.reason: one of")
        refused(with(v, p, j("""[{"match":"#","then":"skip","onlyFor":["nope"]}]""")), "source.pick.dropWhen.0.onlyFor: words from sources.askEach.list")
    }

    @Test fun k6AskEachHeadersValidation() {
        val v = rec("vidout")
        refused(with(v, "sources.askEach.playbackHeaders", j("""{"nope":{"User-Agent":"x"}}""")), "source.sources.askEach.playbackHeaders.nope: not in sources.askEach.list")
        refused(with(v, "sources.askEach.playbackHeaders", j("[]")), "source.sources.askEach.playbackHeaders: an object keyed by list words")
    }

    /** Wave 0 review fix 1: the errors do not depend on the order of the record's keys. */
    @Test fun checkOrderIsFixed() {
        val bad = with(with(rec("vidout"), "pick.dropWhen", j("""[{"match":"#","then":"drop"}]""")),
            "sources.askEach.playbackHeaders", j("""{"nope":{"User-Agent":"x"}}"""))
        val src = bad.getValue("source").jsonObject
        val reversed = JsonObject(bad + ("source" to JsonObject(src.entries.reversed().associate { it.key to it.value })))
        val e = errors(bad)
        assertTrue(e.isNotEmpty())
        assertEquals(e, errors(reversed))
    }

    @Test fun vidoutSwitchIsTheServedRecord() {
        val e3 = (SourceSpec.check(rec("vidout")) as Checked.Ok).record
        assertSame(e3, OnDeviceResolver.engineFor("vidout", listOf(e3)))
        val e1 = (SourceSpec.check(rec("silverline", "old")) as Checked.Ok).record
        // An engine 1 record served for vidout is not run: the record shipped in the app (engine 3) runs instead.
        val fallback = OnDeviceResolver.engineFor("vidout", listOf(e1.copy(id = "vidout")))
        assertTrue("an engine 1 record falls back to the shipped engine 3 record", fallback != null && fallback !== e1 && JsonSourceEngine.versionOf(fallback.source) >= 3)
        assertNull("no record served: no device rows (our server is the fallback)", OnDeviceResolver.engineFor("vidout", emptyList<EngineRecord>()))
        assertNull("other built-ins stay compiled", OnDeviceResolver.engineFor("netmirror", listOf(e3.copy(id = "netmirror"))))
        // Every id with a shipped engine 3 record gets it in place of an older served one (from the records, no name list).
        for (id in listOf("silverline", "vidrock", "gdmirror", "cineverse", "atlantic")) {
            val got = OnDeviceResolver.engineFor(id, listOf(e1.copy(id = id)))
            assertTrue("$id: an older served record runs as the shipped engine 3 one", got != null && got !== e1 && got.id == id && JsonSourceEngine.versionOf(got.source) >= 3)
        }
        val custom = e1.copy(id = "fxcustom")
        assertSame("an id the app does not ship runs its record", custom, OnDeviceResolver.engineFor("fxcustom", listOf(custom)))
    }

    /** The RSC scan finds what the old pattern found, and a large chunk no longer overflows the stack. */
    @Test fun rscLiteralsMatchThePattern() {
        val old = Regex("""self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)""")
        val samples = listOf(
            "a self.__next_f.push([1,\"x\\\"y\"]) b self.__next_f.push([1,\"z\"])",
            "self.__next_f.push([1,\"open self.__next_f.push([1,\"in\"])",
            "self.__next_f.push([1,\"bad\\\nline\"]) self.__next_f.push([1,\"ok\"])",
            "self.__next_f.push([1,\"no end",
            "self.__next_f.push([1,\"a\"],2) self.__next_f.push([1,\"b\"])",
        )
        for (h in samples) assertEquals(h, old.findAll(h).map { it.groupValues[1] }.toList(), com.chitram.app.engine.JsonSourceEngine.rscLiterals(h))
        val big = "self.__next_f.push([1,\"" + "ab\\\"".repeat(200_000) + "\"])"
        assertEquals(1, com.chitram.app.engine.JsonSourceEngine.rscLiterals(big).size)
    }

    /** When lib/providers/records.json moves one of these ids to engine 3, it must equal the copy tested here. */
    @Test fun recordsJsonDriftGuard() {
        val f = listOf(File("../lib/providers/records.json"), File("../../lib/providers/records.json")).firstOrNull { it.exists() } ?: return
        val root = Json.parseToJsonElement(f.readText())
        val list = (root as? JsonObject)?.get("providers")?.jsonArray ?: return
        for (r in list.map { it.jsonObject }) {
            val id = (r["id"] as? JsonPrimitive)?.content ?: continue
            if (id !in setOf("silverline", "atlantic", "vidout")) continue
            val src = r["source"] as? JsonObject ?: continue
            if ((src["engine"] as? JsonPrimitive)?.content != "3") continue
            assertEquals("$id source drifted from test resources wave1/$id.new.json", rec(id).getValue("source"), src)
        }
    }
}
