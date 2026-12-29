package com.chitram.app

import com.chitram.app.resolve.shared.ClaimWinner
import com.chitram.app.engine.parts.MasterRow
import com.chitram.app.resolve.shared.SourceKey
import com.chitram.app.resolve.TaggedHls
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Shared engine parts give what their old brand copies gave; old names still answer (step 3, 2026-12-26). */
class EnginePartsTest {
    private val a = "https://sacdn.hakunaymatata.com/dash/5820588283537016992_0/master.m3u8?Policy=x"
    private val b = "https://sacdn.hakunaymatata.com/dash/5355663801620775816_0/master.m3u8"

    @Test fun sourceKeyIsTheOldMasterKey() {
        val wrapped = "https://bridge.example/hls?url=" + java.net.URLEncoder.encode("https://cdn.example/x/master.m3u8?sig=1", "UTF-8")
        assertEquals("5820588283537016992", SourceKey.of(a))
        assertEquals(SourceKey.of(wrapped), SourceKey.of("https://cdn.example/x/master.m3u8?sig=2"))
        assertEquals("https://cdn.example/x/master.m3u8?sig=1", SourceKey.unwrap(wrapped))
    }

    @Test fun lastClaimWinsMatchesBothOldCopies() {
        // The compiled copies' answers, pinned (their code is gone): the shared rule gives them.
        val te = { p: Pair<String, String> -> p.second == "Telugu" }
        val key = { p: Pair<String, String>, _: Int -> SourceKey.of(p.first) }
        assertEquals("5355663801620775816", ClaimWinner.lastClaimWins(listOf(listOf(a to "Telugu", b to "Telugu")), te, key, ""))
        assertEquals("", ClaimWinner.lastClaimWins(listOf(listOf(a to "Telugu"), listOf(b to "Telugu")), te, key, ""))
        assertNull(ClaimWinner.lastClaimWins(listOf(listOf(a to "Telugu", b to "Hindi")), te, key, ""))
        val one = { l: String -> l == "Telugu" }
        assertEquals(2, ClaimWinner.lastClaimWins(listOf(listOf("Telugu", "Tamil", "Telugu")), one, { _, i -> i }, null))
        assertNull(ClaimWinner.lastClaimWins(listOf(listOf("Telugu", "Tamil")), one, { _, i -> i }, null))
        assertEquals(2, ClaimWinner.lastClaimWins(listOf(listOf("ml" to 1, "ml" to 2)), { it.first == "ml" }, { p, _ -> p.second }, null))
    }

    /**
     * lastClaimWins with `out`, the same vectors as Node test/engineParts.test.js (wave 0 decision 8).
     * Item (lang, k); a claim is lang "te"; key k; out = keys in [out]; noneTogether "".
     * Want null = no winner, "" = claims never listed together, else the winning key.
     */
    @Test fun lastClaimWinsOutVectors() {
        class V(val name: String, val lists: List<List<Pair<String, Int>>>, val out: Set<Int>, val want: String?)
        val vectors = listOf(
            V("two claims in one list: last wins", listOf(listOf("te" to 1, "te" to 2)), emptySet(), "2"),
            V("out claim never wins, last open claim wins", listOf(listOf("te" to 1, "te" to 2, "te" to 3)), setOf(3), "2"),
            V("out claim keeps its place and orders the list", listOf(listOf("te" to 1, "te" to 3), listOf("te" to 2, "te" to 1)), setOf(3), "1"),
            V("out claim first in list, open claim after it wins", listOf(listOf("te" to 3, "te" to 1), listOf("te" to 2)), setOf(3), "1"),
            V("out leaves one open claim: nothing to drop", listOf(listOf("te" to 1, "te" to 2)), setOf(2), null),
            V("claims never listed together: none stands", listOf(listOf("te" to 1, "ml" to 5), listOf("te" to 2)), emptySet(), ""),
            V("same key twice counts once", listOf(listOf("te" to 1, "te" to 1)), emptySet(), null),
        )
        for (v in vectors) {
            val got = ClaimWinner.lastClaimWins(v.lists, { it.first == "te" }, { p, _ -> p.second.toString() }, "", { k -> k.toInt() in v.out })
            assertEquals(v.name, v.want, got)
        }
    }

    /** Fault 1: one length function with a per-record rule; a 0.66 copy (Leo 949229: 6407 s vs 163 min) under each. */
    @Test fun lengthRuleResolvesFromTheRecord() {
        val shorter = com.chitram.app.player.PlayPolicy.Runtime.SHORTER
        val mismatch = com.chitram.app.player.PlayPolicy.Runtime.MISMATCH
        assertEquals(com.chitram.app.engine.parts.LengthRule.oneLevel, com.chitram.app.engine.parts.lengthRuleOf(1))
        assertEquals(com.chitram.app.engine.parts.LengthRule.twoLevel, com.chitram.app.engine.parts.lengthRuleOf(2))
        assertEquals(com.chitram.app.engine.parts.LengthRule.twoLevel, com.chitram.app.engine.parts.lengthRuleOf(3))
        assertEquals(mismatch, com.chitram.app.engine.parts.lengthVerdict(com.chitram.app.engine.parts.LengthRule.oneLevel, 163, 6407.0))
        assertEquals(shorter, com.chitram.app.engine.parts.lengthVerdict(com.chitram.app.engine.parts.LengthRule.twoLevel, 163, 6407.0))
    }

    @Test fun masterRowIsTheOldTaggedRow() {
        val master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"te\",NAME=\"Telugu\",URI=\"te.m3u8\"\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,AUDIO=\"a\"\nv.m3u8\n"
        val url = "https://cdn.example/x/master.m3u8"
        val old = TaggedHls.row(master, url, "vidout", "VIDOUT", emptyMap())!!
        val now = MasterRow.row(master, url, "vidout", "VIDOUT", emptyMap())!!
        assertEquals(old, now)
        assertEquals("vidout-" + SourceKey.of(url), now.key)
        assertEquals(listOf("te"), now.audio.map { it.language })
    }
}
