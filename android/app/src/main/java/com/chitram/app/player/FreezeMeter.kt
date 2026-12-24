package com.chitram.app.player

import java.util.concurrent.atomic.AtomicBoolean

/**
 * Main-thread freezes on users' devices (2026-12-20, after Play froze the Fire TV loader
 * 2.4 s). [FreezeWatch] pings Main every [FreezeWatch.PERIOD_MS]; a ping that waited
 * [FREEZE_MS] or more means Main drew nothing that long. Each freeze is tagged with the
 * screen and the player phase. Nothing runs per frame and nothing is sent by itself:
 * the play event carries the worst freeze since Play (PlayerVm.report).
 */
class FreezeMeter(private val thresholdMs: Long = FREEZE_MS, private val keep: Int = 16) {
    /** [at]: wall clock when Main ran again; [ms]: how long it was blocked (at most one period short). */
    data class Freeze(val at: Long, val ms: Long, val where: String)
    data class Summary(val count: Int, val worstMs: Long, val where: String?)

    /** Top screen (Nav). */
    @Volatile var screen: String = "-"
    /** Player phase while a PlayerVm lives; read on Main when a freeze ends. */
    @Volatile var phase: (() -> String?)? = null
    private val list = ArrayDeque<Freeze>()

    fun observe(lagMs: Long, at: Long): Freeze? {
        if (lagMs < thresholdMs) return null
        val f = Freeze(at, lagMs, where())
        synchronized(list) { list.addLast(f); while (list.size > keep) list.removeFirst() }
        return f
    }

    fun where(): String = listOfNotNull(screen, runCatching { phase?.invoke() }.getOrNull()).joinToString(":").take(40)

    /** Freezes that ended at or after [t] (wall clock), and the worst of them. */
    fun since(t: Long): Summary {
        val hits = synchronized(list) { list.filter { it.at >= t } }
        val worst = hits.maxByOrNull { it.ms }
        return Summary(hits.size, worst?.ms ?: 0, worst?.where)
    }

    companion object {
        /** A frozen UI the viewer notices; ~42 frames at 60 Hz. */
        const val FREEZE_MS = 700L
    }
}

/** One ping in flight at a time: a long block is one freeze, not one per tick. */
class FreezePinger(
    private val post: (Runnable) -> Unit,
    private val uptime: () -> Long,
    private val wall: () -> Long,
    private val meter: FreezeMeter,
    private val onFreeze: (FreezeMeter.Freeze) -> Unit = {},
    /**
     * What Main is running, read once per freeze from the watchdog thread when a ping is
     * [FreezeMeter.FREEZE_MS] late (tv-freeze 2026-12-24: the TV logs said how long, never what).
     * Costs nothing while Main keeps up.
     */
    private val sample: () -> String? = { null },
    private val onSample: (String) -> Unit = {},
) {
    private val pending = AtomicBoolean()
    @Volatile private var postedAt = 0L
    @Volatile private var sampled = false

    fun tick() {
        if (pending.get()) {
            if (!sampled && uptime() - postedAt >= FreezeMeter.FREEZE_MS) { sampled = true; sample()?.let(onSample) }
            return
        }
        if (!pending.compareAndSet(false, true)) return
        val posted = uptime()
        postedAt = posted
        sampled = false
        post(Runnable {
            val lag = uptime() - posted
            pending.set(false)
            meter.observe(lag, wall())?.let(onFreeze)
        })
    }
}

/** The app's one watchdog thread (App.onCreate), debug and release alike. */
object FreezeWatch {
    const val PERIOD_MS = 250L
    val meter = FreezeMeter()
    private val started = AtomicBoolean()

    fun start() {
        if (!started.compareAndSet(false, true)) return
        val main = android.os.Handler(android.os.Looper.getMainLooper())
        val pinger = FreezePinger(post = { main.post(it) }, uptime = android.os.SystemClock::uptimeMillis,
            wall = System::currentTimeMillis, meter = meter,
            onFreeze = { android.util.Log.w("Chitram", "[freeze] main thread blocked ${it.ms}ms at ${it.where}") },
            sample = { mainStack(android.os.Looper.getMainLooper().thread) },
            onSample = { android.util.Log.w("Chitram", "[freeze] main busy ${FreezeMeter.FREEZE_MS}ms+ at ${meter.where()} in $it") })
        Thread({
            while (true) {
                try { Thread.sleep(PERIOD_MS) } catch (_: InterruptedException) { return@Thread }
                pinger.tick()
            }
        }, "chitram-freeze").apply { isDaemon = true; priority = Thread.MIN_PRIORITY }.start()
    }

    /**
     * Main's top frames, app frames first: `[freeze] main busy ... in a.b(F:12) < ...`.
     * Release builds are minified: map with `retrace` and that build's mapping.txt.
     */
    fun mainStack(main: Thread, frames: Int = 12): String? = runCatching {
        val st = main.stackTrace
        if (st.isEmpty()) null else "${main.state} " + st.take(frames).joinToString(" < ") { "${it.className}.${it.methodName}(${it.fileName ?: "?"}:${it.lineNumber})" }
    }.getOrNull()
}
