package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.ENGINE_VERSION
import com.chitram.app.engine.SourceSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** SourceSpec.check: json-source.js checkSource rules, plus the app's own refusals. */
class EngineSpecTest {
    private val dir = listOf(File("../test/fixtures/engine-shared"), File("../../test/fixtures/engine-shared")).first { it.isDirectory }
    private val records: List<JsonObject> = Json.parseToJsonElement(File(dir, "records.json").readText()).jsonObject
        .getValue("cases").jsonArray.map { it.jsonObject }

    private fun record(name: String) = records.first { it.getValue("name").jsonPrimitive.content == name }.getValue("record").jsonObject
    private val good = record("files-telugu-original-dub")

    /** good with source.<key> set to v (null removes it). */
    private fun withSource(key: String, v: JsonElement?, base: JsonObject = good): JsonObject {
        val src = base.getValue("source").jsonObject.toMutableMap()
        if (v == null) src.remove(key) else src[key] = v
        return JsonObject(base.toMutableMap().apply { put("source", JsonObject(src)) })
    }
    private fun invalid(entry: JsonObject, field: String) {
        val r = SourceSpec.check(entry)
        assertTrue("$field: $r", r is Checked.Invalid)
        assertTrue("$field in ${(r as Checked.Invalid).errors}", r.errors.any { it.startsWith(field) })
    }
    private fun j(s: String) = Json.parseToJsonElement(s)

    @Test fun everySharedRecordIsReadTheWayItsOutcomeSays() {
        var n = 0
        for (c in records) {
            val name = c.getValue("name").jsonPrimitive.content
            val r = SourceSpec.check(c.getValue("record").jsonObject)
            if (c.getValue("expected").jsonObject.getValue("outcome").jsonPrimitive.content == "skipped") assertTrue("$name: $r", r is Checked.Newer)
            else assertTrue("$name: $r", r is Checked.Ok)
            n++
        }
        assertEquals(records.size, n)
        println("records.json: $n records checked")
    }

    @Test fun newerEngineIsNewerNotInvalidEvenWithKeysThisAppDoesNotKnow() {
        val r = SourceSpec.check(withSource("futureKey", JsonPrimitive(1), withSource("engine", JsonPrimitive(ENGINE_VERSION + 1))))
        assertEquals(Checked.Newer(good.getValue("id").jsonPrimitive.content, ENGINE_VERSION + 1), r)
    }

    @Test fun recordFieldsAreRead() {
        val r = SourceSpec.check(good) as Checked.Ok
        assertEquals(good.getValue("id").jsonPrimitive.content, r.record.id)
        assertEquals(good.getValue("label").jsonPrimitive.content, r.record.label)
        assertEquals("both", r.record.resolveOn)
        val off = JsonObject(good + ("checks" to j("""{"runtime":false}""")) + ("limits" to j("""{"budgetMs":99999,"stepTimeoutMs":100}""")))
        val o = (SourceSpec.check(off) as Checked.Ok).record
        assertFalse(o.checksRuntime)
        assertEquals(30_000L, o.limits.budgetMs)
        assertEquals(500L, o.limits.stepTimeoutMs)
    }

    @Test fun refusals() {
        invalid(withSource("extra", JsonPrimitive(1)), "source.extra: unknown field")
        invalid(withSource("secrets", j("""{"aesKey":"SOME_REF"}""")), "source.secrets")
        invalid(withSource("hooks", j("""{"decode":"someHook"}""")), "source.hooks.decode")
        invalid(withSource("hooks", j("""{"nowhere":"x"}""")), "source.hooks.nowhere")
        invalid(withSource("base", JsonPrimitive("http://a.example")), "source.base")
        invalid(withSource("engine", null), "source.engine: required")
        invalid(withSource("engine", JsonPrimitive(0)), "source.engine")
        invalid(withSource("engine", JsonPrimitive(1.5)), "source.engine")
        invalid(withSource("output", JsonPrimitive("both")), "source.output")
        invalid(withSource("extract", j("""{"from":"pattern","pattern":"(a+)+b"}""")), "source.extract.pattern")
        invalid(withSource("extract", j("""{"from":"pattern","pattern":"(?<=a)b"}""")), "source.extract.pattern")
        invalid(withSource("extract", j("""{"from":"json","x":1}""")), "source.extract.x")
        invalid(withSource("pick", j("""{"item":"a.__proto__"}""")), "source.pick.item")
        invalid(withSource("requestUrls", j("""{"movie":"{base}/m/{nope}"}""")), "source.requestUrls.movie")
        invalid(withSource("statuses", j("""{"notListed":[200]}""")), "source.statuses.notListed")
        invalid(withSource("fields", j("""{"url":"u"}""")), "source.fields.list")
        // An empty hooks object is fine.
        assertTrue(SourceSpec.check(withSource("hooks", j("{}"))) is Checked.Ok)
    }

    @Test fun keyTableIsByEngineVersion() {
        // Every engine 1 key Node knows is in the table at version 1; requests and secrets came with 2.
        val node = listOf("engine", "accepts", "base", "requestUrls", "requestHeaders", "extract", "pick", "output", "fields",
            "fileKind", "subtitles", "originalAudio", "playbackHeaders", "statuses", "expiry", "hooks", "budgetMs", "stepTimeoutMs")
        assertEquals(node.associateWith { 1 } + mapOf("requests" to 2, "secrets" to 2, "privateFields" to 3), SourceSpec.SOURCE_KEYS)
        assertEquals(mapOf("budgetMs" to 1, "stepTimeoutMs" to 1), SourceSpec.SOURCE_KEYS_UNTIL)
    }

    // ---- engine 2 (docs/provider-engine-spec.md sections 1, 2, 3.3, 6) ----

    private val records2: List<JsonObject> = Json.parseToJsonElement(File(dir, "records2.json").readText()).jsonObject
        .getValue("cases").jsonArray.map { it.jsonObject }

    @Test fun everyRecords2CaseWithAppEngine2() {
        var n = 0
        for (c in records2) {
            val name = c.getValue("name").jsonPrimitive.content
            val exp = c.getValue("expected").jsonObject
            val r = SourceSpec.check(c.getValue("record").jsonObject, appEngine = 2)
            when (exp.getValue("outcome").jsonPrimitive.content) {
                "invalid" -> {
                    assertTrue("$name: $r", r is Checked.Invalid)
                    val inv = exp.getValue("invalid").jsonObject
                    val path = inv.getValue("path").jsonPrimitive.content
                    val word = inv["contains"]?.jsonPrimitive?.content
                    assertTrue("$name: ${(r as Checked.Invalid).errors}", r.errors.any { it.startsWith("$path:") && (word == null || it.contains(word)) })
                }
                "skipped" -> assertTrue("$name: $r", r is Checked.Newer)
                else -> assertTrue("$name: $r", r is Checked.Ok)
            }
            n++
        }
        assertEquals(records2.size, n)
        println("records2.json: $n of ${records2.size} records checked with appEngine 2")
    }

    @Test fun engine2RecordIsNewerForAnEngine1App() {
        val r = SourceSpec.check(steps, appEngine = 1)
        assertEquals(Checked.Newer("fx2-steps", 2), r)
        assertEquals(3, ENGINE_VERSION)
    }

    private val steps = records2.first { it.getValue("name").jsonPrimitive.content == "steps-choose-take" }.getValue("record").jsonObject
    private fun v2(key: String, v: JsonElement?) = withSource(key, v, steps)
    private fun invalid2(entry: JsonObject, field: String) {
        val r = SourceSpec.check(entry, appEngine = 2)
        assertTrue("$field: $r", r is Checked.Invalid)
        assertTrue("$field in ${(r as Checked.Invalid).errors}", r.errors.any { it.startsWith(field) })
    }
    private fun ok2(entry: JsonObject) { val r = SourceSpec.check(entry, appEngine = 2); assertTrue("$r", r is Checked.Ok) }
    private fun step(name: String, extra: String = "") = """{"name":"$name","url":"{base}/x"$extra}"""

    @Test fun engine2Steps() {
        ok2(steps)
        invalid2(v2("requests", j("[${step("a", ",\"take\":{\"x\":\"id\"}")},${step("a")}]")), "source.requests.1.name: used twice")
        invalid2(v2("requests", j("[${step("a", ",\"take\":{\"x\":\"id\"}")},${step("b", ",\"take\":{\"x\":\"id\"}")},${step("c")}]")), "source.requests.1.take.x: value name used twice")
        invalid2(v2("requests", j("[${step("a")},${step("b")}]")), "source.requests.0: a step before the last")
        invalid2(v2("requests", j("[${step("a", ",\"method\":\"POST\"")}]")), "source.requests.0.body: required for POST")
        invalid2(v2("requests", j("[${step("a", ",\"body\":{\"type\":\"json\",\"fields\":{\"q\":\"{tmdb}\"}}")}]")), "source.requests.0.body: only with POST")
        ok2(v2("requests", j("[${step("a", ",\"method\":\"POST\",\"body\":{\"type\":\"form\",\"fields\":{\"q\":\"{title}\",\"n\":1,\"b\":true}}")}]")))
        invalid2(v2("requests", j("[${step("a", ",\"headers\":{\"Content-Type\":\"text/plain\"}")}]")), "source.requests.0.headers.Content-Type")
        invalid2(v2("requests", j("[${step("a", ",\"headers\":{\"X-Api-Key\":\"abc\"}")}]")), "source.requests.0.headers.X-Api-Key")
        invalid2(v2("requests", j("[${step("a", ",\"url\":\"{base}/{v.nope}\"")}]")), "source.requests.0.url: no earlier step")
        invalid2(v2("requests", j("[${step("a", ",\"url\":\"{base}/{secret.k}\"")}]")), "source.requests.0.url: secrets are server only")
        invalid2(v2("requests", j("[${step("a", ",\"url\":\"http://a.example/{tmdb}\"")}]")), "source.requests.0.url: must start with")
        invalid2(v2("requests", j("[]")), "source.requests: a list of 1 to 3")
        invalid2(v2("requestUrls", j("""{"movie":"{base}/m/{tmdb}"}""")), "source.requestUrls: not together with requests")
        invalid2(v2("extract", j("""{"from":"json"}""")), "source.extract: not together with requests")
        invalid2(v2("budgetMs", JsonPrimitive(5000)), "source.budgetMs: not with engine 2")
        invalid2(v2("requests", null), "source.requests: required")
    }

    @Test fun engine2FieldsSubtitlesStatuses() {
        fun fields(json: String) = v2("fields", j(json))
        ok2(fields("""{"list":"files","each":"variants","parent":{"language":"lang"},"url":"url","languageValue":"te","urlBase":"{base}/files/"}"""))
        invalid2(fields("""{"list":"files","url":"url","parent":{"language":"lang"}}"""), "source.fields.parent: only with each")
        invalid2(fields("""{"list":"files","url":"url","languageValue":"Klingon"}"""), "source.fields.languageValue")
        invalid2(fields("""{"list":"files","url":"url","urlBase":"{base}/{v.nope}/"}"""), "source.fields.urlBase")
        val master = withSource("output", JsonPrimitive("master"), steps)
        ok2(withSource("fields", j("""{"list":"masters","url":"u","language":"l","label":"n","urlBase":"answer"}"""), master))
        invalid2(withSource("fields", j("""{"url":"u","label":"n"}"""), master), "source.fields.label: only with list")
        ok2(v2("subtitles", j("""{"list":"subs","request":{"url":"{base}/subs/{v.mid}"},"urlBase":"answer"}""")))
        invalid2(v2("subtitles", j("""{"list":"subs","request":{"name":"x","url":"{base}/subs"}}""")), "source.subtitles.request.name: unknown field")
        ok2(v2("statuses", j("""{"notListed":[404,410],"throttled":[429,503],"expired":[403]}""")))
        invalid2(v2("statuses", j("""{"notListed":[500]}""")), "source.statuses.notListed")
        invalid2(v2("statuses", j("""{"throttled":[502]}""")), "source.statuses.throttled")
        invalid2(v2("statuses", j("""{"expired":[404]}""")), "source.statuses.expired: must not repeat")
        ok2(v2("pick", j("""{"item":"catalogue.{tmdb}.S{season}E{episode}"}""")))
        invalid2(v2("pick", j("""{"item":"catalogue.{title}"}""")), "source.pick.item")
        ok2(v2("playbackHeaders", j("""{"Referer":"{base}/"}""")))
        invalid2(v2("playbackHeaders", j("""{"Referer":"{base}/{timestamp}"}""")), "source.playbackHeaders.Referer")
    }

    @Test fun engine2Proof() {
        // A series needs pick.titleId or a choose.where on {tmdb}/{imdb}.
        val tv = v2("accepts", j("""{"movie":false,"tv":true,"id":"tmdb"}"""))
        ok2(tv)
        val noProof = withSource("requests", j("[${step("a")}]"), tv)
        invalid2(noProof, "source.pick.titleId: a series needs proof")
        ok2(withSource("pick", j("""{"item":"","titleId":"id"}"""), noProof))
        // {title} is not proof.
        invalid2(withSource("requests", j("[${step("a", ",\"choose\":{\"list\":\"r\",\"where\":[{\"path\":\"t\",\"equals\":\"{title}\"}]}")},${step("b")}]"), tv), "source.pick.titleId")
        // A film with checks.runtime false needs id proof.
        val filmV2 = withSource("requests", j("[${step("a")}]"), steps)
        ok2(filmV2)
        invalid2(JsonObject(filmV2 + ("checks" to j("""{"runtime":false}"""))), "source.pick.titleId: a film needs proof")
    }

    @Test fun engine1WithV2KeysNeedsEngine2() {
        invalid(withSource("requests", j("[${step("a")}]")), "source.requests: needs engine 2")
        invalid(withSource("fields", j("""{"list":"tracks","url":"file","each":"x"}""")), "source.fields.each: needs engine 2")
        invalid(withSource("subtitles", j("""{"list":"subs","urlBase":"answer"}""")), "source.subtitles.urlBase: needs engine 2")
        invalid(withSource("pick", j("""{"item":"a.{tmdb}"}""")), "source.pick.item: needs engine 2")
    }

    @Test fun missingIdOrSourceIsInvalid() {
        assertTrue(SourceSpec.check(buildJsonObject { put("source", good.getValue("source")) }) is Checked.Invalid)
        assertTrue(SourceSpec.check(JsonObject(good - "source")) is Checked.Invalid)
    }
}
