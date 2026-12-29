package com.chitram.app.resolve

/**
 * Private record fields (`source.privateFields`, `{private.<name>}`) the app already holds as
 * compiled constants. The engine reads them through EngineSecrets.privateValues; the server never
 * serves them. A value is never logged, put in an error, a test name or a report.
 */
object PrivateConstants {
    /** CastleTV getVideo2 `apkSignKey` (the app's own value, as the compiled resolver sent it). */
    private const val CASTLE_APK_SIGN_KEY = "ED0955EB04E67A1D9F3305B95454FED485261475"

    private val VALUES: Map<Pair<String, String>, () -> String?> = mapOf(
        (OnDeviceResolver.CASTLE to "apkSignKey") to { CASTLE_APK_SIGN_KEY },
    )

    /** The compiled value of private field [field] of record [recordId], or null when the app holds none. */
    fun valueOf(recordId: String, field: String): String? = VALUES[recordId to field]?.invoke()
}
