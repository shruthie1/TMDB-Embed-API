package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.AudioChoice
import com.chitram.app.player.LanguageSummary
import com.chitram.app.player.LoadingModel
import com.chitram.app.player.MenuPresentation
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayerVm
import com.chitram.app.player.SourceJoin
import com.chitram.app.resolve.FileTags
import org.junit.Test

/**
 * Measurement only (gc-churn study). The Fire TV list at 12:13:15 had the 33 on-device
 * MultiMovies rows, each carrying the 29 VidBolt master languages (log 12:13:09.045),
 * when the ?full=1 answer (81 rows) arrived. [LeoList.shown] rebuilds that list.
 */
class AllocLeoTest {
    private val mx: Any = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
    private val alloc = Class.forName("com.sun.management.ThreadMXBean").getMethod("getThreadAllocatedBytes", Long::class.javaPrimitiveType)
    private fun now(): Long = alloc.invoke(mx, Thread.currentThread().id) as Long

    private fun measure(name: String, reps: Int, block: () -> Any?) {
        repeat(2) { block() }
        val b0 = now(); val t0 = System.nanoTime()
        repeat(reps) { block() }
        val per = (now() - b0) / reps
        val us = (System.nanoTime() - t0) / reps / 1000
        println("ALLOC %-52s %,14d B/call %,9d us/call".format(name, per, us))
    }

    @Test fun breakdown() {
        val more = LeoList.more()
        val shown = LeoList.shown()
        fun key(s: Source) = s.provider.lowercase() to FileTags.fileKey(s.directUrl ?: s.url)
        measure("fileKey plain vidbolt url", 2000) { FileTags.fileKey("https://api.vidbolt.cymru/d/03/movies/29/949229/v/main/master.m3u8") }
        measure("fileKey proxy-wrapped plain url", 2000) { FileTags.fileKey("http://vm.example.com/m3u8-proxy?url=https%3A%2F%2Fapi.vidbolt.cymru%2Fd%2F03%2Fmovies%2F29%2F949229%2Fv%2Fmain%2Fmaster.m3u8") }
        measure("fileKey dotless path + query (sha1)", 2000) { FileTags.fileKey("https://h8.example.com/p203/abcdef?token=1&e=2") }
        var calls = 0
        measure("A toSource x full rows", 5) { more.streams.mapIndexedNotNull { i, r -> Ranking.toSource(r, i, LeoList.codecs) } }
        measure("B key() matrix full x shown", 3) {
            calls = 0
            more.streams.forEachIndexed { i, r -> val f = Ranking.toSource(r, i, LeoList.codecs) ?: return@forEachIndexed
                val k = key(f); shown.indices.filter { calls++; key(shown[it]) == k } }
        }
        println("ALLOC   key() calls per compute (inner) = $calls")
        val plainCost = shown.sumOf { s -> val b = now(); FileTags.fileKey(s.directUrl ?: s.url); now() - b } // first touch
        println("ALLOC   sum fileKey over shown rows once = $plainCost B")
    }

    @Test fun leo() {
        val more = LeoList.more()
        val shown = LeoList.shown()
        println("ALLOC shown=${shown.size} (device mm=${shown.count { it.onDevice == "multimovies" }}, langs/mm=${shown.first { it.onDevice == "multimovies" }.languages.size}) full=${more.streams.size}")
        val merged = Ranking.mergeMoreLanguages(shown, more, "Telugu", LeoList.codecs).first
        println("ALLOC merged=${merged.size}")
        val mm = shown.first { it.onDevice == "multimovies" }
        measure("Ranking.tier(29-lang row, Telugu)", 2000) { Ranking.tier(mm, "Telugu") }
        measure("Ranking.sameLanguage(Czech, Telugu)", 2000) { Ranking.sameLanguage("Czech", "Telugu") }
        measure("FileTags.fileKey(mm url)", 2000) { FileTags.fileKey(mm.url) }
        measure("Ranking.rank(merged ${merged.size})", 5) { Ranking.rank(merged, "Telugu") }
        measure("Ranking.applyPin(merged)", 5) { Ranking.applyPin(merged, "CastleTV", "Telugu") }
        measure("Ranking.merge(shown, fresh48)", 5) { Ranking.merge(shown, merged.filter { m -> shown.none { it.id == m.id } }, "Telugu", "CastleTV") }
        measure("Ranking.mergeMoreLanguages (one compute)", 3) { Ranking.mergeMoreLanguages(shown, more, "Telugu", LeoList.codecs, "CastleTV", false, 165) }
        val snap = SourceJoin.Snap(shown, emptyMap(), emptyMap(), emptySet())
        measure("SourceJoin.prepare(merged)", 5) { SourceJoin.prepare(merged, snap) }
        measure("PlayPolicy.ordered(merged)", 5) { PlayPolicy.ordered(merged, emptySet(), "Telugu", 720) }
        val cur = merged.first()
        measure("chip audioLabel(merged)", 5) {
            PlayerVm.audioLabel(PlayerVm.audioMenu(emptyList(), merged, cur, LoadingModel.langOf(cur, "Telugu"), LoadingModel.langOf(cur, "Telugu")), cur, "Telugu")
        }
        measure("AudioChoice.index(merged)", 5) { AudioChoice.index(merged) }
        measure("AddAudio.offers(merged)", 5) { com.chitram.app.player.AddAudio.offers(merged, cur, setOf("telugu"), onDevicePath = true) }
        measure("playableAudioLanguages x merged", 5) { merged.map { Ranking.playableAudioLanguages(it) } }
        measure("MenuPresentation.audioRows-free audioMenu body", 5) { PlayerVm.audioMenu(emptyList(), merged, cur, "Telugu", "Telugu") }
        measure("server groups summary(merged)", 5) {
            MenuPresentation.providers(merged).map { rows -> LanguageSummary.of(MenuPresentation.summaryLanguages(rows), "Telugu", "Telugu", AudioChoice.order(null, emptyList())) }
        }
    }
}
