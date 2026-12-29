package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.MultiMoviesConfig
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.GZIPInputStream

/**
 * One VidBolt case on one side, run inside its own class loader (VidboltReplay.isolated): the
 * compiled MultiMoviesResolver keeps its 429 cooldown, server list and per-server health in
 * static fields, so each run gets fresh copies. Input and output are kotlinx JsonObjects (loaded
 * by the parent loader). No live request: every request is answered from the cassette or refused.
 */
object VidboltCaseRun {
    /** Virtual clock: starts at the cassette's recorded start, runs in real time, moved by advanceMs. */
    class Clock(start: Long) {
        private val base = start - System.currentTimeMillis()
        @Volatile var offset = 0L
        fun now(): Long = System.currentTimeMillis() + base + offset
    }

    @JvmStatic
    fun run(side: String, cassette: JsonObject, spec: JsonObject, record: JsonObject): JsonObject {
        val meta = cassette["meta"] as? JsonObject
        val clock = Clock((meta?.get("startEpochMs") as? JsonPrimitive)?.longOrNull ?: System.currentTimeMillis())
        val rp = VidboltCassetteClient(cassette)
        val cfg = (record["config"] as? JsonObject).orEmpty().toMutableMap()
        val calls = (spec["calls"] as JsonArray).map { it as JsonObject }
        val late = ConcurrentHashMap<Int, MutableList<JsonObject>>()
        val healed = ConcurrentHashMap<Int, Boolean>()
        val phases = mutableListOf<JsonObject>()
        val notes = mutableListOf<String>()

        var refused: String? = null
        var resolver: MultiMoviesResolver? = null
        var lateScope: CoroutineScope? = null
        var engine: JsonSourceEngine? = null
        var rec: com.chitram.app.engine.EngineRecord? = null
        if (side == "compiled") {
            MultiMoviesResolver.resetServerState()
            lateScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            val bases = (cfg["bases"] as? JsonArray)?.map { (it as JsonPrimitive).content } ?: MultiMoviesConfig().bases
            val path = (cfg["resolvePath"] as? JsonPrimitive)?.contentOrNull ?: MultiMoviesConfig().resolvePath
            resolver = MultiMoviesResolver(rp.client, config = { MultiMoviesConfig(bases = bases, resolvePath = path) }, now = clock::now, lateScope = lateScope)
        } else {
            when (val c = SourceSpec.check(record)) {
                is Checked.Ok -> rec = c.record
                is Checked.Invalid -> refused = "refused: " + c.errors.take(3).joinToString("; ").take(200)
                is Checked.Newer -> refused = "refused: needs engine ${c.needs}"
            }
            if (rec != null) {
                // Belt and braces: this loader is fresh, so PhasedRun's static books are already empty (VidboltReplay.run checks the loader).
                com.chitram.app.engine.PhasedRun.clearState()
                val imdb = rp.imdb()
                engine = JsonSourceEngine(rp.client, EngineDeps(imdbOf = { _, _ -> imdb }, runtimeMinutes = { null }, now = clock::now,
                    config = { _, f -> synchronized(cfg) { cfg[f] } }))
            }
        }

        for ((i, c) in calls.withIndex()) {
            val ph = "c${i + 1}"
            val adv = (c["advanceMs"] as? JsonPrimitive)?.longOrNull ?: 0L
            if (adv > 0) { clock.offset += adv; if (side == "compiled") shiftCompanion(adv) }
            (c["heal"] as? JsonObject)?.let { h ->
                val f = (h["field"] as JsonPrimitive).content
                synchronized(cfg) { cfg[f] = h["value"]!! }
                if (side == "compiled") notes += "$ph heal $f: compiled has no such setting"
            }
            val server = (c["server"] as? JsonPrimitive)?.content ?: "multimovies"
            val type = if ((c["type"] as? JsonPrimitive)?.content == "tv") "tv" else "movie"
            val id = (c["id"] as JsonPrimitive).content.toLong()
            val season = (c["season"] as? JsonPrimitive)?.content?.toInt() ?: 0
            val episode = (c["episode"] as? JsonPrimitive)?.content?.toInt() ?: 0
            rp.phase = ph
            val t0 = System.currentTimeMillis()
            val out: JsonObject = when {
                server != "multimovies" -> phase(ph, "skipped", "server $server (not on the device)", emptyList())
                refused != null -> phase(ph, "refused", refused, emptyList())
                side == "compiled" -> compiled(resolver!!, ph, i, type, id, season, episode, late, healed)
                else -> engineRun(engine!!, rec!!, ph, i, EngineTitle(type, id, season, episode), late, healed)
            }
            phases += JsonObject(out + ("ms" to JsonPrimitive(System.currentTimeMillis() - t0)) +
                ("refresh" to JsonPrimitive((c["refresh"] as? JsonPrimitive)?.contentOrNull != "false")))
            val wait = (c["waitMs"] as? JsonPrimitive)?.longOrNull ?: 0L
            if (wait > 0) Thread.sleep(wait)
        }
        // Late asks and their row builds run on past the last call (cap: lateAskMs plus a master).
        lateScope?.let { s ->
            val job = s.coroutineContext[Job]!!
            val done = runBlocking { withTimeoutOrNull(30_000) { job.children.forEach { it.join() }; true } } ?: false
            if (!done) notes += "late work still running after 30 s: cancelled"
            s.cancel()
        }
        if (engine != null && !runBlocking { com.chitram.app.engine.PhasedRun.awaitLate(30_000) }) notes += "engine late work still running after 30 s"
        val withLate = phases.mapIndexed { i, p ->
            JsonObject(p + ("late" to JsonArray(late[i].orEmpty().toList())) + ("healed" to JsonPrimitive(healed[i] == true)))
        }
        return buildJsonObject {
            put("side", side)
            put("phases", JsonArray(withLate))
            put("misses", JsonArray(rp.misses.toList().map { JsonPrimitive(it.take(160)) }))
            put("requests", rp.requests.size)
            put("timeline", JsonArray(rp.requests.toList().map { JsonPrimitive(it) }))
            put("reused", rp.reused.get())
            put("notes", JsonArray(notes.map { JsonPrimitive(it) }))
        }
    }

    private fun phase(ph: String, outcome: String, message: String?, rows: List<JsonObject>) = buildJsonObject {
        put("phase", ph); put("outcome", outcome); put("message", message?.take(200)); put("rows", JsonArray(rows))
    }

    /** As OnDevice.resolveMultiMovies calls it: budget 15 s, outer backstop 2 s more, onLate and onHealed kept. */
    private fun compiled(m: MultiMoviesResolver, ph: String, i: Int, type: String, id: Long, s: Int, e: Int,
                         late: ConcurrentHashMap<Int, MutableList<JsonObject>>, healed: ConcurrentHashMap<Int, Boolean>): JsonObject = try {
        val r = runBlocking {
            withTimeoutOrNull(OnDeviceResolver.MULTIMOVIES_BUDGET_MS + 2_000) {
                m.resolveAll(type, id, s, e, null, budgetMs = OnDeviceResolver.MULTIMOVIES_BUDGET_MS,
                    onLate = { rows -> late.getOrPut(i) { java.util.Collections.synchronizedList(mutableListOf()) }.addAll(rows.map { row(it, late = true) }) },
                    onHealed = { _, _ -> healed[i] = true })
            }
        }
        if (r == null) phase(ph, "failed", "budget ${OnDeviceResolver.MULTIMOVIES_BUDGET_MS}ms spent", emptyList())
        else phase(ph, if (r.isEmpty()) "notListed" else "rows", null, r.map { row(it) })
    } catch (x: Throwable) {
        phase(ph, "failed", x.message ?: x.javaClass.simpleName, emptyList())
    }

    /** As the compiled side: this call's late rows (onLate) and healed mark (onHealed) are kept with the call. */
    private fun engineRun(engine: JsonSourceEngine, rec: com.chitram.app.engine.EngineRecord, ph: String, i: Int, t: EngineTitle,
                          late: ConcurrentHashMap<Int, MutableList<JsonObject>>, healed: ConcurrentHashMap<Int, Boolean>): JsonObject {
        val r = try { runBlocking { engine.resolve(rec, t,
            onLate = { rows -> late.getOrPut(i) { java.util.Collections.synchronizedList(mutableListOf()) }.addAll(rows.map { row(it, late = true) }) },
            onHealed = { _, _ -> healed[i] = true }) } } catch (x: Throwable) { return phase(ph, "threw", x.toString(), emptyList()) }
        return when (r) {
            is EngineResult.Rows -> phase(ph, if (r.rows.isEmpty()) "notListed" else "rows", null, r.rows.map { row(it) })
            is EngineResult.NotListed -> phase(ph, "notListed", r.why, emptyList())
            is EngineResult.Failed -> phase(ph, "failed", r.message, emptyList())
            EngineResult.WrongFilm -> phase(ph, "wrongFilm", null, emptyList())
        }
    }

    fun row(r: Resolved, late: Boolean = false): JsonObject = buildJsonObject {
        put("key", MultiMoviesResolver.masterKey(r.url))
        put("url", r.url)
        put("label", r.label)
        put("qualities", buildJsonArray { (listOfNotNull(r.quality) + r.levels.mapNotNull { it.quality }).distinct().ifEmpty { listOf("Auto") }.forEach { add(JsonPrimitive(it)) } })
        put("languages", buildJsonArray { (r.languages + r.catalogLanguages + r.audio.mapNotNull { it.label }).distinct().forEach { add(JsonPrimitive(it)) } })
        put("subtitles", buildJsonArray { r.subtitles.forEach { add(JsonPrimitive("${it.url} ${it.lang} ${it.id}")) } })
        put("headers", JsonObject(r.headers.mapValues { JsonPrimitive(it.value) }))
        put("progressive", r.progressive); put("dash", r.dash); put("sinks", r.segmentRefused); put("incomplete", r.incomplete); put("late", late)
    }

    /**
     * advanceMs for the compiled side: its 429 cooldown, server-list age and per-server hours read
     * System.currentTimeMillis() (no clock seam), so the stored times move back instead.
     */
    private fun shiftCompanion(ms: Long) {
        val k = MultiMoviesResolver::class.java
        fun f(n: String) = k.getDeclaredField(n).apply { isAccessible = true }
        val tu = f("throttledUntil"); val v = tu.getLong(null); if (v > 0) tu.setLong(null, v - ms)
        val sl = f("serverList"); (sl.get(null) as? Pair<*, *>)?.let { sl.set(null, Pair(it.first, (it.second as Long) - ms)) }
        val map = f("health").get(null) as java.util.HashMap<*, *>
        synchronized(map) {
            map.values.forEach { h -> val u = h!!.javaClass.getDeclaredField("until").apply { isAccessible = true }; val x = u.getLong(h); if (x > 0) u.setLong(h, x - ms) }
        }
    }
}

/**
 * Cassette replay for the VidBolt cases (vidbolt/tool/intercept.js "fake" mode): exact url and body
 * hash, exact url, same query names, same path; in each tier unused answers first, then that tier's
 * last match again (Node tries every tier unused first: see find).
 * A ranged ask prefers the answer whose content-range starts where it asks. Each answer waits its
 * recorded time (delayMs, else ms; cap 20 s); a hang waits until the call is cancelled or times out.
 * api_key values are compared as R. Anything unrecorded is refused (IOException), never sent.
 */
class VidboltCassetteClient(root: JsonObject) {
    private class E(val o: JsonObject) {
        val kind = s("kind"); val method = s("method") ?: "GET"; val url = s("url").orEmpty()
        val loose = s("loose") ?: looseKey(method, url); val pathKey = s("pathKey") ?: pathKey(method, url)
        val bodyHash = s("bodyHash").orEmpty(); val hang = s("hang") == "true"
        val only: String? = url.toHttpUrlOrNull()?.queryParameter("only")
        val delay = ((o["delayMs"] as? JsonPrimitive)?.longOrNull ?: (o["ms"] as? JsonPrimitive)?.longOrNull ?: 0L).coerceIn(0, 20_000)
        val headers: List<Pair<String, String>> = (o["headers"] as? JsonArray).orEmpty()
            .mapNotNull { h -> (h as? JsonArray)?.takeIf { it.size >= 2 }?.let { (it[0] as JsonPrimitive).content to (it[1] as JsonPrimitive).content } }
        val crStart: Long? = headers.firstOrNull { it.first.equals("content-range", true) }?.second?.let { Regex("bytes (\\d+)-").find(it)?.groupValues?.get(1)?.toLongOrNull() }
        @Volatile var used = false
        fun s(k: String) = (o[k] as? JsonPrimitive)?.contentOrNull
    }

    private val all = (root["entries"] as JsonArray).map { it as JsonObject }
    private val entries = all.map(::E).filter { it.kind == "http" || it.kind == "fetch" }
    val misses = java.util.Collections.synchronizedList(mutableListOf<String>())
    val requests = java.util.Collections.synchronizedList(mutableListOf<String>())
    val reused = java.util.concurrent.atomic.AtomicInteger()
    @Volatile var phase = "c1"
    private val born = System.currentTimeMillis()

    val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val url = redact(req.url.toString())
        val bh = req.body?.let { b -> Buffer().also { b.writeTo(it) }.readByteArray() }?.let { sha16(it) }.orEmpty()
        val e = synchronized(entries) { find(req.method, url, bh, req.header("Range")) }
        // Timeline line: no query values but the server id (only=), no signed paths beyond 40 chars.
        requests += "$phase +${System.currentTimeMillis() - born}ms ${req.method} ${req.url.host}${req.url.encodedPath.take(40)}${req.url.queryParameter("only")?.let { " only=$it" } ?: ""} -> ${e?.s("seq") ?: "miss"}"
        if (e == null) { misses += "${req.method} $url"; throw java.io.IOException("replay miss ${req.method} ${req.url.host}${req.url.encodedPath}") }
        if (e.hang) waitFor(chain, Long.MAX_VALUE)
        if (e.delay > 0) waitFor(chain, e.delay)
        (e.o["error"] as? JsonObject)?.let { err ->
            val name = (err["name"] as? JsonPrimitive)?.contentOrNull; val code = (err["code"] as? JsonPrimitive)?.contentOrNull
            val msg = (err["message"] as? JsonPrimitive)?.contentOrNull ?: "fetch failed"
            throw when {
                name == "TimeoutError" || name == "AbortError" -> java.net.SocketTimeoutException(msg)
                code == "ENOTFOUND" -> java.net.UnknownHostException(msg)
                code == "ECONNRESET" -> java.net.SocketException("Connection reset")
                code == "ECONNREFUSED" -> java.net.ConnectException("Connection refused")
                else -> java.io.IOException(msg)
            }
        }
        val status = e.s("status")?.toIntOrNull()?.takeIf { it in 100..599 } ?: 200
        val fin = e.s("finalUrl")?.toHttpUrlOrNull()?.takeIf { e.s("finalUrl") != e.url }
        val b = Response.Builder().request(if (fin != null) req.newBuilder().url(fin).build() else req).protocol(Protocol.HTTP_1_1).code(status).message(e.s("statusText") ?: "replay")
        for ((k, v) in e.headers) if (!Regex("^(content-encoding|content-length|transfer-encoding)$", RegexOption.IGNORE_CASE).matches(k)) runCatching { b.addHeader(k, v) }
        b.body((if (req.method == "HEAD") ByteArray(0) else bodyOf(e)).toResponseBody(null)).build()
    }.build()

    /** The cassette's TMDB external_ids imdb id, for the engine's imdbOf. */
    fun imdb(): String? = entries.firstOrNull { Regex("api\\.tmdb\\.org/3/(movie|tv)/\\d+/external_ids").containsMatchIn(it.url) && it.s("status") == "200" }
        ?.let { runCatching { ((Json.parseToJsonElement(bodyOf(it).toString(Charsets.UTF_8)) as JsonObject)["imdb_id"] as? JsonPrimitive)?.contentOrNull }.getOrNull() }

    private fun waitFor(chain: okhttp3.Interceptor.Chain, ms: Long) {
        val call = chain.call()
        val callMs = call.timeout().timeoutNanos() / 1_000_000
        val limit = if (ms != Long.MAX_VALUE) ms else if (callMs > 0) callMs + 1_000 else 30_000L
        val t0 = System.nanoTime()
        while (!call.isCanceled() && (System.nanoTime() - t0) / 1_000_000 < limit) {
            try { Thread.sleep(10) } catch (ie: InterruptedException) { throw java.io.InterruptedIOException("interrupted") }
        }
        if (call.isCanceled()) throw java.io.IOException("Canceled")
        if (ms == Long.MAX_VALUE) throw java.net.SocketTimeoutException("timeout")
    }

    private fun bodyOf(e: E): ByteArray {
        val raw = Base64.getDecoder().decode(e.s("body").orEmpty())
        if (e.kind != "http" || raw.isEmpty()) return raw
        val enc = e.headers.firstOrNull { it.first.equals("content-encoding", true) }?.second.orEmpty()
        return when {
            "gzip" in enc -> runCatching { GZIPInputStream(raw.inputStream()).readBytes() }.getOrDefault(raw)
            "deflate" in enc -> runCatching { java.util.zip.InflaterInputStream(raw.inputStream()).readBytes() }.getOrDefault(raw)
            else -> raw
        }
    }

    private fun find(method: String, url: String, bh: String, range: String?): E? {
        val rs = range?.let { Regex("bytes=(\\d+)-", RegexOption.IGNORE_CASE).find(it)?.groupValues?.get(1)?.toLongOrNull() }
        if (rs != null) {
            entries.firstOrNull { it.method == method && !it.used && it.url == url && it.crStart == rs }?.let { it.used = true; return it }
            entries.lastOrNull { it.method == method && it.url == url && it.crStart == rs }?.let { reused.incrementAndGet(); return it }
        }
        val lk = looseKey(method, url); val pk = pathKey(method, url)
        // The loose tiers never cross servers: an `only=<server>` ask takes only that server's answers (a plain ask only plain
        // ones). A server with no answer of its own is a replay miss, never another server's answer.
        val only = url.toHttpUrlOrNull()?.queryParameter("only")
        val same: (E) -> Boolean = { it.only == only }
        val tiers: List<(E) -> Boolean> = listOf({ it.url == url && it.bodyHash == bh }, { it.url == url }, { it.loose == lk && same(it) }, { it.pathKey == pk && same(it) })
        // Per tier: unused first, then that tier's last match again, before a looser tier is tried. The Node
        // order (every tier unused first) let a plain /api/resolve, its own answer used, take an unused
        // `only=quantum` answer by path; which ask got there first decided the case (lt-used-once/twice).
        for (t in tiers) {
            entries.firstOrNull { it.method == method && !it.used && t(it) }?.let { it.used = true; return it }
            entries.lastOrNull { it.method == method && t(it) }?.let { reused.incrementAndGet(); return it }
        }
        return null
    }

    private companion object {
        fun redact(u: String): String {
            val x = u.toHttpUrlOrNull() ?: return u
            return if (x.queryParameter("api_key") != null) x.newBuilder().setQueryParameter("api_key", "R").build().toString() else u
        }
        fun looseKey(m: String, u: String): String {
            val x = u.toHttpUrlOrNull() ?: return "$m $u"
            return "$m ${origin(x)}${x.encodedPath}?${x.queryParameterNames.sorted().joinToString("&")}"
        }
        fun pathKey(m: String, u: String): String { val x = u.toHttpUrlOrNull() ?: return "$m $u"; return "$m ${origin(x)}${x.encodedPath}" }
        fun origin(x: okhttp3.HttpUrl) = "${x.scheme}://${x.host}${if (x.port == okhttp3.HttpUrl.defaultPort(x.scheme)) "" else ":${x.port}"}"
        fun sha16(b: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }.take(16)
    }
}
