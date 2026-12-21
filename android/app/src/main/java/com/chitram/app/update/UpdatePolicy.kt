package com.chitram.app.update

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * In-app updates (AGENTS.md "In-app updates"). The VM serves
 * GET /api/app/latest (routes/appUpdate.js); `url` may point at any host
 * (CHITRAM_APK_BASE_URL), so nothing here trusts the host: the file must
 * match [sha256] and be signed by the installed app's certificate.
 */
@Serializable
data class Release(
    val versionCode: Int,
    val versionName: String,
    val sha256: String,
    val size: Long,
    val url: String,
    val minSupported: Int = 0,
    val notes: String = "",
    val certSha256: String = "",
)

/** Pure rules, JVM-tested in UpdatePolicyTest. */
object UpdatePolicy {
    /** At most one automatic check per this long. The manual check ignores it. */
    const val CHECK_EVERY_MS = 12L * 60 * 60 * 1000

    /** The only package and the release signing cert (apksigner, 1.2.92). */
    const val PACKAGE = "com.chitram.app"
    const val RELEASE_CERT = "54d3b3574eea76f19ad32a7b8214c2a5a2bf054d4ed58223ecfe7b00e6ed0ee3"

    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false }
    private val HEX64 = Regex("^[0-9a-f]{64}$")
    private val VERSION = Regex("^\\d+\\.\\d+\\.\\d+$")

    /** The manifest, or null when it is malformed or names a non-https url. */
    fun parse(body: String): Release? = runCatching { json.decodeFromString(Release.serializer(), body) }.getOrNull()
        ?.let { it.copy(sha256 = it.sha256.lowercase(), certSha256 = it.certSha256.lowercase()) }
        ?.takeIf {
            it.versionCode > 0 && VERSION.matches(it.versionName) && HEX64.matches(it.sha256) && it.size > 0 &&
                it.url.startsWith("https://") && it.minSupported >= 0
        }

    /** "1.2.10" > "1.2.9". Missing parts count as 0; non-numbers as 0. */
    fun compareVersionNames(a: String, b: String): Int {
        val x = a.split('.').map { it.toIntOrNull() ?: 0 }
        val y = b.split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val c = (x.getOrElse(i) { 0 }).compareTo(y.getOrElse(i) { 0 })
            if (c != 0) return c
        }
        return 0
    }

    /** Offered only when strictly newer by versionCode, the number Android compares. */
    fun isNewer(r: Release, currentCode: Int): Boolean = r.versionCode > currentCode

    /** The installed build is below the release's floor: the prompt cannot be snoozed. */
    fun mandatory(r: Release, currentCode: Int): Boolean = isNewer(r, currentCode) && r.minSupported > currentCode

    /**
     * Should a check run now? Manual: always. A pending mandatory update: on
     * every launch, so the prompt persists. Otherwise once per [CHECK_EVERY_MS];
     * a last check in the future (clock moved back) counts as due.
     */
    fun checkDue(nowMs: Long, lastCheckMs: Long?, manual: Boolean, mandatoryPending: Boolean): Boolean = when {
        manual || mandatoryPending -> true
        lastCheckMs == null -> true
        lastCheckMs > nowMs -> true
        else -> nowMs - lastCheckMs >= CHECK_EVERY_MS
    }

    /**
     * Is the prompt drawn? Never while the player is open (any kind). Optional:
     * until Later. Mandatory: always, except on the one screen it was hidden on
     * (Back on TV), so it is back on the next screen.
     */
    fun showPrompt(playerOpen: Boolean, available: Boolean, mandatory: Boolean, snoozed: Boolean, hiddenOnThisScreen: Boolean): Boolean = when {
        playerOpen || !available -> false
        mandatory -> !hiddenOnThisScreen
        else -> !snoozed
    }
}

/** What the downloaded file must be before it is handed to the installer. */
data class ArchiveFacts(val packageName: String?, val versionCode: Long, val certs: Set<String>)

object ApkCheck {
    sealed interface Result {
        data object Ok : Result
        data class Refused(val why: String) : Result
    }

    /**
     * The checks after the sha256: same package, exactly the advertised
     * version, newer than installed (no downgrade or reinstall), and signed by
     * the installed app's certificate set. An empty cert set on either side refuses.
     */
    fun verify(archive: ArchiveFacts?, release: Release, installedPackage: String, installedCode: Long, installedCerts: Set<String>): Result = when {
        archive == null -> Result.Refused("The download is not a readable APK.")
        archive.packageName != installedPackage -> Result.Refused("The download is a different app.")
        archive.versionCode <= installedCode -> Result.Refused("The download is not newer than this version.")
        archive.versionCode != release.versionCode.toLong() -> Result.Refused("The download does not match the release.")
        installedCerts.isEmpty() || archive.certs.isEmpty() -> Result.Refused("The signature could not be read.")
        archive.certs != installedCerts -> Result.Refused("The download is not signed by Chitram.")
        else -> Result.Ok
    }
}
