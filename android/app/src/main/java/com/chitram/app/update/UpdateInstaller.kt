package com.chitram.app.update

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import java.io.File

private const val TAG = "Chitram"

/** Signing facts from PackageManager, for ApkCheck. Works on API 25 (GET_SIGNATURES) and 28+ (signingInfo). */
object ApkInspector {
    @Suppress("DEPRECATION")
    private fun certsOf(info: PackageInfo?): Set<String> {
        if (info == null) return emptySet()
        val sigs = if (Build.VERSION.SDK_INT >= 28) {
            val si = info.signingInfo
            when {
                si == null -> info.signatures
                si.hasMultipleSigners() -> si.apkContentsSigners
                else -> si.signingCertificateHistory?.takeLast(1)?.toTypedArray() ?: si.apkContentsSigners
            }
        } else info.signatures
        return sigs.orEmpty().map { ApkDownloader.sha256(it.toByteArray()) }.toSet()
    }

    @Suppress("DEPRECATION")
    private fun flags(): Int = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

    fun installedCerts(ctx: Context): Set<String> =
        runCatching { certsOf(ctx.packageManager.getPackageInfo(ctx.packageName, flags())) }.getOrDefault(emptySet())

    @Suppress("DEPRECATION")
    fun installedCode(ctx: Context): Long = runCatching {
        val p = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) p.longVersionCode else p.versionCode.toLong()
    }.getOrDefault(0L)

    @Suppress("DEPRECATION")
    fun archive(ctx: Context, apk: File): ArchiveFacts? = runCatching {
        val pm = ctx.packageManager
        var info = pm.getPackageArchiveInfo(apk.absolutePath, flags())
        // Some 28+ builds leave signingInfo empty for an archive: ask the old way too.
        if (Build.VERSION.SDK_INT >= 28 && info != null && certsOf(info).isEmpty()) {
            info = pm.getPackageArchiveInfo(apk.absolutePath, PackageManager.GET_SIGNATURES) ?: info
        }
        info?.let { ArchiveFacts(it.packageName, if (Build.VERSION.SDK_INT >= 28) it.longVersionCode else it.versionCode.toLong(), certsOf(it)) }
    }.getOrNull()
}

/**
 * Hands a verified APK to Android. API 26+: a PackageInstaller session, the
 * system asks the user to confirm. API 25 (Fire OS 6): ACTION_INSTALL_PACKAGE
 * on a FileProvider uri, the path sideload apps use there. A session that
 * throws on 26+ falls back to the same intent.
 */
object UpdateInstaller {
    const val ACTION_STATUS = "com.chitram.app.update.INSTALL_STATUS"

    /** May this app install packages now? null = unknown (API 25 global toggle not readable). */
    @Suppress("DEPRECATION")
    fun canInstall(ctx: Context): Boolean? = if (Build.VERSION.SDK_INT >= 26) ctx.packageManager.canRequestPackageInstalls()
    else runCatching { Settings.Secure.getInt(ctx.contentResolver, Settings.Secure.INSTALL_NON_MARKET_APPS) == 1 }.getOrNull()

    /** The settings screen that grants it, if this device has one. */
    @Suppress("DEPRECATION")
    fun permissionIntent(ctx: Context): Intent? {
        val i = if (Build.VERSION.SDK_INT >= 26) Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
        else Intent(Settings.ACTION_SECURITY_SETTINGS)
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return i.takeIf { it.resolveActivity(ctx.packageManager) != null }
    }

    fun install(ctx: Context, apk: File) {
        if (Build.VERSION.SDK_INT >= 26) {
            try { session(ctx, apk); return } catch (e: Exception) {
                Log.w(TAG, "[update] session install failed (${e.javaClass.simpleName}: ${e.message}); using the install intent")
            }
        }
        intent(ctx, apk)
    }

    private fun session(ctx: Context, apk: File) {
        val pi = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(ctx.packageName)
            setSize(apk.length())
        }
        val id = pi.createSession(params)
        pi.openSession(id).use { s ->
            apk.inputStream().use { inp -> s.openWrite("base.apk", 0, apk.length()).use { out -> inp.copyTo(out); s.fsync(out) } }
            val status = Intent(ACTION_STATUS).setComponent(ComponentName(ctx, InstallStatusReceiver::class.java))
            var f = PendingIntent.FLAG_UPDATE_CURRENT
            if (Build.VERSION.SDK_INT >= 31) f = f or PendingIntent.FLAG_MUTABLE
            s.commit(PendingIntent.getBroadcast(ctx, id, status, f).intentSender)
        }
        Log.i(TAG, "[update] session $id committed (${apk.length()} B)")
    }

    @Suppress("DEPRECATION")
    private fun intent(ctx: Context, apk: File) {
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.updates", apk)
        val i = Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, false)
        ctx.startActivity(i)
        Log.i(TAG, "[update] install intent sent (${apk.length()} B)")
    }
}

/** PackageInstaller session results: shows the system confirm screen, reports failures to the Updater. */
class InstallStatusReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        Log.i(TAG, "[update] install status $status ${msg.orEmpty()}")
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                if (confirm != null) ctx.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> Unit // the process is replaced; nothing to do
            else -> Updater.instanceOrNull?.installFailed(
                if (status == PackageInstaller.STATUS_FAILURE_ABORTED) null else (msg ?: "Install failed ($status)."))
        }
    }
}

/**
 * Fire TV only: after this app replaces itself, the Amazon Appstore deletes
 * its sideloaded icon record (android/branding/firetv-packaging.md). The same
 * two broadcasts android/install-apk.py sends over adb are sent here, from the
 * app, a few seconds after MY_PACKAGE_REPLACED. Whether the Appstore accepts
 * them from an app (not the shell) is UNVERIFIED on a device; a refused
 * broadcast is dropped by Android with no effect, so this is never worse than
 * not sending it. No root, no Appstore force-stop.
 */
class PackageReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (!FireTvIconRepair.applies(Build.MANUFACTURER, Build.MODEL)) return
        val pending = goAsync()
        val app = ctx.applicationContext
        Thread {
            try {
                Thread.sleep(FireTvIconRepair.DELAY_MS)
                FireTvIconRepair.send(app)
            } catch (e: Exception) {
                Log.w(TAG, "[update] Fire TV icon repair: ${e.message}")
            } finally { pending.finish() }
        }.start()
    }
}

object FireTvIconRepair {
    const val APPSTORE = "com.amazon.venezia"
    const val RECEIVER = "com.amazon.mas.client.apps.AppManagerBroadcastReceiver"
    /** Lets the Appstore finish its own PACKAGE_REPLACED handling first (it deletes the record). */
    const val DELAY_MS = 4_000L
    /** Same order as install-apk.py: drop the stale row, then insert it with a fresh icon. */
    val ACTIONS = listOf("com.amazon.tv.action.PACKAGE_REMOVED", "com.amazon.tv.action.PACKAGE_ADDED")

    /** install-apk.py's rule: maker Amazon, model AFT*. */
    fun applies(maker: String?, model: String?): Boolean =
        maker.equals("Amazon", ignoreCase = true) && model.orEmpty().startsWith("AFT")

    fun send(ctx: Context) {
        val installed = runCatching { ctx.packageManager.getPackageInfo(APPSTORE, 0); true }.getOrDefault(false)
        if (!installed) return
        for (a in ACTIONS) {
            ctx.sendBroadcast(Intent(a).setData(Uri.parse("package:${ctx.packageName}")).setComponent(ComponentName(APPSTORE, RECEIVER)))
        }
        Log.i(TAG, "[update] Fire TV icon repair broadcasts sent")
    }
}
