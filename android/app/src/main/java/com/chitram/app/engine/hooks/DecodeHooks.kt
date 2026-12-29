package com.chitram.app.engine.hooks

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/**
 * Decode block hooks (engine3 SPEC 2.8; Node providers/types/jsonSourceHooks.js BLOCK_HOOKS).
 * A record names one in `decode.hook`. Hooks are app code registered here by name, never
 * loaded from a record. A name says what the hook does, never which site uses it.
 *
 * To add a hook: one file in this folder, one line in [ALL].
 */
object DecodeHooks {
    val ALL: Map<String, DecodeHook> = linkedMapOf(
        "sealedPage" to SealedPage,
        "decrypt.aesCbc" to AesCbc,
        "decrypt.aesGcm" to AesGcm,
        "decrypt.aesCbcSessionKey" to AesCbcSessionKey,
    )

    /** The hook named [name], or null when this app has none. */
    fun of(name: String?): DecodeHook? = name?.let { ALL[it] }
}

/**
 * What a hook gets. [secret] answers only names listed in decode.secrets (null when the
 * value is missing); [config] only the config field the record names for the hook.
 * Values are never logged and never put in an error.
 */
class HookCtx(
    /** The record label: error texts start with it (SPEC 10 R11). */
    val label: String,
    val secretNames: List<String>,
    val secret: (String) -> String?,
    val maxIterations: Long? = null,
    val config: (String) -> String? = { null },
    /** The title's values so far ({v.*}), read only. */
    val values: Map<String, String> = emptyMap(),
    /** The record's decode block (options a hook reads: decode.body, decode.keyPart), read only. */
    val spec: JsonObject = JsonObject(emptyMap()),
)

/** A hook's failure. [notCiphertext]: the answer is not what the hook reads; [keyError]: the key did not open it. */
class HookError(message: String, val notCiphertext: Boolean = false, val keyError: Boolean = false) : Exception(message)

/** One decode hook. [takes]: "root" (the extracted root), "body" (the whole answer body) or "value" (one link value). */
sealed class DecodeHook(val takes: String, val about: String)

/** Reads the extracted root; its value goes into root[decode.into]. [partial]: some sources could not be read. */
abstract class RootHook(about: String) : DecodeHook("root", about) {
    class Out(val value: JsonObject, val partial: Boolean)
    abstract suspend fun decode(root: JsonObject, ctx: HookCtx): Out
}

/** Reads the whole answer body (decode.body); the answer then reads as the JSON it returns. */
abstract class BodyHook(about: String) : DecodeHook("body", about) {
    abstract fun decode(body: String, ctx: HookCtx): JsonElement
}

/** Reads one link value (decode.field); returns its plain text. */
abstract class ValueHook(about: String) : DecodeHook("value", about) {
    abstract fun decode(value: String, ctx: HookCtx): String
}
