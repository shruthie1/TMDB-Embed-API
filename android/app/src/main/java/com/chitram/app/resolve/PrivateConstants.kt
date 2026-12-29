package com.chitram.app.resolve

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Private record fields (`source.privateFields`, `{private.<name>}`) the app already holds as
 * compiled constants. The engine reads them through EngineSecrets.privateValues; the server never
 * serves them. A value is never logged, put in an error, a test name or a report.
 */
object PrivateConstants {
    private val VALUES: Map<Pair<String, String>, () -> String?> = mapOf(
        (OnDeviceResolver.CASTLE to "apkSignKey") to { compiled(CastleResolver.VideoBody.of("", "", null, 0), "apkSignKey") },
    )

    private fun compiled(o: JsonObject, field: String): String? = (o[field] as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** The compiled value of private field [field] of record [recordId], or null when the app holds none. */
    fun valueOf(recordId: String, field: String): String? = VALUES[recordId to field]?.invoke()
}
