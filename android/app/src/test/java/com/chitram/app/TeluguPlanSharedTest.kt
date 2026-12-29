package com.chitram.app

import com.chitram.app.engine.parts.ClaimPlan
import com.chitram.app.resolve.shared.SourceKey
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Server twin: test/teluguPlanShared.test.js. One file of cases for both
 * (fixtures/multimovies/telugu-plan-cases.json): the app engine's plan (ClaimPlan, built from the
 * multimovies record as the engine builds it) must equal the server's.
 * Review of app 1.2.110 (2026-12-26), fault 3: [[A 1080p, B 480p header tam], [C]] lost
 * Telugu on all three rows; at b2f8b37 A kept it.
 */
class TeluguPlanSharedTest {
    private val doc = Json.parseToJsonElement(Fixtures.read("multimovies/telugu-plan-cases.json")).jsonObject
    private val sources = doc["sources"]!!.jsonObject

    private fun urlOf(id: String) =
        if (sources[id]!!.jsonObject["kind"]!!.jsonPrimitive.content == "mp4") "https://bcdnt.example/$id.mp4?sign=x" else "https://proxy.vidbolt.test/m/$id?f=.m3u8"

    private val claimPlan by lazy {
        val src = StepPartsReplay.record("multimovies").getValue("source").jsonObject
        val l = src.getValue("languages").jsonObject
        val c = l.getValue("oneClaimWins").jsonObject
        val m = c.getValue("evidence").jsonObject.getValue("mpd").jsonObject
        ClaimPlan(
            language = (c["language"] as JsonPrimitive).content,
            codes = m.getValue("codes").jsonObject.mapValues { (it.value as JsonPrimitive).content },
            mpdHost = (m["host"] as JsonPrimitive).content,
            signParams = (m["signParams"] as JsonArray).map { (it as JsonPrimitive).content },
            noneWords = (l.getValue("statedText").jsonObject["none"] as JsonArray).map { (it as JsonPrimitive).content },
            noSubtitleWords = true,
            genericNames = (l.getValue("stated").jsonObject.getValue("oneRendition").jsonObject["genericNames"] as JsonPrimitive).content,
        )
    }

    @Test fun everySharedCaseMatchesTheServer() {
        val cases = doc["cases"]!!.jsonArray.map { it.jsonObject }
        val failed = mutableListOf<String>()
        for (c in cases) {
            val name = c["name"]!!.jsonPrimitive.content
            val lists = c["lists"]!!.jsonArray.map { l -> l.jsonArray.map { id -> id.jsonPrimitive.content.let { urlOf(it) to sources[it]!!.jsonObject["language"]!!.jsonPrimitive.content } } }
            val files = sources.keys.filter { sources[it]!!.jsonObject["kind"]!!.jsonPrimitive.content == "mp4" }
                .associate { SourceKey.of(urlOf(it)) to sources[it]!!.jsonObject["quality"]!!.jsonPrimitive.content }
            val ev = c["evidence"]!!.jsonObject.entries.associate { (id, lang) ->
                SourceKey.of(urlOf(id)) to ClaimPlan.Evidence(true, lang.jsonPrimitive.content, header = "mp4")
            }
            val plan = claimPlan.plan(lists, ev, files)
            val want = c["expect"]!!.jsonObject.mapValues { it.value.jsonPrimitive.contentOrNull }
            val got = want.keys.associateWith { plan.sources[SourceKey.of(urlOf(it))]!!.language }
            if (got != want) failed += "$name: want $want got $got"
        }
        assertEquals(failed.joinToString("\n"), 0, failed.size)
    }
}
