package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayerVm
import com.chitram.app.player.StartCapMeter
import com.chitram.app.resolve.FirstSegment
import com.chitram.app.resolve.HostHold
import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.StartCap
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Phone 1.2.108, HubCloud 656908 (2026-12-26): a slow or dead host must never leave
 * the viewer on a loading screen, and no language or audio copy may be lost.
 */
class PlayerHangTest {
    @After fun free() { HostHold.release() }

    private fun master() = buildString {
        append("#EXTM3U\n")
        for ((code, name) in listOf("hin" to "Hindi", "tel" to "Telugu", "tam" to "Tamil")) for (ch in listOf(6, 2))
            append("#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"$code\",NAME=\"$name ${if (ch == 6) "5.1" else "2.0"}\",CHANNELS=\"$ch\",DEFAULT=${if (code == "hin" && ch == 6) "YES" else "NO"},URI=\"audio-$code-$ch.m3u8\"\n")
        append("#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x804,AUDIO=\"a\",CODECS=\"avc1.640028\"\n1080.m3u8\n")
        append("#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x356,AUDIO=\"a\",CODECS=\"avc1.4d001f\"\n480.m3u8\n")
        append("#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=640x266,AUDIO=\"a\",CODECS=\"avc1.4d001e\"\n360.m3u8\n")
    }

    private fun row(id: String, provider: String, langs: List<String>, url: String = "https://h-$id.example/$id/master.m3u8") = Source(
        id = id, provider = provider, label = provider, url = url, progressive = false, quality = "1080p",
        levels = emptyList(), languages = langs, selectableAudio = langs.size > 1, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = false)

    private val vm get() = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")

    // ---- 1. The second copy of a language ----

    @Test fun `1 the other copy of the language has its own audio menu entry`() {
        val hub = row("hubcloud-0", "hubcloud", listOf("Telugu", "Hindi", "Tamil"))
        val menu = PlayerVm.audioMenu(emptyList(), listOf(hub), hub, "Telugu", "Telugu",
            inMaster = listOf("Hindi", "Telugu", "Tamil"), alternates = listOf("Telugu 5.1"))
        val copy = menu.single { it.key == "alt:hubcloud-0:Telugu 5.1" }
        assertEquals("Telugu 5.1", copy.label)
        assertEquals(PlayerVm.IN_STREAM, copy.group)
        assertFalse(copy.selected)
        // Every language stays listed too.
        assertTrue(menu.map { it.key }.containsAll(listOf("src:hubcloud-0:Hindi", "src:hubcloud-0:Tamil")))
    }

    @Test fun `1 picking the other copy re-opens the row with that copy only, master from memory`() {
        val server = MockWebServer()
        server.enqueue(MockResponse().setBody(master()))
        repeat(10) { server.enqueue(MockResponse().setBody("#EXTM3U\n#EXT-X-ENDLIST\n")) }
        server.start()
        try {
            val cache = PlaylistCache()
            var want = MasterPlaylist.AudioWant(maxChannels = 2)
            val client = PlaylistInterceptor.attach(OkHttpClient(), cache, { want }) { listOf("te", "Telugu") }
            val url = server.url("/m/master.m3u8").toString()
            val first = client.newCall(Request.Builder().url(url).build()).execute().use { it.body!!.string() }
            assertEquals(listOf("audio-tel-2.m3u8"), MasterPlaylist.audio(first).map { it.uri })
            assertEquals(listOf("Telugu 5.1"), cache.trimmedAlternates(url))
            want = MasterPlaylist.AudioWant(maxChannels = 2, pickName = "Telugu 5.1")
            val again = client.newCall(Request.Builder().url(url).build()).execute().use { it.body!!.string() }
            assertEquals(listOf("audio-tel-6.m3u8"), MasterPlaylist.audio(again).map { it.uri })
            // The stereo copy is now the menu's other entry: neither copy is lost.
            assertEquals(listOf("Telugu 2.0"), cache.trimmedAlternates(url))
            val asked = (0 until server.requestCount).map { server.takeRequest().path!! }
            assertEquals(1, asked.count { it.endsWith("master.m3u8") })
            // Prefetches may still hold a connection: close them so the server can stop.
            client.dispatcher.cancelAll(); client.connectionPool.evictAll()
        } finally { server.shutdown() }
    }

    @Test fun `1 a copy the device cannot decode gives way to the other copy`() {
        // An audio group is there and none of its tracks is supported: the next copy plays.
        assertEquals("Telugu 2.0", PlayerVm.nextCopy(audioGroups = 1, supported = 0, alternates = listOf("Telugu 2.0"), tried = setOf("Telugu 5.1")))
        assertNull("every copy tried", PlayerVm.nextCopy(1, 0, listOf("Telugu 2.0"), setOf("Telugu 5.1", "Telugu 2.0")))
        assertNull("the copy decodes", PlayerVm.nextCopy(1, 1, listOf("Telugu 2.0"), emptySet()))
        assertNull("tracks not known yet", PlayerVm.nextCopy(0, 0, listOf("Telugu 2.0"), emptySet()))
        assertNull("no other copy", PlayerVm.nextCopy(1, 0, emptyList(), emptySet()))
        val src = vm
        assertTrue("menu pick wired", src.contains("\"alt\" -> "))
        assertTrue("checked on every track change", Regex("""override fun onTracksChanged\(t: Tracks\) \{[^\n]*checkCopy\(t\)""").containsMatchIn(src))
        assertTrue("the playlist layer gets the pick", src.contains("altPick?.takeIf { altPickFor != null && altPickFor == current?.id }"))
        assertTrue("a new title forgets the pick", src.substringAfter("    fun start(r: PlayRequest) {").substringBefore("\n    }\n").contains("altPick = null"))
    }

    // ---- 2. Watchdog, subtitles, next row ----

    @Test fun `2 a recovery that never plays fails over after 30 s`() {
        val w = PlayPolicy.RecoveryWatch()
        assertFalse(w.tick(stuck = true, now = 1_000))
        assertFalse(w.tick(stuck = true, now = 1_000 + PlayPolicy.JUDGED_MAX_MS - 1))
        assertTrue(w.tick(stuck = true, now = 1_000 + PlayPolicy.JUDGED_MAX_MS))
        // It fires once, then starts a new count.
        assertFalse(w.tick(stuck = true, now = 1_000 + PlayPolicy.JUDGED_MAX_MS + 1))
        // Anything that moves (a frame, a new play, offline) restarts the clock.
        assertFalse(w.tick(stuck = false, now = 50_000))
        assertFalse(w.tick(stuck = true, now = 60_000))
        assertFalse(w.tick(stuck = true, now = 60_000 + PlayPolicy.JUDGED_MAX_MS - 1))
        assertTrue(w.tick(stuck = true, now = 60_000 + PlayPolicy.JUDGED_MAX_MS))
        val check = vm.substringAfter("    private fun checkSwitch() {").substringBefore("\n    }\n")
        assertTrue(check.contains("recoveryWatch.tick(judged && !landed && !framedThisPlay && phase == Phase.Playing && !offline, now)"))
        assertTrue(check.contains("failover(\"\${s.provider}: recovery gave no next step\""))
    }

    @Test fun `2 subtitle files wait for the first frame and still show`() {
        val src = vm
        val play = src.substringAfter("    fun play(row: Source,").substringBefore("\n    }\n")
        assertFalse("play() loads no subtitle file", play.contains("showExt("))
        assertTrue("the start track is still chosen at play()", play.contains("extSubs.reset(allSubs, startSub)"))
        assertTrue("first frame of the play shows the chosen file",
            src.contains("if (firstOfPlay && extSubs.track() != null) current?.let { showExt(it) }"))
        val late = src.substringAfter("    private fun lateSubs(").substringBefore("\n    }\n")
        assertTrue("a late list before the frame waits for it", late.contains("if (framedThisPlay) showExt(s)"))
        // A viewer pick shows at once, frame or not.
        val sub = src.substringAfter("\"sub\" -> ").substringBefore("\"q\" ->").ifEmpty { src.substringAfter("\"sub\" -> ") }
        assertTrue(sub.contains("extSubs.pick(p[2].toInt())\n                    current?.let { showExt(it) }"))
    }

    @Test fun `2 bytes and no frame go to the next row, never a repeat of the same row`() {
        // Bytes came after this play started, nothing buffered: the next row.
        assertTrue(FailPolicy.bytesCame(alive = false, delivered = false, lastBytesAt = 5_000, playStartedAt = 1_000))
        assertTrue(FailPolicy.aliveNoFrameNext(FailPolicy.bytesCame(false, false, 5_000, 1_000), lastPlayable = false))
        // Bytes of the play before do not count; nothing came: the row keeps its re-resolve.
        assertFalse(FailPolicy.bytesCame(false, false, lastBytesAt = 900, playStartedAt = 1_000))
        assertFalse(FailPolicy.bytesCame(false, false, lastBytesAt = 0, playStartedAt = 0))
        assertTrue(FailPolicy.bytesCame(alive = true, delivered = false, lastBytesAt = 0, playStartedAt = 1_000))
        assertTrue(FailPolicy.bytesCame(alive = false, delivered = true, lastBytesAt = 0, playStartedAt = 1_000))
        val judge = vm.substringAfter("    private fun judgeDead(").substringBefore("\n    }\n")
        assertTrue(judge.contains("FailPolicy.aliveNoFrameNext(bytesCame, lastPlayable(s))"))
        assertTrue(judge.contains("FailPolicy.bytesCame(alive, deliveredThisPlay, loadMarks.lastBytesAt, playStartedAt)"))
    }

    // ---- 3. Slow host ----

    private class FixedMeter(private val bps: Long) : androidx.media3.exoplayer.upstream.BandwidthMeter {
        override fun getBitrateEstimate(): Long = bps
        override fun getTransferListener(): androidx.media3.datasource.TransferListener? = null
        override fun addEventListener(eventHandler: android.os.Handler, eventListener: androidx.media3.exoplayer.upstream.BandwidthMeter.EventListener) = Unit
        override fun removeEventListener(eventListener: androidx.media3.exoplayer.upstream.BandwidthMeter.EventListener) = Unit
    }

    @Test fun `3 the first quality suits the host's measured rate`() {
        var host: Long? = null
        val meter = StartCapMeter(FixedMeter(10_000_000)) { host }
        meter.capped = true
        assertEquals("no rate yet: the start cap", StartCap.START_BPS, meter.bitrateEstimate)
        host = 78_000 // bytes/s, the phone's HubCloud host
        assertEquals(624_000L, meter.bitrateEstimate)
        // 0.7 x 624 kbps = 437 kbps: 360p (300 kbps), not 480p (600 kbps).
        assertEquals("360.m3u8", MasterPlaylist.startVariant(MasterPlaylist.variants(master()), meter.bitrateEstimate)?.uri)
        meter.capped = false
        assertEquals("after the first frame the real estimate", 10_000_000L, meter.bitrateEstimate)
        assertTrue(vm.contains("StartCapMeter(androidx.media3.exoplayer.upstream.DefaultBandwidthMeter.getSingletonInstance(app)) { startHostRate() }"))
    }

    @Test fun `3 a check to the playing host waits for the first frame`() {
        val server = MockWebServer()
        repeat(3) { server.enqueue(MockResponse().setResponseCode(206).setBody("0123456789abcdef")) }
        server.start()
        val pool = Executors.newSingleThreadExecutor()
        try {
            val host = server.url("/").host
            HostHold.hold(host)
            val call = FirstSegment.bounded(OkHttpClient().newCall(Request.Builder().url(server.url("/seg0.ts")).header("Range", "bytes=0-15").build()), System.currentTimeMillis() + 10_000)
            val f = pool.submit<Int> { call.execute().use { it.code } }
            Thread.sleep(400)
            assertEquals("held until the first frame", 0, server.requestCount)
            HostHold.release()
            assertEquals(206, f.get(5, TimeUnit.SECONDS))
            assertEquals(1, server.requestCount)
            // Another host is never held.
            HostHold.hold("other.example")
            assertEquals(206, FirstSegment.bounded(OkHttpClient().newCall(Request.Builder().url(server.url("/b")).build()), System.currentTimeMillis() + 5_000).execute().use { it.code })
            // A hold past the check's deadline: no request, the check reads "no answer" (unknown, the row stays).
            HostHold.hold(host)
            val t0 = System.currentTimeMillis()
            val failed = runCatching { FirstSegment.bounded(OkHttpClient().newCall(Request.Builder().url(server.url("/c")).build()), t0 + 300).execute().close() }
            assertTrue(failed.isFailure)
            assertTrue(System.currentTimeMillis() - t0 < 2_000)
            assertEquals(2, server.requestCount)
        } finally { pool.shutdownNow(); server.shutdown() }
        val src = vm
        assertTrue("held at play()", src.substringAfter("    fun play(row: Source,").substringBefore("\n    }\n").contains("HostHold.hold("))
        assertTrue("released at the first frame", src.contains("framedThisPlay = true; directJob?.cancel(); markFramed(); HostHold.release()"))
        assertTrue("released when the row fails over", src.substringAfter("    private fun failover(").substringBefore("\n    }\n").contains("HostHold.release()"))
    }

    // ---- 4. A host the app's own connects prove down ----

    @Test fun `4 rows on a down host go after other hosts of the same language, never dropped`() {
        val deadTe = row("atlantic-0", "atlantic", listOf("Telugu"), "https://bcdnt.example/a.mp4")
        val okTe = row("netmirror-0", "netmirror", listOf("Telugu"), "https://nm.example/m.m3u8")
        val hi = row("silverline-0", "silverline", listOf("Hindi"), "https://sl.example/m.m3u8")
        val order = PlayPolicy.ordered(listOf(deadTe, okTe, hi), emptySet(), "Telugu", null, downHost = { it.url.contains("bcdnt") })
        assertEquals(listOf("netmirror-0", "atlantic-0", "silverline-0"), order.map { it.id })
        assertEquals(listOf("atlantic-0", "netmirror-0", "silverline-0"), PlayPolicy.ordered(listOf(deadTe, okTe, hi), emptySet(), "Telugu", null).map { it.id })
        val check = vm.substringAfter("    private fun checkSwitch() {").substringBefore("\n    }\n")
        val down = check.indexOf("g.api.hostDown(s.url)")
        assertTrue("host-down check before the verdict", down in 0 until check.indexOf("when (PlayPolicy.startVerdict("))
        assertTrue(vm.contains("downHost = { g.api.hostDown(DirectRoute.forPlay(it).url) }"))
    }
}
