package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.AddAudio
import com.chitram.app.player.AudioChoice
import com.chitram.app.player.LanguageSummary
import com.chitram.app.player.LoadingModel
import com.chitram.app.player.MenuPresentation
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayerVm
import org.junit.Test

/** Measurement only (gc-churn study): bytes allocated per call on this thread. */
class AllocProbeTest {
    private val codecs = CodecSupport { _, _ -> true }
    // android.jar on the compile classpath has no java.lang.management: reach it by reflection.
    private val mx: Any = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
    private val alloc = Class.forName("com.sun.management.ThreadMXBean").getMethod("getThreadAllocatedBytes", Long::class.javaPrimitiveType)
    private fun now(): Long = alloc.invoke(mx, Thread.currentThread().id) as Long

    private fun measure(name: String, reps: Int, block: () -> Any?) {
        repeat(3) { block() }
        val b0 = now(); val t0 = System.nanoTime()
        repeat(reps) { block() }
        val per = (now() - b0) / reps
        val us = (System.nanoTime() - t0) / reps / 1000
        println("ALLOC %-48s %,12d B/call %,8d us/call".format(name, per, us))
    }

    @Test fun probe() {
        for (name in listOf("streams-949229-full.json", "streams-800383.json", "streams-965489.json", "streams-857598.json")) {
            val text = Fixtures.read("lists/$name")
            val r = Api.json.decodeFromString(StreamsResponse.serializer(), text)
            val list = Ranking.fromResponse(r, "Telugu", codecs)
            val langs = r.streams.sumOf { it.languages.size }
            val cat = r.streams.sumOf { it.catalogLanguages.size }
            println("ALLOC == $name raw=${r.streams.size} rows=${list.size} languages[]=$langs catalogLanguages[]=$cat")
            measure("decode", 20) { Api.json.decodeFromString(StreamsResponse.serializer(), text) }
            measure("toSource all rows", 20) { r.streams.mapIndexedNotNull { i, s -> Ranking.toSource(s, i, codecs) } }
            val raw = r.streams.mapIndexedNotNull { i, s -> Ranking.toSource(s, i, codecs) }
            measure("merge/rank", 20) { Ranking.merge(raw, emptyList(), "Telugu") }
            measure("fromResponse", 20) { Ranking.fromResponse(r, "Telugu", codecs) }
            measure("PlayPolicy.ordered", 20) { PlayPolicy.ordered(list, emptySet(), "Telugu", 720) }
            val cur = list.first()
            measure("AudioChoice.index", 50) { AudioChoice.index(list) }
            measure("AudioChoice.candidates Telugu", 50) { AudioChoice.candidates(list, "Telugu") }
            measure("AddAudio.offers", 50) { AddAudio.offers(list, cur, setOf("telugu"), onDevicePath = true) }
            measure("audioMenu (tracks unknown)", 50) {
                PlayerVm.audioMenu(emptyList(), list, cur, LoadingModel.langOf(cur, "Telugu"), LoadingModel.langOf(cur, "Telugu"))
            }
            measure("audioLabel path (chip)", 50) {
                val items = PlayerVm.audioMenu(emptyList(), list, cur, LoadingModel.langOf(cur, "Telugu"), LoadingModel.langOf(cur, "Telugu"))
                PlayerVm.audioLabel(items, cur, "Telugu")
            }
            measure("server groups summary", 50) {
                MenuPresentation.providers(list).map { rows -> LanguageSummary.of(MenuPresentation.summaryLanguages(rows), "Telugu", "Telugu", AudioChoice.order(null, emptyList())) }
            }
        }
        measure("languageCode(Telugu)", 200) { Ranking.languageCode("Telugu") }
        measure("languageCode(Czech)", 200) { Ranking.languageCode("Czech") }
        measure("languageCode(xx-unknown)", 200) { Ranking.languageCode("Dual") }
        measure("languageLabel(te)", 200) { Ranking.languageLabel("te") }
        measure("languageLabel(Telugu)", 200) { Ranking.languageLabel("Telugu") }
        measure("sameLanguage(Telugu,te)", 200) { Ranking.sameLanguage("Telugu", "te") }
        val leo = Ranking.fromResponse(Api.json.decodeFromString(StreamsResponse.serializer(), Fixtures.read("lists/streams-949229-full.json")), "Telugu", codecs)
        val many = leo.maxBy { it.languages.size }
        println("ALLOC widest row ${many.provider} languages=${many.languages.size}")
        measure("playableAudioLanguages(widest)", 200) { Ranking.playableAudioLanguages(many) }
    }
}
