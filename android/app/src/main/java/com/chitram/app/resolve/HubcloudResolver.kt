package com.chitram.app.resolve

import com.chitram.app.player.PlayPolicy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.buffer
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.ConcurrentLinkedQueue
import java.net.InetAddress
import java.net.UnknownHostException

internal class HubcloudCooldownSkip : StepException("hubcloud", 429, "Upstream retry delay active"), SelfImposedSkip

/** HDPlay4u (HubCloud), asked directly by the title's own id, as providers/hubcloud.js does. Only published page data is parsed. */
class HubcloudResolver(
    client: OkHttpClient,
    private val base: String = ORIGIN,
    /** RedirectMove.candidate; tests stand a localhost port in for a same-brand sibling. */
    private val moveRule: (String, Int, String?) -> RedirectMove.Move? = RedirectMove::candidate,
    private val nowNanos: () -> Long = System::nanoTime,
) {
    /** A proven player-host move: configured origin -> new origin. In memory; the server serves its own heal as hubcloud.base. */
    @Volatile private var moved: Pair<String, String>? = null
    private val cooldowns = LinkedHashMap<String, Long>()
    /** player.js `pa_q`: a host whose master failed is skipped for 12 h; the last host that worked goes first. */
    private val badHosts = LinkedHashMap<String, Long>()
    @Volatile private var lastGoodHost: String? = null
    private val http = client.newBuilder().followRedirects(false).followSslRedirects(false)
        .dns(object : okhttp3.Dns {
          override fun lookup(host: String): List<InetAddress> {
            val addresses = client.dns.lookup(host)
            val fixture = this@HubcloudResolver.base.toHttpUrlOrNull()
            val localFixture = fixture?.scheme == "http" && fixture.host in setOf("localhost", "127.0.0.1") && host == fixture.host
            if (!localFixture && addresses.any(::privateAddress)) throw UnknownHostException("HubCloud private address rejected")
            return addresses
          }
        })
        .callTimeout(BUDGET_MS, TimeUnit.MILLISECONDS)
        .addInterceptor { chain ->
            val response = chain.proceed(chain.request())
            val body = response.body ?: return@addInterceptor response
            if (body.contentLength() > MAX_BYTES) {
                response.close()
                throw StepException(PROVIDER, 0, "Response exceeds collection limit")
            }
            val bounded = object : ResponseBody() {
                private val input: BufferedSource = object : ForwardingSource(body.source()) {
                    private var read = 0L
                    override fun read(sink: Buffer, byteCount: Long): Long {
                        val count = super.read(sink, minOf(byteCount, MAX_BYTES - read + 1))
                        if (count > 0) read += count
                        if (read > MAX_BYTES) throw StepException(PROVIDER, 0, "Response exceeds collection limit")
                        return count
                    }
                }.buffer()
                override fun contentType() = body.contentType()
                override fun contentLength() = body.contentLength()
                override fun source() = input
            }
            response.newBuilder().body(bounded).build()
        }.build()

    /** Every version is retained. Languages and quality come from its real HLS master. */
    suspend fun resolveAll(
        type: String, tmdbId: Long, imdbId: String?, season: Int, episode: Int,
        budgetMs: Long = BUDGET_MS, base: String = this.base, userAgent: String = UA,
        sealSecrets: List<String> = SEAL_SECRETS,
    ): List<Resolved> {
        val cap = budgetMs.coerceIn(1, BUDGET_MS)
        val deadline = System.nanoTime() + cap * 1_000_000
        val accepted = ConcurrentLinkedQueue<Resolved>()
        val result = withTimeoutOrNull(cap) {
            val configured = originOf(base) ?: throw StepException(PROVIDER, 0, "Invalid player origin")
            if (!safeUrl(configured, this@HubcloudResolver.base)) throw StepException(PROVIDER, 0, "Unsupported player origin")
            var origin = moved?.takeIf { it.first == configured }?.second ?: configured
            val series = type == "tv" || type == "series"
            if (series && (season <= 0 || episode <= 0)) return@withTimeoutOrNull emptyList()
            val imdb = imdbId?.takeIf { it.matches(Regex("tt[0-9]+")) }
            val path = if (series) "/series/tmdb-tv-$tmdbId/s-$season/ep-$episode?embed=1" else "/watch/${imdb ?: "tmdb-$tmdbId"}?embed=1" // the site redirects a TMDB address to its IMDb one
            var headers = mapOf("User-Agent" to userAgent, "Referer" to "$origin/", "Origin" to origin)
            val response = read(origin + path, headers, this@HubcloudResolver.base, pageOrigin = origin)
            if (response.code == 404) return@withTimeoutOrNull emptyList()
            if (response.code == 429) throw throttled(response, "Player page")
            if (!response.ok) throw StepException(PROVIDER, response.code, "Player page HTTP ${response.code}")
            val payload = payload(response.body) ?: throw StepException(PROVIDER, 0, "Player data unavailable")
            if ((payload["ok"] as? JsonPrimitive)?.booleanOrNull == false) return@withTimeoutOrNull emptyList()
            val item = payload["item"] as? JsonObject ?: throw StepException(PROVIDER, 0, "Player identity unavailable")
            // The site sends a missing episode to another episode of the series (live 2026-12-25:
            // s-1/ep-99 -> s-01/ep-01). That is "not listed", not a fault. A redirect candidate proves nothing.
            if (series && response.movedTo == null && (item["tmdb_id"] as? JsonPrimitive)?.longOrNull == tmdbId &&
                sentElsewhere(response.url, season, episode)) return@withTimeoutOrNull emptyList()
            val declaredMovieId = ((payload["movie"] as? JsonObject)?.get("tmdb_id") as? JsonPrimitive)?.longOrNull
            if ((item["tmdb_id"] as? JsonPrimitive)?.longOrNull != tmdbId ||
                (declaredMovieId != null && declaredMovieId != tmdbId) ||
                (!series && imdb != null && text(item, "imdb_id") != imdb) ||
                (series && ((item["season"] as? JsonPrimitive)?.intOrNull != season || (item["episode"] as? JsonPrimitive)?.intOrNull != episode)))
                throw StepException(PROVIDER, 0, "Player title or episode identity mismatch")
            // The identity proof passed on a redirect candidate: use it for this call, with its own
            // Referer/Origin. It is kept for later calls only once a source plays (review 2026-12-24).
            val movedTo = response.movedTo
            movedTo?.let { to ->
                origin = to
                headers = headers + mapOf("Referer" to "$to/", "Origin" to to)
            }
            val key = sealKey(response.body)
            val streams = (payload["streams"] as? JsonArray)?.mapNotNull { it as? JsonObject }
                ?: throw StepException(PROVIDER, 0, "Player stream list unavailable")
            if (streams.size > MAX_STREAMS) throw StepException(PROVIDER, 0, "Player stream list exceeds collection limit")
            if (streams.isEmpty()) return@withTimeoutOrNull emptyList()
            // v2 (2026-12-19): m3u8_url is "" and the URLs sit in the sealed `k` blob.
            val v2 = if (streams.any { text(it, "m3u8_url").isNullOrEmpty() }) (payload["k"] as? JsonObject)?.let { k ->
                val version = (k["v"] as? JsonPrimitive)?.contentOrNull
                if (version != "2") throw StepException(PROVIDER, 0, "Unsupported player data version ${version?.take(8) ?: "missing"}")
                decodeV2(k, sealSecrets, key, this@HubcloudResolver.base)
            } else null
            val runtime = (item["runtime_minutes"] as? JsonPrimitive)?.intOrNull
            val attempts = coroutineScope {
                streams.mapIndexed { index, stream -> async {
                    try {
                        val raw = text(stream, "m3u8_url")
                        val url = if (raw.isNullOrEmpty()) v2?.urls?.get(index)
                            ?: throw StepException(PROVIDER, 0, if (v2 == null) "Player stream URL empty and no v2 payload" else "Player v2 payload has no URL for stream $index")
                        else decodeUrl(raw, key)
                            ?.takeIf { safeUrl(it, this@HubcloudResolver.base) }
                            ?: throw StepException(PROVIDER, 0, "Unsupported media URL")
                        // The row is built from the master that answered, so its tracks and host are real.
                        val master = master(url, v2?.relays.orEmpty(), headers)
                        val version = text(stream, "label")?.takeIf { it.isNotBlank() && it.length <= 80 }
                            ?: text(stream, "version_slug")?.takeIf { it.isNotBlank() && it.length <= 80 }
                        val label = if (version == null) "HubCloud" else "HubCloud · $version"
                        val versionId = (stream["id"] as? JsonPrimitive)?.longOrNull?.toString() ?: index.toString()
                        val row = TaggedHls.row(master.body, master.url, PROVIDER, label, headers)
                            ?.copy(key = "$PROVIDER-$versionId-${MultiMoviesResolver.masterKey(master.url)}",
                                thumbnails = thumbnailsFor(index, stream, item, v2, key, headers, this@HubcloudResolver.base))
                            ?: throw StepException(PROVIDER, 0, "Master has no video variants")
                        // Only a completed video playlist proves a finite shortened file.
                        val variant = Hls.parse(master.body, master.url).firstVariant
                        var seconds: Double? = null
                        if (runtime != null && runtime > 0 && variant != null) {
                            try {
                                val probeMs = minOf(3_000L, (deadline - System.nanoTime()) / 1_000_000 - 100).coerceAtLeast(0)
                                val media = if (probeMs > 0) withTimeoutOrNull(probeMs) { read(variant, headers, this@HubcloudResolver.base) } else null
                                if (media?.ok == true && media.body.contains("#EXT-X-ENDLIST")) {
                                    val ms = Regex("""#EXTINF:([0-9.]+)""").findAll(media.body)
                                        .sumOf { it.groupValues[1].toDoubleOrNull() ?: 0.0 }.times(1000).toLong()
                                    // Two levels for films (PlayPolicy.resolverDrops): a shorter version stays.
                                    if (PlayPolicy.resolverDrops(runtime, ms, movie = !series))
                                        return@async Attempt(null, false)
                                    // The finished playlist it read states the length: carry it.
                                    seconds = (ms / 1000.0).takeIf { it > 0 }
                                }
                            } catch (error: Exception) {
                                if (error is CancellationException) throw error
                                // Unknown duration does not discard an otherwise readable master.
                            }
                        }
                        val kept = if (seconds != null) row.copy(durationSec = seconds) else row
                        accepted.add(kept)
                        Attempt(kept, false)
                    } catch (error: Exception) {
                        if (error is CancellationException) throw error
                        Attempt(null, true, error)
                    }
                } }.awaitAll()
            }
            val rows = attempts.mapNotNull { it.row }.distinctBy { it.url }
            if (rows.isEmpty() && attempts.any { it.failed }) {
                val error = attempts.firstNotNullOfOrNull { it.error }
                if (error is StepException) throw error
                throw StepException(PROVIDER, 0, "No readable media versions").apply { if (error != null) initCause(error) }
            }
            if (rows.isNotEmpty()) movedTo?.let { moved = configured to it }
            rows.map { if (attempts.any { a -> a.failed }) it.copy(incomplete = true) else it }
        }
        // Only our own deadline may retain completed versions; viewer cancellation propagates.
        return result ?: accepted.toList().distinctBy { it.url }.takeIf { it.isNotEmpty() }
            ?.map { it.copy(incomplete = true) }
            ?: throw StepException(PROVIDER, 0, "Resolve budget spent")
    }

    /**
     * The title's master on its own host, then the same path on each relay host
     * (player.js: host swap after a manifest error). A 429 stops here: the page
     * origin's cooldown covers every host.
     */
    private suspend fun master(url: String, relays: List<String>, headers: Map<String, String>): Document {
        val parsed = url.toHttpUrlOrNull() ?: throw StepException(PROVIDER, 0, "Unsupported media URL")
        val primary = originOf(url) ?: throw StepException(PROVIDER, 0, "Unsupported media URL")
        val tail = parsed.encodedPath + (parsed.encodedQuery?.let { "?$it" } ?: "")
        val order = hostOrder(listOf(primary) + relays)
        var last: Exception? = null
        for (host in order) {
            try {
                val doc = read(host + tail, headers, this.base)
                if (doc.code == 429) throw throttled(doc, "Master")
                if (doc.ok && PlaylistInterceptor.isPlaylistText(doc.body)) { hostWorked(host); return doc }
                last = StepException(PROVIDER, doc.code, if (doc.ok) "Master is not an HLS playlist" else "Master HTTP ${doc.code}")
            } catch (error: Exception) {
                if (error is CancellationException || error is HubcloudCooldownSkip || (error is StepException && error.code == 429)) throw error
                last = error
            }
            hostFailed(host)
        }
        throw last ?: StepException(PROVIDER, 0, "Master unavailable")
    }

    /** Own hosts only: last good first, hosts that failed in the last 12 h skipped unless every host did. */
    internal fun hostOrder(own: List<String>): List<String> {
        val hosts = own.distinct()
        val now = nowNanos()
        val ordered = (listOfNotNull(lastGoodHost?.takeIf { it in hosts }) + hosts).distinct()
        val healthy = synchronized(badHosts) { ordered.filter { (badHosts[it] ?: Long.MIN_VALUE) <= now } }
        return healthy.ifEmpty { ordered }
    }

    private fun hostWorked(host: String) {
        lastGoodHost = host
        synchronized(badHosts) { badHosts.remove(host) }
    }

    private fun hostFailed(host: String) = synchronized(badHosts) {
        badHosts.remove(host)
        if (badHosts.size >= 32) badHosts.remove(badHosts.keys.first())
        badHosts[host] = nowNanos() + BAD_HOST_NANOS
    }

    private data class Attempt(val row: Resolved?, val failed: Boolean, val error: Exception? = null)

    /** A 429: the page origin's Retry-After window, skipped by the caller's breaker without a miss. */
    private fun throttled(doc: Document, what: String): ProviderThrottled {
        val seconds = retrySeconds(doc.reply.headers["Retry-After"], doc.reply.headers["Date"])
        return ProviderThrottled(PROVIDER, seconds * 1000, "$what HTTP 429, retry in ${seconds}s")
    }

    private data class Document(val reply: Reply, val url: String, val movedTo: String? = null) {
        val body get() = reply.body
        val code get() = reply.code
        val ok get() = reply.ok
    }

    private suspend fun fetchRetryingReset(request: Request, retries: Int): Reply {
        var left = retries
        while (true) {
            try { return http.fetch(request) } catch (error: java.io.IOException) {
                if (left-- <= 0 || error.message?.contains("reset", ignoreCase = true) != true) throw error
                kotlinx.coroutines.delay(100)
            }
        }
    }

    private suspend fun read(url: String, headers: Map<String, String>, testBase: String, pageOrigin: String? = null): Document {
        var next = url
        var sent = headers
        var owner = headers["Origin"].orEmpty()
        var allowed = pageOrigin
        var movedTo: String? = null
        repeat(3) { hop ->
            if (synchronized(cooldowns) { (cooldowns[owner] ?: Long.MIN_VALUE) > nowNanos() }) throw HubcloudCooldownSkip()
            if (!safeUrl(next, testBase)) throw StepException(PROVIDER, 0, "Unsupported request URL")
            if (allowed != null && originOf(next) != allowed) throw StepException(PROVIDER, 0, "Player page redirected outside origin")
            val request = Request.Builder().url(next).apply { sent.forEach { (key, value) -> header(key, value) } }.build()
            // The player host resets some connections before it answers (VM 2026-12-23,
            // hdplay4u.tv); the server retries the player page the same way (providers/hubcloud.js).
            val reply = fetchRetryingReset(request, if (pageOrigin != null) PAGE_RESET_RETRIES else 0)
            if (reply.code == 429) {
                val seconds = retrySeconds(reply.headers["Retry-After"], reply.headers["Date"])
                synchronized(cooldowns) {
                    // A moved player host's 429 is the provider's too (review 2026-12-24).
                    for (o in setOf(owner, headers["Origin"].orEmpty())) {
                        cooldowns.remove(o)
                        if (cooldowns.size >= 8) cooldowns.remove(cooldowns.keys.first())
                        cooldowns[o] = nowNanos() + seconds * 1_000_000_000L
                    }
                }
            }
            if (reply.code !in 300..399) return Document(reply, next, movedTo)
            if (hop == 2) throw StepException(PROVIDER, reply.code, "Redirect limit reached")
            val location = reply.location()
            val target = location?.let { resolveAgainst(next, it) }
                ?: throw StepException(PROVIDER, reply.code, "Redirect destination unavailable")
            // The player page's own move (hdplay4u.tv -> hdplay4u.net, 2026-12-23): a same-brand
            // sibling on the same path is a candidate for ONE hop; the caller adopts it only after
            // the title proof. Anything else is refused and named.
            if (allowed != null && originOf(target) != allowed) {
                val m = moveRule(next, reply.code, location)
                val why = when {
                    m == null -> null
                    m.origin != null && movedTo != null -> m.copy(origin = null, refused = "second hop")
                    else -> m
                }
                if (why == null || why.origin == null) throw StepException(PROVIDER, reply.code,
                    "Player page redirected outside origin" + (why?.let { ": " + RedirectMove.describe(it) } ?: ""))
                movedTo = why.origin
                allowed = why.origin
                // Only the candidate's own Referer/Origin go to it.
                sent = headers + mapOf("Referer" to "${why.origin}/", "Origin" to why.origin)
                owner = why.origin
            }
            next = target
        }
        throw StepException(PROVIDER, 0, "Request unavailable")
    }

    private fun sentElsewhere(url: String, season: Int, episode: Int): Boolean {
        val at = Regex("""/s-0*(\d+)/ep-0*(\d+)/?$""").find(url.toHttpUrlOrNull()?.encodedPath ?: return false) ?: return false
        return at.groupValues[1].toIntOrNull() != season || at.groupValues[2].toIntOrNull() != episode
    }

    companion object {
        const val PROVIDER = "hubcloud"
        /** hdplay4u.tv answers 301 to this host since 2026-12-23 (measured from the VM). */
        const val ORIGIN = "https://hdplay4u.net"
        const val UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        const val BUDGET_MS = 12_000L
        private const val PAGE_RESET_RETRIES = 3
        private const val MAX_BYTES = 1024L * 1024L
        private const val MAX_STREAMS = 8
        /**
         * `hubcloud.sealSecrets` default (resolve config; the server reads the same key).
         * The site bundle builds it at runtime; it is not in the HTML. First is current.
         */
        val SEAL_SECRETS = listOf("f7329be5140bfa12d1865b74cb5b39a310bf83344e86a977dce89065d549f926")
        /** Hard cap on the proof-of-work counter, whatever `k.m` says (live m = 150000). */
        const val POW_CAP = 2_000_000L
        private const val MAX_CIPHER_B64 = 256 * 1024
        private const val MAX_RELAYS = 3
        private const val BAD_HOST_NANOS = 12L * 3600 * 1_000_000_000L
        private val HEX64 = Regex("[0-9a-f]{64}")

        /**
         * Decoded v2 blob: master URL per stream index, up to 3 relay origins (`rv`), and the seek
         * thumbnail (VTT, sprite) URLs per stream and for the item. Thumbnails never count as a master.
         */
        internal data class V2(val urls: Map<Int, String>, val relays: List<String>,
            val thumbs: Map<Int, Pair<String, String?>> = emptyMap(), val itemThumbs: Pair<String, String?>? = null)

        /**
         * Seek thumbnails for stream [index] (docs/api/thumbnails.md): the stream's own (plain or
         * sealed in the page, else v2), else the item's. Sent with the row's headers: the video
         * host answers 302 to google.com without the Referer. URLs only; never fetched here.
         */
        internal fun thumbnailsFor(index: Int, stream: JsonObject, item: JsonObject, v2: V2?, key: String?, headers: Map<String, String>,
            testBase: String = ORIGIN): com.chitram.app.data.Thumbnails? {
            fun plain(o: JsonObject, name: String) = decodeUrl(text(o, name), key)?.takeIf { safeUrl(it, testBase) }
            val pair = plain(stream, "thumbs_vtt_url")?.let { it to plain(stream, "thumbs_sprite_url") }
                ?: v2?.thumbs?.get(index)
                ?: plain(item, "thumbs_url")?.let { it to plain(item, "thumbs_sprite_url") }
                ?: v2?.itemThumbs
                ?: return null
            return com.chitram.app.data.Thumbnails(pair.first, pair.second, headers)
        }

        /**
         * `__PA_PLAY__.k` v2: n with sha256(s+n) == c, key = sha256("s:n:X"),
         * plaintext = base64(b) XOR sha256(key || uint32BE(block)). Each secret is
         * tried; the first whose plaintext is a patch list with a public master wins.
         */
        internal suspend fun decodeV2(k: JsonObject, secrets: List<String>, sealKey: String? = null, testBase: String = ORIGIN): V2 {
            val s = text(k, "s"); val c = text(k, "c")?.lowercase(); val b = text(k, "b")
            val m = (k["m"] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull
            if (s == null || s.length !in 1..128 || c == null || !HEX64.matches(c) || m == null || m < 0 || b == null || b.length > MAX_CIPHER_B64)
                throw StepException(PROVIDER, 0, "Player v2 payload malformed")
            val cipher = runCatching { Base64.getDecoder().decode(b) }.getOrNull()
                ?: throw StepException(PROVIDER, 0, "Player v2 ciphertext is not base64")
            val limit = minOf(m, POW_CAP)
            val n = proofOfWork(s, c, limit) ?: throw StepException(PROVIDER, 0, "Player v2 proof of work not found within $limit")
            val usable = secrets.filter { HEX64.matches(it) }.distinct()
            if (usable.isEmpty()) throw StepException(PROVIDER, 0, "Player v2: no seal secret configured")
            for (secret in usable) {
                currentCoroutineContext().ensureActive()
                patches(keystreamXor(sha256("$s:$n:$secret".toByteArray()), cipher), sealKey, testBase)?.let { return it }
            }
            throw StepException(PROVIDER, 0, "Player v2: no seal secret decodes the payload (${usable.size} tried)")
        }

        /** Counter 0..max, checked for cancellation every 4096 hashes. */
        internal suspend fun proofOfWork(salt: String, target: String, max: Long): Long? {
            val want = ByteArray(32) { i -> target.substring(i * 2, i * 2 + 2).toInt(16).toByte() }
            val prefix = salt.toByteArray()
            val digest = MessageDigest.getInstance("SHA-256")
            val context = currentCoroutineContext()
            var i = 0L
            while (i <= max) {
                if (i and 0xFFF == 0L) context.ensureActive()
                digest.update(prefix)
                digest.update(i.toString().toByteArray())
                if (digest.digest().contentEquals(want)) return i
                i++
            }
            return null
        }

        private fun sha256(bytes: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(bytes)

        internal fun keystreamXor(key: ByteArray, input: ByteArray): ByteArray {
            val digest = MessageDigest.getInstance("SHA-256")
            val out = ByteArray(input.size)
            var block = 0
            while (block * 32 < input.size) {
                digest.update(key)
                digest.update(byteArrayOf((block ushr 24).toByte(), (block ushr 16).toByte(), (block ushr 8).toByte(), block.toByte()))
                val stream = digest.digest()
                for (j in 0 until 32) { val at = block * 32 + j; if (at >= input.size) break; out[at] = (input[at].toInt() xor stream[j].toInt()).toByte() }
                block++
            }
            return out
        }

        /** `[[["p","streams",i,"m3u8_url"],url],...,[["p","rv"],[hosts]]]` plus thumbs_* URLs, or null when no public master is in it. */
        private fun patches(plain: ByteArray, sealKey: String?, testBase: String): V2? {
            val list = runCatching { Json.parseToJsonElement(String(plain, Charsets.UTF_8)) as? JsonArray }.getOrNull() ?: return null
            val urls = HashMap<Int, String>()
            var relays = emptyList<String>()
            val vtts = HashMap<Int, String>(); val sprites = HashMap<Int, String>()
            var itemVtt: String? = null; var itemSprite: String? = null
            fun url(e: kotlinx.serialization.json.JsonElement) = decodeUrl((e as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull, sealKey)?.takeIf { safeUrl(it, testBase) }
            for (entry in list) {
                val pair = entry as? JsonArray ?: continue
                if (pair.size != 2) continue
                val path = (pair[0] as? JsonArray)?.map { (it as? JsonPrimitive)?.contentOrNull } ?: continue
                if (path.size == 4 && path[0] == "p" && path[1] == "streams" && path[3] == "m3u8_url") {
                    val index = path[2]?.toIntOrNull()?.takeIf { it in 0 until MAX_STREAMS } ?: continue
                    val value = (pair[1] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                    urls[index] = decodeUrl(value, sealKey)?.takeIf { safeUrl(it, testBase) } ?: continue
                } else if (path.size == 4 && path[0] == "p" && path[1] == "streams" && (path[3] == "thumbs_vtt_url" || path[3] == "thumbs_sprite_url")) {
                    val index = path[2]?.toIntOrNull()?.takeIf { it in 0 until MAX_STREAMS } ?: continue
                    val value = url(pair[1]) ?: continue
                    if (path[3] == "thumbs_vtt_url") vtts[index] = value else sprites[index] = value
                } else if (path == listOf("p", "item", "thumbs_url")) {
                    itemVtt = url(pair[1])
                } else if (path == listOf("p", "item", "thumbs_sprite_url")) {
                    itemSprite = url(pair[1])
                } else if (path == listOf("p", "rv")) {
                    relays = (pair[1] as? JsonArray).orEmpty().mapNotNull { host ->
                        val value = (host as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull ?: return@mapNotNull null
                        val url = value.toHttpUrlOrNull() ?: return@mapNotNull null
                        if (url.encodedPath != "/" || url.encodedQuery != null || !safeUrl(value, testBase)) return@mapNotNull null
                        originOf(value)
                    }.distinct().take(MAX_RELAYS)
                }
            }
            return if (urls.isEmpty()) null else V2(urls, relays, vtts.mapValues { (i, v) -> v to sprites[i] }, itemVtt?.let { it to itemSprite })
        }

        private fun retrySeconds(value: String?, serverDate: String?): Long {
            value?.trim()?.toLongOrNull()?.takeIf { it > 0 }?.let { return it.coerceAtMost(3600) }
            fun date(text: String?): Long? = runCatching {
                java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss z", java.util.Locale.US).parse(text ?: "")?.time
            }.getOrNull()
            val delay = date(value)?.let { it - (date(serverDate) ?: System.currentTimeMillis()) }
            return delay?.takeIf { it > 0 }?.let { ((it + 999) / 1000).coerceAtMost(3600) } ?: 60L
        }

        private fun text(value: JsonObject, key: String) = (value[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

        internal fun payload(html: String): JsonObject? {
            if (html.length > MAX_BYTES) return null
            val match = Regex("""\bwindow\.__PA_PLAY__\s*=\s*\{""").find(html) ?: return null
            val start = match.range.last
            var depth = 0; var quoted = false; var escaped = false
            for (i in start until html.length) {
                val c = html[i]
                if (quoted) {
                    if (escaped) escaped = false else if (c == '\\') escaped = true else if (c == '"') quoted = false
                } else when (c) {
                    '"' -> quoted = true
                    '{', '[' -> { depth++; if (depth > 64) return null }
                    '}', ']' -> if (--depth == 0) return runCatching { Json.parseToJsonElement(html.substring(start, i + 1)) as? JsonObject }.getOrNull()
                }
            }
            return null
        }

        internal fun sealKey(html: String): String? {
            val match = Regex("""\bwindow\.__PA_SEAL_KEY__\s*=\s*("(?:[^"\\]|\\.)*")""").find(html) ?: return null
            return runCatching { (Json.parseToJsonElement(match.groupValues[1]) as? JsonPrimitive)?.contentOrNull }.getOrNull()
                ?.takeIf { it.isNotEmpty() && it.length <= 256 && it.all { c -> c.code in 32..126 } }
        }

        internal fun decodeUrl(value: String?, key: String?): String? {
            if (value == null || value.length > 16_384) return null
            val decoded = if (value.startsWith("pa!~")) {
                if (key.isNullOrEmpty() || key.length > 256 || !Regex("[A-Za-z0-9_-]+").matches(value.substring(4))) return null
                val bytes = runCatching { Base64.getUrlDecoder().decode(value.substring(4)) }.getOrNull() ?: return null
                if (bytes.size > 8192) return null
                String(ByteArray(bytes.size) { i -> (bytes[i].toInt() xor key[i % key.length].code).toByte() }, Charsets.UTF_8)
            } else value
            if (decoded.length > 8192 || decoded.any { it <= ' ' || it == '\u007f' }) return null
            return decoded.takeIf { it.toHttpUrlOrNull() != null }
        }

        internal fun safeUrl(value: String, testBase: String = ORIGIN): Boolean {
            val url = value.toHttpUrlOrNull() ?: return false
            if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.fragment != null) return false
            // Only a deliberately injected local fixture origin may use HTTP/private hosts.
            val fixture = testBase.toHttpUrlOrNull()
            // Any port on that host, so a test can stand up relay hosts; config bases are https only.
            if (fixture != null && fixture.scheme == "http" && fixture.host in setOf("localhost", "127.0.0.1") && url.scheme == fixture.scheme && url.host == fixture.host) return true
            if (url.scheme != "https") return false
            val host = url.host.lowercase()
            return host.contains('.') && !Regex("[0-9.]+").matches(host) && !host.contains(':') &&
                host != "localhost" && !listOf(".localhost", ".local", ".internal", ".lan").any(host::endsWith)
        }

        internal fun privateAddress(address: InetAddress): Boolean = address.isAnyLocalAddress || address.isLoopbackAddress ||
            address.isLinkLocalAddress || address.isSiteLocalAddress || address.isMulticastAddress ||
            (address.address.size == 16 && (address.address[0].toInt() and 0xfe) == 0xfc)
    }
}
