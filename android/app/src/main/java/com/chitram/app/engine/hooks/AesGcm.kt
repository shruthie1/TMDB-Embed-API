package com.chitram.app.engine.hooks

/**
 * Decode value hook "decrypt.aesGcm" (Node providers/types/hooks/aesGcm.js, wave 2 W2).
 * One base64url value: 12 byte IV, body, 16 byte tag. AES-256-GCM with the tag checked, so a
 * wrong key fails to authenticate ([HookError.keyError]). Key: decode.secrets[0], 64 hex.
 * The app had no AES-GCM code before: this uses the platform cipher (javax.crypto). Texts match Node's.
 */
object AesGcm : ValueHook("one base64url link value: 12 byte iv, body, 16 byte tag, AES-256-GCM, key from decode.secrets[0] (64 hex)") {
    private const val IV = 12
    private const val TAG = 16
    private val HEX64 = Regex("^[0-9a-fA-F]{64}$")

    override fun decode(value: String, ctx: HookCtx): String {
        val b64 = value.replace('-', '+').replace('_', '/').filterNot { it.isWhitespace() }.trimEnd('=')
        val buf = runCatching { java.util.Base64.getDecoder().decode(b64 + "=".repeat((4 - b64.length % 4) % 4)) }.getOrNull()
        if (buf == null || buf.size <= IV + TAG) throw HookError("ciphertext too short", notCiphertext = true)
        val hex = ctx.secretNames.getOrNull(0)?.let(ctx.secret).orEmpty()
        if (!HEX64.matches(hex)) throw HookError("key is not 64 hex", keyError = true)
        try {
            val key = javax.crypto.spec.SecretKeySpec(hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray(), "AES")
            val c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
            c.init(javax.crypto.Cipher.DECRYPT_MODE, key, javax.crypto.spec.GCMParameterSpec(TAG * 8, buf, 0, IV))
            return String(c.doFinal(buf, IV, buf.size - IV), Charsets.UTF_8)
        } catch (e: javax.crypto.AEADBadTagException) {
            throw HookError("unable to authenticate data", keyError = true)
        }
    }
}
