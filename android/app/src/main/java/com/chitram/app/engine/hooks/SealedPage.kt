package com.chitram.app.engine.hooks

import com.chitram.app.engine.Grammar
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.security.MessageDigest

/**
 * Decode root hook "sealedPage" (Node providers/types/hooks/sealedPage.js, lib/media/sealedPage.js,
 * lib/media/sealCipher.js). Reads a player page whose stream list is published plain (v1) or
 * sealed in payload.k (v2), with URLs that may be XOR-sealed with a page key (`pa!~`).
 * The proof of work, keystream and URL unsealing are below ([proofOfWork], [keystreamXor], [decodeUrl], [safeUrl]).
 *
 * root: { play, sealKey } (script extract names). Secrets are read only when a stream needs
 * the seal. Value: { sources: [{ url, label, thumbs }], relays, runtimeMinutes }.
 */
object SealedPage : RootHook("player page with plain or sealed (proof of work + keyed) stream list") {
    private const val POW_CAP = 1_000_000L
    private const val MAX_CIPHER_BYTES = 64 * 1024
    private const val MAX_STREAM_INDEX = 63
    private const val MAX_RELAYS = 3
    private const val MAX_SOURCES = 8
    private val SECRET = Regex("^[a-f0-9]{64}$")
    private val SALT = Regex("^[A-Za-z0-9]{1,64}$")
    private val B64 = Regex("^[A-Za-z0-9+/]+={0,2}$")
    private val STREAM_FIELDS = setOf("m3u8_url", "label", "thumbs_vtt_url", "thumbs_sprite_url")

    private class Slot(var url: String? = null, var label: String? = null, var vtt: String? = null, var sprite: String? = null)
    private class Sealed(val streams: Map<Int, Slot>, val videoUrl: String?, val relays: List<String>, val vtt: String?, val sprite: String?)

    override suspend fun decode(root: JsonObject, ctx: HookCtx): Out {
        val payload = root["play"] as? JsonObject
        if (payload == null || payload["item"] !is JsonObject) throw HookError("player data unavailable")
        val item = payload["item"] as JsonObject
        val key = (root["sealKey"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val label = ctx.label.ifEmpty { "sealedPage" }
        val published = (payload["streams"] as? JsonArray)?.takeIf { it.isNotEmpty() }?.map { it as? JsonObject }
            ?: listOf(JsonObject(mapOf("m3u8_url" to (item["video_url"] ?: JsonNull))))
        val k = payload["k"]?.takeUnless { it is JsonNull }
        val needsSeal = k != null && published.take(MAX_SOURCES).any { empty(it) }
        var sealed: Sealed? = null
        var error: Exception? = null
        if (needsSeal) {
            val secrets = ArrayList<String>()
            for (n in ctx.secretNames) runCatching { ctx.secret(n) }.getOrNull()?.takeIf { it.isNotEmpty() }?.let { secrets += it }
            try { sealed = open(k!!, secrets, ctx.maxIterations, label) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { error = e }
        }
        // sourcesFrom
        var incomplete = false
        if (error != null) {
            if (published.take(MAX_SOURCES).none { !empty(it) }) throw error
            incomplete = true
        }
        class Stream(val url: String?, val label: String?, val vtt: String?, val sprite: String?)
        var streams: List<Stream> = published.map { o -> Stream(text(o?.get("m3u8_url")), text(o?.get("label")), text(o?.get("thumbs_vtt_url")), text(o?.get("thumbs_sprite_url"))) }
        var relays = emptyList<String>()
        var itemVtt: String? = null; var itemSprite: String? = null
        sealed?.let { sd ->
            val base = (payload["streams"] as? JsonArray)?.takeIf { it.isNotEmpty() }?.map { it as? JsonObject } ?: emptyList()
            val count = maxOf(base.size, (sd.streams.keys.maxOrNull() ?: -1) + 1)
            streams = (0 until count).mapNotNull { i ->
                val o = base.getOrNull(i)
                val p = sd.streams[i]
                if ((o == null || o.isEmpty()) && p == null) return@mapNotNull null
                val own = text(o?.get("m3u8_url"))
                Stream(if (own.isNullOrEmpty() && p?.url != null) p.url else own,
                    if (p?.label != null) p.label else text(o?.get("label")),
                    p?.vtt ?: text(o?.get("thumbs_vtt_url")), p?.sprite ?: text(o?.get("thumbs_sprite_url")))
            }
            if (streams.isEmpty() || (streams.all { it.url.isNullOrEmpty() } && sd.videoUrl != null)) streams = listOf(Stream(sd.videoUrl, null, null, null))
            relays = sd.relays
            itemVtt = sd.vtt; itemSprite = sd.sprite
        }
        if (streams.size > MAX_SOURCES) incomplete = true
        val seen = HashSet<String>()
        val sources = ArrayList<JsonObject>()
        for (st in streams.take(MAX_SOURCES)) {
            val url = unseal(st.url, key)
            if (url == null) { incomplete = true; continue }
            if (!seen.add(url)) continue
            val thumbs = thumbs(st.vtt, st.sprite, key) ?: thumbs(text(item["thumbs_url"]), text(item["thumbs_sprite_url"]), key)
                ?: itemVtt?.let { v -> JsonObject(listOfNotNull("vtt" to JsonPrimitive(v), itemSprite?.let { "sprite" to JsonPrimitive(it) }).toMap()) }
            sources += JsonObject(mapOf("url" to JsonPrimitive(url), "label" to (st.label?.let { JsonPrimitive(it.take(80)) } ?: JsonNull), "thumbs" to (thumbs ?: JsonNull)))
        }
        if (sources.isEmpty()) throw HookError("$label player has no supported public HLS source")
        val runtime = (number(item["runtime_minutes"]) ?: number((payload["movie"] as? JsonObject)?.get("runtime_minutes")))?.takeIf { it > 0 && it < 1440 }
        val value = JsonObject(mapOf(
            "sources" to JsonArray(sources),
            "relays" to JsonArray(relays.map(::JsonPrimitive)),
            "runtimeMinutes" to (runtime?.let { if (it == Math.floor(it)) JsonPrimitive(it.toLong()) else JsonPrimitive(it) } ?: JsonNull),
        ))
        return Out(value, incomplete)
    }

    private fun empty(o: JsonObject?): Boolean = text(o?.get("m3u8_url")).isNullOrEmpty()
    private fun text(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun number(v: JsonElement?): Double? = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content?.toDoubleOrNull()?.takeIf { it.isFinite() }

    /** Node publicUrl: https, no user or password, a public host; the WHATWG href. */
    private fun publicUrl(v: String?): String? =
        v?.takeIf { s -> s.none { it <= ' ' || it == '\u007f' } && safeUrl(s) }?.let(Grammar::httpsUrl)

    /** Node unseal: a `pa!~` value XOR-opened with the page key ([decodeUrl]), then [publicUrl]. */
    private fun unseal(v: String?, key: String?): String? {
        if (v == null || v.length > 16_384) return null
        if (v.startsWith("pa!~") && (key == null || key.any { it.code !in 0x20..0x7e })) return null
        return publicUrl(decodeUrl(v, key))
    }

    private fun thumbs(vtt: String?, sprite: String?, key: String?): JsonObject? {
        val v = unseal(vtt, key) ?: return null
        val s = unseal(sprite, key)
        return JsonObject(listOfNotNull("vtt" to JsonPrimitive(v), s?.let { "sprite" to JsonPrimitive(it) }).toMap())
    }

    /** Node sealCipher.decode: shape, then proof of work, then the first secret whose plain text is a patch list with a public master. */
    private suspend fun open(k: JsonElement, secretsIn: List<String>, cap: Long?, label: String): Sealed {
        val o = k as? JsonObject ?: throw HookError("$label payload seal unavailable")
        val v = o["v"] as? JsonPrimitive
        if (v == null || v.isString || v.content.toDoubleOrNull() != 2.0) throw HookError("$label payload version ${(v?.content ?: "undefined").take(16)} unsupported")
        val s = text(o["s"])?.takeIf { SALT.matches(it) } ?: throw HookError("$label payload salt invalid")
        val c = text(o["c"])?.takeIf { SECRET.matches(it) } ?: throw HookError("$label payload target invalid")
        val m = (o["m"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toBigDecimalOrNull()
            ?.let { runCatching { it.toBigIntegerExact() }.getOrNull() }?.takeIf { it.signum() >= 0 }
            ?.let { if (it.bitLength() > 62) Long.MAX_VALUE else it.toLong() } ?: throw HookError("$label payload work bound invalid")
        val b = text(o["b"])?.takeIf { it.isNotEmpty() && it.length <= (MAX_CIPHER_BYTES + 2) / 3 * 4 && B64.matches(it) } ?: throw HookError("$label payload ciphertext invalid")
        val keys = secretsIn.filter { SECRET.matches(it) }.distinct()
        if (keys.isEmpty()) throw HookError("$label seal secret rejected: no valid secret configured")
        val cipher = runCatching { java.util.Base64.getDecoder().decode(b) }.getOrNull()?.takeIf { it.isNotEmpty() && it.size <= MAX_CIPHER_BYTES }
            ?: throw HookError("$label payload ciphertext invalid")
        val limit = minOf(if (cap != null) minOf(m, cap) else m, POW_CAP)
        val n = proofOfWork(s, c, limit) ?: throw HookError("$label proof of work not found")
        for (secret in keys) {
            val keyBytes = MessageDigest.getInstance("SHA-256").digest("$s:$n:$secret".toByteArray())
            patches(keystreamXor(keyBytes, cipher))?.let { return it }
        }
        throw HookError("$label seal secret rejected")
    }

    /** Node patchesFrom: master URLs, labels, seek thumbnails and relays; anything else is ignored. */
    private fun patches(plain: ByteArray): Sealed? {
        val list = runCatching { Json.parseToJsonElement(String(plain, Charsets.UTF_8)) }.getOrNull() as? JsonArray ?: return null
        if (list.isEmpty()) return null
        val streams = HashMap<Int, Slot>()
        var videoUrl: String? = null
        val relays = ArrayList<String>()
        var vtt: String? = null; var sprite: String? = null
        var urls = 0
        for (entry in list) {
            val pair = entry as? JsonArray ?: return null
            if (pair.size != 2 || pair[0] !is JsonArray) return null
            val path = pair[0] as JsonArray
            val value = pair[1]
            if (text(path.getOrNull(0)) != "p") continue
            val p1 = text(path.getOrNull(1))
            val idx = (path.getOrNull(2) as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toIntOrNull()
            val p3 = text(path.getOrNull(3))
            if (path.size == 4 && p1 == "streams" && idx != null && idx in 0..MAX_STREAM_INDEX && p3 in STREAM_FIELDS) {
                val t = text(value) ?: continue
                val slot = streams.getOrPut(idx) { Slot() }
                when (p3) {
                    "label" -> slot.label = t.take(80)
                    "thumbs_vtt_url" -> if (publicUrl(t) != null) slot.vtt = t
                    "thumbs_sprite_url" -> if (publicUrl(t) != null) slot.sprite = t
                    else -> if (publicUrl(t) != null) { slot.url = t; urls++ }
                }
            } else if (path.size == 3 && p1 == "item" && text(path[2]) == "video_url") {
                text(value)?.takeIf { publicUrl(it) != null }?.let { videoUrl = it; urls++ }
            } else if (path.size == 3 && p1 == "item" && (text(path[2]) == "thumbs_url" || text(path[2]) == "thumbs_sprite_url")) {
                val t = text(value)?.takeIf { publicUrl(it) != null } ?: continue
                if (text(path[2]) == "thumbs_url") vtt = t else sprite = t
            } else if (path.size == 2 && p1 == "rv" && value is JsonArray) {
                for (h in value.take(16)) {
                    val host = text(h) ?: continue
                    val origin = com.chitram.app.engine.RelayHosts.originOf(host)?.takeIf { publicUrl(it) != null } ?: continue
                    if ((host == origin || host == "$origin/") && origin !in relays && relays.size < MAX_RELAYS) relays += origin
                }
            }
        }
        return if (urls > 0) Sealed(streams, videoUrl, relays, vtt, sprite) else null
    }

    /** The counter 0..[max] whose SHA-256 of [salt] + counter is [target] (hex), checked for cancellation every 4096 hashes. */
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

    /** [input] XOR a SHA-256(key + 4-byte big-endian block counter) keystream. */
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

    /** A `pa!~` value XOR-opened with the page [key] (else the value as is), when the result is a URL. */
    internal fun decodeUrl(value: String?, key: String?): String? {
        if (value == null || value.length > 16_384) return null
        val decoded = if (value.startsWith("pa!~")) {
            if (key.isNullOrEmpty() || key.length > 256 || !Regex("[A-Za-z0-9_-]+").matches(value.substring(4))) return null
            val bytes = runCatching { java.util.Base64.getUrlDecoder().decode(value.substring(4)) }.getOrNull() ?: return null
            if (bytes.size > 8192) return null
            String(ByteArray(bytes.size) { i -> (bytes[i].toInt() xor key[i % key.length].code).toByte() }, Charsets.UTF_8)
        } else value
        if (decoded.length > 8192 || decoded.any { it <= ' ' || it == '\u007f' }) return null
        return decoded.takeIf { it.toHttpUrlOrNull() != null }
    }

    /**
     * https, no user, password or fragment, a public host name. [testBase]: a local http fixture
     * origin (localhost or 127.0.0.1, any port) a test injects; null in the app.
     */
    internal fun safeUrl(value: String, testBase: String? = null): Boolean {
        val url = value.toHttpUrlOrNull() ?: return false
        if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.fragment != null) return false
        val fixture = testBase?.toHttpUrlOrNull()
        if (fixture != null && fixture.scheme == "http" && fixture.host in setOf("localhost", "127.0.0.1") && url.scheme == fixture.scheme && url.host == fixture.host) return true
        if (url.scheme != "https") return false
        val host = url.host.lowercase()
        return host.contains('.') && !Regex("[0-9.]+").matches(host) && !host.contains(':') &&
            host != "localhost" && !listOf(".localhost", ".local", ".internal", ".lan").any(host::endsWith)
    }
}
