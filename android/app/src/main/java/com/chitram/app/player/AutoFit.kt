package com.chitram.app.player

import com.chitram.app.data.VideoFit
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Picture fit from the REAL picture, not the encoded frame. Mirror of
 * web/lib/player/autoFit.js, same constants (web/test/autoFit.test.js compares
 * them) and the same fixture (web/test/fixtures/autofit/cases.json, AutoFitTest).
 *
 * A 2.39:1 film delivered in a 16:9 frame carries its black bars in the pixels,
 * so every fit used to size the frame and no mode name was true. False
 * detection cuts picture, which is worse than none: a bar is used only once
 * several bright frames agree, and it can only shrink afterwards.
 */
object AutoFit {
    const val GRID = 64
    const val DARK = 18
    const val BLACK_MEAN = 6
    const val BRIGHT = 40
    const val EDGE_MEAN = 40
    const val EDGE_SHARE = 0.5
    const val PART_SHARE = 0.25
    const val LIT_SHARE = 0.5
    const val DETAIL_MIN = 20
    const val SCENE_DIFF = 12
    const val SYM_LINES = 1
    const val MIN_BAR = 0.03
    const val MAX_BAR = 0.3
    const val AGREE_FRAMES = 4
    const val AGREE_SPAN_S = 8.0
    const val FAST_MS = 1000L
    const val SLOW_MS = 1000L
    const val FAST_SAMPLES = 20
    const val SHAPE_GAIN = 0.02
    const val COPY_LIMIT_MS = 250L
    const val MEMORY_MAX = 200
    const val GROW_MS = 250

    /** Film ratios a real letterbox or pillarbox leaves (picture width / height). */
    val RATIOS = doubleArrayOf(1.33, 1.37, 1.43, 1.5, 1.66, 1.85, 1.9, 2.0, 2.2, 2.35, 2.39, 2.4, 2.55, 2.76)

    data class Axis(val a: Int, val b: Int, val flatA: Boolean, val flatB: Boolean, val edgeA: Boolean, val edgeB: Boolean,
                    val partA: Boolean = false, val partB: Boolean = false)
    class Scan(val v: Axis, val h: Axis, val litShare: Double, val std: Double, val sig: DoubleArray)
    data class Bars(val top: Double = 0.0, val bottom: Double = 0.0, val left: Double = 0.0, val right: Double = 0.0)
    data class Box(val x: Double, val y: Double, val w: Double, val h: Double)
    data class Sides(val left: Double, val top: Double, val right: Double, val bottom: Double)
    data class Layout(val raster: Box, val picture: Box, val visible: Box, val black: Sides, val cut: Sides)

    val NO_BARS = Bars()

    /**
     * Whether reading frames can change anything (web shouldSample). Fit and
     * Fit width (the default) on a screen the frame's shape show the whole
     * frame, and top and bottom bars cannot change the width scale, so a 16:9
     * TV does no work there, as before 1.2.107. The cost: a 4:3 film
     * pillarboxed inside a 16:9 frame keeps its side bars there.
     */
    fun shouldSample(mode: String, stageW: Double, stageH: Double, videoW: Double, videoH: Double): Boolean {
        if (stageW <= 0 || stageH <= 0 || videoW <= 0 || videoH <= 0) return false
        val m = normalizeFit(mode)
        if (m == "cover" || m == "fill") return true
        return abs((stageW / stageH) / (videoW / videoH) - 1) > SHAPE_GAIN
    }

    /**
     * Fail-safe bookkeeping for one play's PixelCopy samples. One copy at a time.
     * Any error, a throw (unsupported or invalid surface), a secure surface (copy
     * error) or a copy slower than [COPY_LIMIT_MS] makes it dead: plain fit, no
     * more copies this play. The bitmap is freed by [close] when no copy is in
     * flight, otherwise by the late callback ([Free]), never while being written.
     * Callbacks arrive on the copy thread, so every call is synchronized.
     */
    class CopyGuard {
        object Deliver
        object Free
        var dead = false; private set
        private var pending = false
        private var closed = false

        @Synchronized fun start(): Boolean {
            if (dead || closed || pending) return false
            pending = true; return true
        }
        /** The copy callback landed. [Free] = the caller recycles the bitmap now. */
        @Synchronized fun callback(): Any {
            pending = false
            return if (closed) Free else Deliver
        }
        /** Outcome of a delivered copy; false = stop. */
        @Synchronized fun result(ok: Boolean, elapsedMs: Long): Boolean {
            if (!ok || elapsedMs > COPY_LIMIT_MS) dead = true
            return !dead
        }
        /** The request threw: no callback will come. */
        @Synchronized fun fail() { pending = false; dead = true }
        /** No callback within [COPY_LIMIT_MS]; it may still come and write. */
        @Synchronized fun timeout() { dead = true }
        /** End of the play; true = free the bitmap now. */
        @Synchronized fun close(): Boolean { closed = true; return !pending }
    }

    /** web fit names: contain (Fit whole), width, cover (Fill screen), fill (Stretch). */
    fun modeOf(f: VideoFit): String = when (f) {
        VideoFit.Fit -> "contain"
        VideoFit.FitWidth -> "width"
        VideoFit.Fill -> "cover"
        VideoFit.Stretch -> "fill"
    }

    private fun scanAxis(n: Int, lit: (Int) -> Int, bright: (Int) -> Int, sum: (Int) -> Int): Axis? {
        var a = 0
        while (a < n && lit(a) == 0) a++
        if (a >= n) return null
        var b = 0
        while (b < n && lit(n - 1 - b) == 0) b++
        fun flat(from: Int, to: Int): Boolean { for (i in from until to) if (sum(i).toDouble() / n > BLACK_MEAN) return false; return true }
        fun edge(i: Int) = sum(i).toDouble() / n >= EDGE_MEAN && bright(i) >= EDGE_SHARE * n
        fun part(i: Int) = lit(i) >= PART_SHARE * n
        return Axis(a, b, flat(0, a), flat(n - b, n), edge(a), edge(n - 1 - b), part(a), part(n - 1 - b))
    }

    /** Bars in one GRID x GRID luma sample, how lit and detailed the picture is, a scene signature. Null when all dark. */
    fun scanFrame(luma: IntArray, grid: Int = GRID): Scan? {
        val rowL = IntArray(grid); val rowB = IntArray(grid); val rowS = IntArray(grid)
        val colL = IntArray(grid); val colB = IntArray(grid); val colS = IntArray(grid)
        for (y in 0 until grid) for (x in 0 until grid) {
            val v = luma[y * grid + x]
            if (v > DARK) { rowL[y]++; colL[x]++ }
            if (v >= BRIGHT) { rowB[y]++; colB[x]++ }
            rowS[y] += v; colS[x] += v
        }
        val v = scanAxis(grid, { rowL[it] }, { rowB[it] }, { rowS[it] }) ?: return null
        val h = scanAxis(grid, { colL[it] }, { colB[it] }, { colS[it] })!!
        var cnt = 0; var lit = 0; var sum = 0.0; var sq = 0.0
        for (y in v.a until grid - v.b) for (x in h.a until grid - h.b) {
            val p = luma[y * grid + x]
            cnt++; sum += p; sq += p.toDouble() * p; if (p >= BRIGHT) lit++
        }
        val mean = if (cnt > 0) sum / cnt else 0.0
        val std = if (cnt > 0) kotlin.math.sqrt(max(0.0, sq / cnt - mean * mean)) else 0.0
        val bs = grid / 8; val sig = DoubleArray(64)
        for (y in 0 until grid) for (x in 0 until grid) sig[(y / bs) * 8 + x / bs] += luma[y * grid + x].toDouble()
        for (i in 0 until 64) sig[i] /= (bs * bs).toDouble()
        return Scan(v, h, if (cnt > 0) lit.toDouble() / cnt else 0.0, std, sig)
    }

    private fun ratioKnown(aspect: Double, k: Int, n: Int, vertical: Boolean): Boolean {
        val r1 = if (vertical) aspect / (1 - 2.0 * k / n) else aspect * (1 - 2.0 * k / n)
        val r2 = if (vertical) aspect / (1 - 2.0 * (k + 1) / n) else aspect * (1 - 2.0 * (k + 1) / n)
        val lo = min(r1, r2) - 0.01; val hi = max(r1, r2) + 0.01
        return RATIOS.any { it >= lo && it <= hi }
    }

    /** The line this frame votes for on each axis (vertical, horizontal), or -1 (web frameVote). */
    fun frameVote(scan: Scan?, aspect: Double = 16.0 / 9.0, grid: Int = GRID): Pair<Int, Int> {
        if (scan == null) return -1 to -1
        val lit = scan.litShare >= LIT_SHARE && scan.std >= DETAIL_MIN
        fun one(x: Axis, vertical: Boolean): Int {
            val k = min(x.a, x.b)
            if (!lit || k < 1 || abs(x.a - x.b) > SYM_LINES) return -1
            // Flat black both sides; a sharp lit edge on one side, a lit (if dim) line on the other.
            if (!(x.flatA && x.flatB)) return -1
            if (!((x.edgeA && x.partB) || (x.edgeB && x.partA))) return -1
            if (k.toDouble() / grid < MIN_BAR || k.toDouble() / grid > MAX_BAR) return -1
            return if (ratioKnown(aspect, k, grid, vertical)) k else -1
        }
        return one(scan.v, true) to one(scan.h, false)
    }

    /** Rec.601 luma from ARGB pixels (Bitmap.getPixels), as web lumaFromRgba. */
    fun lumaFromArgb(px: IntArray): IntArray = IntArray(px.size) { i ->
        val c = px[i]
        (((c shr 16) and 0xff) * 299 + ((c shr 8) and 0xff) * 587 + (c and 0xff) * 114) / 1000
    }

    private class Vote(val k: Int, val t: Double, val sig: DoubleArray)
    private class AxisState { var minSeen = Int.MAX_VALUE; var votes = ArrayList<Vote>(); var sure = false; var claim = 0; var vetoed = false; var seeked = false; var primed = false; var held = 0; var forget = false }

    private fun sigDiff(a: DoubleArray, b: DoubleArray): Double { var d = 0.0; for (i in a.indices) d += abs(a[i] - b[i]); return d / a.size }

    /**
     * Answers only when sure: several different lit scenes, spread over time,
     * with flat black and a sharp edge on the same line. Any frame lit inside
     * the claimed bar removes the crop at once, for the rest of the play.
     */
    class BarTracker(private val grid: Int = GRID) {
        private var vAxis = AxisState()
        private var hAxis = AxisState()
        var samples = 0; private set

        fun reset() { vAxis = AxisState(); hAxis = AxisState(); samples = 0 }

        /** The viewer jumped: the next vote counts as a new scene. */
        fun seek() { vAxis.seeked = true; hAxis.seeked = true }

        /** Start from a remembered sure result for this same file; held until a lit frame agrees. */
        fun prime(vRows: Int, hRows: Int) {
            for ((s, k) in listOf(vAxis to vRows, hAxis to hRows)) if (k > 0) { s.held = k; s.primed = true }
        }

        /** Rows per axis proven by this play's own votes (worth remembering). */
        val proven: Pair<Int, Int> get() =
            (if (vAxis.sure && !vAxis.primed) vAxis.claim else 0) to (if (hAxis.sure && !hAxis.primed) hAxis.claim else 0)

        /** A crop was removed by a lit pixel in the bar during this play. */
        val vetoed: Boolean get() = vAxis.vetoed || hAxis.vetoed || vAxis.forget || hAxis.forget

        fun push(scan: Scan?, t: Double, aspect: Double = 16.0 / 9.0) {
            samples++
            if (scan == null) return
            val vote = frameVote(scan, aspect, grid)
            val lit = scan.litShare >= LIT_SHARE && scan.std >= DETAIL_MIN
            pushAxis(vAxis, scan.v, vote.first, scan.sig, t, lit); pushAxis(hAxis, scan.h, vote.second, scan.sig, t, lit)
        }

        val sure: Boolean get() = vAxis.sure || hAxis.sure

        val bars: Bars get() {
            val v = if (vAxis.sure) vAxis.claim.toDouble() / grid else 0.0
            val h = if (hAxis.sure) hAxis.claim.toDouble() / grid else 0.0
            return Bars(v, v, h, h)
        }

        private fun pushAxis(s: AxisState, x: Axis, vote: Int, sig: DoubleArray, t: Double, lit: Boolean) {
            if (s.vetoed) return
            val seen = min(x.a, x.b)
            if (s.held > 0) {
                // Saved crop: one agreeing lit frame applies it; a lit pixel inside it drops it.
                if (seen < s.held) { s.held = 0; s.forget = true }
                else {
                    if (lit && seen == s.held && abs(x.a - x.b) <= SYM_LINES && x.flatA && x.flatB) { s.sure = true; s.claim = s.held; s.held = 0 }
                    return
                }
            }
            if (s.sure) {
                if (seen < s.claim) { s.sure = false; s.vetoed = true; s.claim = 0 }
                return
            }
            s.minSeen = min(s.minSeen, seen)
            s.votes = ArrayList(s.votes.filter { it.k <= s.minSeen })
            if (vote >= 0 && vote == s.minSeen) {
                val last = s.votes.lastOrNull()
                if (last == null || s.seeked || sigDiff(sig, last.sig) >= SCENE_DIFF) {
                    s.votes.add(Vote(vote, t, sig)); s.seeked = false
                    if (s.votes.size > 20) s.votes.removeAt(0)
                }
            }
            val good = s.votes.filter { it.k == s.minSeen }
            val span = good.maxOfOrNull { abs(it.t - good.first().t) } ?: 0.0
            if (good.size >= AGREE_FRAMES && span >= AGREE_SPAN_S) { s.sure = true; s.claim = s.minSeen }
        }
    }

    /** Pixel width / height from the decoder; Infinity, NaN, 0 or negative count as 1 (web safePar). */
    fun safePar(r: Float): Float = if (r.isFinite() && r > 0f) r else 1f

    /** One file: title, provider, row name and frame size (web memoryKey). */
    fun memoryKey(title: String, provider: String, row: String, w: Int, h: Int): String = listOf(title, provider, row, "${w}x$h").joinToString("|")

    /** Sure results per file, least recently used dropped past [max] (web BarMemory). */
    class BarMemory(private val max: Int = MEMORY_MAX, entries: List<Pair<String, Pair<Int, Int>>> = emptyList()) {
        private val map = LinkedHashMap<String, Pair<Int, Int>>()
        init { entries.forEach { put(it.first, it.second) } }
        @Synchronized fun get(key: String): Pair<Int, Int>? { val v = map.remove(key) ?: return null; map[key] = v; return v }
        @Synchronized fun put(key: String, v: Pair<Int, Int>) {
            map.remove(key); map[key] = v
            while (map.size > max) map.remove(map.keys.first())
        }
        @Synchronized fun drop(key: String) { map.remove(key) }
        @Synchronized fun entries(): List<Pair<String, Pair<Int, Int>>> = map.entries.map { it.key to it.value }

        /** One line per entry: rows as "v,h" then a tab then the key. */
        fun encode(): String = entries().joinToString("\n") { "${it.second.first},${it.second.second}\t${it.first}" }

        companion object {
            fun decode(text: String?, max: Int = MEMORY_MAX): BarMemory = BarMemory(max, text.orEmpty().lines().mapNotNull { line ->
                val tab = line.indexOf('\t'); if (tab <= 0) return@mapNotNull null
                val rows = line.substring(0, tab).split(',').mapNotNull { it.toIntOrNull() }
                if (rows.size != 2) null else line.substring(tab + 1) to (rows[0] to rows[1])
            })
        }
    }

    /** Where the frame and the real picture go on a stage (same maths as web fitBox). */
    /** Share of the visible picture height that filling the width would cut (web widthCut). */
    fun widthCut(stageW: Double, stageH: Double, videoW: Double, videoH: Double, bars: Bars = NO_BARS): Double {
        if (stageW <= 0 || stageH <= 0 || videoW <= 0 || videoH <= 0) return 0.0
        val o = fitBox("width", stageW, stageH, videoW, videoH, bars)
        return if (o.picture.h > 0) (o.cut.top + o.cut.bottom) / o.picture.h else 0.0
    }

    private val MODES = listOf("width", "contain", "cover", "fill")

    /** web normalizeFit: the old "auto" (default before 1.2.107) and unknown values are Fit width. */
    fun normalizeFit(mode: String?): String = if (mode in MODES) mode!! else "width"

    /** web resolveFit: an old "auto" value is Fit width; others stay. */
    @Suppress("UNUSED_PARAMETER")
    fun resolveFit(mode: String, stageW: Double, stageH: Double, videoW: Double, videoH: Double, bars: Bars = NO_BARS): String =
        normalizeFit(mode)

    fun fitBox(mode0: String, stageW: Double, stageH: Double, videoW: Double, videoH: Double, bars: Bars = NO_BARS): Layout {
        val mode = normalizeFit(mode0)
        val aw = videoW * (1 - bars.left - bars.right)
        val ah = videoH * (1 - bars.top - bars.bottom)
        val sx: Double; val sy: Double
        if (mode == "fill") { sx = stageW / aw; sy = stageH / ah } else {
            val s = when (mode) {
                "width" -> stageW / aw
                "cover" -> max(stageW / aw, stageH / ah)
                else -> min(stageW / aw, stageH / ah)
            }
            sx = s; sy = s
        }
        val pw = aw * sx; val ph = ah * sy
        val px = (stageW - pw) / 2; val py = (stageH - ph) / 2
        val raster = Box(px - bars.left * videoW * sx, py - bars.top * videoH * sy, videoW * sx, videoH * sy)
        val vx = max(0.0, px); val vy = max(0.0, py)
        val visible = Box(vx, vy, min(stageW, px + pw) - vx, min(stageH, py + ph) - vy)
        val black = Sides(vx, vy, stageW - (vx + visible.w), stageH - (vy + visible.h))
        val cut = Sides(max(0.0, -px), max(0.0, -py), max(0.0, px + pw - stageW), max(0.0, py + ph - stageH))
        return Layout(raster, Box(px, py, pw, ph), visible, black, cut)
    }
}
