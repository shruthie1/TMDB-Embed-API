package com.chitram.app.pvh

import android.app.Application
import android.content.Context
import android.graphics.SurfaceTexture
import android.os.Looper
import android.view.Surface
import androidx.test.core.app.ApplicationProvider
import com.chitram.app.App
import com.chitram.app.data.Api
import com.chitram.app.data.LanguagePrefs
import com.chitram.app.data.LastProviderStore
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.PlayerPrefs
import com.chitram.app.data.ProgressStore
import com.chitram.app.player.PlayRequest
import com.chitram.app.player.PlayerVm
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.RepairBook
import com.chitram.app.resolve.RepairRunner
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.SourceRefresh
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import okio.buffer
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.whenever
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowLog
import java.io.File
import java.io.IOException
import java.io.PrintStream
import java.net.ConnectException
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/** What a fake media host does with every request. */
sealed interface Host {
    /** Serves the files. [delayMs] before the headers of each request. */
    data class Good(val delayMs: Long = 0) : Host
    /** No TCP connect: fails after [afterMs] (a dead address the stack gives up on). */
    data class Dead(val afterMs: Long = 8_000) : Host
    /** Connects, then never answers until the call is cancelled. */
    data object Hang : Host
    /** Answers with an HTTP status at once. */
    data class Status(val code: Int) : Host
    /** Playlists fine, media segments trickle: [bytesPerSec]. Requests before [pauseUntil] (wall clock) wait for it: a network gap. */
    data class Slow(val bytesPerSec: Int, val pauseUntil: Long = 0) : Host
}

/**
 * A network that never leaves the JVM: VM answers come from [vmJson] / [fullJson],
 * media hosts from [hosts], files from test resources pvh/. Every request is logged.
 */
class FakeNet {
    val hosts = ConcurrentHashMap<String, Host>()
    @Volatile var offline = false
    @Volatile var vmJson: String = """{"success":true,"streams":[]}"""
    @Volatile var vmDelayMs = 0L
    @Volatile var fullJson: String? = null
    @Volatile var fullDelayMs = 0L
    val log = CopyOnWriteArrayList<String>()
    @Volatile var t0 = System.currentTimeMillis()

    private fun res(name: String): ByteArray? = FakeNet::class.java.getResourceAsStream("/pvh/$name")?.use { it.readBytes() }

    private fun note(s: String) { log += "+${System.currentTimeMillis() - t0}ms $s" }

    private fun sleepOrCancel(chain: Interceptor.Chain, ms: Long) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) {
            if (chain.call().isCanceled()) throw IOException("Canceled")
            Thread.sleep(20)
        }
    }

    val interceptor = Interceptor { chain ->
        val req = chain.request()
        val url = req.url
        val host = url.host
        if (offline) { note("OFFLINE $url"); throw java.net.UnknownHostException("offline: $host") }
        val path = url.encodedPath
        fun ok(body: ByteArray, type: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
            .body(body.toResponseBody(type.toMediaType())).build()
        fun status(code: Int) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code).message("X")
            .body(ByteArray(0).toResponseBody("text/plain".toMediaType())).build()
        if (path.startsWith("/api/streams")) {
            val full = url.queryParameter("full") == "1"
            if (full) {
                val j = fullJson
                note("VM full ${url.encodedPath} -> ${if (j == null) "404" else "rows"}")
                if (j == null) return@Interceptor status(404)
                sleepOrCancel(chain, fullDelayMs)
                return@Interceptor ok(j.toByteArray(), "application/json")
            }
            note("VM streams ${url.encodedPath}")
            sleepOrCancel(chain, vmDelayMs)
            return@Interceptor ok(vmJson.toByteArray(), "application/json")
        }
        // A *.lan host is a real local socket server (HubHost): the app's own interceptors after this one run.
        if (host.endsWith(".lan")) { note("LAN $host $path"); return@Interceptor chain.proceed(req) }
        val h = hosts[host]
        if (h == null) { note("UNKNOWN $url -> 404"); return@Interceptor status(404) }
        note("$host $path [$h]")
        when (h) {
            is Host.Dead -> { sleepOrCancel(chain, h.afterMs); throw ConnectException("failed to connect to $host (fake dead)") }
            is Host.Hang -> { sleepOrCancel(chain, 600_000); throw IOException("hang end") }
            is Host.Status -> status(h.code)
            is Host.Good, is Host.Slow -> {
                if (h is Host.Good) sleepOrCancel(chain, h.delayMs)
                if (h is Host.Slow && h.pauseUntil > System.currentTimeMillis()) sleepOrCancel(chain, h.pauseUntil - System.currentTimeMillis())
                val name = path.substringAfterLast('/')
                val body = res(name) ?: return@Interceptor status(404)
                val type = when {
                    name.endsWith(".m3u8") -> "application/vnd.apple.mpegurl"
                    name.endsWith(".mp4") -> "video/mp4"
                    else -> "video/mp2t"
                }
                if (h is Host.Slow && !name.endsWith(".m3u8")) {
                    // Trickle: 256-byte chunks at bytesPerSec, so the player sees bytes flowing.
                    val src = object : okio.Source {
                        var at = 0
                        override fun read(sink: okio.Buffer, byteCount: Long): Long {
                            if (at >= body.size) return -1
                            if (chain.call().isCanceled()) throw IOException("Canceled")
                            val n = minOf(256, body.size - at, byteCount.toInt())
                            Thread.sleep(n * 1000L / h.bytesPerSec)
                            sink.write(body, at, n); at += n
                            return n.toLong()
                        }
                        override fun timeout() = okio.Timeout.NONE
                        override fun close() {}
                    }
                    val rb = object : okhttp3.ResponseBody() {
                        override fun contentType() = type.toMediaType()
                        override fun contentLength() = body.size.toLong()
                        override fun source(): okio.BufferedSource = src.buffer()
                    }
                    return@Interceptor Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(rb).build()
                }
                ok(body, type)
            }
        }
    }
}

/** One stream row of the fake VM answer. */
data class Row(val provider: String, val host: String, val languages: List<String>, val file: String = masterFor(languages), val quality: String = "1080p",
               val rawUrl: String? = null, val extra: String = "") {
    fun json(): String {
        val selectable = languages.size > 1
        val container = if (file.endsWith(".mp4")) "mp4" else "hls"
        val langs = languages.joinToString(",") { "\"$it\"" }
        return """{"url":"${rawUrl ?: "https://$host/$provider/$file"}","provider":"$provider","name":"$provider","title":"$provider","quality":"$quality","languages":[$langs],"selectableAudio":$selectable,"container":"$container"$extra}"""
    }
}

/** The fake file of a row: one audio language per master unless it lists both. Unlabelled: Telugu inside. */
fun masterFor(languages: List<String>) = when {
    languages.size > 1 -> "master.m3u8"
    languages.firstOrNull() == "Hindi" -> "master_hi.m3u8"
    else -> "master_te.m3u8"
}

fun vmAnswer(rows: List<Row>, partial: Boolean = false) =
    """{"success":true,"count":${rows.size},"partial":$partial,"streams":[${rows.joinToString(",") { it.json() }}],"sameNameState":"none"}"""

/** The real App graph on a fake network, and a PlayerVm on it. */
/** An on-device provider of the spy: [rows] after [delayMs] at Play; a re-resolve gives [again] (null: the same rows). */
data class Device(val name: String, val rows: List<com.chitram.app.data.Source>, val delayMs: Long = 500, val again: List<com.chitram.app.data.Source>? = null)

fun deviceRow(provider: String, host: String, lang: String?, file: String = masterFor(listOfNotNull(lang))) = com.chitram.app.data.Source(
    "$provider-dev", provider, provider, "https://$host/$provider/$file", file.endsWith(".mp4"), "1080p", emptyList(), listOfNotNull(lang), false, false,
    emptyList(), null, null, false, onDevice = provider, audioLanguages = listOfNotNull(lang))

class Harness(val net: FakeNet = FakeNet(), logFile: File, val devices: List<Device> = emptyList()) {
    val kv = MemoryKeyValue()
    // The app's own base client (timeouts, no call timeout), with the fake network first; *.lan resolves to loopback only.
    val client: OkHttpClient = com.chitram.app.data.Api.buildClient(object : okhttp3.Dns {
        override fun lookup(hostname: String): List<java.net.InetAddress> =
            if (hostname.endsWith(".lan")) listOf(java.net.InetAddress.getLoopbackAddress()) else throw java.net.UnknownHostException("pvh: no real DNS for $hostname")
    }).newBuilder().addInterceptor(net.interceptor).build()
    val app: App
    lateinit var vm: PlayerVm
    private val out = PrintStream(logFile.outputStream(), true)
    val timeline = ArrayList<String>()

    init {
        ShadowLog.stream = out
        Thread.setDefaultUncaughtExceptionHandler { t, e -> out.println("PVH UNCAUGHT on ${t.name}: $e"); e.printStackTrace(out) }
        val base = ApplicationProvider.getApplicationContext<Application>()
        app = App()
        val attach = Application::class.java.getDeclaredMethod("attach", Context::class.java)
        attach.isAccessible = true
        attach.invoke(app, base)
        App::class.java.getDeclaredField("instance").apply { isAccessible = true }.set(null, app)
        // Every on-device provider off: rows come only from the fake VM.
        val off = listOf("mapple", "vaplayer", "netmirror", "castletv", "multimovies", "vidrift", "showsst", "onetouchtv", "vidout", "hubcloud", "insertunit")
            .joinToString(",") { "\"$it\":{\"enabled\":false}" }
        kv.put(ResolveConfigStore.KEY, "{\"ttlSec\":86400,$off}")
        kv.put(ResolveConfigStore.KEY_AT, System.currentTimeMillis().toString())
        kv.put(ResolveConfigStore.KEY_FROM, ResolveConfigStore.FROM_VM)
        val api = Api(client, streamsHedgeMs = 0)
        app.api = api
        app.prefs = LanguagePrefs(kv)
        app.progress = ProgressStore(kv)
        app.lastProvider = LastProviderStore(kv)
        app.playerPrefs = PlayerPrefs(kv)
        val store = ResolveConfigStore(client, Api.BASE + ResolveConfigStore.PATH, kv)
        app.resolveConfig = store
        val mapple = MappleResolver(client, HostBook(kv), kv)
        val real = OnDeviceResolver(api, store, mapple, VaplayerResolver(client, HostBook(kv)) { null },
            titleFor = { _, _ -> null }, imdbFor = { _, _ -> null })
        app.onDevice = if (devices.isEmpty()) real else spyDevices(real)
        app.repairs = RepairBook(kv)
        app.repairRunner = RepairRunner(CoroutineScope(SupervisorJob() + Dispatchers.IO), app.repairs, client, kv,
            config = { store.current() }, refreshConfig = { store.current() })
        app.refresh = SourceRefresh(app.onDevice, vm = { t, i, s, e -> api.streams(t, i, s, e, refresh = true) }, vmUp = { true })
        onlineCaps()
        vm = PlayerVm(app)
        vm.player.setVideoSurface(Surface(SurfaceTexture(1)))
    }

    val resolveCalls = CopyOnWriteArrayList<String>()

    /** Robolectric's default network has no capabilities (NetState reads offline): give it INTERNET. */
    fun onlineCaps() {
        val cm = app.getSystemService(android.net.ConnectivityManager::class.java)
        val n = cm.activeNetwork ?: return
        val caps = org.robolectric.shadows.ShadowNetworkCapabilities.newInstance()
        shadowOf(caps).addCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
        shadowOf(cm).setNetworkCapabilities(n, caps)
    }

    private fun spyDevices(real: OnDeviceResolver): OnDeviceResolver {
        val spy = org.mockito.Mockito.spy(real)
        org.mockito.Mockito.doReturn(devices.map { it.name }).`when`(spy).names()
        org.mockito.Mockito.doAnswer { inv ->
            val scope = inv.getArgument<CoroutineScope>(0)
            devices.map { d -> scope.async(Dispatchers.IO) { kotlinx.coroutines.delay(d.delayMs); net.log += "+${System.currentTimeMillis() - net.t0}ms DEVICE ${d.name} -> ${d.rows.size} row(s)"; d.rows } }
        }.`when`(spy).launchAll(any(), any(), any(), any(), any(), any(), any(), anyOrNull(), anyOrNull(), anyOrNull(), any(), anyOrNull())
        val answer = org.mockito.stubbing.Answer<Any?> { inv ->
            val name = inv.getArgument<String>(0)
            resolveCalls += "+${System.currentTimeMillis() - net.t0}ms $name"
            net.log += "+${System.currentTimeMillis() - net.t0}ms DEVICE re-resolve $name"
            val rows = devices.firstOrNull { it.name == name }?.let { it.again ?: it.rows }.orEmpty()
            // Returned without suspending (legal for a suspend call); the 500 ms resolve blocks a Default thread.
            Thread.sleep(500)
            net.log += "+${System.currentTimeMillis() - net.t0}ms DEVICE re-resolve $name answered ${rows.size}"
            rows
        }
        kotlinx.coroutines.runBlocking {
            org.mockito.Mockito.doAnswer(answer).`when`(spy).resolveAll(any<String>(), any<String>(), any<Long>(), any<Int>(), any<Int>(),
                any<com.chitram.app.data.CodecSupport>(), any<String>(), any<Boolean>(), anyOrNull<String>(), anyOrNull<String>(), anyOrNull<MappleResolver.Later>())
        }
        return spy
    }

    var t0 = 0L
    private var last = ""

    fun snapshot(): String {
        val c = vm.current
        val ph = when (val p = vm.phase) { is PlayerVm.Phase.Failed -> "FAILED(${p.message})"; else -> p.toString() }
        return "row=${c?.provider ?: "-"}/${c?.id ?: "-"} phase=$ph framed=${vm.framed} playing=${vm.isPlaying} attempts=${vm.attempts.size} " +
            "switching=${vm.switching} offline=${vm.offline} notice='${vm.notice}' status='${vm.status}' audio=${audioLang()} " +
            "fTP=${priv("framedThisPlay")} landed=${priv("landed")} judged=${priv("judged")} back=${(priv("manualFallback") as? Pair<*, *>)?.first?.let { (it as com.chitram.app.data.Source).provider }}"
    }

    /** A private PlayerVm field, read for the timeline only. */
    fun priv(name: String): Any? = runCatching { PlayerVm::class.java.getDeclaredField(name).apply { isAccessible = true }.get(vm) }.getOrNull()

    /** The audio track language actually selected by the player. */
    fun audioLang(): String? = vm.player.currentTracks.groups.firstOrNull { it.type == androidx.media3.common.C.TRACK_TYPE_AUDIO && it.isSelected }
        ?.let { g -> (0 until g.length).firstOrNull { g.isTrackSelected(it) }?.let { g.getTrackFormat(it).language } }

    fun mark(s: String) { val line = "+${System.currentTimeMillis() - t0}ms # $s"; timeline += line; out.println("PVH $line") }

    /** Real time and Robolectric's clock move together, in 20 ms steps. Returns ms spent. */
    fun run(maxMs: Long, until: () -> Boolean = { false }): Long {
        val start = System.currentTimeMillis()
        val main = shadowOf(Looper.getMainLooper())
        while (System.currentTimeMillis() - start < maxMs) {
            Thread.sleep(20)
            main.idleFor(Duration.ofMillis(20))
            val s = snapshot()
            if (s != last) { last = s; val line = "+${System.currentTimeMillis() - t0}ms $s"; timeline += line; out.println("PVH $line") }
            if (until()) break
        }
        return System.currentTimeMillis() - start
    }

    fun begin(r: PlayRequest) {
        t0 = System.currentTimeMillis(); net.t0 = t0
        vm.start(r)
    }

    fun close() {
        runCatching { vm.leave() }
        runCatching { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(50)) }
        runCatching { (PlayerVm::class.java.getDeclaredField("session").apply { isAccessible = true }.get(vm) as androidx.media3.session.MediaSession).release() }
        runCatching { vm.player.release() }
        out.println("---- requests ----"); net.log.forEach(out::println)
        out.close()
    }
}

val FILM = PlayRequest(type = "movie", id = 900001, title = "Test Film", runtimeMin = null, originalLang = "te")
