package com.chitram.app

import com.chitram.app.engine.Capabilities
import com.chitram.app.engine.SourceSpec
import com.chitram.app.engine.hooks.BodyHook
import com.chitram.app.engine.hooks.DecodeHooks
import com.chitram.app.engine.hooks.HookCtx
import com.chitram.app.engine.hooks.HookError
import com.chitram.app.engine.hooks.RootHook
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Node hook vectors (test/fixtures/engine-shared/hooks.json, kept equal to the Node hooks by
 * test/engineHookVectors.test.js) run on the app's decode hooks: the same value, partial flag,
 * error text and error kind. An OpenSSL error detail is compared up to the OpenSSL text.
 */
class DecodeHookVectorsTest {
    private val doc = Json.parseToJsonElement(listOf(File("../test/fixtures/engine-shared/hooks.json"), File("../../test/fixtures/engine-shared/hooks.json"))
        .first { it.exists() }.readText()).jsonObject

    private fun JsonObject.s(k: String) = (this[k] as? JsonPrimitive)?.content

    @Test fun everyVectorGivesNodesAnswer() {
        val label = doc.s("label")!!
        val failures = ArrayList<String>()
        val cases = doc.getValue("cases").jsonArray.map { it.jsonObject }
        for (c in cases) {
            val name = c.s("name")!!
            val hook = DecodeHooks.of(c.s("hook")) ?: run { failures += "$name: hook ${c.s("hook")} not registered"; null } ?: continue
            val secrets = c.getValue("secrets").jsonObject
            val ctx = HookCtx(label, c.getValue("secretNames").jsonArray.map { (it as JsonPrimitive).content },
                secret = { n -> (secrets[n] as? JsonPrimitive)?.content }, maxIterations = c.s("maxIterations")?.toLong())
            val expect = c.getValue("expect").jsonObject
            val got: JsonElement = try {
                when (hook) {
                    is RootHook -> runBlocking { hook.decode(c.getValue("root").jsonObject, ctx) }.let { JsonObject(mapOf("value" to it.value, "partial" to JsonPrimitive(it.partial))) }
                    is BodyHook -> JsonObject(mapOf("value" to hook.decode(c.s("body")!!, ctx)))
                    else -> error("no runner for ${hook.takes}")
                }
            } catch (e: HookError) {
                JsonObject(listOfNotNull("error" to JsonPrimitive(e.message), ("notCiphertext" to JsonPrimitive(true)).takeIf { e.notCiphertext },
                    ("keyError" to JsonPrimitive(true)).takeIf { e.keyError }).toMap())
            }
            val want = expect.s("error")?.let { err ->
                // OpenSSL detail (Node) against the JVM's: compare the text before it.
                if (err.contains("error:")) JsonObject(expect + ("error" to JsonPrimitive(err.substringBefore("error:")))) else expect
            } ?: expect
            val have = (got as JsonObject).s("error")?.let { err ->
                if (want.s("error") != err && err.startsWith(want.s("error")!!) && expect.s("error")!!.contains("error:")) JsonObject(got + ("error" to JsonPrimitive(want.s("error")!!))) else got
            } ?: got
            if (have != want) failures += "$name:\n  want $want\n  have $have"
        }
        println("[hook-vectors] ${cases.size} cases, ${failures.size} failures")
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
        assertTrue("vectors exist", cases.size >= 10)
    }

    @Test fun registryNamesFollowTheHookNameRule() {
        val ids = listOf("hubcloud", "onetouchtv", "castletv", "showsst", "vidrock", "vidout", "vidrift", "atlantic", "silverline", "netmirror", "mapple", "vaplayer", "multimovies", "gdmirror", "cineverse")
        for (n in DecodeHooks.ALL.keys) assertNull(n, SourceSpec.hookNameProblem(n, ids))
        assertEquals(DecodeHooks.ALL.keys, Capabilities.DECODE_HOOKS)
    }
}
