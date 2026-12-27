package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayerVm
import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Owner rule 2026-12-26: the player loads the selected audio language only (saved or
 * picked; Telugu when none is set), before and after the first frame, until the viewer
 * picks another language. Every language of the master stays in the menu.
 */
class OneAudioLanguageTest {
    private fun master(langs: List<Pair<String, String>>, default: String? = null, channels: List<Int> = listOf(6, 2)) = buildString {
        append("#EXTM3U\n")
        for ((code, name) in langs) for (ch in channels)
            append("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"$code\",NAME=\"$name $ch\",CHANNELS=\"$ch\",DEFAULT=${if (code == default && ch == channels.first()) "YES" else "NO"},URI=\"audio-$code-$ch.m3u8\"\n")
        append("#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x804,AUDIO=\"a\",CODECS=\"avc1.640028\"\n1080.m3u8\n")
        append("#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x356,AUDIO=\"a\",CODECS=\"avc1.4d001f\"\n480.m3u8\n")
    }

    private val seven = listOf("hin" to "Hindi", "tel" to "Telugu", "tam" to "Tamil", "mal" to "Malayalam", "kan" to "Kannada", "eng" to "English", "ben" to "Bengali")
    private fun uris(text: String) = MasterPlaylist.audio(text).map { it.uri }

    @Test fun selectedLanguageOnlyEveryLanguageListed() {
        val t = MasterPlaylist.oneAudioLanguage(master(seven, default = "hin"), listOf("te", "Telugu", "ta", "Tamil"))
        assertEquals("Telugu", t.kept)
        // One copy: a stereo device keeps the 2-channel copy; the 5.1 copy stays a menu entry.
        assertEquals(listOf("audio-tel-2.m3u8"), uris(t.text))
        assertEquals(listOf("Telugu 6"), t.alternates)
        val surround = MasterPlaylist.oneAudioLanguage(master(seven, default = "hin"), listOf("te"), MasterPlaylist.AudioWant(maxChannels = 6))
        assertEquals(listOf("audio-tel-6.m3u8"), uris(surround.text))
        val named = MasterPlaylist.oneAudioLanguage(master(seven, default = "hin"), listOf("te"), MasterPlaylist.AudioWant(pickName = "Telugu 6"))
        assertEquals(listOf("audio-tel-6.m3u8"), uris(named.text))
        assertEquals(listOf("Hindi", "Telugu", "Tamil", "Malayalam", "Kannada", "English", "Bengali"), t.languages)
        // The video ladder is untouched.
        assertEquals(2, MasterPlaylist.variants(t.text).size)
    }

    @Test fun rowWithoutTheSelectedLanguageKeepsTodaysFallbackOnly() {
        val m = master(listOf("hin" to "Hindi", "tam" to "Tamil", "eng" to "English"), default = "hin")
        // The viewer's later language in their order wins (media3 walks the same order).
        val tamil = MasterPlaylist.oneAudioLanguage(m, listOf("te", "Telugu", "ta", "Tamil"))
        assertEquals("Tamil", tamil.kept)
        assertEquals(listOf("audio-tam-2.m3u8"), uris(tamil.text))
        // Nothing of the order: the DEFAULT rendition, as media3 picks today.
        val def = MasterPlaylist.oneAudioLanguage(m, listOf("te", "Telugu"))
        assertEquals("Hindi", def.kept)
        assertEquals(listOf("audio-hin-2.m3u8"), uris(def.text))
        // No DEFAULT: the first rendition.
        val first = MasterPlaylist.oneAudioLanguage(master(listOf("tam" to "Tamil", "eng" to "English")), listOf("te"))
        assertEquals("Tamil", first.kept)
        assertEquals(3, MasterPlaylist.oneAudioLanguage(m, listOf("te")).languages.size)
    }

    @Test fun untouchedWhenNothingToChooseOrALanguageCannotBeRead() {
        val one = master(listOf("tel" to "Telugu"), channels = listOf(2))
        assertEquals(one, MasterPlaylist.oneAudioLanguage(one, listOf("te")).text)
        val untagged = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"tel\",NAME=\"Telugu\",URI=\"a1.m3u8\"\n" +
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio 2\",URI=\"a2.m3u8\"\n" +
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"hin\",NAME=\"Hindi\",URI=\"a3.m3u8\"\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO=\"a\"\nv.m3u8\n"
        assertNull(MasterPlaylist.oneAudioLanguage(untagged, listOf("te")).kept)
    }

    @Test fun laterSwitchLoadsThatLanguageFromTheKeptMaster() = laterSwitch("/m/master.m3u8", "application/vnd.apple.mpegurl")

    /** HubCloud live 2026-12-27: the master at /range/<token>.js as application/javascript. */
    @Test fun laterSwitchFromAKeptHubcloudDisguisedMaster() = laterSwitch("/range/master.js", "application/javascript; charset=utf-8")

    private fun laterSwitch(path: String, type: String) {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody(master(seven, default = "hin")).setHeader("Content-Type", type))
        repeat(10) { server.enqueue(MockResponse().setBody("#EXTM3U\n#EXT-X-ENDLIST\n").setHeader("Content-Type", type)) }
        server.start()
        try {
            val cache = PlaylistCache()
            var iso = listOf("te", "Telugu")
            val client = PlaylistInterceptor.attach(OkHttpClient(), cache) { iso }
            val url = server.url(path).toString()
            val first = client.newCall(Request.Builder().url(url).build()).execute().use { it.body!!.string() }
            assertEquals(listOf("audio-tel-2.m3u8"), uris(first))
            assertEquals(7, cache.trimmedLanguages(url)!!.size)
            // The viewer picks Tamil: the row re-opens; the master comes from memory with Tamil only.
            iso = listOf("ta", "Tamil", "te", "Telugu")
            val again = client.newCall(Request.Builder().url(url).build()).execute().use { it.body!!.string() }
            assertEquals(listOf("audio-tam-2.m3u8"), uris(again))
            val asked = (0 until server.requestCount).map { server.takeRequest().path!! }
            assertEquals(1, asked.count { it == path })
            assertTrue(asked.toString(), asked.none { it.contains("audio-") && !it.contains("-tel-") })
            // Prefetches may still hold a connection: close them so the server can stop.
            client.dispatcher.cancelAll(); client.connectionPool.evictAll()
        } finally { server.shutdown() }
    }

    private fun row(id: String, provider: String, langs: List<String>) = Source(
        id = id, provider = provider, label = provider, url = "https://h/$id/master.m3u8", progressive = false, quality = "1080p",
        levels = emptyList(), languages = langs, selectableAudio = langs.size > 1, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = false)

    @Test fun menuListsEveryMasterLanguageAndPicksReopenTheRow() {
        val hub = row("hubcloud-0", "hubcloud", listOf("Telugu", "Hindi", "Tamil"))
        val menu = PlayerVm.audioMenu(emptyList(), listOf(hub), hub, "Telugu", "Telugu", inMaster = listOf("Hindi", "Telugu", "Tamil"))
        val inStream = menu.filter { it.group == PlayerVm.IN_STREAM }.map { it.key }
        assertEquals(listOf("cur", "src:hubcloud-0:Hindi", "src:hubcloud-0:Tamil"), inStream)
    }

    @Test fun manualPickWithBytesAndNoFrameGoesBackInsteadOfRepeating() {
        // Phone 1.2.108: "no frame in 45s, bytes flowing" then a re-resolve of the same row.
        assertTrue(FailPolicy.backToPrevious(FailPolicy.Action.RERESOLVE, pickedByHand = true, hasPrevious = true))
        assertFalse(FailPolicy.backToPrevious(FailPolicy.Action.WAIT_ONLINE, pickedByHand = true, hasPrevious = true))
    }

    @Test fun startLimitFollowsProgress() {
        val v = { ms: Long, bps: Long?, left: Long?, since: Long? -> PlayPolicy.startVerdict(ms, alive = false, frames = false, flowing = since != null && since < 3_000, sinceByteMs = since, activeBps = bps, remainingBytes = left, hardMs = PlayPolicy.SWITCH_HARD_MS, mayExtend = true) }
        // 2 KB/s host: cut at 8 s, not 20 s or 45 s.
        assertEquals(PlayPolicy.Switch.DEAD, v(8_000, 2_000, 400_000, 100))
        assertEquals(PlayPolicy.Switch.WAIT, v(7_999, 2_000, 400_000, 100))
        // 78 KB/s with 300 KB left at 22 s: done near 26 s, so not cut at 20 s.
        assertEquals(PlayPolicy.Switch.WAIT, v(22_000, 78_000, 300_000, 200))
        // Same rate but 2 MB left: cannot finish by 45 s, cut now.
        assertEquals(PlayPolicy.Switch.DEAD, v(22_000, 78_000, 2_000_000, 200))
        // A 10 s stall is cut; the total cap is 45 s whatever the rate.
        assertEquals(PlayPolicy.Switch.DEAD, v(15_000, 78_000, 100_000, 10_000))
        assertEquals(PlayPolicy.Switch.DEAD, v(45_000, 500_000, 10_000, 100))
        // A first frame always lands.
        assertEquals(PlayPolicy.Switch.LANDED, PlayPolicy.startVerdict(30_000, false, true, false, null, null, null, PlayPolicy.SWITCH_HARD_MS, true))
    }
}
