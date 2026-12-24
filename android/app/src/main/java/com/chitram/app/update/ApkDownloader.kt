package com.chitram.app.update

import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

/**
 * Downloads a release into [dir] (the app cache), resumable: a partial
 * `.part` file is continued with `Range: bytes=<have>-`. A 200 to that range
 * starts over. The finished file is renamed only after its size and sha256
 * match, so a `.apk` in [dir] is always a verified one. Blocking: call off Main.
 */
class ApkDownloader(private val client: OkHttpClient, private val dir: File) {

    sealed interface Result {
        data class Done(val file: File) : Result
        data class Failed(val why: String) : Result
    }

    fun partFile(r: Release) = File(dir, "Chitram-${r.versionName}.apk.part")
    fun apkFile(r: Release) = File(dir, "Chitram-${r.versionName}.apk")

    /** [progress] gets (bytes so far, total). [cancelled] is polled per chunk. */
    fun download(r: Release, progress: (Long, Long) -> Unit = { _, _ -> }, cancelled: () -> Boolean = { false }): Result {
        dir.mkdirs()
        val done = apkFile(r)
        if (done.isFile && done.length() == r.size && sha256(done) == r.sha256) return Result.Done(done)
        done.delete()
        val part = partFile(r)
        if (part.length() > r.size) part.delete()
        val have = if (part.isFile) part.length() else 0L
        if (have < r.size) {
            val req = Request.Builder().url(r.url).apply { if (have > 0) header("Range", "bytes=$have-") }.build()
            try {
                client.newCall(req).execute().use { res ->
                    val append = when {
                        res.code == 206 && have > 0 -> true
                        res.code == 200 -> false
                        res.code == 416 && have > 0 -> { part.delete(); return Result.Failed("The download restarted. Try again.") }
                        else -> return Result.Failed("Download failed (HTTP ${res.code}).")
                    }
                    val body = res.body ?: return Result.Failed("Download failed (empty answer).")
                    var got = if (append) have else 0L
                    FileOutputStream(part, append).use { out ->
                        body.byteStream().use { inp ->
                            val buf = ByteArray(64 * 1024)
                            while (true) {
                                if (cancelled()) return Result.Failed("Download cancelled.")
                                val n = inp.read(buf)
                                if (n < 0) break
                                out.write(buf, 0, n)
                                got += n
                                if (got > r.size) { part.delete(); return Result.Failed("The download is larger than the release.") }
                                progress(got, r.size)
                            }
                        }
                    }
                }
            } catch (e: java.io.IOException) {
                // The .part is kept: the next try resumes from it.
                return Result.Failed(stopped(e))
            }
        }
        if (part.length() != r.size) return Result.Failed("Download incomplete. Try again to resume.")
        if (sha256(part) != r.sha256) { part.delete(); return Result.Failed("The download is damaged (sha256 mismatch).") }
        if (!part.renameTo(done)) return Result.Failed("Could not save the download.")
        return Result.Done(done)
    }

    /** Old downloads: every file in [dir] except the one for [keep]. */
    fun clean(keep: Release?) {
        dir.listFiles()?.forEach { f -> if (keep == null || (f.name != apkFile(keep).name && f.name != partFile(keep).name)) f.delete() }
    }

    companion object {
        /** Why a download stopped, in plain words. The .part is kept either way. */
        fun stopped(e: java.io.IOException): String = when {
            e is java.net.UnknownHostException || e is java.net.ConnectException || e is java.net.NoRouteToHostException ||
                e is java.net.SocketTimeoutException -> "No connection. Try again to resume."
            (e.message ?: "").contains("ENOSPC") || (e.message ?: "").contains("No space left", ignoreCase = true) ->
                "Not enough free space. Free some space and try again."
            else -> "Download stopped: ${e.message ?: e.javaClass.simpleName}. Try again to resume."
        }

        fun sha256(f: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            f.inputStream().use { inp ->
                val buf = ByteArray(64 * 1024)
                while (true) { val n = inp.read(buf); if (n < 0) break; md.update(buf, 0, n) }
            }
            return hex(md.digest())
        }

        fun sha256(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

        private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    }
}
