package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.data.SubtitleRef
import com.chitram.app.player.StartRace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * R9 (app-dedupe 2026-12-29): when the phone finds a server's streams itself, a late VM row
 * of that server is dropped only when it is the same file, or one held device row gives the
 * viewer the same thing (service label, languages, quality, at least the subtitles, headers).
 */
class AppDedupeTest {
    private fun row(
        id: String, provider: String, label: String, langs: List<String>, device: Boolean,
        url: String = "https://$id.example/$id/master.m3u8", quality: String = "1080p",
        subs: List<SubtitleRef> = emptyList(), headers: Map<String, String> = emptyMap(),
        direct: Pair<String, Map<String, String>>? = null,
    ) = Source(id, provider, label, url, false, quality, emptyList(), langs, false, false, subs, null, null, false,
        onDevice = if (device) provider else null, audioLanguages = langs, headers = headers,
        directUrl = direct?.first, directHeaders = direct?.second.orEmpty())

    private fun dropped(shown: List<Source>, vm: List<Source>) = StartRace.dropVmDupes(shown, vm).dropped.map { it.id }

    /** Probe P1: another service of a hand-over server, same language, stays. */
    @Test fun anotherServiceStays() {
        val dev = row("d", "gdmirror", "GD mirror / VidBolt", listOf("Telugu"), true)
        val vm = row("v", "gdmirror", "GD mirror / Vidrift", listOf("Telugu"), false)
        assertEquals(emptyList<String>(), dropped(listOf(dev), listOf(vm)))
    }

    @Test fun anotherQualityStays() {
        val dev = row("d", "castlefx", "CastleFx", listOf("Telugu"), true, quality = "720p")
        val vm = row("v", "castlefx", "CastleFx", listOf("Telugu"), false, quality = "1080p")
        assertEquals(emptyList<String>(), dropped(listOf(dev), listOf(vm)))
    }

    @Test fun aSubtitleTheHeldRowLacksStays() {
        val dev = row("d", "castlefx", "CastleFx", listOf("Telugu"), true)
        val vm = row("v", "castlefx", "CastleFx", listOf("Telugu"), false, subs = listOf(SubtitleRef("https://s.example/en.vtt", "English")))
        assertEquals(emptyList<String>(), dropped(listOf(dev), listOf(vm)))
    }

    /** The old rule summed languages over every device row of the provider; one row must carry them all. */
    @Test fun aLanguageNoOneHeldRowCarriesStays() {
        val te = row("d1", "castlefx", "CastleFx", listOf("Telugu"), true)
        val hi = row("d2", "castlefx", "CastleFx", listOf("Hindi"), true)
        val vm = row("v", "castlefx", "CastleFx", listOf("Telugu", "Hindi"), false)
        assertEquals(emptyList<String>(), dropped(listOf(te, hi), listOf(vm)))
    }

    /** A server row with an empty audio list keeps its languages in `languages` only: still compared. */
    @Test fun anEmptyAudioListStillComparesLanguages() {
        val dev = row("d", "castlefx", "CastleFx", listOf("English"), true).copy(audioLanguages = emptyList())
        val vm = row("v", "castlefx", "CastleFx", listOf("Hindi"), false).copy(audioLanguages = emptyList())
        assertEquals(emptyList<String>(), dropped(listOf(dev), listOf(vm)))
    }

    @Test fun otherHeadersStay() {
        val dev = row("d", "castlefx", "CastleFx", listOf("Telugu"), true, headers = mapOf("Referer" to "https://a.example/"))
        val vm = row("v", "castlefx", "CastleFx", listOf("Telugu"), false, url = "https://vm.example/p?u=1",
            direct = "https://b.example/v/master.m3u8" to mapOf("Referer" to "https://b.example/"))
        assertEquals(emptyList<String>(), dropped(listOf(dev), listOf(vm)))
    }

    /** True duplicates still collapse: the same file, or the same row for the viewer on another address. */
    @Test fun trueDuplicatesStillCollapse() {
        val ref = mapOf("Referer" to "https://a.example/")
        val en = listOf(SubtitleRef("https://s.example/en.vtt", "English"))
        val dev = row("d", "castlefx", "CastleFx", listOf("Telugu"), true, url = "https://cdn.example/f/master.m3u8?sig=1", headers = ref, subs = en)
        val sameFile = row("v1", "castlefx", "Leo 1080p", listOf("Telugu"), false, url = "https://cdn.example/f/master.m3u8?sig=2")
        val sameRow = row("v2", "castlefx", "CastleFx", listOf("telugu"), false, url = "https://vm.example/p?u=2",
            direct = "https://cdn2.example/g/master.m3u8" to mapOf("referer" to "https://a.example/"), subs = listOf(SubtitleRef("https://t.example/x.vtt", "English")))
        val fewerSubs = row("v3", "castlefx", "CastleFx", listOf("Telugu"), false, url = "https://vm.example/p?u=3",
            direct = "https://cdn3.example/h/master.m3u8" to ref)
        assertEquals(listOf("v1", "v2", "v3"), dropped(listOf(dev), listOf(sameFile, sameRow, fewerSubs)))
        // The engine's serverLabel names the service on both sides.
        val devLabelled = dev.copy(label = "CastleFx", serverLabel = "Silverfx / Server 2")
        val vmLabelled = sameRow.copy(label = "Leo (2023) 1080p", serverLabel = "Silverfx / Server 2")
        assertEquals(listOf("v2"), dropped(listOf(devLabelled), listOf(vmLabelled)))
        assertEquals(emptyList<String>(), dropped(listOf(devLabelled), listOf(vmLabelled.copy(serverLabel = "Silverfx / Server 3"))))
    }

    /** OnDevice carries the engine's serverLabel onto each device row. */
    @Test fun deviceRowsCarryTheEngineServerLabel() {
        val text = SourceText.read("java/com/chitram/app/resolve/OnDevice.kt")
        assertTrue(text.contains("r.serverLabels.getOrNull(i)?.let { l -> s.copy(serverLabel = l) }"))
    }

    /**
     * Rows on the list for Leo (fixture streams-949229-full, 85 VM rows, five servers the phone
     * resolves). Printed for the report; asserts only that no row is lost when the device holds
     * every row, and that a held first row of each server no longer hides that server's other rows.
     */
    @Test fun leoRowCounts() {
        val codecs = CodecSupport { _, _ -> true }
        val vm = Ranking.fromResponse(Api.json.decodeFromString(StreamsResponse.serializer(), Fixtures.read("lists/streams-949229-full.json")), "Telugu", codecs)
        val onPhone = setOf("gdmirror", "multimovies", "castletv", "vidrock", "showsst")
        fun asDevice(s: Source, i: Int) = s.copy(id = "device-$i", url = s.directUrl ?: s.url, headers = s.directHeaders,
            directUrl = null, directHeaders = emptyMap(), onDevice = s.provider.lowercase())
        fun shown(device: List<Source>): Int {
            val d = StartRace.dropVmDupes(device, vm)
            return Ranking.merge(d.shown, d.kept, "Telugu").size
        }
        val phoneRows = vm.filter { it.provider.lowercase() in onPhone }
        val all = phoneRows.mapIndexed { i, s -> asDevice(s, i) }
        // Same rows on another address (re-signed host): only the facts can match them.
        val moved = all.map { it.copy(url = it.url.replace("://", "://moved.")) }
        val firstOnly = phoneRows.groupBy { it.provider.lowercase() }.values.map { it.first() }.mapIndexed { i, s -> asDevice(s, i) }
        val a = shown(all); val b = shown(moved); val c = shown(firstOnly)
        val gone = StartRace.dropVmDupes(firstOnly, vm).dropped.filter { v -> firstOnly.none { it.provider == v.provider && it.url == (v.directUrl ?: v.url) } }
        println("leo-counts vm=${vm.size} phoneRows=${phoneRows.size} allSameFile=$a allMoved=$b firstRowEach=$c")
        gone.forEach { println("leo-same-for-viewer ${it.provider} ${(it.serverLabel ?: it.label).replace('\n', ' ')} ${it.quality} ${it.languages}/${it.audioLanguages} subs=${it.subtitles.size}") }
        assertEquals("device holds every row, same files: one row each", vm.size, a)
        assertEquals("the same rows on another address collapse by their facts", vm.size, b)
        // Each server's held first row hides only rows that are the same for the viewer.
        assertTrue(gone.all { v -> firstOnly.any { StartRace.sameForViewer(it, v) } })
        assertEquals(vm.size - gone.size, c)
    }

    /** A proxied VM row with no direct url is compared by the headers inside its wrapper. */
    @Test fun aProxiedRowIsComparedByItsWrappedHeaders() {
        val dev = row("d", "castlefx", "CastleFx", listOf("Telugu"), true, headers = mapOf("Referer" to "https://a.example/"))
        fun wrapped(id: String, ref: String) = row(id, "castlefx", "CastleFx", listOf("Telugu"), false,
            url = "https://vm.example/m3u8-proxy?url=" + java.net.URLEncoder.encode("https://cdn.example/$id/master.m3u8", "UTF-8") +
                "&headers=" + java.net.URLEncoder.encode("{\"Referer\":\"$ref\"}", "UTF-8"))
        assertEquals(listOf("v1"), dropped(listOf(dev), listOf(wrapped("v1", "https://a.example/"), wrapped("v2", "https://b.example/"))))
    }
}
