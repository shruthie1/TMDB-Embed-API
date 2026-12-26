package com.chitram.app

import com.chitram.app.engine.Grammar
import com.chitram.app.engine.SourceSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The value grammar against the shared vectors Node also reads
 * (test/fixtures/engine-shared/, test/engineShared.test.js). Every case in each
 * file is checked; a count mismatch fails, so a new case cannot be skipped.
 */
class EngineGrammarSharedTest {
    private val dir = listOf(File("../test/fixtures/engine-shared"), File("../../test/fixtures/engine-shared")).first { it.isDirectory }
    private val json = Json { }

    private fun cases(file: String): List<JsonObject> =
        json.parseToJsonElement(File(dir, file).readText()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }

    private fun JsonObject.name() = getValue("name").jsonPrimitive.content
    private fun JsonObject.text(k: String) = getValue(k).jsonPrimitive.content
    private fun JsonObject.isNull(k: String) = get(k) == null || get(k) is JsonNull

    /** Runs check on every case; asserts all ran and prints the count. */
    private fun each(file: String, check: (JsonObject) -> Unit) {
        val all = cases(file)
        var n = 0
        for (c in all) { check(c); n++ }
        assertEquals(file, all.size, n)
        assertTrue("$file has cases", n > 0)
        println("engine-shared $file: $n of ${all.size} cases checked")
    }

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it.toInt() and 0xff) }

    @Test fun base64() = each("base64.json") { c ->
        val out = Grammar.base64(c.text("input"), c.text("mode"))
        if (c["error"]?.jsonPrimitive?.boolean == true) assertNull(c.name(), out)
        else assertEquals(c.name(), c.text("hex"), out?.let(::hex))
    }

    @Test fun dates() = each("dates.json") { c ->
        val want = if (c.isNull("epochMs")) null else c.getValue("epochMs").jsonPrimitive.long
        assertEquals(c.name(), want, Grammar.date(c["input"]))
    }

    @Test fun numbers() = each("numbers.json") { c ->
        val want = if (c.isNull("int")) null else c.getValue("int").jsonPrimitive.long
        assertEquals(c.name(), want, Grammar.int(c["input"]))
    }

    @Test fun addresses() = each("addresses.json") { c ->
        val input = c.text("input")
        val ok = c.getValue("ok").jsonPrimitive.boolean
        assertEquals(c.name(), if (ok) c.text("href") else null, Grammar.httpsUrl(input))
        assertEquals("${c.name()} link", if (ok) input else null, Grammar.httpsLink(JsonPrimitive(input)))
    }

    @Test fun patterns() = each("patterns.json") { c ->
        val p = c.text("pattern")
        val valid = c.getValue("valid").jsonPrimitive.boolean
        assertEquals("${c.name()} valid", valid, Grammar.patternValid(p))
        val want = if (c.isNull("group1")) null else c.text("group1")
        assertEquals("${c.name()} group1", want, Grammar.firstGroup(p, c.text("text")))
    }

    @Test fun paths() = each("paths.json") { c ->
        val p = c.text("path")
        assertEquals("${c.name()} valid", c.getValue("valid").jsonPrimitive.boolean, Grammar.pathValid(p))
        // Kotlin follows spec 3.1 where a case says so (array `length` is missing).
        val missing = !c.containsKey("value") || c["kotlin"]?.jsonPrimitive?.content == "missing"
        val got: JsonElement? = Grammar.at(c.getValue("object"), p)
        if (missing) assertNull("${c.name()} missing", got) else assertEquals(c.name(), c.getValue("value"), got)
    }

    @Test fun strings() = each("strings.json") { c ->
        when (c["kind"]?.jsonPrimitive?.content) {
            null -> assertEquals(c.name(), if (c.isNull("string")) null else c.text("string"), Grammar.str(c["input"]))
            "seasonMatch" -> assertEquals(c.name(), c.getValue("match").jsonPrimitive.boolean, Grammar.seasonMatch(c["a"], c["b"]))
            "quality" -> assertEquals(c.name(), c.text("quality"), Grammar.quality(c["input"], c.getValue("engine").jsonPrimitive.int))
            else -> throw AssertionError("${c.name()}: unknown kind")
        }
    }

    @Test fun languages() = each("languages.json") { c ->
        assertEquals("${c.name()} canonical", if (c.isNull("canonical")) null else c.text("canonical"), Grammar.canonicalLanguage(c["input"]))
        assertEquals("${c.name()} known", if (c.isNull("known")) null else c.text("known"), Grammar.knownLanguage(c["input"]))
    }

    /** Kotlin regex has no time limit of its own: a slow run stops at the deadline instead of hanging. */
    /** Hook name rule (Node jsonSourceHooks.nameProblem); every name this app registers passes it. */
    @Test fun hookNames() {
        val doc = json.parseToJsonElement(File(dir, "hooknames.json").readText()).jsonObject
        val ids = doc.getValue("ids").jsonArray.map { it.jsonPrimitive.content }
        val records = listOf(File("../lib/providers/records.json"), File("../../lib/providers/records.json")).first { it.exists() }
        val recDoc = json.parseToJsonElement(records.readText()).jsonObject
        val recIds = (recDoc.getValue("providers").jsonArray + (recDoc["retired"]?.jsonArray ?: JsonArray(emptyList())))
            .map { it.jsonObject.getValue("id").jsonPrimitive.content }
        assertEquals("ids are every shipped and retired record id", recIds.sorted(), ids.sorted())
        each("hooknames.json") { c ->
            val p = SourceSpec.hookNameProblem(c.text("hook"), ids)
            assertEquals("${c.name()}: $p", c.getValue("ok").jsonPrimitive.boolean, p == null)
        }
        for ((point, names) in SourceSpec.HOOKS) for (n in names) assertNull("$point $n", SourceSpec.hookNameProblem(n, recIds))
    }

    @Test fun slowPatternStopsAtTheLimit() {
        val p = "(a*)a*a*a*c" // no nested repeat, still polynomial-slow over a long run of a
        assertTrue(Grammar.patternValid(p))
        val text = "a".repeat(Grammar.TEXT_MAX * 2)
        val t0 = System.nanoTime()
        val r = runCatching { Grammar.firstGroup(p, text) }
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue("stopped in $ms ms", ms < 5_000)
        assertTrue("timed out: ${r.exceptionOrNull()}", r.exceptionOrNull() is Grammar.PatternTimeout)
    }

    /** Spec 3.3. Expected strings written by Node 24 (encodeURIComponent, URLSearchParams). */
    @Test fun templates() {
        val s = "a b&c=d/é?~*'()!_.-+\uD83D\uDE00"
        assertEquals("a%20b%26c%3Dd%2F%C3%A9%3F~*'()!_.-%2B%F0%9F%98%80", Grammar.encodeURIComponent(s))
        assertEquals("q+k=a+b%26c%3Dd%2F%C3%A9%3F%7E*%27%28%29%21_.-%2B%F0%9F%98%80&n=1%2B1",
            Grammar.formEncode(listOf("q k" to s, "n" to "1+1")))
        val vals = mapOf("base" to "https://a.example/", "tmdb" to "550", "title" to "Rang De", "v.dir" to "https://c.example/x y", "season" to "1")
        assertEquals("https://a.example/s/Rang%20De/550", Grammar.fillTemplate("{base}/s/{title}/{tmdb}", "url", vals::get))
        // A {v.*} that starts a URL template is an address taken from an answer: raw.
        assertEquals("https://c.example/x y/Rang%20De", Grammar.fillTemplate("{v.dir}/{title}", "url", vals::get))
        assertEquals("Rang De", Grammar.fillTemplate("{title}", "raw", vals::get))
        assertEquals("cat.550.S1", Grammar.fillTemplate("cat.{tmdb}.S{season}", "path", vals::get))
        val blank = runCatching { Grammar.fillTemplate("{base}/{year}", "url", vals::get) }.exceptionOrNull() as Grammar.TemplateValue
        assertEquals("TEMPLATE_VALUE" to "year", blank.code to blank.placeholder)
        val dot = runCatching { Grammar.fillTemplate("x.{v.dir}", "path") { "a.b" } }.exceptionOrNull() as Grammar.TemplateValue
        assertEquals("PATH_VALUE", dot.code)
        assertEquals(listOf("base", "v.dir"), Grammar.scanTemplate("{base}/{v.dir}/{base}", values = listOf("dir")))
        for ((t, why) in listOf("{base}/{v.dir}" to "no earlier step", "{secret.k}" to "not named", "{nope}" to "unknown placeholder", "{base}/}" to "lone")) {
            val e = runCatching { Grammar.scanTemplate(t) }.exceptionOrNull()
            assertTrue("$t: $e", e is IllegalArgumentException && e.message!!.contains(why))
        }
        assertTrue(Grammar.headerValueOk("a b"))
        assertTrue(!Grammar.headerValueOk("a\r\nX-Evil: 1"))
    }

    @Test fun base64UrlAndStdGiveTheSameBytes() {
        assertArrayEquals(Grammar.base64("+/8=", "std"), Grammar.base64("-_8", "url"))
    }
}
