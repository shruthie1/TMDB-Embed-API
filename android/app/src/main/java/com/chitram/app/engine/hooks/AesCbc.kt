package com.chitram.app.engine.hooks

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

/**
 * Decode body hook "decrypt.aesCbc" (Node providers/types/hooks/aesCbc.js). The whole answer
 * body is one base64 AES-256-CBC value whose plain text is JSON, in the upstream alphabet
 * ("-_." for "/", "@" for "+", no white space, padding restored). Key: decode.secrets[0]
 * (32 bytes), IV: decode.secrets[1] (16 bytes), read by [decrypt]. Not ciphertext: [HookError.notCiphertext]; bad key, padding
 * or JSON: [HookError.keyError]. Texts match Node's (the heal classifier reads them).
 */
object AesCbc : BodyHook("whole answer body as one base64 AES-256-CBC value holding JSON, key and iv from decode.secrets[0] and [1]") {
    private val ALPHABET = Regex("^[A-Za-z0-9+/=_.@-]+$")

    override fun decode(body: String, ctx: HookCtx): JsonElement {
        var s = body.replace("-_.", "/").replace("@", "+").replace(Regex("\\s+"), "")
        if (s.length % 4 != 0) s += "=".repeat(4 - s.length % 4)
        val size = runCatching { java.util.Base64.getMimeDecoder().decode(s).size }.getOrDefault(0)
        if (!ALPHABET.matches(s) || size == 0 || size % 16 != 0) {
            val head = if (body.trim().startsWith("<")) "html" else "other"
            throw HookError("upstream body is not ciphertext ($head, ${body.length} chars)", notCiphertext = true)
        }
        val key = ctx.secretNames.getOrNull(0)?.let(ctx.secret).orEmpty()
        val iv = ctx.secretNames.getOrNull(1)?.let(ctx.secret).orEmpty()
        try {
            if (key.toByteArray(Charsets.UTF_8).size != 32 || iv.toByteArray(Charsets.UTF_8).size != 16) throw IllegalArgumentException("key is not 32 bytes or iv is not 16 bytes")
            return Json.parseToJsonElement(decrypt(body, key, iv))
        } catch (e: Exception) {
            throw HookError("decrypt to JSON failed: ${e.message}", keyError = true)
        }
    }

    /** The body in the upstream alphabet (`-_.` for `/`, `@` for `+`, no white space, padding restored), AES-CBC with [key] and [iv]. */
    fun decrypt(encoded: String, key: String, iv: String): String {
        var s = encoded.replace("-_.", "/").replace("@", "+").replace(Regex("\\s+"), "")
        if (s.length % 4 != 0) s += "=".repeat(4 - s.length % 4)
        val c = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(javax.crypto.Cipher.DECRYPT_MODE, javax.crypto.spec.SecretKeySpec(key.toByteArray(), "AES"), javax.crypto.spec.IvParameterSpec(iv.toByteArray()))
        return String(c.doFinal(java.util.Base64.getDecoder().decode(s)), Charsets.UTF_8)
    }
}
