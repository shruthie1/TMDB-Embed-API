package com.chitram.app

import com.chitram.app.resolve.MultiMoviesResolver
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Server twin: test/teluguPlanShared.test.js. One file of cases for both
 * (fixtures/multimovies/telugu-plan-cases.json): the app's plan must equal the server's.
 * Review of app 1.2.110 (2026-12-26), fault 3: [[A 1080p, B 480p header tam], [C]] lost
 * Telugu on all three rows; at b2f8b37 A kept it.
 */
class TeluguPlanSharedTest {
    private val doc = Json.parseToJsonElement(Fixtures.read("multimovies/telugu-plan-cases.json")).jsonObject
    private val sources = doc["sources"]!!.jsonObject

    private fun urlOf(id: String) =
        if (sources[id]!!.jsonObject["kind"]!!.jsonPrimitive.content == "mp4") "https://bcdnt.example/$id.mp4?sign=x" else "https://proxy.vidbolt.test/m/$id?f=.m3u8"

    @Test fun everySharedCaseMatchesTheServer() {
        val cases = doc["cases"]!!.jsonArray.map { it.jsonObject }
        val failed = mutableListOf<String>()
        for (c in cases) {
            val name = c["name"]!!.jsonPrimitive.content
            val lists = c["lists"]!!.jsonArray.map { l -> l.jsonArray.map { id -> id.jsonPrimitive.content.let { urlOf(it) to sources[it]!!.jsonObject["language"]!!.jsonPrimitive.content } } }
            val files = sources.keys.filter { sources[it]!!.jsonObject["kind"]!!.jsonPrimitive.content == "mp4" }
                .associate { MultiMoviesResolver.masterKey(urlOf(it)) to sources[it]!!.jsonObject["quality"]!!.jsonPrimitive.content }
            val ev = c["evidence"]!!.jsonObject.entries.associate { (id, lang) ->
                MultiMoviesResolver.masterKey(urlOf(id)) to MultiMoviesResolver.Companion.MpdResult(true, lang.jsonPrimitive.content, header = "mp4")
            }
            val plan = MultiMoviesResolver.mpdLanguagePlan(lists, ev, files)
            val want = c["expect"]!!.jsonObject.mapValues { it.value.jsonPrimitive.contentOrNull }
            val got = want.keys.associateWith { plan.sources[MultiMoviesResolver.masterKey(urlOf(it))]!!.language }
            if (got != want) failed += "$name: want $want got $got"
        }
        assertEquals(failed.joinToString("\n"), 0, failed.size)
    }
}
