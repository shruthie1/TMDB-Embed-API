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

/** What the prompt and the Languages entry show. */
sealed interface UpdateState {
    data object Idle : UpdateState
    data object Checking : UpdateState
    data object UpToDate : UpdateState
    data class Available(val release: Release, val mandatory: Boolean) : UpdateState
    data class Downloading(val release: Release, val mandatory: Boolean, val done: Long, val total: Long) : UpdateState
    /** Verified file in hand, but this app may not install yet (unknown sources). */
    data class NeedsPermission(val release: Release, val mandatory: Boolean, val canOpenSettings: Boolean) : UpdateState
    data class Installing(val release: Release, val mandatory: Boolean) : UpdateState
    data class Failed(val message: String, val release: Release?, val mandatory: Boolean) : UpdateState
}

val UpdateState.release: Release? get() = when (this) {
    is UpdateState.Available -> release; is UpdateState.Downloading -> release
    is UpdateState.NeedsPermission -> release; is UpdateState.Installing -> release
    is UpdateState.Failed -> release; else -> null
}
val UpdateState.mandatory: Boolean get() = when (this) {
    is UpdateState.Available -> mandatory; is UpdateState.Downloading -> mandatory
    is UpdateState.NeedsPermission -> mandatory; is UpdateState.Installing -> mandatory
    is UpdateState.Failed -> mandatory; else -> false
}

/**
 * The in-app updater: checks [latestUrl], downloads, verifies, installs.
 * One per process (App.updater). State is Compose state, read by the prompt
 * (PhoneApp/TvApp) and the Languages entry. Never shown over the player:
 * UpdatePolicy.showPrompt gets playerOpen from the screen stack.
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
) {
    var state by mutableStateOf<UpdateState>(UpdateState.Idle)
        private set
    /** Later on an optional prompt: hidden until the next check finds it. */
    var snoozed by mutableStateOf(false)
        private set
    /** A mandatory prompt hidden with Back on TV: the screen key it was hidden on. */
    var hiddenOn by mutableStateOf<String?>(null)
        private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null
    private val dir = File(ctx.cacheDir, "updates")
    private val downloader = ApkDownloader(client, dir)

    init { instanceOrNull = this }

    val isEnabled get() = enabled

    /** Launch: a check when one is due (12 h, or every launch while a mandatory update is pending). */
    fun checkIfDue() {
        if (!enabled) return
        val last = kv.get(KEY_LAST)?.toLongOrNull()
        val pending = (kv.get(KEY_MANDATORY)?.toIntOrNull() ?: 0) > currentCode
        if (UpdatePolicy.checkDue(now(), last, manual = false, mandatoryPending = pending)) check(manual = false)
    }

    /** "Check for updates" on the Languages screen. */
    fun checkNow() { if (enabled) check(manual = true) }

    private fun check(manual: Boolean) {
        if (job?.isActive == true) return
        job = scope.launch {
            state = UpdateState.Checking
            val r = withContext(Dispatchers.IO) { fetch() }
            kv.put(KEY_LAST, now().toString())
            state = when {
                r == null -> if (manual) UpdateState.Failed("Could not reach the update server.", null, false) else UpdateState.Idle
                !UpdatePolicy.isNewer(r, currentCode) -> { downloader.clean(null); kv.put(KEY_MANDATORY, null); if (manual) UpdateState.UpToDate else UpdateState.Idle }
                r.certSha256.isNotEmpty() && r.certSha256 != UpdatePolicy.RELEASE_CERT -> {
                    Log.w(TAG, "[update] manifest cert ${r.certSha256} is not the release cert; not offered")
                    if (manual) UpdateState.Failed("The published update is not signed by Chitram.", null, false) else UpdateState.Idle
                }
                else -> {
                    val must = UpdatePolicy.mandatory(r, currentCode)
                    kv.put(KEY_MANDATORY, if (must) r.minSupported.toString() else null)
                    snoozed = false; hiddenOn = null
                    downloader.clean(r)
                    UpdateState.Available(r, must)
                }
            }
            Log.i(TAG, "[update] check manual=$manual current=$currentCode -> ${state.javaClass.simpleName} ${r?.versionName.orEmpty()}")
        }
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
        if (job?.isActive == true) return
        job = scope.launch {
            state = UpdateState.Downloading(r, must, 0, r.size)
            val res = withContext(Dispatchers.IO) {
                downloader.download(r, progress = { d, t -> state = UpdateState.Downloading(r, must, d, t) })
            }
            if (res is ApkDownloader.Result.Failed) { state = UpdateState.Failed(res.why, r, must); return@launch }
            val apk = (res as ApkDownloader.Result.Done).file
            val verdict = withContext(Dispatchers.IO) {
                ApkCheck.verify(ApkInspector.archive(ctx, apk), r, ctx.packageName, ApkInspector.installedCode(ctx), ApkInspector.installedCerts(ctx))
            }
            if (verdict is ApkCheck.Result.Refused) {
                apk.delete()
                Log.w(TAG, "[update] refused ${r.versionName}: ${verdict.why}")
                state = UpdateState.Failed(verdict.why, r, must); return@launch
            }
            installVerified(r, must, apk)
        }
    }

    private fun installVerified(r: Release, must: Boolean, apk: File) {
        if (UpdateInstaller.canInstall(ctx) == false) {
            state = UpdateState.NeedsPermission(r, must, UpdateInstaller.permissionIntent(ctx) != null)
            return
        }
        state = UpdateState.Installing(r, must)
        try { UpdateInstaller.install(ctx, apk) } catch (e: Exception) {
            state = UpdateState.Failed("Install could not start: ${e.message ?: e.javaClass.simpleName}", r, must)
        }
    }

    /** "Open settings" in the permission step. */
    fun openPermissionSettings() {
        UpdateInstaller.permissionIntent(ctx)?.let { runCatching { ctx.startActivity(it) } }
    }

    /** Back from settings (MainActivity.onResume) or "Try again": install if now allowed. */
    fun resumeInstall(force: Boolean = false) {
        val s = state as? UpdateState.NeedsPermission ?: return
        if (!force && UpdateInstaller.canInstall(ctx) == false) return
        val apk = downloader.apkFile(s.release)
        if (!apk.isFile) { state = UpdateState.Available(s.release, s.mandatory); return }
        state = UpdateState.Installing(s.release, s.mandatory)
        try { UpdateInstaller.install(ctx, apk) } catch (e: Exception) {
            state = UpdateState.Failed("Install could not start: ${e.message ?: e.javaClass.simpleName}", s.release, s.mandatory)
        }
    }

    /** The installer answered with a failure, or the user cancelled it (null message). */
    fun installFailed(message: String?) {
        val r = state.release ?: return
        state = if (message == null) UpdateState.Available(r, state.mandatory) else UpdateState.Failed(message, r, state.mandatory)
    }

    /** Later: optional prompts only. */
    fun later() { if (!state.mandatory) snoozed = true }

    /** Back on TV over a mandatory prompt: hidden on this screen only. */
    fun hideOn(screenKey: String) { hiddenOn = screenKey }

    fun dismissResult() { if (state is UpdateState.UpToDate || (state is UpdateState.Failed && state.release == null)) state = UpdateState.Idle }

    /** Is the prompt drawn on [screenKey]? */
    fun promptVisible(playerOpen: Boolean, screenKey: String): Boolean = UpdatePolicy.showPrompt(
        playerOpen = playerOpen,
        available = state.release != null,
        mandatory = state.mandatory,
        snoozed = snoozed,
        hiddenOnThisScreen = hiddenOn == screenKey,
    )

    companion object {
        private const val TAG = "Chitram"
        const val KEY_LAST = "update.lastCheckMs"
        const val KEY_MANDATORY = "update.minSupported"
        const val PATH = "/api/app/latest"
        @Volatile var instanceOrNull: Updater? = null
            private set
    }
}

/** Copy for the prompt, shared by phone and TV. No em or en dashes. */
object UpdateText {
    fun title(r: Release) = "Update to ${r.versionName}"
    fun version(name: String) = "Version $name"
    const val MANDATORY = "This version is no longer supported. Update to keep watching."
    const val PERMISSION_PHONE = "Allow Chitram to install updates: open settings, turn on \"Allow from this source\", then come back."
    const val PERMISSION_TV = "Allow Chitram to install updates. On Fire TV: Settings > My Fire TV > Developer options > " +
        "Apps from Unknown Sources (or Install unknown apps > Chitram), turn it on, then press Try again."
    fun progress(done: Long, total: Long): String = "Downloading ${pct(done, total)}%"
    fun pct(done: Long, total: Long): Int = if (total <= 0) 0 else ((done * 100) / total).toInt().coerceIn(0, 100)
}

/** The prompt's buttons, in visual (and D-pad) order. Phone and TV draw the same list. */
enum class PromptAction(val label: String) {
    UPDATE("Update"), RETRY_DOWNLOAD("Try again"), OPEN_SETTINGS("Open settings"), RETRY_INSTALL("Try again"), LATER("Later");

    companion object {
        fun of(st: UpdateState): List<PromptAction> {
            val later = if (st.mandatory) emptyList() else listOf(LATER)
            return when (st) {
                is UpdateState.Available -> listOf(UPDATE) + later
                is UpdateState.Failed -> if (st.release == null) emptyList() else listOf(RETRY_DOWNLOAD) + later
                is UpdateState.NeedsPermission -> (if (st.canOpenSettings) listOf(OPEN_SETTINGS) else emptyList()) + RETRY_INSTALL + later
                // Downloading / Installing: no buttons; Back (optional prompts) still hides it.
                else -> emptyList()
            }
        }

        /** D-pad inside the prompt: Left/Right step and stop at the ends; it never leaks to the page behind. */
        fun step(index: Int, count: Int, right: Boolean): Int =
            if (count <= 0) 0 else (if (right) index + 1 else index - 1).coerceIn(0, count - 1)
    }
}

fun Updater.run(a: PromptAction) = when (a) {
    PromptAction.UPDATE, PromptAction.RETRY_DOWNLOAD -> update()
    PromptAction.OPEN_SETTINGS -> openPermissionSettings()
    PromptAction.RETRY_INSTALL -> resumeInstall(force = true)
    PromptAction.LATER -> later()
}
