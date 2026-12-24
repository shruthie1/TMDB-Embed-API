package com.chitram.app.update

import android.content.Context
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.chitram.app.data.KeyValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File

/** What the bar and the Settings row show. */
sealed interface UpdateState {
    data object Idle : UpdateState
    data object Checking : UpdateState
    data object UpToDate : UpdateState
    data class Available(val release: Release, val mandatory: Boolean) : UpdateState
    data class Downloading(val release: Release, val mandatory: Boolean, val done: Long, val total: Long) : UpdateState
    /** Verified file in hand; waits for Install (the player was open, the app was in the back, or the installer was cancelled). */
    data class Ready(val release: Release, val mandatory: Boolean) : UpdateState
    /** Verified file in hand, but this app may not install yet (unknown sources). */
    data class NeedsPermission(val release: Release, val mandatory: Boolean, val canOpenSettings: Boolean) : UpdateState
    data class Installing(val release: Release, val mandatory: Boolean) : UpdateState
    data class Failed(val message: String, val release: Release?, val mandatory: Boolean) : UpdateState
}

val UpdateState.release: Release? get() = when (this) {
    is UpdateState.Available -> release; is UpdateState.Downloading -> release
    is UpdateState.Ready -> release
    is UpdateState.NeedsPermission -> release; is UpdateState.Installing -> release
    is UpdateState.Failed -> release; else -> null
}
val UpdateState.mandatory: Boolean get() = when (this) {
    is UpdateState.Available -> mandatory; is UpdateState.Downloading -> mandatory
    is UpdateState.Ready -> mandatory
    is UpdateState.NeedsPermission -> mandatory; is UpdateState.Installing -> mandatory
    is UpdateState.Failed -> mandatory; else -> false
}

/** The Android side of an update, behind an interface so the JVM tests can drive every step. */
interface UpdatePort {
    /** May this app install packages now? null = unknown (API 25 global toggle not readable). */
    fun canInstall(): Boolean?
    fun canOpenSettings(): Boolean
    fun openSettings()
    /** Hands a verified file to the system installer, which asks the user. */
    fun install(apk: File)
    /** Package, version, signing cert (ApkCheck) of a file whose sha256 already matched. */
    fun verify(apk: File, r: Release): ApkCheck.Result
}

class AndroidUpdatePort(private val ctx: Context) : UpdatePort {
    override fun canInstall() = UpdateInstaller.canInstall(ctx)
    override fun canOpenSettings() = UpdateInstaller.permissionIntent(ctx) != null
    override fun openSettings() { UpdateInstaller.permissionIntent(ctx)?.let { runCatching { ctx.startActivity(it) } } }
    override fun install(apk: File) = UpdateInstaller.install(ctx, apk)
    override fun verify(apk: File, r: Release) =
        ApkCheck.verify(ApkInspector.archive(ctx, apk), r, ctx.packageName, ApkInspector.installedCode(ctx), ApkInspector.installedCerts(ctx))
}

/**
 * The in-app updater: checks [latestUrl], downloads, verifies, installs.
 * One per process (App.updater), the one source of update state for the bar
 * (PhoneApp/TvApp) and the Settings row. Never over the player: the UI sets
 * [playerOpen] from the screen stack, MainActivity sets [foreground].
 */
class Updater(
    private val ctx: Context,
    private val client: OkHttpClient,
    private val kv: KeyValue,
    private val latestUrl: String,
    val currentCode: Int,
    val currentName: String,
    /** Only the release package updates itself (a .debug build has another id and cert). */
    private val enabled: Boolean,
    private val now: () -> Long = System::currentTimeMillis,
    port: UpdatePort? = null,
    /** Free bytes where the download goes; the cache dir by default. */
    private val freeBytes: (() -> Long)? = null,
) {
    private val port: UpdatePort = port ?: AndroidUpdatePort(ctx)

    var state by mutableStateOf<UpdateState>(UpdateState.Idle)
        private set
    /** Dismiss on the bar: which versionCode, when. Persisted; Settings still shows the update. */
    private var dismissal by mutableStateOf<Pair<Int, Long>?>(null)

    /** The app is in front (MainActivity onResume/onPause). */
    @Volatile var foreground: Boolean = true
    /** The player is the top screen (PhoneApp/TvApp). The installer never starts over it. */
    @Volatile var playerOpen: Boolean = false

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    /**
     * Guards every read-then-write of [state] between the check and the
     * download: a check that read the state before Update was pressed must not
     * write Available over a download, a Ready file or an open installer.
     */
    private val lock = Any()
    private var checkJob: Job? = null
    private var dlJob: Job? = null
    private val dir = File(ctx.cacheDir, "updates")
    private val downloader = ApkDownloader(client, dir)

    init {
        instanceOrNull = this
        dismissal = kv.get(KEY_DISMISS)?.split(':')?.takeIf { it.size == 2 }?.let { p ->
            val c = p[0].toIntOrNull(); val t = p[1].toLongOrNull()
            if (c != null && t != null) c to t else null
        }
        if (enabled) restore()
    }

    val isEnabled get() = enabled

    /** A check is in flight (tests wait on this, not on a sleep). */
    val checking: Boolean get() = checkJob?.isActive == true

    /**
     * A release found by an earlier check shows at once, with no network.
     * Once that version (or a newer one) is installed it is forgotten: no bar.
     */
    private fun restore() {
        val r = kv.get(KEY_KNOWN)?.let(UpdatePolicy::parse)
        if (r != null && UpdatePolicy.offerable(r, currentCode)) {
            state = UpdateState.Available(r, UpdatePolicy.mandatory(r, currentCode))
        } else if (kv.get(KEY_KNOWN) != null) {
            kv.put(KEY_KNOWN, null)
            scope.launch { downloader.clean(null) }
        }
    }

    /**
     * Cold start ([coldStart]) and return to the foreground: a check when one
     * is due (UpdatePolicy.checkDue). A pending mandatory update checks on every
     * cold start. Runs on IO: never delays the first screen or playback.
     */
    fun checkIfDue(coldStart: Boolean = true) {
        if (!enabled) return
        val last = kv.get(KEY_LAST)?.toLongOrNull()
        val ok = kv.get(KEY_LAST_OK) != "false"
        val pending = coldStart && (kv.get(KEY_MANDATORY)?.toIntOrNull() ?: 0) > currentCode
        if (UpdatePolicy.checkDue(now(), last, manual = false, mandatoryPending = pending, lastOk = ok)) check(manual = false)
    }

    /** "Check for updates" in Settings: ignores the cooldown. */
    fun checkNow() { if (enabled) check(manual = true) }

    /** MainActivity.onResume: back from the permission screen or the installer, then a check if due. */
    fun onForeground() {
        foreground = true
        if (!enabled) return
        when (val s = state) {
            is UpdateState.NeedsPermission -> resumeInstall()
            // The install intent (API 25 and the fallback) reports nothing: being back
            // in front means the installer closed without replacing this app.
            is UpdateState.Installing -> state = backToInstall(s.release, s.mandatory)
            else -> Unit
        }
        checkIfDue(coldStart = false)
    }

    fun onBackground() { foreground = false }

    private fun busy(st: UpdateState) = st is UpdateState.Downloading || st is UpdateState.Installing ||
        st is UpdateState.NeedsPermission || st is UpdateState.Ready

    private fun check(manual: Boolean) {
        if (checkJob?.isActive == true) return
        checkJob = scope.launch {
            // A known release keeps its bar while the check runs.
            val shown = state.release != null
            if (!shown) state = UpdateState.Checking
            val r = withContext(Dispatchers.IO) { fetch() }
            kv.put(KEY_LAST, now().toString())
            kv.put(KEY_LAST_OK, (r != null).toString())
            // Decided and written under the lock against the state as it is now, not
            // as it was when the check started (Update may have been pressed meanwhile).
            synchronized(lock) {
                val cur = state
                when {
                    // No network or a bad manifest: a known release stays offered.
                    r == null -> if (cur.release == null) state = if (manual) UpdateState.Failed("Could not reach the update server.", null, false) else UpdateState.Idle
                    !UpdatePolicy.isNewer(r, currentCode) -> {
                        forget(cur)
                        if (!busy(cur)) state = if (manual) UpdateState.UpToDate else UpdateState.Idle
                    }
                    !UpdatePolicy.offerable(r, currentCode) -> {
                        Log.w(TAG, "[update] manifest cert ${r.certSha256} is not the release cert; not offered")
                        forget(cur)
                        if (!busy(cur)) state = if (manual) UpdateState.Failed("The published update is not signed by Chitram.", null, false) else UpdateState.Idle
                    }
                    else -> {
                        val must = UpdatePolicy.mandatory(r, currentCode)
                        kv.put(KEY_MANDATORY, if (must) r.minSupported.toString() else null)
                        kv.put(KEY_KNOWN, UpdatePolicy.encode(r))
                        // A download, permission step or install in progress is left alone.
                        val now = state
                        if (!busy(now) && dlJob?.isActive != true) {
                            downloader.clean(r)
                            state = UpdateState.Available(r, must)
                        }
                    }
                }
            }
            Log.i(TAG, "[update] check manual=$manual current=$currentCode -> ${state.javaClass.simpleName} ${r?.versionName.orEmpty()}")
        }
    }

    private fun forget(cur: UpdateState) {
        kv.put(KEY_KNOWN, null)
        kv.put(KEY_MANDATORY, null)
        if (!busy(cur)) downloader.clean(null)
    }

    private fun fetch(): Release? = runCatching {
        client.newCall(Request.Builder().url(latestUrl).header("Cache-Control", "no-cache").build()).execute().use { res ->
            if (res.code != 200) null else UpdatePolicy.parse(res.body?.string().orEmpty())
        }
    }.getOrNull()

    /** Update pressed: download (resumable), verify sha256 and the signing cert, then install. */
    fun update() {
        val r = state.release ?: return
        val must = state.mandatory
        if (dlJob?.isActive == true) return
        clearDismissal()
        dlJob = scope.launch {
            val have = downloader.partFile(r).let { if (it.isFile) it.length() else 0L }
            val free = freeBytes?.invoke() ?: ctx.cacheDir.usableSpace
            if (!downloader.apkFile(r).isFile && !UpdatePolicy.enoughSpace(free, r.size, have)) {
                state = UpdateState.Failed(UpdateText.noSpace(r.size - have + r.size + UpdatePolicy.SPACE_MARGIN - free), r, must)
                return@launch
            }
            synchronized(lock) { state = UpdateState.Downloading(r, must, have, r.size) }
            val res = withContext(Dispatchers.IO) {
                downloader.download(r, progress = { d, t -> state = UpdateState.Downloading(r, must, d, t) })
            }
            if (res is ApkDownloader.Result.Failed) { state = UpdateState.Failed(res.why, r, must); return@launch }
            val apk = (res as ApkDownloader.Result.Done).file
            val verdict = withContext(Dispatchers.IO) { port.verify(apk, r) }
            if (verdict is ApkCheck.Result.Refused) {
                apk.delete()
                Log.w(TAG, "[update] refused ${r.versionName}: ${verdict.why}")
                state = UpdateState.Failed(verdict.why, r, must); return@launch
            }
            // The user pressed Update; the installer still waits while the player is open or the app is in the back.
            if (UpdatePolicy.installNow(foreground, playerOpen)) installVerified(r, must, apk)
            else state = UpdateState.Ready(r, must)
        }
    }

    /** Install pressed on a Ready update. A file lost to cache clearing is downloaded again. */
    fun install() {
        val s = state as? UpdateState.Ready ?: return
        val apk = downloader.apkFile(s.release)
        if (!apk.isFile) { state = UpdateState.Available(s.release, s.mandatory); update(); return }
        installVerified(s.release, s.mandatory, apk)
    }

    private fun installVerified(r: Release, must: Boolean, apk: File) {
        if (port.canInstall() == false) {
            state = UpdateState.NeedsPermission(r, must, port.canOpenSettings())
            return
        }
        state = UpdateState.Installing(r, must)
        try { port.install(apk) } catch (e: Exception) {
            state = UpdateState.Failed("Install could not start: ${e.message ?: e.javaClass.simpleName}", r, must)
        }
    }

    /** "Open settings" in the permission step. */
    fun openPermissionSettings() = port.openSettings()

    /** Back from settings (onForeground) or "Try again": install if now allowed. Never over the player. */
    fun resumeInstall(force: Boolean = false) {
        val s = state as? UpdateState.NeedsPermission ?: return
        if (!force && (playerOpen || port.canInstall() == false)) return
        val apk = downloader.apkFile(s.release)
        if (!apk.isFile) { state = UpdateState.Available(s.release, s.mandatory); return }
        state = UpdateState.Installing(s.release, s.mandatory)
        try { port.install(apk) } catch (e: Exception) {
            state = UpdateState.Failed("Install could not start: ${e.message ?: e.javaClass.simpleName}", s.release, s.mandatory)
        }
    }

    private fun backToInstall(r: Release, must: Boolean): UpdateState =
        if (downloader.apkFile(r).isFile) UpdateState.Ready(r, must) else UpdateState.Available(r, must)

    /** The installer answered with a failure, or the user cancelled it (null message). */
    fun installFailed(message: String?) {
        val r = state.release ?: return
        val must = state.mandatory
        state = if (message == null) backToInstall(r, must) else UpdateState.Failed(message, r, must)
    }

    /** Dismiss on the bar: hides this version for UpdatePolicy.DISMISS_MS. Not for a mandatory update. */
    fun dismiss() {
        val r = state.release ?: return
        if (state.mandatory) return
        val t = now()
        dismissal = r.versionCode to t
        kv.put(KEY_DISMISS, "${r.versionCode}:$t")
    }

    private fun clearDismissal() {
        if (dismissal == null) return
        dismissal = null
        kv.put(KEY_DISMISS, null)
    }

    fun dismissResult() { if (state is UpdateState.UpToDate || (state is UpdateState.Failed && state.release == null)) state = UpdateState.Idle }

    /** Is the bar drawn? */
    fun promptVisible(playerOpen: Boolean): Boolean {
        val r = state.release
        val d = dismissal
        val hidden = r != null && UpdatePolicy.dismissed(r.versionCode, d?.first, d?.second, now(), state.mandatory)
        return UpdatePolicy.showPrompt(playerOpen = playerOpen, available = r != null, mandatory = state.mandatory, dismissed = hidden)
    }

    companion object {
        private const val TAG = "Chitram"
        const val KEY_LAST = "update.lastCheckMs"
        const val KEY_LAST_OK = "update.lastCheckOk"
        const val KEY_MANDATORY = "update.minSupported"
        /** The last release a check offered (manifest JSON), so the bar shows at the next start with no network. */
        const val KEY_KNOWN = "update.known"
        /** "<versionCode>:<ms>" of the last Dismiss. */
        const val KEY_DISMISS = "update.dismissed"
        const val PATH = "/api/app/latest"
        @Volatile var instanceOrNull: Updater? = null
            private set
    }
}

/** Copy shared by phone and TV. No em or en dashes, no exclamation marks. */
object UpdateText {
    fun title(r: Release) = "Update to ${r.versionName}"
    fun version(name: String) = "Version $name"
    const val MANDATORY = "This version is no longer supported. Update to keep watching."
    const val PERMISSION_PHONE = "Allow Chitram to install updates: open settings, turn on \"Allow from this source\", then come back."
    const val PERMISSION_TV = "Allow Chitram to install updates. On Fire TV: Settings > My Fire TV > Developer options > " +
        "Apps from Unknown Sources (or Install unknown apps > Chitram), turn it on, then press Try again."
    const val DISMISS = "Dismiss update"
    fun progress(done: Long, total: Long): String = "Downloading ${pct(done, total)}%"
    fun pct(done: Long, total: Long): Int = if (total <= 0) 0 else ((done * 100) / total).toInt().coerceIn(0, 100)
    fun noSpace(shortBytes: Long): String = "Not enough free space. Free ${((shortBytes + (1 shl 20) - 1) shr 20).coerceAtLeast(1)} MB and try again."
}

/** The bar's and the Settings row's buttons, in visual (and D-pad) order. Dismiss is the bar's own close button. */
enum class PromptAction(val label: String) {
    UPDATE("Update"), RETRY_DOWNLOAD("Try again"), INSTALL("Install"), OPEN_SETTINGS("Open settings"), RETRY_INSTALL("Try again");

    companion object {
        fun of(st: UpdateState): List<PromptAction> = when (st) {
            is UpdateState.Available -> listOf(UPDATE)
            is UpdateState.Ready -> listOf(INSTALL)
            is UpdateState.Failed -> if (st.release == null) emptyList() else listOf(RETRY_DOWNLOAD)
            is UpdateState.NeedsPermission -> (if (st.canOpenSettings) listOf(OPEN_SETTINGS) else emptyList()) + RETRY_INSTALL
            // Downloading / Installing: no buttons.
            else -> emptyList()
        }

        /** D-pad inside the bar: Left/Right step and stop at the ends; it never leaks to the page behind. */
        fun step(index: Int, count: Int, right: Boolean): Int =
            if (count <= 0) 0 else (if (right) index + 1 else index - 1).coerceIn(0, count - 1)
    }
}

fun Updater.run(a: PromptAction) = when (a) {
    PromptAction.UPDATE, PromptAction.RETRY_DOWNLOAD -> update()
    PromptAction.INSTALL -> install()
    PromptAction.OPEN_SETTINGS -> openPermissionSettings()
    PromptAction.RETRY_INSTALL -> resumeInstall(force = true)
}
