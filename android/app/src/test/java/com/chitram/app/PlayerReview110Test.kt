package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.ConnectBook
import com.chitram.app.data.HedgedDns
import com.chitram.app.data.Source
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayerVm
import com.chitram.app.player.RowRace
import com.chitram.app.player.StartProgress
import com.chitram.app.resolve.MasterPlaylist
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.util.concurrent.TimeUnit

/**
 * Review of app 1.2.110 (2026-12-26), faults 1 to 8. No row that played at b2f8b37 is
 * cut early; a dead or very slow host is still left early when a better row exists.
 * Timelines are the review's probes (S/review110/player/probes/verdict.mjs, hostdown.mjs).
 */
class PlayerReview110Test {
    private val vm get() = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")

    private data class Tick(val alive: Boolean, val frames: Boolean, val lastByte: Long?, val bps: Long?, val left: Long?)

    /** First non-WAIT verdict of a start, one look a second (checkSwitch ticks at 500 ms). */
    private fun firstVerdict(hardMs: Long, stallMs: Long, slowMayCut: Boolean, at: (Long) -> Tick): String {
        var e = 0L
        while (e <= 60_000) {
            val s = at(e)
            val since = s.lastByte?.let { e - it }
            val flowing = since != null && since < PlayPolicy.SWITCH_FLOW_GAP_MS
            val v = PlayPolicy.startVerdict(e, s.alive, s.frames, flowing, since, s.bps, s.left, hardMs = hardMs, mayExtend = true, stallMs = stallMs, slowMayCut = slowMayCut)
            if (v != PlayPolicy.Switch.WAIT) return "$v@${e / 1000}s"
            e += 1_000
        }
        return "never"
    }

    // ---- Fault 1: a provider's own segmentTimeoutMs bounds the no-byte cut ----

    @Test fun `1 OneTouchTV first byte at 30 s still lands at 32 s`() {
        // records.json onetouchtv segmentTimeoutMs 35000: playlists by 2 s, seg0 first byte at 30 s, frame at 32 s.
        assertEquals(35_000L, PlayPolicy.stallMs(35_000))
        assertEquals(PlayPolicy.STALL_MS, PlayPolicy.stallMs(null))
        val r = firstVerdict(35_000, PlayPolicy.stallMs(35_000), slowMayCut = true) { e ->
            Tick(alive = e >= 2_000, frames = e >= 32_000, lastByte = if (e < 2_000) (if (e >= 1_000) e else null) else if (e < 30_000) 2_000 else e, bps = if (e < 30_000) null else 200_000, left = null)
        }
        assertEquals("LANDED@32s", r)
        // A provider with no limit of its own keeps the 10 s stall cut.
        val plain = firstVerdict(PlayPolicy.SWITCH_HARD_MS, PlayPolicy.stallMs(null), slowMayCut = true) { e ->
            Tick(alive = e >= 2_000, frames = false, lastByte = if (e < 2_000) (if (e >= 1_000) e else null) else 2_000, bps = null, left = null)
        }
        assertEquals("DEAD@12s", plain)
        val check = vm.substringAfter("    private fun checkSwitch() {").substringBefore("\n    }\n")
        assertTrue(check.contains("stallMs = PlayPolicy.stallMs(PlayPolicy.segmentTimeoutMs(s))"))
    }

    // ---- Fault 2: slowness alone never cuts a row with no better row ----

    @Test fun `2 slow mobile link at 14 KBps lands at 36 s when nothing is faster`() {
        val c = { e: Long -> Tick(alive = e >= 8_000, frames = e >= 36_000, lastByte = if (e >= 1_000) e else null, bps = if (e >= 5_000) 14_000 else null, left = null) }
        assertEquals("LANDED@36s", firstVerdict(PlayPolicy.SWITCH_HARD_MS, PlayPolicy.STALL_MS, slowMayCut = false, at = c))
        // With a faster row proven elsewhere the very slow host still goes at 8 s.
        assertEquals("DEAD@8s", firstVerdict(PlayPolicy.SWITCH_HARD_MS, PlayPolicy.STALL_MS, slowMayCut = true, at = c))
    }

    @Test fun `2 slowness may cut only with a better row and proof the link is faster`() {
        // Last playable row, or the only row in the wanted language: never cut for slowness.
        assertFalse(PlayPolicy.slowMayCut(lastPlayable = true, othersInLanguage = 3, fasterElsewhere = true))
        assertFalse(PlayPolicy.slowMayCut(lastPlayable = false, othersInLanguage = 0, fasterElsewhere = true))
        // Rows in turn on a slow link: nothing faster was seen, so no slowness cut.
        assertFalse(PlayPolicy.slowMayCut(lastPlayable = false, othersInLanguage = 3, fasterElsewhere = false))
        assertTrue(PlayPolicy.slowMayCut(lastPlayable = false, othersInLanguage = 1, fasterElsewhere = true))
        // Proof: a row the race proved this play, or another host measured at least twice as fast and above the floor.
        assertTrue(PlayPolicy.fasterElsewhere(currentBps = 2_000, otherHostBps = null, provenOther = true))
        assertTrue(PlayPolicy.fasterElsewhere(currentBps = 2_000, otherHostBps = 300_000, provenOther = false))
        assertFalse(PlayPolicy.fasterElsewhere(currentBps = 14_000, otherHostBps = 15_000, provenOther = false))
        assertFalse(PlayPolicy.fasterElsewhere(currentBps = 14_000, otherHostBps = null, provenOther = false))
        val check = vm.substringAfter("    private fun checkSwitch() {").substringBefore("\n    }\n")
        assertTrue(check.contains("slowMayCut = slowCut"))
        assertTrue(check.contains("PlayPolicy.slowMayCut(lastPlayable(s),"))
    }

    @Test fun `2 bytes owed count only what the first frame needs`() {
        // Single-rendition 1080p, a 6 MB segment of 10 s, 100 KB/s: the start needs 1.5 s of it.
        assertEquals(0.15, PlayPolicy.firstFrameShare(10_000), 1e-9)
        assertEquals(1.0, PlayPolicy.firstFrameShare(1_000), 1e-9)
        assertEquals(1.0, PlayPolicy.firstFrameShare(0), 1e-9)
        val p = StartProgress()
        p.start("seg", 6_000_000, 2_000, uri = "https://h/seg0.ts")
        p.need("https://h/seg0.ts", PlayPolicy.firstFrameShare(10_000))
        p.bytes("seg", 600_000, 8_000)
        assertEquals(300_000L, p.remaining())
        // A playlist (no media share) is owed whole.
        p.start("pl", 100_000, 8_000, uri = "https://h/a.m3u8")
        assertEquals(400_000L, p.remaining())
        // The review's case B: plays at about 12 s, as at b2f8b37.
        val b = firstVerdict(PlayPolicy.SWITCH_HARD_MS, PlayPolicy.STALL_MS, slowMayCut = true) { e ->
            val owed = if (e >= 2_000) maxOf(0L, 900_000 - (e - 2_000) * 100) else null
            Tick(alive = e >= 2_000, frames = e >= 12_000, lastByte = if (e >= 1_000) e else null, bps = if (e >= 5_000) 100_000 else null, left = owed)
        }
        assertEquals("LANDED@12s", b)
        assertTrue(vm.contains("loadMarks.progress.need("))
    }

    // ---- Fault 3: hostDown needs proof the network works, and resets on a network change ----

    @Test fun `3 a third address still connecting is not a down host`() {
        var t = 0L
        val book = ConnectBook(now = { t })
        val host = "lossy.test"
        val ips = (1..3).map { InetAddress.getByAddress(host, byteArrayOf(10, 0, 0, it.toByte())) }
        val other = InetAddress.getByAddress("other.test", byteArrayOf(10, 1, 0, 1))
        book.order(host, ips); book.order("other.test", listOf(other))
        val a = ips.map { it.hostAddress!! }
        // hostdown.mjs: another host connected fast at 0.5 s, then the network turned lossy.
        t = 500; book.connected(other.hostAddress!!, 100)
        t = 1_000; book.connecting(a[0]); t = 2_500; book.failed(a[0], "no answer", 1_500)
        book.connecting(a[1]); t = 4_000; book.failed(a[1], "no answer", 1_500)
        book.connecting(a[2])
        for (tick in listOf(4_000L, 4_500L, 5_000L, 5_500L)) { t = tick; assertFalse("t=$tick", book.hostDown(host)) }
        t = 5_600; book.connected(a[2], 1_600)
        assertFalse(book.hostDown(host))
        // No connect in flight, but the only fast connect elsewhere came before the failures began: no proof.
        val b2 = ConnectBook(now = { t })
        b2.order(host, ips); b2.order("other.test", listOf(other))
        t = 500; b2.connected(other.hostAddress!!, 100)
        t = 2_500; b2.failed(a[0], "no answer", 1_500)
        t = 4_000; b2.failed(a[1], "no answer", 1_500)
        assertFalse(b2.hostDown(host))
        // Another host connects fast while this one fails: down.
        t = 4_200; b2.connected(other.hostAddress!!, 80)
        assertTrue(b2.hostDown(host))
    }

    @Test fun `3 a network change forgets every failed connect`() {
        val host = "bcdnt.test"
        val dead = InetAddress.getByAddress(host, byteArrayOf(10, 3, 0, 1))
        val live = InetAddress.getByAddress(host, byteArrayOf(10, 3, 0, 2))
        val dns = HedgedDns(object : Dns { override fun lookup(hostname: String) = listOf(dead, live) }, { emptyList() })
        val api = Api(Api.buildClient(dns))
        dns.lookup(host)
        dns.connects.failed(dead.hostAddress!!, "no answer", 1_500); dns.connects.failed(live.hostAddress!!, "no answer", 1_500)
        dns.connects.order("fast.test", listOf(InetAddress.getByAddress("fast.test", byteArrayOf(10, 2, 0, 1))))
        dns.connects.connected("10.2.0.1", 50)
        assertTrue(api.hostDown("http://$host/a.mp4"))
        api.networkChanged("test")
        assertFalse(api.hostDown("http://$host/a.mp4"))
    }

    // ---- Fault 4: the late move ----

    private fun row(id: String, provider: String, langs: List<String> = listOf("Telugu"), url: String = "https://h-$id.example/$id/master.m3u8") = Source(
        id = id, provider = provider, label = provider, url = url, progressive = false, quality = "1080p",
        levels = emptyList(), languages = langs, selectableAudio = langs.size > 1, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = false)

    @Test fun `4 a late target that fails returns to the head`() {
        val head = row("atlantic-0", "atlantic")
        assertEquals(head, RowRace.lateReturn(failedId = "netmirror-0", lateTo = "netmirror-0", head = head, tried = setOf("netmirror-0"), framed = false, handPick = false))
        // Not the late target, a frame on it, a hand pick, or the head already failed: the normal failover.
        assertNull(RowRace.lateReturn("castle-0", "netmirror-0", head, emptySet(), framed = false, handPick = false))
        assertNull(RowRace.lateReturn("netmirror-0", "netmirror-0", head, emptySet(), framed = true, handPick = false))
        assertNull(RowRace.lateReturn("netmirror-0", "netmirror-0", head, emptySet(), framed = false, handPick = true))
        assertNull(RowRace.lateReturn("netmirror-0", "netmirror-0", head, setOf("atlantic-0"), framed = false, handPick = false))
        val fail = vm.substringAfter("    private fun failover(").substringBefore("\n    }\n")
        assertTrue(fail.contains("lateMove.failed("))
    }

    @Test fun `4 web and app read the same sign of life`() {
        // Same table as web/lib/player/startRace.js signOfLife (web/test/playerReview110.test.js).
        assertFalse(RowRace.signOfLife(frame = false, bytes = false, buffered = false, duration = false, ready = false))
        assertTrue(RowRace.signOfLife(frame = false, bytes = true, buffered = false, duration = false, ready = false))
        assertTrue(RowRace.signOfLife(frame = false, bytes = false, buffered = true, duration = false, ready = false))
        assertTrue(RowRace.signOfLife(frame = false, bytes = false, buffered = false, duration = true, ready = false))
        assertTrue(RowRace.signOfLife(frame = false, bytes = false, buffered = false, duration = false, ready = true))
        assertTrue(RowRace.signOfLife(frame = true, bytes = false, buffered = false, duration = false, ready = false))
        val alive = vm.substringAfter("    private fun headAlive(): Boolean").substringBefore("\n\n")
        assertTrue(alive.contains("RowRace.signOfLife("))
    }

    // ---- Fault 5: a language of a trimmed master before the tracks are known ----

    @Test fun `5 picking another master language before tracks are known re-opens the row`() {
        val master = listOf("Telugu", "Hindi", "Tamil")
        // Tracks unknown (no groups): carries() says true, but the player got Telugu only.
        assertTrue(PlayerVm.reopenForLanguage("Hindi", muxed = false, master = master, kept = "Telugu", audio = emptyList()))
        assertFalse(PlayerVm.reopenForLanguage("Telugu", muxed = false, master = master, kept = "Telugu", audio = emptyList()))
        // A master that was not trimmed: media3 has every rendition, no re-open.
        assertFalse(PlayerVm.reopenForLanguage("Hindi", muxed = false, master = emptyList(), kept = null, audio = emptyList()))
        val lang = vm.substringAfter("            \"lang\" -> {").substringBefore("            \"src\" -> ")
        val src = vm.substringAfter("            \"src\" -> ").substringBefore("            \"pair\" -> ")
        assertTrue(lang.contains("reopenForLanguage("))
        assertTrue(src.contains("reopenForLanguage("))
    }

    // ---- Fault 6: the prefetch starts the variant the start plays ----

    @Test fun `6 prefetch on a host with a known rate fetches the start variant only`() {
        val asked = java.util.Collections.synchronizedList(ArrayList<String>())
        val server = MockWebServer()
        val master = "#EXTM3U\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x804\n1080.m3u8\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x356\n480.m3u8\n" +
            "#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x266\n360.m3u8\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path!!.substringAfterLast('/')
                asked += p
                return if (p == "master.m3u8") MockResponse().setBody(master)
                else MockResponse().setBody("#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\ns.ts\n#EXT-X-ENDLIST\n")
            }
        }
        server.start()
        try {
            val cache = PlaylistCache()
            // 78 KB/s known for this host: start cap 624 kbps, so the 400 kbps rung starts (0.7 x 624 = 437).
            cache.noteRate(server.url("/").host, 78_000, 1_000)
            val c = PlaylistInterceptor.attach(OkHttpClient.Builder().build(), cache) { listOf("te") }
            val served = c.newCall(Request.Builder().url(server.url("/m/master.m3u8")).build()).execute().use { it.body!!.string() }
            assertEquals("360.m3u8", MasterPlaylist.variants(served).first().uri)
            val deadline = System.currentTimeMillis() + 3_000
            while (System.currentTimeMillis() < deadline && !asked.contains("360.m3u8")) Thread.sleep(20)
            Thread.sleep(200)
            assertTrue("asked $asked", asked.contains("360.m3u8"))
            assertFalse("an unused 480 playlist was fetched: $asked", asked.contains("480.m3u8"))
        } finally { server.shutdown() }
    }

    // ---- Fault 7: a hand pick always wins (app) ----

    @Test fun `7 an app hand pick stops a late plan`() {
        val ready = vm.substringAfter("    private fun lateReady(r: PlayRequest): Boolean {").substringBefore("\n    }\n")
        assertTrue(ready.contains("!viewerChose") && ready.contains("manualPickId == null"))
    }

    // ---- Fault 8: copies of a language the device cannot decode ----

    private fun twoCopies(sameName: Boolean) = "#EXTM3U\n" +
        "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"tel\",NAME=\"Telugu${if (sameName) "" else " 5.1"}\",CHANNELS=\"6\",DEFAULT=YES,URI=\"te6.m3u8\"\n" +
        "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"tel\",NAME=\"Telugu${if (sameName) "" else " 2.0"}\",CHANNELS=\"2\",DEFAULT=NO,URI=\"te2.m3u8\"\n" +
        "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",LANGUAGE=\"hin\",NAME=\"Hindi\",CHANNELS=\"2\",DEFAULT=NO,URI=\"hi2.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=600000,AUDIO=\"a\"\nv.m3u8\n"

    @Test fun `8 same-name copies still give an alternate that can be picked`() {
        val t = MasterPlaylist.oneAudioLanguage(twoCopies(sameName = true), listOf("te"), MasterPlaylist.AudioWant(maxChannels = 6))
        assertTrue(t.text.contains("te6.m3u8") && !t.text.contains("te2.m3u8"))
        assertEquals(1, t.alternates.size)
        assertTrue(t.keptCopy != null && t.keptCopy != t.alternates[0])
        val other = MasterPlaylist.oneAudioLanguage(twoCopies(sameName = true), listOf("te"), MasterPlaylist.AudioWant(maxChannels = 6, pickName = t.alternates[0]))
        assertTrue(other.text.contains("te2.m3u8") && !other.text.contains("te6.m3u8"))
        assertEquals(listOf(t.keptCopy), other.alternates)
    }

    @Test fun `8 both copies undecodable fall back to the whole master, no loop`() {
        // 5.1 loaded, undecodable: the 2.0 copy.
        assertEquals(PlayerVm.CopyStep.Copy("Telugu 2.0"), PlayerVm.copyStep(audioGroups = 1, supported = 0, alternates = listOf("Telugu 2.0"), tried = setOf("Telugu 5.1"), wholeTried = false))
        // 2.0 loaded, undecodable, 5.1 already tried: never back to 5.1; the whole master, as at b2f8b37.
        assertEquals(PlayerVm.CopyStep.Whole, PlayerVm.copyStep(1, 0, listOf("Telugu 5.1"), setOf("Telugu 5.1", "Telugu 2.0"), wholeTried = false))
        // One copy only: the whole master too. After that, nothing more.
        assertEquals(PlayerVm.CopyStep.Whole, PlayerVm.copyStep(1, 0, emptyList(), setOf("Telugu"), wholeTried = false))
        assertEquals(PlayerVm.CopyStep.None, PlayerVm.copyStep(1, 0, emptyList(), setOf("Telugu"), wholeTried = true))
        // Decodes, or tracks unknown: nothing.
        assertEquals(PlayerVm.CopyStep.None, PlayerVm.copyStep(1, 1, listOf("Telugu 2.0"), emptySet(), false))
        assertEquals(PlayerVm.CopyStep.None, PlayerVm.copyStep(0, 0, listOf("Telugu 2.0"), emptySet(), false))
        val whole = MasterPlaylist.oneAudioLanguage(twoCopies(sameName = false), listOf("te"), MasterPlaylist.AudioWant(maxChannels = 6, whole = true))
        assertNull(whole.kept)
        assertEquals(twoCopies(sameName = false), whole.text)
    }
}
