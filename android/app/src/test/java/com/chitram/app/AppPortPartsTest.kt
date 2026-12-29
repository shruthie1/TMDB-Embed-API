package com.chitram.app

import com.chitram.app.engine.InlinePlaylists
import com.chitram.app.engine.parts.ClaimPlan
import com.chitram.app.resolve.shared.SourceKey
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Deleted-tests audit, pure parts: the old compiled VidBolt / ShowSST rules that no remaining test held,
 * run on the engine parts the app uses now (ClaimPlan from the shipped multimovies record, InlinePlaylists).
 */
class AppPortPartsTest {
    private val src = AppServersReplay.record("multimovies").source
    private val plan by lazy {
        val l = src.getValue("languages").jsonObject
        val c = l.getValue("oneClaimWins").jsonObject
        val m = c.getValue("evidence").jsonObject.getValue("mpd").jsonObject
        ClaimPlan(language = (c["language"] as JsonPrimitive).content,
            codes = m.getValue("codes").jsonObject.mapValues { (it.value as JsonPrimitive).content },
            mpdHost = (m["host"] as JsonPrimitive).content, signParams = (m["signParams"] as JsonArray).map { (it as JsonPrimitive).content },
            noneWords = (l.getValue("statedText").jsonObject["none"] as JsonArray).map { (it as JsonPrimitive).content }, noSubtitleWords = true,
            genericNames = (l.getValue("stated").jsonObject.getValue("oneRendition").jsonObject["genericNames"] as JsonPrimitive).content)
    }
    private val mpdFix by lazy { Json.parseToJsonElement(Fixtures.read("multimovies/mpd-lang-titles.json")).jsonObject }
    private val mpdTemplate by lazy { Fixtures.read("multimovies/salaar-7844085959171131184-index.mpd") }
    private fun mpdWith(lang: String?) = mpdTemplate.replace(" lang=\"tel\"", if (lang != null) " lang=\"$lang\"" else "")

    /** MultiMoviesApkTest.mpdUrlKeepsTheSignedQueryAndNeedsOne, PhasedStepsTest.claimPlanMpdAddressAndInfoMatchTheCompiledResolver. */
    @Test fun `mpd address keeps the signed query, needs one, and reads the audio tag`() {
        val inner = "https%3A%2F%2Fsacdn.hakunaymatata.com%2Fdash%2F5355663801620775816_0_0_1080_h265_623%2Fmaster.m3u8"
        assertEquals("https://sacdn.hakunaymatata.com/dash/5355663801620775816_0_0_1080_h265_623/index.mpd?Policy=P_&Signature=S~x&Key-Pair-Id=K",
            plan.mpdUrlOf("https://old-mode-b611.fykko14.workers.dev/?url=$inner&Policy=P_&Signature=S~x&Key-Pair-Id=K"))
        assertNull("unsigned", plan.mpdUrlOf("https://h/?url=$inner"))
        assertNull("another host", plan.mpdUrlOf("https://img.rousav.tech/media/031fe7b1d27fd6aa800d/index.m3u8?Policy=a&Signature=b&Key-Pair-Id=c"))
        assertEquals("tel", ClaimPlan.mpdAudioLang(mpdWith("tel")))
        assertNull(ClaimPlan.mpdAudioLang(mpdWith(null)))
        val info = ClaimPlan.mpdInfo(mpdWith("tel"))
        println("PORT mpdInfo ok=${info.ok} lang=${info.lang} levels=${info.levels.map { it.height }} codecs=${info.codecs}")
        assertTrue(info.ok)
        assertEquals("tel", info.lang)
        assertTrue("720 level: ${info.levels.map { it.height }}", 720 in info.levels.map { it.height })
        assertTrue("hevc codec: ${info.codecs}", info.codecs.orEmpty().contains("hvc1") || info.codecs.orEmpty().contains("hev1"))
        assertFalse(ClaimPlan.mpdInfo("<MPD></MPD>").ok)
    }

    private fun lists(id: String) = mpdFix["titles"]!!.jsonObject[id]!!.jsonObject["answers"]!!.jsonArray.map { a ->
        a.jsonObject["sources"]!!.jsonArray.map { it.jsonObject["url"]!!.jsonPrimitive.content to it.jsonObject["language"]?.jsonPrimitive?.contentOrNull }
    }.filter { it.isNotEmpty() }

    /** MultiMoviesApkTest.mpdLangPlanFollowsTheServerRule: KGF2 with position 0 given hin. */
    @Test fun `mpd codes follow the record rule on KGF2`() {
        val kgf = lists("587412")
        val tags = mapOf("2871208402850570248" to "hin", "940721918355932584" to "kan", "3461436953068011736" to "eng", "1207594074979664368" to "und", "68264836194533344" to "tel")
        val ev = kgf.flatten().associate { (u, _) -> SourceKey.of(u) to ClaimPlan.Evidence(true, tags[SourceKey.of(u)]) }
        val p = plan.plan(kgf, ev)
        assertFalse(p.fallback)
        assertEquals("Hindi", p.sources["2871208402850570248"]!!.language)
        assertEquals("Kannada", p.sources["940721918355932584"]!!.language)
        assertEquals("eng is ignored", "Bengali", p.sources["3461436953068011736"]!!.language)
        assertEquals("und is ignored", "Hindi", p.sources["1207594074979664368"]!!.language)
        assertEquals("Telugu", p.sources["68264836194533344"]!!.language)
        assertEquals(1, p.claims); assertEquals(1, p.proven); assertEquals(1, p.fixed)
        val failed = plan.plan(kgf, ev + ("940721918355932584" to ClaimPlan.Evidence(false, error = "HTTP 503")))
        assertTrue(failed.fallback)
        assertEquals(0, failed.proven)
    }

    /** VidboltReviveTest.provenTeluguClaimsNeverDropInTheFallbackWhateverTheOrder. */
    @Test fun `proven Telugu claims never drop in the fallback whatever the order`() {
        val dashA = "https://sacdn.hakunaymatata.com/dash/111_0_0_1080_h264_1/master.m3u8?Policy=P&Signature=S&Key-Pair-Id=K"
        val dashB = "https://sacdn.hakunaymatata.com/dash/222_0_0_720_h264_1/master.m3u8?Policy=P&Signature=S&Key-Pair-Id=K"
        val hlsA = "https://proxy.vidbolt.test/m/teA?f=.m3u8"
        val hlsB = "https://proxy.vidbolt.test/m/teB?f=.m3u8"
        val provenList = listOf(dashA to "Telugu", dashB to "Telugu")
        val hlsList = listOf(hlsA to "Telugu", hlsB to "Telugu")
        val k = { u: String -> SourceKey.of(u) }
        val ev = mapOf(k(dashA) to ClaimPlan.Evidence(true, "tel"), k(dashB) to ClaimPlan.Evidence(true, "tel"))
        val orders = mapOf(
            "HLS answer first" to listOf(hlsList, provenList),
            "proven answer first" to listOf(provenList, hlsList),
            "one answer, HLS last" to listOf(provenList + hlsList),
            "one answer, HLS first" to listOf(hlsList + provenList),
        )
        for ((name, l) in orders) {
            val p = plan.plan(l, ev)
            assertTrue(name, p.fallback)
            for ((u, _) in provenList) {
                assertFalse("$name: $u proven, never dropped", p.sources[k(u)]!!.drop)
                assertEquals("$name: $u", "Telugu", p.sources[k(u)]!!.language)
            }
            // Unproven claims keep "last listed wins" (old MultiMoviesResolver.teluguClaimWinner, now ClaimPlan.winner).
            val winner = plan.winner(l)
            println("PORT order $name winner=$winner hlsDrop=${hlsList.map { p.sources[k(it.first)]!!.drop }}")
            for ((u, _) in hlsList) assertEquals("$name: $u", winner != k(u), p.sources[k(u)]!!.drop)
        }
        // A claim whose own tag says tam is contrary proof: it drops while another claim stays.
        val bare = plan.plan(listOf(hlsList, provenList), mapOf(k(dashA) to ClaimPlan.Evidence(true, "tam")))
        assertTrue("old rule: HLS first, its last claim wins, dashB drops", bare.sources[k(dashB)]!!.drop)
        assertTrue(bare.sources[k(dashA)]!!.drop)
    }

    /** ShowsstOneTouchApkTest.showsstPlaylistWithARelativeUriIsNotUsed: the engine's inline playlist check. */
    @Test fun `an inline playlist with a relative, http or keyed uri is not used`() {
        assertTrue(InlinePlaylists.usable("#EXTM3U\n#EXTINF:1,\nhttps://a/0.ts\n"))
        for (bad in listOf("x", "", "#EXTM3U\n", "#EXTM3U\n0.ts\n", "#EXTM3U\nhttp://a/0.ts\n", "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\nhttps://a/0.ts\n"))
            assertFalse(bad, InlinePlaylists.usable(bad))
    }
}
