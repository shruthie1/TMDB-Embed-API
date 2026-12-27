package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.data.Thumbnails
import com.chitram.app.player.SeekPreviewRules
import com.chitram.app.player.SeekPreviewRules.FrameCache
import com.chitram.app.player.ThumbBorrow
import com.chitram.app.player.ThumbVtt
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer

/** Seek preview rules (SeekPreviewRules, ThumbBorrow): pure, shared with web frameGrab.js. */
class SeekPreviewRulesTest {
    private fun src(file: String) = listOf(File("src/main/java/com/chitram/app/$file"), File("app/src/main/java/com/chitram/app/$file")).first { it.exists() }.readText()

    @Test fun sharedConstantsMatchWeb() {
        assertEquals(10, SeekPreviewRules.PREVIEW_BUCKET_S)
        assertEquals(120L, SeekPreviewRules.PREVIEW_REST_MS)
        assertEquals(10, SeekPreviewRules.PREVIEW_MIN_AHEAD_S)
        assertEquals(120, SeekPreviewRules.PREVIEW_CACHE)
        assertEquals(90, ThumbBorrow.THUMB_MATCH_S)
    }

    @Test fun bucketIsTenSecondsOrOneSegment() {
        assertEquals(10_000L, SeekPreviewRules.bucketMs(3_070)) // CastleTV 3.07 s segments
        assertEquals(10_000L, SeekPreviewRules.bucketMs(0))
        assertEquals(12_000L, SeekPreviewRules.bucketMs(12_000))
        assertEquals(30_000L, SeekPreviewRules.bucketStart(39_999, 10_000))
        assertEquals(40_000L, SeekPreviewRules.bucketStart(40_000, 10_000))
        assertEquals(0L, SeekPreviewRules.bucketStart(-5, 10_000))
    }

    @Test fun cacheKeepsTheNewest120() {
        val c = FrameCache<String>()
        for (i in 0 until 130) c.put(i * 10_000L, "f$i")
        assertEquals(120, c.size())
        assertNull("oldest dropped", c.get(0))
        assertEquals("f129", c.get(1_290_000))
        // A read keeps a frame: least recently USED goes first.
        c.get(100_000); c.put(9_999_000, "new")
        assertNotNull(c.get(100_000))
        assertNull(c.get(110_000))
    }

    @Test fun mainPlaybackAlwaysWins() {
        assertFalse("never before the first frame", SeekPreviewRules.mainHasRoom(false, false, 0, 60_000, 7_200_000))
        assertFalse("never while buffering", SeekPreviewRules.mainHasRoom(true, true, 0, 60_000, 7_200_000))
        assertFalse("under 10 s ahead", SeekPreviewRules.mainHasRoom(true, false, 100_000, 109_999, 7_200_000))
        assertTrue(SeekPreviewRules.mainHasRoom(true, false, 100_000, 110_000, 7_200_000))
        assertTrue("buffered to the end", SeekPreviewRules.mainHasRoom(true, false, 7_195_000, 7_200_000, 7_200_000))
    }

    private fun row(direct: Boolean = true, progressive: Boolean = false, dash: Boolean = false, onDevice: String? = null) = Source(
        id = "r", provider = "castletv", label = "480p", url = "https://cdn.example/m.m3u8", progressive = progressive, quality = "480p",
        levels = emptyList(), languages = emptyList(), selectableAudio = false, hybrid = false, subtitles = emptyList(),
        videoCodec = null, codecString = null, unsupported = false, onDevice = onDevice,
        proxyUrl = if (direct) "https://vm.example/m3u8-proxy?url=x" else null, dash = dash)

    @Test fun onlyDirectHlsRowsFetchPreviewBytes() {
        assertTrue(SeekPreviewRules.grabbable(row()))
        assertFalse("proxy rows stay time only: no preview bytes through the VM", SeekPreviewRules.grabbable(row(direct = false)))
        assertTrue("resolved on this device", SeekPreviewRules.grabbable(row(direct = false, onDevice = "mapple")))
        assertFalse("MP4 out of the first cut", SeekPreviewRules.grabbable(row(progressive = true)))
        assertFalse(SeekPreviewRules.grabbable(row(dash = true)))
        assertFalse(SeekPreviewRules.grabbable(null))
    }

    @Test fun lowRamUsesOnlyMainVideoFrames() {
        assertFalse(SeekPreviewRules.secondDecoder(lowRam = true))
        assertTrue(SeekPreviewRules.secondDecoder(lowRam = false))
        assertEquals(128, SeekPreviewRules.frameWidthPx(true))
        assertEquals(160, SeekPreviewRules.frameWidthPx(false))
    }

    @Test fun dragRestsTvAsksAtOnce() {
        assertEquals(120L, SeekPreviewRules.restMs(drag = true))
        assertEquals(0L, SeekPreviewRules.restMs(drag = false))
    }

    @Test fun freeFrameOnlyForAnEmptyBucket() {
        val have = setOf(10_000L)
        assertNull(SeekPreviewRules.freeFrameDue(15_000, 10_000) { it in have })
        assertEquals(20_000L, SeekPreviewRules.freeFrameDue(25_000, 10_000) { it in have })
    }

    @Test fun lastPictureStaysUntilTheNextDecodes() {
        // Before: the tile was cleared on every cue change (box 240 -> 72 -> 240 dp).
        assertEquals("old", SeekPreviewRules.nextShown("old", null))
        assertEquals("new", SeekPreviewRules.nextShown("old", "new"))
        assertNull(SeekPreviewRules.nextShown<String>(null, null))
        val body = src("ui/common/PlayerScreen.kt").substringAfter("private fun SeekPreview(").substringBefore("\n}\n")
        assertFalse("no clearing on cue change", "val tile = shown?.takeIf { it.first == cue }" in body)
        assertTrue("box from the first tile, before any decode", "previewDp(track?.firstTile" in body)
        assertTrue("no empty box while a slow sprite downloads", "takeIf { spriteOnDisk }" in body)
    }

    @Test fun deviceFrameBeatsSpriteTile() {
        assertEquals("frame", SeekPreviewRules.pick("frame", "tile"))
        assertEquals("tile", SeekPreviewRules.pick(null, "tile"))
    }

    @Test fun boxIsFixedFromCuesOrFramesNeverPlaceholderForTimeOnly() {
        val cue = ThumbVtt.Cue(0, 60_000, "https://x/s.jpg", 0, 0, 238, 132)
        assertEquals(240f to 240f * 132 / 238, SeekPreviewRules.boxDp(cue, 0f, false, isTv = true))
        assertEquals(140f to 140f / (16f / 9), SeekPreviewRules.boxDp(null, 16f / 9, true, isTv = false))
        assertNull("no tiles, no frames: time only", SeekPreviewRules.boxDp(null, 16f / 9, false, isTv = false))
        assertNull(SeekPreviewRules.boxDp(null, 0f, true, isTv = false))
    }

    @Test fun neighboursInScrubDirection() {
        val cues = listOf("a", "b", "c", "d")
        assertEquals(listOf("c", "a"), SeekPreviewRules.neighbours(cues, 1, 1))
        assertEquals(listOf("a", "c"), SeekPreviewRules.neighbours(cues, 1, -1))
        assertEquals(listOf("c"), SeekPreviewRules.neighbours(cues, 3, -1))
        assertEquals(emptyList<String>(), SeekPreviewRules.neighbours(cues, -1, 1))
    }

    @Test fun frameSizeKeepsAspect() {
        assertEquals(160 to 90, SeekPreviewRules.frameSize(854, 480, 160))
        assertEquals(160 to 67, SeekPreviewRules.frameSize(1920, 800, 160))
        assertEquals(160 to 90, SeekPreviewRules.frameSize(0, 0, 160))
    }

    @Test fun yuvConvertsAndScalesFromTheCrop() {
        // 4x4 luma, 2x2 chroma (planar). Left half black, right half white, neutral chroma.
        val y = ByteBuffer.wrap(ByteArray(16) { i -> if (i % 4 < 2) 16 else 235.toByte() })
        val u = ByteBuffer.wrap(ByteArray(4) { 128.toByte() })
        val v = ByteBuffer.wrap(ByteArray(4) { 128.toByte() })
        val out = SeekPreviewRules.yuvToArgb(y, 4, 1, u, v, 2, 1, 0, 0, 4, 4, 2, 2)
        assertEquals(0xFF000000.toInt(), out[0])
        assertEquals(0xFFFFFFFF.toInt(), out[1])
        // Red: Y 81, U 90, V 240 (BT.601 limited).
        val red = SeekPreviewRules.yuvToArgb(ByteBuffer.wrap(byteArrayOf(81)), 1, 1, ByteBuffer.wrap(byteArrayOf(90)), ByteBuffer.wrap(byteArrayOf(240.toByte())), 1, 1, 0, 0, 1, 1, 1, 1)[0]
        assertTrue("r ${(red shr 16) and 0xFF}", ((red shr 16) and 0xFF) > 240)
        assertTrue(((red shr 8) and 0xFF) < 15)
        assertTrue((red and 0xFF) < 15)
    }

    @Test fun copiesOnTheMainSurfaceNeverOverlap() {
        val gate = SeekPreviewRules.CopyGate()
        assertTrue(gate.tryAcquire(0))
        assertFalse("AutoFit copy in flight: the preview copy waits", gate.tryAcquire(100))
        gate.release()
        assertTrue(gate.tryAcquire(200))
        assertTrue("a lost callback frees the gate after 2 s", gate.tryAcquire(200 + SeekPreviewRules.CopyGate.STALE_MS))
        val screen = src("ui/common/PlayerScreen.kt")
        val bars = screen.substringAfter("internal fun rememberBakedBars(")
        assertTrue("AutoFit takes the shared gate", "SeekPreviewRules.surfaceGate.tryAcquire" in bars)
        assertTrue("free frames take the shared gate", "gate.tryAcquire" in src("player/FrameGrab.kt"))
    }

    @Test fun previewDecoderIsReleasedAndKeptOffTheMainMeters() {
        val grab = src("player/FrameGrab.kt")
        assertTrue("own bandwidth meter: main ABR never sees preview bytes", "DefaultBandwidthMeter.Builder(context).build()" in grab)
        assertTrue("lowest rendition", "setForceLowestBitrate(true)" in grab)
        assertTrue("no audio decoder", "setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)" in grab)
        assertTrue("CLOSEST_SYNC" in grab)
        val screen = src("ui/common/PlayerScreen.kt")
        assertTrue("released on hide, switch and exit", "DisposableEffect(rowKey) { onDispose { drop() } }" in screen)
        assertTrue("only grabbable rows", "SeekPreviewRules.grabbable(row)" in screen)
        assertTrue("only with room in the main buffer", "SeekPreviewRules.mainHasRoom(" in screen.substringAfter("private fun PreviewGrab("))
        val vm = src("player/PlayerVm.kt").substringAfter("fun previewSourceFor(").substringBefore("\n    }\n")
        assertFalse("preview bytes never count as the main play's progress", "loadMarks" in vm)
        assertFalse("no TS audio swap side effects", "TsAudioSwap" in vm)
    }

    // --- Borrowed thumbnails (ThumbBorrow) ---
    private val hub = Thumbnails("https://hub.example/a.vtt", "https://hub.example/a.jpg")
    private val other = Thumbnails("https://hub.example/b.vtt")
    private val own = Thumbnails("https://own.example/o.vtt")
    private val key = ThumbBorrow.key("movie", 1322273, 0, 0)

    private fun cues(lastEndMs: Long) = listOf(ThumbVtt.Cue(0, 60_000, "https://x/s.jpg", 0, 0, 238, 132),
        ThumbVtt.Cue(lastEndMs - 60_000, lastEndMs, "https://x/s.jpg", 238, 0, 238, 132))

    @Test fun borrowsFromAnotherRowOfTheSameTitle() {
        val rows = listOf(ThumbBorrow.Row(key, null), ThumbBorrow.Row(key, hub))
        assertEquals(listOf(hub), ThumbBorrow.candidates(null, key, rows))
        assertTrue(ThumbBorrow.accepts(cues(8_880_000), 8_880_000 + 89_000))
    }

    @Test fun differentEpisodeIsRefused() {
        val ep2 = ThumbBorrow.key("tv", 1396, 1, 2)
        val rows = listOf(ThumbBorrow.Row(ep2, hub))
        assertEquals(emptyList<Thumbnails>(), ThumbBorrow.candidates(null, ThumbBorrow.key("tv", 1396, 1, 1), rows))
        assertEquals(emptyList<Thumbnails>(), ThumbBorrow.candidates(null, null, rows))
    }

    @Test fun lengthOffByMoreThan90sIsRefused() {
        assertFalse(ThumbBorrow.accepts(cues(8_880_000), 8_880_000 + 91_000))
        assertFalse(ThumbBorrow.accepts(cues(8_880_000), 8_880_000 - 91_000))
        assertFalse("unknown length", ThumbBorrow.accepts(cues(8_880_000), 0))
        assertFalse("no cues", ThumbBorrow.accepts(emptyList(), 8_880_000))
    }

    @Test fun ownThumbnailsWin() {
        val rows = listOf(ThumbBorrow.Row(key, hub))
        assertEquals(listOf(own), ThumbBorrow.candidates(own, key, rows))
    }

    @Test fun lateRowIsPickedUp() {
        val early = listOf(ThumbBorrow.Row(key, null))
        assertEquals(emptyList<Thumbnails>(), ThumbBorrow.candidates(null, key, early))
        val late = early + ThumbBorrow.Row(key, other) + ThumbBorrow.Row(key, other)
        assertEquals("one try per VTT", listOf(other), ThumbBorrow.candidates(null, key, late))
        // The screen keys its search on the candidate list, so a late row restarts it.
        val track = src("player/ThumbnailTrack.kt").substringAfter("fun rememberSeekThumbs(")
        assertTrue(track.contains("LaunchedEffect(rowKey, own, candidates, framed, lengthKnown)"))
        assertTrue("only after the first frame and with room in the main buffer", "while (!room())" in track)
    }

    // ---- Review findings 2026-12-25 ----

    @Test fun review1ReaderClosesOnTheGrabThreadAfterThePlayer() {
        val grab = src("player/FrameGrab.kt")
        val release = grab.substringAfter("fun release() {").substringBefore("\n    }\n")
        val player = release.indexOf("player?.release()")
        val post = release.indexOf("handler.post {")
        val close = release.indexOf("reader?.close()")
        assertTrue("player first, on main", player in 0 until post)
        assertTrue("reader closed inside the grab-thread post", close > post)
        assertTrue("thread quit after the close", release.indexOf("thread.quitSafely()") > close)
        assertTrue("a late deliver after release reads nothing", "if (released) return" in grab.substringAfter("private fun deliver("))
        assertTrue("@Volatile private var reader" in grab)
    }

    @Test fun review3SecondDecoderOffOnSmallTvsAndThrottled() {
        val gb = 1024L * 1024 * 1024
        assertFalse("TV with 1.5 GB", SeekPreviewRules.secondDecoder(false, isTv = true, totalMemBytes = 3 * gb / 2))
        assertFalse("TV with unknown RAM", SeekPreviewRules.secondDecoder(false, isTv = true, totalMemBytes = 0))
        assertTrue("TV with 2 GB", SeekPreviewRules.secondDecoder(false, isTv = true, totalMemBytes = 2 * gb))
        assertTrue("phone with 1.5 GB, not low-RAM", SeekPreviewRules.secondDecoder(false, isTv = false, totalMemBytes = 3 * gb / 2))
        assertFalse(SeekPreviewRules.secondDecoder(true, isTv = false, totalMemBytes = 8 * gb))
        // One start per 500 ms while a key is held.
        assertEquals(0L, SeekPreviewRules.grabWaitMs(false, 1_000, -1))
        assertEquals(400L, SeekPreviewRules.grabWaitMs(false, 1_100, 1_000))
        assertEquals(0L, SeekPreviewRules.grabWaitMs(false, 1_600, 1_000))
        assertEquals(120L, SeekPreviewRules.grabWaitMs(true, 9_000, 1_000))
        // No load starts without room.
        // (The call media3 makes, with a PlayerId; PreviewLoadControlTest checks every other method.)
        val lc = com.chitram.app.player.RoomLoadControl(1_000, 2_000, 500, 500) { false }
        lc.onPrepared(androidx.media3.exoplayer.analytics.PlayerId.UNSET)
        assertFalse(lc.shouldContinueLoading(androidx.media3.exoplayer.LoadControl.Parameters(androidx.media3.exoplayer.analytics.PlayerId.UNSET,
            androidx.media3.common.Timeline.EMPTY, androidx.media3.exoplayer.source.MediaSource.MediaPeriodId(Any()), 0L, 0L, 1f, false, false, androidx.media3.common.C.TIME_UNSET)))
        val grab = src("player/FrameGrab.kt")
        assertTrue("one grab in flight", "one.withLock { grabOne(ms) }" in grab)
        // Lost room ends a running grab at once and stops the preview player (pvh PreviewGrabScenarioTest.roomLostMidGrab runs it).
        assertTrue("lost room ends a running grab", "synchronized(lock) { stop?.complete(Unit); waiting?.complete(null) }" in grab)
        assertTrue("lost room stops every preview load", "main.post { if (!released && !room) player?.stop() }" in grab)
        val vm = src("player/PlayerVm.kt")
        for (fn in listOf("fun play(row: Source", "fun choose(key: String) {", "private fun handleError(e: PlaybackException) {", "fun start(r: PlayRequest) {"))
            assertTrue("released at $fn", "stopPreviews()" in vm.substringAfter(fn).take(300))
        val pg = src("ui/common/PlayerScreen.kt").substringAfter("private fun PreviewGrab(")
        assertTrue("released in the background", "Lifecycle.Event.ON_PAUSE || e == Lifecycle.Event.ON_STOP) drop()" in pg)
        assertTrue("vm.addPreviewStop(stop)" in pg)
        assertTrue("room re-checked", "grabber[0]?.room = " in pg)
    }

    /**
     * Review 2026-12-27: the second decoder stayed for the whole film after the first drag. It goes once no
     * preview is shown (drag ended, TV scrub ended, bar hidden) for an idle while, through drop(); the next
     * preview builds a new one (grabber[0] is null again).
     */
    @Test fun decoderReleasedWhenThePreviewHides() {
        val pg = src("ui/common/PlayerScreen.kt").substringAfter("private fun PreviewGrab(").substringBefore("\n}\n")
        val idle = pg.substringAfter("LaunchedEffect(rowKey, previewMs >= 0) {", "")
        assertTrue("an idle-release effect keyed on whether a preview shows", idle.isNotEmpty())
        val body = idle.substringBefore("\n    }")
        assertTrue("it waits the idle time", "delay(com.chitram.app.player.SeekPreviewRules.PREVIEW_IDLE_RELEASE_MS)" in body)
        assertTrue("it releases through drop()", "drop()" in body)
        assertTrue("only while no preview shows", "if (previewMs >= 0) return@LaunchedEffect" in body)
        assertTrue("before any early return, so a row that stops being grabbable still releases",
            pg.indexOf("LaunchedEffect(rowKey, previewMs >= 0)") < pg.indexOf("val f = frames ?: return"))
        assertTrue("the next preview builds a new decoder", "val g = grabber[0] ?: runCatching {" in pg)
    }

    @Test fun review5RowsOfAnOlderRequestAreRefused() {
        val ep1 = ThumbBorrow.key("tv", 1396, 1, 1)
        val ep2 = ThumbBorrow.key("tv", 1396, 1, 2)
        // The list still holds episode 1's rows while episode 2 plays.
        assertEquals(emptyList<Thumbnails>(), ThumbBorrow.candidates(null, ep2, listOf(ThumbBorrow.Row(ep1, hub))))
        val screen = src("ui/common/PlayerScreen.kt")
        assertTrue("rows carry the request they were loaded for", "ThumbBorrow.Row(listKey, it.thumbnails)" in screen)
        assertTrue("val listKey = filmKey(vm.sourcesFor)" in screen)
        val vm = src("player/PlayerVm.kt")
        assertTrue("sources = p.sources\n        sourcesFor = w.stamp" in vm)
    }

    @Test fun review6CacheCappedByBytesAndTilesSizedToTheBox() {
        val c = FrameCache<Int>(120, 100) { it.toLong() }
        for (i in 0 until 10) c.put(i * 10_000L, 30)
        assertEquals(90L, c.bytes())
        assertEquals(3, c.size())
        assertNull(c.get(0))
        val mb = 1024L * 1024
        val gb = 1024 * mb
        assertEquals(12 * mb, SeekPreviewRules.cacheBytes(false, isTv = false, totalMemBytes = 4 * gb))
        assertEquals(6 * mb, SeekPreviewRules.cacheBytes(false, isTv = true, totalMemBytes = 3 * gb / 2))
        assertEquals(12 * mb, SeekPreviewRules.cacheBytes(false, isTv = true, totalMemBytes = 2 * gb))
        assertEquals(6 * mb, SeekPreviewRules.cacheBytes(true, isTv = false, totalMemBytes = 4 * gb))
        assertEquals("238 px tile, 420 px box: full size", 1, SeekPreviewRules.tileSample(238, 420, false))
        assertEquals("476 px tile, 210 px box: half", 2, SeekPreviewRules.tileSample(476, 210, false))
        assertEquals(4, SeekPreviewRules.tileSample(960, 240, false))
        assertEquals("low RAM halves as before", 2, SeekPreviewRules.tileSample(238, 420, true))
        assertTrue("SeekPreviewRules.tileSample(cue.w, boxPx, lowRam)" in src("player/ThumbnailTrack.kt"))
    }

    @Test fun review7ListKeepsTheRequestItWasLoadedFor() {
        val ep1 = "tv/1396/1/1"; val ep2 = "tv/1396/1/2"
        // Episode 1's list, then episode 2 starts: a late tag or audio update re-applies the old list.
        assertEquals(ThumbBorrow.Write(true, ep1), ThumbBorrow.write(ep1, null, ep2))
        // A load job of episode 1 finishing after start(next) writes nothing.
        assertEquals(ThumbBorrow.Write(false, ep1), ThumbBorrow.write(ep1, ep1, ep2))
        // Episode 2's own load stamps episode 2.
        assertEquals(ThumbBorrow.Write(true, ep2), ThumbBorrow.write(ep1, ep2, ep2))
        val vm = src("player/PlayerVm.kt")
        assertFalse("never stamped with the request current at write time", "sourcesFor = request" in vm)
        assertTrue("val w = ThumbBorrow.write(sourcesFor, loadedFor, request)\n        if (!w.ok) return" in vm)
        for (site in listOf("putSources(list, loadedFor = r)\n            if (firstListSize", "putSources(list, loadedFor = r)\n        listReady",
                "applyPrepared(it.first, loadedFor = r)", "desiredAudio(), null), loadedFor = r)"))
            assertTrue("load site stamps its own request: $site", site in vm)
    }

    @Test fun review8OldEpisodeRowsLeaveAtOnceAndNeverPlay() {
        val ep1 = "tv/1396/1/1"; val ep2 = "tv/1396/1/2"
        assertFalse("next episode: the old list leaves", ThumbBorrow.keepsList(ep1, ep2))
        assertFalse("no list label yet: nothing to keep", ThumbBorrow.keepsList(null, ep2))
        assertTrue("reload of the same episode keeps every row", ThumbBorrow.keepsList(ep2, ep2))
        assertFalse("a row of episode 1 never plays while episode 2 plays", ThumbBorrow.playable(ep1, ep2))
        assertTrue(ThumbBorrow.playable(ep2, ep2))
        assertTrue("before the first list lands nothing is refused", ThumbBorrow.playable(null, ep2))
        val vm = src("player/PlayerVm.kt")
        val start = vm.substringAfter("    fun start(r: PlayRequest) {").substringBefore("        request = r\n")
        assertTrue("start drops the old list before the new request is set", "dropOtherList(r)" in start)
        val drop = vm.substringAfter("private fun dropOtherList(r: PlayRequest) {").substringBefore("\n    }\n")
        assertTrue("if (ThumbBorrow.keepsList(sourcesFor?.let(::filmKey), filmKey(r))) return" in drop &&
            "sources = emptyList()" in drop && "sourcesFor = null" in drop && "current = null" in drop)
        val play = vm.substringAfter("    fun play(row: Source,").take(400)
        assertTrue("play refuses rows of another request", "if (otherRequest(row)) return" in play)
        val other = vm.substringAfter("private fun otherRequest(row: Source): Boolean {").substringBefore("\n    }\n")
        assertTrue("if (ThumbBorrow.playable(sourcesFor?.let(::filmKey), request?.let(::filmKey))) return false" in other)
    }

    /** The one place that starts the preview player asks the release switch first. */
    @Test fun previewPlayerObeysTheReleaseSwitch() {
        val src = java.io.File("src/main/java/com/chitram/app")
        assertTrue(java.io.File(src, "player/FrameGrab.kt").readText().contains("val secondDecoder = SeekPreviewRules.PREVIEW_DECODER_ON && "))
        val screen = java.io.File(src, "ui/common/PlayerScreen.kt").readText()
        val gate = screen.indexOf("!f.secondDecoder) return")
        val start = screen.indexOf("player.FrameGrabber(")
        assertTrue(gate in 1 until start)
        assertTrue(screen.indexOf("player.FrameGrabber(", start + 1) < 0)
    }
}
