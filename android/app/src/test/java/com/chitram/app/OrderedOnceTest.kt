package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.PlayPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Fire TV 1.2.98 (2026-12-25, Leo 949229): two failovers froze Main for 1237 and 1314 ms.
 * Stack (release mapping): PlayPolicy.ordered thenBy -> fileKey -> DeviceEvents.identity ->
 * okhttp HttpUrl parse, once per comparison. The key is now worked out once per row.
 *
 * The lists are real server answers saved on 2026-12-24 (60 to 85 rows), with every host,
 * path and query value replaced by placeholders; rows that shared a file still share one.
 * [legacy] is the 1.2.98 comparator, word for word, so the order is proven the same.
 */
class OrderedOnceTest {
    private val codecs = CodecSupport { _, _ -> true }
    private val names = listOf("streams-949229-full.json", "streams-800383.json", "streams-965489.json", "streams-857598.json")

    private fun list(name: String): List<Source> {
        val r = Api.json.decodeFromString(StreamsResponse.serializer(), Fixtures.read("lists/$name"))
        return Ranking.fromResponse(r, "Telugu", codecs)
    }

    /** PlayPolicy.ordered as shipped in 1.2.98 (the reference order). */
    private fun legacy(sources: List<Source>, dead: Set<String>, lang: String?, height: Int?, proven: Set<String>, refused: Set<String>, key: (Source) -> String?): List<Source> {
        // Weighted order (favourites spec item 8): when the device lift moved rows, failover walks the ranked list.
        val h = height?.takeIf { it > 0 }?.takeIf { PlayPolicy.sameLift(sources) }
        fun langRank(s: Source): Int = PlayPolicy.langRank(s, lang)
        fun dist(s: Source): Int {
            if (h == null) return 0
            val sh = Ranking.height(s)
            return if (sh <= 0) Int.MAX_VALUE else kotlin.math.abs(sh - h)
        }
        val deadFiles = sources.filter { it.id in dead }.mapNotNullTo(HashSet()) { key(it) }
        return sources.withIndex()
            .filter { (_, s) -> s.id !in dead }
            .sortedWith(
                compareBy<IndexedValue<Source>> { if (it.value.lengthSuspect) 1 else 0 }
                    .thenBy { if (it.value.unsupported) 1 else 0 }
                    .thenBy { if (langRank(it.value) == 2) 1 else 0 }
                    .thenBy { if (deadFiles.isNotEmpty() && key(it.value) in deadFiles) 1 else 0 }
                    .thenBy { langRank(it.value) }
                    .thenBy { if (langRank(it.value) == 1) Ranking.langRankOrder(it.value) else 0 }
                    .thenBy { if (it.value.bytesRefused) 1 else 0 }
                    .thenBy { if (refused.isNotEmpty() && it.value.id in refused) 1 else 0 }
                    .thenBy { if (proven.isNotEmpty() && it.value.id in proven) 0 else 1 }
                    .thenBy { dist(it.value) }
                    .thenBy { it.index },
            )
            .map { it.value }
    }

    /** The first row with a file key: a dead row like the TV's NetMirror row (tv.imgcdn.kim/.../81218917.m3u8). */
    private fun keyed(rows: List<Source>): Source = rows.first { PlayPolicy.fileKey(it) != null }

    private data class Case(val dead: Set<String>, val lang: String?, val height: Int?, val proven: Set<String>, val refused: Set<String>)

    /** Dead sets that hit shared files: the head, the head provider, each file that repeats. */
    private fun cases(rows: List<Source>): List<Case> {
        val ids = rows.map { it.id }
        val byFile = rows.groupBy { PlayPolicy.fileKey(it) }.filterKeys { it != null }.values.filter { it.size > 1 }
        val deads = buildList {
            add(emptySet())
            add(setOf(ids[0]))
            add(setOf(keyed(rows).id))
            add(ids.take(3).toSet())
            add(rows.filter { it.provider == rows[0].provider }.map { it.id }.toSet())
            byFile.take(6).forEach { add(setOf(it[0].id)) }
            add(ids.filterIndexed { i, _ -> i % 4 == 0 }.toSet())
        }
        val out = ArrayList<Case>()
        for (d in deads) for (lang in listOf("Telugu", "Hindi", "Tamil", null)) for (h in listOf(null, 720, 1080)) {
            out += Case(d, lang, h, emptySet(), emptySet())
        }
        // Race sets on one case per dead set.
        for (d in deads) out += Case(d, "Telugu", 1080, setOf(ids[ids.size - 1], ids[ids.size / 2]), setOf(ids[1], ids[ids.size / 3]))
        return out
    }

    @Test fun orderIsTheSameAsBeforeOnRealLists() {
        var checked = 0
        for (name in names) {
            val rows = list(name)
            assertTrue("$name has ${rows.size} rows", rows.size >= 60)
            for (c in cases(rows)) {
                val want = legacy(rows, c.dead, c.lang, c.height, c.proven, c.refused, PlayPolicy::fileKey).map { it.id }
                val got = PlayPolicy.ordered(rows, c.dead, c.lang, c.height, c.proven, c.refused).map { it.id }
                assertEquals("$name $c", want, got)
                checked++
            }
        }
        println("[ordered] $checked cases, same order on ${names.size} real lists")
    }

    @Test fun fileKeyIsWorkedOutOncePerRow() {
        for (name in names) {
            val rows = list(name)
            val dead = setOf(keyed(rows).id)
            var calls = 0
            PlayPolicy.ordered(rows, dead, "Telugu", 1080, fileKeyOf = { calls++; PlayPolicy.fileKey(it) })
            var legacyCalls = 0
            legacy(rows, dead, "Telugu", 1080, emptySet(), emptySet()) { legacyCalls++; PlayPolicy.fileKey(it) }
            println("[ordered] $name rows=${rows.size} fileKey calls before=$legacyCalls after=$calls")
            assertTrue("$name: $calls fileKey calls for ${rows.size} rows", calls <= rows.size)
        }
    }

    /** JVM time, Leo list, one dead row: the shipped comparator against the new one (printed, not asserted). */
    @Test fun timeBeforeAndAfter() {
        val rows = list("streams-949229-full.json")
        val dead = setOf(keyed(rows).id)
        fun time(n: Int, f: () -> Unit): Double { repeat(20) { f() }; val t0 = System.nanoTime(); repeat(n) { f() }; return (System.nanoTime() - t0) / 1e6 / n }
        val before = time(200) { legacy(rows, dead, "Telugu", 1080, emptySet(), emptySet(), PlayPolicy::fileKey) }
        val after = time(200) { PlayPolicy.ordered(rows, dead, "Telugu", 1080) }
        println(String.format(java.util.Locale.US, "[ordered] Leo %d rows, one dead file: before %.3f ms, after %.3f ms per sort (JVM)", rows.size, before, after))
    }
}
