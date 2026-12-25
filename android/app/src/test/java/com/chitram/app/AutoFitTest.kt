package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.PlayerPrefs
import com.chitram.app.data.VideoFit
import com.chitram.app.player.AutoFit
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import kotlin.math.abs

/**
 * Picture fit from the real picture, APK side. Runs the same fixture as
 * web/test/autoFit.test.js, so the web and APK maths cannot drift; the web
 * test also compares the constants in AutoFit.kt with autoFit.js.
 */
class AutoFitTest {
    private val fixture = listOf(
        File("../web/test/fixtures/autofit/cases.json"),
        File("../../web/test/fixtures/autofit/cases.json"),
    ).first { it.exists() }
    private val cases = Json.parseToJsonElement(fixture.readText()).jsonObject
    private val frames = cases.getValue("frames").jsonObject

    private fun paint(name: String): IntArray {
        val spec = frames.getValue(name).jsonObject
        val g = AutoFit.GRID
        val out = IntArray(g * g) { spec.getValue("bg").jsonPrimitive.int }
        fun rects(key: String) = spec[key]?.jsonArray?.forEach { r ->
            val (x0, y0, x1, y1, v) = r.jsonArray.map { it.jsonPrimitive.int }
            for (y in y0 until y1) for (x in x0 until x1) out[y * g + x] = v
        }
        rects("rects")
        spec["checkers"]?.jsonArray?.forEach { r ->
            val c = r.jsonArray.map { it.jsonPrimitive.int }
            for (y in c[1] until c[3]) for (x in c[0] until c[2]) out[y * g + x] = if ((x / c[4] + y / c[4]) % 2 == 0) c[5] else c[6]
        }
        rects("over")
        return out
    }
    private fun nums(e: JsonElement) = e.jsonArray.map { it.jsonPrimitive.double }
    private fun near(name: String, want: List<Double>, got: List<Double>) =
        want.zip(got).forEach { (w, g) -> assertEquals(name, w, g, 0.05) }

    @Test fun scansMatchTheSharedFixture() {
        for (c in cases.getValue("scans").jsonArray.map { it.jsonObject }) {
            val name = c.getValue("name").jsonPrimitive.content
            val s = AutoFit.scanFrame(paint(c.getValue("frame").jsonPrimitive.content))
            if (c["null"]?.jsonPrimitive?.boolean == true) { assertNull(name, s); continue }
            fun ints(k: String) = c.getValue(k).jsonArray.map { it.jsonPrimitive.int }
            assertEquals(name, ints("v"), listOf(s!!.v.a, s.v.b))
            assertEquals(name, ints("h"), listOf(s.h.a, s.h.b))
            val v = AutoFit.frameVote(s, c["aspect"]?.jsonPrimitive?.double ?: (16.0 / 9.0))
            assertEquals(name, ints("vote"), listOf(v.first, v.second))
        }
    }

    @Test fun trackerMatchesTheSharedFixture() {
        val wrong = mutableListOf<String>()
        for (c in cases.getValue("tracks").jsonArray.map { it.jsonObject }) {
            val name = c.getValue("name").jsonPrimitive.content
            val aspect = c["aspect"]?.jsonPrimitive?.double ?: (16.0 / 9.0)
            val at = c["at"]?.jsonArray?.associate { it.jsonArray[0].jsonPrimitive.int to it.jsonArray[1].jsonPrimitive.double } ?: emptyMap()
            val t = AutoFit.BarTracker()
            c["prime"]?.jsonArray?.let { t.prime(it[0].jsonPrimitive.int, it[1].jsonPrimitive.int) }
            c.getValue("steps").jsonArray.forEachIndexed { i, step ->
                val (f, sec) = step.jsonArray
                if (f.jsonPrimitive.content == "@seek") t.seek()
                else t.push(AutoFit.scanFrame(paint(f.jsonPrimitive.content)), sec.jsonPrimitive.double, aspect)
                at[i]?.let { if (abs(it - t.bars.top) > 1e-9) wrong += "$name after step $i: ${t.bars.top} want $it" }
            }
            if (abs(c.getValue("top").jsonPrimitive.double - t.bars.top) > 1e-9) wrong += "$name top ${t.bars.top}"
            if (abs(c.getValue("top").jsonPrimitive.double - t.bars.bottom) > 1e-9) wrong += "$name bottom ${t.bars.bottom}"
            if (abs(c.getValue("left").jsonPrimitive.double - t.bars.left) > 1e-9) wrong += "$name left ${t.bars.left}"
            c["forget"]?.jsonPrimitive?.boolean?.let { if (it != t.vetoed) wrong += "$name forget ${t.vetoed}" }
        }
        assertTrue(wrong.joinToString("\n"), wrong.isEmpty())
    }

    @Test fun safeParMatchesTheSharedFixture() {
        for (c in cases.getValue("par").jsonArray.map { it.jsonArray }) {
            val r = c[0].jsonPrimitive.content.toFloat()
            assertEquals("par $r", c[1].jsonPrimitive.double.toFloat(), AutoFit.safePar(r), 0f)
        }
        val src = listOf(File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"), File("app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt")).first { it.exists() }.readText()
        assertFalse("raw pixel ratio reaches layout", src.contains("vs.pixelWidthHeightRatio.toDouble()") || src.contains("vz.pixelWidthHeightRatio.toDouble()"))
    }

    @Test fun memoryMatchesTheSharedFixture() {
        for (c in cases.getValue("memory").jsonArray.map { it.jsonObject }) {
            val name = c.getValue("name").jsonPrimitive.content
            val max = c.getValue("max").jsonPrimitive.int
            val m = AutoFit.BarMemory(max)
            for (op in c.getValue("ops").jsonArray.map { it.jsonArray }) {
                val k = op[1].jsonPrimitive.content
                when (op[0].jsonPrimitive.content) {
                    "put" -> m.put(k, op[2].jsonArray[0].jsonPrimitive.int to op[2].jsonArray[1].jsonPrimitive.int)
                    "get" -> m.get(k)
                    else -> m.drop(k)
                }
            }
            for ((k, v) in c.getValue("want").jsonObject) {
                val want = if (v is kotlinx.serialization.json.JsonNull) null else v.jsonArray[0].jsonPrimitive.int to v.jsonArray[1].jsonPrimitive.int
                assertEquals(name, want, m.get(k))
            }
            assertTrue(name, m.entries().size <= max)
        }
        val m = AutoFit.BarMemory(3); m.put("a", 8 to 0); m.put("b|x", 0 to 4)
        assertEquals(0 to 4, AutoFit.BarMemory.decode(m.encode(), 3).get("b|x"))
        assertTrue(AutoFit.BarMemory.decode("junk\n1,2,3\tk").entries().isEmpty())
        for (c in cases.getValue("memoryKeys").jsonArray.map { it.jsonObject }) {
            fun key(a: kotlinx.serialization.json.JsonArray) = AutoFit.memoryKey(a[0].jsonPrimitive.content, a[1].jsonPrimitive.content,
                a[2].jsonPrimitive.content, a[3].jsonPrimitive.int, a[4].jsonPrimitive.int)
            assertEquals(c.getValue("name").jsonPrimitive.content, c.getValue("same").jsonPrimitive.content.toBoolean(),
                key(c.getValue("a").jsonArray) == key(c.getValue("b").jsonArray))
        }
    }

    @Test fun boxesMatchTheSharedFixture() {
        for (c in cases.getValue("boxes").jsonArray.map { it.jsonObject }) {
            val name = c.getValue("name").jsonPrimitive.content
            val (sw, sh) = nums(c.getValue("stage")); val (vw, vh) = nums(c.getValue("video"))
            val (t, b, l, r) = nums(c.getValue("bars"))
            val o = AutoFit.fitBox(c.getValue("mode").jsonPrimitive.content, sw, sh, vw, vh, AutoFit.Bars(t, b, l, r))
            near(name, nums(c.getValue("raster")), listOf(o.raster.x, o.raster.y, o.raster.w, o.raster.h))
            near(name, nums(c.getValue("visible")), listOf(o.visible.x, o.visible.y, o.visible.w, o.visible.h))
            near(name, nums(c.getValue("cut")), listOf(o.cut.left, o.cut.top, o.cut.right, o.cut.bottom))
        }
    }

    @Test fun samplingMatchesTheSharedFixture() {
        for (c in cases.getValue("sampling").jsonArray.map { it.jsonObject }) {
            val (sw, sh) = nums(c.getValue("stage")); val (vw, vh) = nums(c.getValue("video"))
            assertEquals(c.getValue("name").jsonPrimitive.content, c.getValue("sample").jsonPrimitive.boolean,
                AutoFit.shouldSample(c.getValue("mode").jsonPrimitive.content, sw, sh, vw, vh))
        }
    }

    // PixelCopy fail-safe. The copy itself needs a device; its outcomes are fed to CopyGuard here.
    @Test fun aCopyErrorStopsSamplingForThePlay() {
        val g = AutoFit.CopyGuard()
        assertTrue(g.start()); assertEquals(AutoFit.CopyGuard.Deliver, g.callback())
        assertFalse(g.result(ok = false, elapsedMs = 5)) // ERROR_SOURCE_INVALID, secure surface, no data
        assertTrue(g.dead); assertFalse(g.start())
    }
    @Test fun anUnsupportedSurfaceThatThrowsStopsSampling() {
        val g = AutoFit.CopyGuard()
        assertTrue(g.start()); g.fail() // PixelCopy.request threw (surface not valid or unsupported)
        assertTrue(g.dead); assertFalse(g.start()); assertTrue(g.close()) // nothing in flight: free now
    }
    @Test fun aSlowCopyStopsSampling() {
        val g = AutoFit.CopyGuard()
        assertTrue(g.start()); g.callback()
        assertFalse(g.result(ok = true, elapsedMs = AutoFit.COPY_LIMIT_MS + 1))
        assertTrue(g.dead)
    }
    @Test fun aTimedOutCopyFreesTheBitmapOnlyWhenItsCallbackLands() {
        val g = AutoFit.CopyGuard()
        assertTrue(g.start()); g.timeout()
        assertTrue(g.dead)
        assertFalse("copy still writing: do not free yet", g.close())
        assertEquals("late callback frees it", AutoFit.CopyGuard.Free, g.callback())
    }
    @Test fun aGoodCopyKeepsSamplingAndCloseFreesAtOnce() {
        val g = AutoFit.CopyGuard()
        assertTrue(g.start()); assertFalse("one copy at a time", g.start())
        assertEquals(AutoFit.CopyGuard.Deliver, g.callback())
        assertTrue(g.result(ok = true, elapsedMs = 8)); assertFalse(g.dead)
        assertTrue(g.start()); g.callback(); g.result(true, 8)
        assertTrue(g.close())
        assertFalse(g.start())
    }
    @Test fun samplerNeverBlocksTheMainThread() {
        val src = listOf(
            File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
            File("app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
        ).first { it.exists() }.readText()
        val fn = src.substring(src.indexOf("internal fun rememberBakedBars"))
        assertTrue("copy callback on its own thread", fn.contains("HandlerThread(") && fn.contains("PixelCopy.request(sv, bmp, {"))
        assertTrue("pixels read off main", fn.contains("withContext(Dispatchers.Default)"))
        assertTrue("copy time limit", fn.contains("withTimeoutOrNull(AutoFit.COPY_LIMIT_MS)"))
        assertTrue("gated on shouldSample", src.contains("AutoFit.shouldSample("))
        assertFalse("no blocking waits", Regex("\\.await\\(\\)|runBlocking|Thread\\.sleep|\\.get\\(\\)").containsMatchIn(fn))
        assertTrue("plain fit after a failure", fn.contains("bars = AutoFit.NO_BARS"))
        assertTrue("bitmap freed", fn.contains("bmp.recycle()"))
    }

    /** dp stages: 20:9 phone landscape and portrait, a 4:3 tablet, a 16:9 TV. */
    @Test fun defaultCutsAtMostMaxCropAndFillsOneAxisOnEveryApkScreen() {
        for ((w, h) in listOf(800.0 to 360.0, 360.0 to 800.0, 1024.0 to 768.0, 960.0 to 540.0, 915.0 to 412.0)) {
            for ((vw, vh) in listOf(1920.0 to 1080.0, 1920.0 to 800.0, 1440.0 to 1080.0)) {
                for (bar in listOf(0.0, 0.125)) {
                    val o = AutoFit.fitBox(AutoFit.modeOf(VideoFit.Auto), w, h, vw, vh, AutoFit.Bars(bar, bar))
                    assertTrue("$w x $h $vw x $vh $bar sides", maxOf(o.cut.left, o.cut.right) < 1e-6)
                    assertTrue("$w x $h $vw x $vh $bar height", (o.cut.top + o.cut.bottom) / o.picture.h <= AutoFit.MAX_CROP + 1e-9)
                    assertTrue(minOf(o.black.left + o.black.right, o.black.top + o.black.bottom) < 1e-6)
                }
            }
        }
    }

    @Test fun lumaMatchesWeb() {
        // web lumaFromRgba: (r*299 + g*587 + b*114) / 1000, truncated
        assertArrayEquals(intArrayOf(0, 255, 76, 149, 29), AutoFit.lumaFromArgb(intArrayOf(
            0xff000000.toInt(), 0xffffffff.toInt(), 0xffff0000.toInt(), 0xff00ff00.toInt(), 0xff0000ff.toInt())))
    }

    @Test fun everyFilmStartsInAutoAndAStoredChoiceIsIgnored() {
        val kv = MemoryKeyValue()
        kv.put(PlayerPrefs.FIT, "Fill"); kv.put(PlayerPrefs.TV_FIT, "Stretch")
        val p = PlayerPrefs(kv)
        assertEquals(VideoFit.Auto, p.fitFor(isTv = false))
        assertEquals(VideoFit.Auto, p.fitFor(isTv = true))
        assertEquals("auto", AutoFit.modeOf(VideoFit.Auto))
    }

    @Test fun autoMatchesTheSharedFixture() {
        assertEquals(0.1, AutoFit.MAX_CROP, 0.0)
        val wrong = mutableListOf<String>()
        for (c in cases.getValue("auto").jsonArray.map { it.jsonObject }) {
            val name = c.getValue("name").jsonPrimitive.content
            val (sw, sh) = nums(c.getValue("stage")); val (vw, vh) = nums(c.getValue("video"))
            val b = c["bars"]?.let { nums(it) } ?: listOf(0.0, 0.0, 0.0, 0.0)
            val bars = AutoFit.Bars(b[0], b[1], b[2], b[3])
            val cut = AutoFit.widthCut(sw, sh, vw, vh, bars)
            if (abs(cut - c.getValue("cut").jsonPrimitive.double) > 5e-4) wrong += "$name cut $cut"
            val got = AutoFit.resolveFit("auto", sw, sh, vw, vh, bars)
            if (got != c.getValue("want").jsonPrimitive.content) wrong += "$name -> $got"
            if (AutoFit.resolveFit("width", sw, sh, vw, vh, bars) != "width") wrong += "$name hand Fit width"
            val o = AutoFit.fitBox("auto", sw, sh, vw, vh, bars)
            if (o.visible.y < -1e-6 || o.visible.y + o.visible.h > sh + 1e-6) wrong += "$name visible off screen"
        }
        assertTrue(wrong.joinToString("\n"), wrong.isEmpty())
    }

    @Test fun playerScreenPlacesTheSurfaceFromFitBoxAndDoesNotSaveTheChoice() {
        val src = listOf(
            File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
            File("app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
        ).first { it.exists() }.readText()
        assertTrue(src.contains("AutoFit.fitBox("))
        assertTrue(src.contains("PixelCopy.request("))
        assertFalse(src.contains("playerPrefs.save("))
    }

    @Test fun playerScreenRemembersPerFileGrowsSmoothlyAndCountsSeeks() {
        val src = listOf(
            File("src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
            File("app/src/main/java/com/chitram/app/ui/common/PlayerScreen.kt"),
        ).first { it.exists() }.readText()
        // Remembered crop: keyed per file with the frame size, primed only for a fresh
        // tracker inside the shouldSample gate, forgotten when a lit pixel removes it.
        assertTrue(src.contains("AutoFit.memoryKey(f.first, f.second, f.third, vz.width, vz.height)"))
        val gate = src.indexOf("if (!sample || deadForRow) return@LaunchedEffect")
        val prime = src.indexOf("tracker.prime(pv, ph)")
        assertTrue("prime after the gate", gate in 0 until prime)
        assertTrue(src.contains("if (tracker.samples == 0 && !tracker.sure && !tracker.vetoed)"))
        assertTrue(src.contains("if (tracker.vetoed && !forgotten) { forgotten = true; BarStore.get(ctx).drop(k)"))
        assertTrue(src.contains("tracker.seek()"))
        // Grows over GROW_MS, snaps on release and when system animations are off.
        assertTrue(src.contains("val found = rememberBakedBars(vm, surfaceView, sample)"))
        assertTrue("no stale crop once sampling stops", src.contains("return if (sample) bars else AutoFit.NO_BARS"))
        assertTrue(src.contains("val bars = smoothBars(found)"))
        // Auto is decided on the real (not animating) bars, on every recomposition (resize, rotation).
        assertTrue(src.contains("AutoFit.resolveFit(\"auto\", sw, sh, frameW, frameH, found)"))
        // The layout mode is resolved from the real bars too, not from the animating ones.
        assertTrue(src.contains("val mode = AutoFit.resolveFit(AutoFit.modeOf(fit), sw, sh, frameW, frameH, found)"))
        assertTrue(src.contains("val lay = AutoFit.fitBox(mode, sw, sh, frameW, frameH, bars)"))
        assertTrue(src.contains("ANIMATOR_DURATION_SCALE"))
        assertTrue(src.contains("if (grow && motion) tween(AutoFit.GROW_MS) else androidx.compose.animation.core.snap()"))
    }

    /** Review 2026-12-25: Auto named from raw bars but laid out from smoothed bars jumped from whole to full width. */
    @Test fun autoGrowsIntoFullWidthWithoutAJump() {
        // 16:9 frame with baked 2.39 bars on a 1921x967 window: whole picture with no bars, full width with them.
        val sw = 1921.0; val sh = 967.0; val vw = 1920.0; val vh = 1080.0
        val found = AutoFit.Bars(top = 0.125, bottom = 0.125)
        assertEquals("contain", AutoFit.resolveFit("auto", sw, sh, vw, vh, AutoFit.NO_BARS))
        assertEquals("width", AutoFit.resolveFit("auto", sw, sh, vw, vh, found))
        fun widths(decideOn: (AutoFit.Bars) -> AutoFit.Bars) = (0..20).map { i ->
            val t = i / 20.0
            val now = AutoFit.Bars(top = found.top * t, bottom = found.bottom * t)
            AutoFit.fitBox(AutoFit.resolveFit("auto", sw, sh, vw, vh, decideOn(now)), sw, sh, vw, vh, now).visible.w
        }
        val maxStep = { w: List<Double> -> w.zipWithNext { a, b -> abs(b - a) }.maxOrNull()!! }
        // Old way (decided on the smoothed bars): one frame jumps by over 5% of the width.
        assertTrue(maxStep(widths { it }) > 0.05 * sw)
        // New way (decided once on the real bars): no jump, the width never shrinks.
        val good = widths { found }
        assertTrue("step ${maxStep(good)}", maxStep(good) < 0.01 * sw)
        assertTrue(good.zipWithNext().all { (a, b) -> b >= a - 1e-6 })
    }
}
