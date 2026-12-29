package com.chitram.app.engine.hooks

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Decode body hook "decrypt.aesCbcSessionKey" (Node providers/types/hooks/aesCbcSessionKey.js).
 * The answer body is one base64 AES-128-CBC value whose key is learned per title: the session
 * value (base64) as bytes, then a config key part (decode.keyPart.field, UTF-8), cut or zero-padded
 * to 16 bytes; the IV is the key. The plain text is JSON.
 *
 * Record keys read here: decode.body.dataField (the cipher is the JSON answer's string field of this
 * name when the body is such JSON, else the whole body), decode.body.bigIds (digit runs of 16 or more
 * are quoted before the parse), decode.keyPart { field, bytes 16, value } (value: the session value
 * name, default "session"). The decryption is [decrypt], the big-id parse [parseBigIds]. Not ciphertext: [HookError.notCiphertext]; bad key, padding or
 * JSON: [HookError.keyError]. The key part and the session value are never logged.
 */
object AesCbcSessionKey : BodyHook("AES-CBC body, key = session value + a config key part (decode.keyPart), iv = key") {
    private val lenient = Json { ignoreUnknownKeys = true; isLenient = true }
    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** The cipher text of an answer body: its string [dataField] when the body is JSON holding one, else the body. */
    fun cipherOf(body: String, dataField: String?): String {
        val text = body.trim()
        if (dataField == null) return text
        val inner = runCatching { str(obj(Json.parseToJsonElement(text))?.get(dataField)) }.getOrNull()
        return inner?.takeIf { it.isNotEmpty() }?.trim() ?: text
    }

    override fun decode(body: String, ctx: HookCtx): JsonElement {
        val opts = obj(ctx.spec["body"])
        val kp = obj(ctx.spec["keyPart"])
        val session = ctx.values[str(kp?.get("value")) ?: "session"]
        if (session.isNullOrEmpty()) throw HookError("no session value for the key", keyError = true)
        val part = str(kp?.get("field"))?.let(ctx.config).orEmpty()
        val cipher = cipherOf(body, str(opts?.get("dataField")))
        // Read as base64 the way the server reads it (characters outside base64 skipped).
        val size = runCatching { java.util.Base64.getMimeDecoder().decode(cipher).size }.getOrDefault(0)
        if (size == 0 || size % 16 != 0) {
            val head = if (cipher.startsWith("<")) "markup" else "text"
            throw HookError("upstream body is not ciphertext (${cipher.length} chars of $head)", notCiphertext = true)
        }
        val plain = try { decrypt(cipher, session, part) } catch (e: Exception) {
            throw HookError("decrypt failed: ${e.javaClass.simpleName}", keyError = true)
        }
        return try {
            if (opts?.get("bigIds") == JsonPrimitive(true)) {
                // The app's own big-id parse; a plain text that is not an object is no answer.
                if (!plain.trimStart().startsWith("{")) throw IllegalArgumentException("not an object")
                parseBigIds(plain)
            } else Json.parseToJsonElement(plain)
        } catch (e: Exception) {
            throw HookError("plain text: ${e.message.orEmpty().take(80)}", keyError = true)
        }
    }

    /** AES-CBC: key = base64-decoded [session] bytes + [keyPart] (UTF-8), cut or zero-padded to 16 bytes; iv = key. */
    fun decrypt(cipherText: String, session: String, keyPart: String): String {
        val k = java.util.Base64.getDecoder().decode(session) + keyPart.toByteArray()
        val key = k.copyOf(16)
        val c = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(javax.crypto.Cipher.DECRYPT_MODE, javax.crypto.spec.SecretKeySpec(key, "AES"), javax.crypto.spec.IvParameterSpec(key))
        return String(c.doFinal(java.util.Base64.getMimeDecoder().decode(cipherText)), Charsets.UTF_8)
    }

    /** Quotes 16+ digit numbers before parsing (decode.body.bigIds): such ids overflow a double. Not an object: empty. */
    fun parseBigIds(plain: String): JsonObject =
        lenient.parseToJsonElement(plain.replace(Regex("""([:{\[,]\s*)(\d{16,})"""), "$1\"$2\"")) as? JsonObject ?: JsonObject(emptyMap())
}
