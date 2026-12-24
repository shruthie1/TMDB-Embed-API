package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.ui.common.SettingsModel
import com.chitram.app.ui.common.UpdateTap
import com.chitram.app.update.ApkCheck
import com.chitram.app.update.ApkDownloader
import com.chitram.app.update.BarModel
import com.chitram.app.update.PromptAction
import com.chitram.app.update.Release
import com.chitram.app.update.UpdateBar
import com.chitram.app.update.UpdateBarFocus
import com.chitram.app.update.UpdateBarFocus.Key
import com.chitram.app.update.UpdateBarFocus.Move
import com.chitram.app.update.UpdatePolicy
import com.chitram.app.update.UpdatePort
import com.chitram.app.update.UpdateState
import com.chitram.app.update.Updater
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * The update bar (update/UpdateBar.kt) and the Updater rules behind it:
 * cooldown with a wrong clock, the known release at the next start, dismiss,
 * every bar state and its text, the Android install steps through a fake
 * UpdatePort, and the TV focus rules.
 */
class UpdateBarTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var server: MockWebServer
    private val client = OkHttpClient()
    private val H = 3_600_000L
    private val DAY = 24 * H
    private val T0 = 1_766_000_000_000L
    private val CERT = UpdatePolicy.RELEASE_CERT
    private val apkBytes = ByteArray(50_000) { (it * 17 % 253).toByte() }

    @Before fun up() { server = MockWebServer(); server.start() }
    @After fun down() { server.shutdown() }

    private fun rel(code: Int = 111, name: String = "1.2.98", min: Int = 0, url: String = "https://h.test/a.apk") =
        Release(code, name, ApkDownloader.sha256(apkBytes), apkBytes.size.toLong(), url, min, "", CERT)

    private fun manifestBody(code: Int = 111, name: String = "1.2.98", min: Int = 0, url: String = "https://h.test/a.apk") =
        """{"versionCode":$code,"versionName":"$name","sha256":"${ApkDownloader.sha256(apkBytes)}","size":${apkBytes.size},"url":"$url","minSupported":$min,"notes":"","certSha256":"$CERT"}"""

    private class FakePort : UpdatePort {
        var allowed: Boolean? = true
        var settings = true
        var installs = mutableListOf<File>()
        var verdict: ApkCheck.Result = ApkCheck.Result.Ok
        var opened = 0
        override fun canInstall() = allowed
        override fun canOpenSettings() = settings
        override fun openSettings() { opened++ }
        override fun install(apk: File) { installs += apk }
        override fun verify(apk: File, r: Release) = verdict
    }

    private fun ctx(dir: File) = object : android.content.ContextWrapper(null) { override fun getCacheDir() = dir }

    private fun updater(
        kv: MemoryKeyValue, clock: () -> Long, port: FakePort = FakePort(), code: Int = 110,
        cache: File = tmp.newFolder(), free: Long = Long.MAX_VALUE / 4,
    ) = Updater(ctx(cache), client, kv, server.url("/api/app/latest").toString(), code, "1.2.97", enabled = true,
        now = clock, port = port, freeBytes = { free })

    private fun waitFor(what: String, ms: Long = 5000, cond: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (!cond()) { if (System.currentTimeMillis() > end) throw AssertionError("timed out: $what"); Thread.sleep(10) }
    }

    /** Waits until a launched check has written its stamp and its job has ended (state written too). */
    private fun checked(u: Updater, kv: MemoryKeyValue, before: String?) =
        waitFor("check finished") { kv.get(Updater.KEY_LAST) != before && !u.checking }

    // ---- cooldown ----------------------------------------------------------

    @Test fun cooldownAfterSuccessAndAfterFailure() {
        assertTrue(UpdatePolicy.checkDue(T0, null, manual = false, mandatoryPending = false))
        assertFalse(UpdatePolicy.checkDue(T0 + 6 * H - 1, T0, false, false, lastOk = true))
        assertTrue(UpdatePolicy.checkDue(T0 + 6 * H, T0, false, false, lastOk = true))
        assertFalse(UpdatePolicy.checkDue(T0 + 30 * 60_000 - 1, T0, false, false, lastOk = false))
        assertTrue(UpdatePolicy.checkDue(T0 + 30 * 60_000, T0, false, false, lastOk = false))
        assertTrue("manual ignores the cooldown", UpdatePolicy.checkDue(T0 + 1, T0, manual = true, mandatoryPending = false))
    }

    @Test fun clockBackNeverBlocksAndClockForwardChecks() {
        // Fire TV booted 17 days in the past: the stored check time is in its future.
        assertTrue(UpdatePolicy.checkDue(T0 - 17 * DAY, T0, false, false))
        assertTrue(UpdatePolicy.checkDue(T0 - 1, T0, false, false, lastOk = false))
        // Clock jumps forward (NTP fixed a clock that was behind): due.
        assertTrue(UpdatePolicy.checkDue(T0 + 17 * DAY, T0, false, false))
    }

    @Test fun storedFutureCheckTimeDoesNotBlockTheUpdater() {
        var now = T0 - 17 * DAY
        val kv = MemoryKeyValue().apply { put(Updater.KEY_LAST, T0.toString()); put(Updater.KEY_LAST_OK, "true") }
        server.enqueue(MockResponse().setBody(manifestBody()))
        val u = updater(kv, { now })
        u.checkIfDue(); checked(u, kv, T0.toString())
        assertEquals(1, server.requestCount)
        assertTrue(u.state is UpdateState.Available)
        assertEquals("the new stamp is the device's own clock", now.toString(), kv.get(Updater.KEY_LAST))
        // A foreground return 1 h later on the same wrong clock: inside the cooldown.
        now += H; u.onForeground(); Thread.sleep(150)
        assertEquals(1, server.requestCount)
    }

    @Test fun foregroundReturnChecksOnlyAfterTheCooldown() {
        var now = T0
        val kv = MemoryKeyValue()
        repeat(2) { server.enqueue(MockResponse().setBody(manifestBody())) }
        val u = updater(kv, { now })
        u.checkIfDue(coldStart = true); checked(u, kv, null)
        val first = kv.get(Updater.KEY_LAST)
        now += 5 * H; u.onForeground(); Thread.sleep(150)
        assertEquals("inside 6 h: no request", 1, server.requestCount)
        now += H; u.onForeground(); checked(u, kv, first)
        assertEquals(2, server.requestCount)
    }

    @Test fun failedCheckRetriesAfter30MinutesAndKeepsTheKnownBar() {
        var now = T0
        val kv = MemoryKeyValue().apply { put(Updater.KEY_KNOWN, manifestBody()) }
        server.enqueue(MockResponse().setResponseCode(503))
        server.enqueue(MockResponse().setResponseCode(503))
        val u = updater(kv, { now })
        assertTrue("known release shows before any network", u.promptVisible(false))
        u.checkIfDue(); checked(u, kv, null)
        assertEquals("false", kv.get(Updater.KEY_LAST_OK))
        assertTrue("a failed check keeps the bar", u.state is UpdateState.Available)
        val stamp = kv.get(Updater.KEY_LAST)
        now += 29 * 60_000; u.onForeground(); Thread.sleep(150)
        assertEquals(1, server.requestCount)
        now += 60_000; u.onForeground(); checked(u, kv, stamp)
        assertEquals(2, server.requestCount)
        assertTrue(u.promptVisible(false))
    }

    // ---- known release at the next start, installed version clears it ------

    @Test fun knownReleaseShowsAtNextStartWithoutNetwork() {
        val kv = MemoryKeyValue()
        server.enqueue(MockResponse().setBody(manifestBody()))
        val a = updater(kv, { T0 })
        a.checkIfDue(); checked(a, kv, null)
        val b = updater(kv, { T0 + H }) // next start, inside the cooldown, no request made
        assertEquals(1, server.requestCount)
        assertEquals(UpdateState.Available(rel(), false), b.state)
        assertTrue(b.promptVisible(false))
        assertTrue(SettingsModel.hasUpdate(b.state))
    }

    @Test fun installedVersionOrNewerClearsTheBar() {
        for (installed in listOf(111, 112)) {
            val kv = MemoryKeyValue().apply { put(Updater.KEY_KNOWN, manifestBody(code = 111)) }
            val u = updater(kv, { T0 }, code = installed)
            assertEquals(UpdateState.Idle, u.state)
            assertFalse(u.promptVisible(false))
            assertNull("forgotten", kv.get(Updater.KEY_KNOWN))
        }
    }

    @Test fun downgradeIsNeverOffered() {
        val kv = MemoryKeyValue()
        server.enqueue(MockResponse().setBody(manifestBody(code = 109, name = "1.2.96")))
        val u = updater(kv, { T0 })
        u.checkIfDue(); checked(u, kv, null)
        assertEquals(UpdateState.Idle, u.state)
        assertNull(kv.get(Updater.KEY_KNOWN))
        assertFalse(u.promptVisible(false))
    }

    @Test fun badCertInKnownReleaseIsNotOffered() {
        val kv = MemoryKeyValue().apply { put(Updater.KEY_KNOWN, manifestBody().replace(CERT, "a".repeat(64))) }
        assertEquals(UpdateState.Idle, updater(kv, { T0 }).state)
    }

    // ---- dismiss -----------------------------------------------------------

    @Test fun dismissHidesThatVersionFor24Hours() {
        var now = T0
        val kv = MemoryKeyValue().apply { put(Updater.KEY_KNOWN, manifestBody()) }
        val u = updater(kv, { now })
        u.dismiss()
        assertFalse(u.promptVisible(false))
        assertTrue("Settings still shows it", SettingsModel.hasUpdate(u.state))
        assertEquals("Version 1.2.98 available", SettingsModel.updateValue(u.state))
        // Survives a restart.
        assertFalse(updater(kv, { now + H }).promptVisible(false))
        now += DAY - 1; assertFalse(u.promptVisible(false))
        now += 1; assertTrue("back after 24 h", u.promptVisible(false))
    }

    @Test fun dismissIsPerVersionAndClockBackShowsIt() {
        assertTrue(UpdatePolicy.dismissed(111, 111, T0, T0 + H, mandatory = false))
        assertFalse("a newer version shows", UpdatePolicy.dismissed(112, 111, T0, T0 + H, mandatory = false))
        assertFalse("clock moved back: expired", UpdatePolicy.dismissed(111, 111, T0, T0 - 17 * DAY, mandatory = false))
        assertFalse("mandatory is never dismissed", UpdatePolicy.dismissed(111, 111, T0, T0 + H, mandatory = true))
        assertFalse(UpdatePolicy.dismissed(111, null, null, T0, mandatory = false))
    }

    @Test fun mandatoryBarHasNoDismiss() {
        val kv = MemoryKeyValue().apply { put(Updater.KEY_KNOWN, manifestBody(min = 111)) }
        val u = updater(kv, { T0 })
        assertTrue(u.state is UpdateState.Available && (u.state as UpdateState.Available).mandatory)
        u.dismiss()
        assertTrue(u.promptVisible(false))
        assertFalse(UpdateBar.model(u.state, isTv = false)!!.dismissible)
        assertFalse("never over the player", u.promptVisible(true))
    }

    @Test fun updateAfterDismissClearsIt() {
        val port = FakePort()
        val (u, r) = holding(port)
        u.dismiss()
        assertFalse(u.promptVisible(false))
        downloaded(u, r) // Update pressed from Settings
        assertTrue("the bar follows the update again", u.promptVisible(false))
    }

    // ---- install steps through the fake port --------------------------------

    /** An Updater holding [r] (served by MockWebServer over http) as Available. */
    private fun holding(port: FakePort, clock: () -> Long = { T0 }, cache: File = tmp.newFolder(), free: Long = Long.MAX_VALUE / 4): Pair<Updater, Release> {
        val r = rel(url = server.url("/a.apk").toString())
        val kv = MemoryKeyValue()
        // A real check offers the release; withHttpRelease then points it at the test server.
        server.enqueue(MockResponse().setBody(manifestBody(url = "https://h.test/a.apk")))
        val u = updater(kv, clock, port, cache = cache, free = free)
        u.checkIfDue(); checked(u, kv, null)
        return u to r
    }

    private fun withHttpRelease(u: Updater, r: Release) {
        // The manifest parser refuses http, and MockWebServer is http: put the test
        // server's release into the state directly (reflection on the Compose state field).
        val f = Updater::class.java.getDeclaredField("state\$delegate").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        (f.get(u) as androidx.compose.runtime.MutableState<UpdateState>).value = UpdateState.Available(r, false)
    }

    private fun downloaded(u: Updater, r: Release) {
        server.enqueue(MockResponse().setBody(Buffer().write(apkBytes)))
        withHttpRelease(u, r)
        u.update()
        waitFor("download done") { u.state !is UpdateState.Available && u.state !is UpdateState.Downloading }
    }

    @Test fun updateInstallsOnlyAfterThePress() {
        val port = FakePort()
        val (u, r) = holding(port)
        assertEquals("a check never installs", 0, port.installs.size)
        downloaded(u, r)
        assertTrue(u.state is UpdateState.Installing)
        assertEquals(1, port.installs.size)
    }

    @Test fun downloadFinishingDuringPlaybackWaitsAsReady() {
        val port = FakePort()
        val (u, r) = holding(port)
        u.playerOpen = true
        downloaded(u, r)
        assertEquals(UpdateState.Ready(r, false), u.state)
        assertEquals("never during playback", 0, port.installs.size)
        assertFalse("no bar over the player", u.promptVisible(true))
        u.playerOpen = false
        u.onForeground()
        assertEquals("a return to the foreground does not press Install", 0, port.installs.size)
        u.install()
        assertEquals(1, port.installs.size)
    }

    @Test fun downloadFinishingInTheBackgroundWaitsAsReady() {
        val port = FakePort()
        val (u, r) = holding(port)
        u.onBackground()
        downloaded(u, r)
        assertTrue(u.state is UpdateState.Ready)
        assertEquals(0, port.installs.size)
    }

    @Test fun permissionMissingThenGrantedInSettings() {
        val port = FakePort().apply { allowed = false }
        val (u, r) = holding(port)
        downloaded(u, r)
        assertEquals(UpdateState.NeedsPermission(r, false, true), u.state)
        u.openPermissionSettings(); assertEquals(1, port.opened)
        u.onBackground()
        u.onForeground() // back from settings, still off
        assertTrue(u.state is UpdateState.NeedsPermission)
        assertEquals(0, port.installs.size)
        port.allowed = true
        u.onBackground(); u.onForeground()
        assertTrue(u.state is UpdateState.Installing)
        assertEquals(1, port.installs.size)
    }

    @Test fun permissionGrantedButPlayerOpenWaits() {
        val port = FakePort().apply { allowed = false }
        val (u, r) = holding(port)
        downloaded(u, r)
        port.allowed = true
        u.playerOpen = true
        u.resumeInstall()
        assertEquals(0, port.installs.size)
    }

    @Test fun installerCancelledGoesBackToReady() {
        val port = FakePort()
        val (u, r) = holding(port)
        downloaded(u, r)
        u.installFailed(null) // PackageInstaller STATUS_FAILURE_ABORTED
        assertEquals(UpdateState.Ready(r, false), u.state)
        u.install()
        assertTrue(u.state is UpdateState.Installing)
        // The install intent path reports nothing: coming back to the app means it closed.
        u.onBackground(); u.onForeground()
        assertEquals(UpdateState.Ready(r, false), u.state)
        u.installFailed("INSTALL_FAILED_INSUFFICIENT_STORAGE")
        assertEquals(UpdateState.Failed("INSTALL_FAILED_INSUFFICIENT_STORAGE", r, false), u.state)
    }

    @Test fun hashMismatchFailsAndNeverInstalls() {
        val port = FakePort()
        val (u, r) = holding(port)
        val bad = apkBytes.copyOf().also { it[3] = (it[3] + 1).toByte() }
        server.enqueue(MockResponse().setBody(Buffer().write(bad)))
        withHttpRelease(u, r)
        u.update()
        waitFor("failed") { u.state is UpdateState.Failed }
        assertTrue((u.state as UpdateState.Failed).message.contains("sha256"))
        assertEquals(0, port.installs.size)
        assertEquals(listOf(PromptAction.RETRY_DOWNLOAD), UpdateBar.model(u.state, false)!!.actions)
    }

    @Test fun refusedSignatureNeverInstalls() {
        val port = FakePort().apply { verdict = ApkCheck.Result.Refused("The download is not newer than this version.") }
        val (u, r) = holding(port)
        downloaded(u, r)
        assertEquals(UpdateState.Failed("The download is not newer than this version.", r, false), u.state)
        assertEquals(0, port.installs.size)
    }

    @Test fun lowStorageFailsBeforeDownloading() {
        val port = FakePort()
        val (u, r) = holding(port, free = 1024)
        val before = server.requestCount
        withHttpRelease(u, r)
        u.update()
        waitFor("failed") { u.state is UpdateState.Failed }
        assertTrue((u.state as UpdateState.Failed).message.startsWith("Not enough free space. Free "))
        assertEquals("no download started", before, server.requestCount)
        assertTrue(UpdatePolicy.enoughSpace(2 * 50_000L + UpdatePolicy.SPACE_MARGIN, 50_000, 0))
        assertFalse(UpdatePolicy.enoughSpace(2 * 50_000L + UpdatePolicy.SPACE_MARGIN - 1, 50_000, 0))
        assertTrue("a half-done download needs less", UpdatePolicy.enoughSpace(75_000L + UpdatePolicy.SPACE_MARGIN, 50_000, 25_000))
    }

    @Test fun noNetworkMessageIsPlain() {
        assertEquals("No connection. Try again to resume.", ApkDownloader.stopped(java.net.UnknownHostException("github.com")))
        assertEquals("No connection. Try again to resume.", ApkDownloader.stopped(java.net.SocketTimeoutException("timeout")))
        assertEquals("Not enough free space. Free some space and try again.", ApkDownloader.stopped(java.io.IOException("write failed: ENOSPC (No space left on device)")))
    }

    @Test fun processKilledDuringDownloadResumesFromThePart() {
        val cache = tmp.newFolder()
        val port = FakePort()
        val (u1, r) = holding(port, cache = cache)
        // The .part a killed process left behind.
        File(cache, "updates").mkdirs()
        ApkDownloader(client, File(cache, "updates")).partFile(r).writeBytes(apkBytes.copyOfRange(0, 20_000))
        // Next start: the bar is back from storage with no network.
        val kv = MemoryKeyValue().apply { put(Updater.KEY_KNOWN, manifestBody()) }
        val u2 = updater(kv, { T0 }, port, cache = cache)
        assertTrue(u2.state is UpdateState.Available)
        server.enqueue(MockResponse().setResponseCode(206).setBody(Buffer().write(apkBytes.copyOfRange(20_000, apkBytes.size))))
        withHttpRelease(u2, r)
        val seen = server.requestCount
        u2.update()
        waitFor("installed") { u2.state is UpdateState.Installing }
        repeat(seen) { server.takeRequest() }
        assertEquals("bytes=20000-", server.takeRequest().getHeader("Range"))
        assertEquals(1, port.installs.size)
        assertTrue(u1.state is UpdateState.Available)
    }

    /** Slows one key's write, so a check is still running when Update is pressed. */
    private class SlowKv(private val slowKey: String, private val ms: Long) : com.chitram.app.data.KeyValue {
        val map = java.util.concurrent.ConcurrentHashMap<String, String>()
        override fun get(key: String) = map[key]
        override fun put(key: String, value: String?) { if (key == slowKey) Thread.sleep(ms); if (value == null) map.remove(key) else map[key] = value }
    }

    @Test fun aCheckFinishingAfterUpdateNeverOverwritesTheDownload() {
        val port = FakePort()
        val kv = SlowKv(Updater.KEY_KNOWN, 400)
        server.enqueue(MockResponse().setBody(manifestBody()))
        server.enqueue(MockResponse().setBody(Buffer().write(apkBytes)))
        val u = Updater(ctx(tmp.newFolder()), client, kv, server.url("/api/app/latest").toString(), 110, "1.2.97", enabled = true,
            now = { T0 }, port = port, freeBytes = { Long.MAX_VALUE / 4 })
        u.checkIfDue()
        // The check has its answer and is inside the slow write when the viewer presses Update.
        waitFor("manifest answered") { kv.get(Updater.KEY_LAST_OK) != null }
        val r = rel(url = server.url("/a.apk").toString())
        withHttpRelease(u, r)
        u.update()
        waitFor("check done") { !u.checking }
        waitFor("download done") { u.state !is UpdateState.Available && u.state !is UpdateState.Downloading }
        assertTrue("installer opened, not sent back to Update: ${u.state}", u.state is UpdateState.Installing)
        assertEquals(1, port.installs.size)
    }

    // ---- bar states and text -----------------------------------------------

    @Test fun everyBarStateHasItsText() {
        val r = rel()
        fun m(st: UpdateState, tv: Boolean = false) = UpdateBar.model(st, tv)
        assertEquals(BarModel("Chitram 1.2.98 is available", null, listOf(PromptAction.UPDATE), true, null), m(UpdateState.Available(r, false)))
        assertEquals(BarModel("Update to 1.2.98 to keep watching", "This version is no longer supported.", listOf(PromptAction.UPDATE), false, null), m(UpdateState.Available(r, true)))
        assertEquals(BarModel("Downloading 1.2.98", "42%", emptyList(), true, 0.42f), m(UpdateState.Downloading(r, false, 42, 100)))
        assertEquals(BarModel("Chitram 1.2.98 is ready to install", null, listOf(PromptAction.INSTALL), true, null), m(UpdateState.Ready(r, false)))
        assertEquals(BarModel("Opening the installer", null, emptyList(), false, null), m(UpdateState.Installing(r, false)))
        assertEquals(BarModel("Allow Chitram to install updates", UpdateBar.PHONE_PERMISSION, listOf(PromptAction.OPEN_SETTINGS, PromptAction.RETRY_INSTALL), true, null), m(UpdateState.NeedsPermission(r, false, true)))
        assertEquals(BarModel("Allow Chitram to install updates", UpdateBar.TV_PERMISSION_PATH, listOf(PromptAction.RETRY_INSTALL), true, null), m(UpdateState.NeedsPermission(r, false, false), tv = true))
        assertEquals(BarModel("Update did not finish", "No connection. Try again to resume.", listOf(PromptAction.RETRY_DOWNLOAD), true, null), m(UpdateState.Failed("No connection. Try again to resume.", r, false)))
        assertFalse("mandatory download cannot be dismissed", m(UpdateState.Downloading(r, true, 1, 2))!!.dismissible)
        for (st in listOf(UpdateState.Idle, UpdateState.Checking, UpdateState.UpToDate, UpdateState.Failed("Could not reach the update server.", null, false)))
            assertNull("no bar for $st", m(st))
    }

    @Test fun copyHasNoDashesOrExclamations() {
        val r = rel()
        val all = listOf(UpdateState.Available(r, false), UpdateState.Available(r, true), UpdateState.Downloading(r, false, 1, 2),
            UpdateState.Ready(r, false), UpdateState.Installing(r, false), UpdateState.NeedsPermission(r, false, true),
            UpdateState.Failed("x", r, false)).flatMap { st -> listOf(true, false).mapNotNull { UpdateBar.model(st, it) } }
        val text = all.flatMap { listOfNotNull(it.title, it.detail) + it.actions.map { a -> a.label } } + com.chitram.app.update.UpdateText.DISMISS +
            com.chitram.app.update.UpdateText.noSpace(5_000_000)
        for (t in text) {
            assertFalse(t, t.contains('\u2014') || t.contains('\u2013') || t.contains('!'))
        }
    }

    @Test fun settingsRowCoversReady() {
        val r = rel()
        assertEquals("Ready to install", SettingsModel.updateValue(UpdateState.Ready(r, false)))
        assertEquals(UpdateTap.Act(PromptAction.INSTALL), SettingsModel.updateTap(UpdateState.Ready(r, false)))
        assertEquals("Check for updates ignores the cooldown", UpdateTap.Check, SettingsModel.updateTap(UpdateState.Idle))
    }

    @Test fun manualCheckIgnoresCooldown() {
        val kv = MemoryKeyValue().apply { put(Updater.KEY_LAST, T0.toString()); put(Updater.KEY_LAST_OK, "true") }
        server.enqueue(MockResponse().setBody(manifestBody()))
        val u = updater(kv, { T0 + 60_000 })
        u.checkIfDue(); Thread.sleep(150)
        assertEquals(0, server.requestCount)
        u.checkNow(); checked(u, kv, T0.toString())
        assertEquals(1, server.requestCount)
    }

    // ---- version compare ---------------------------------------------------

    @Test fun versionCompare() {
        assertTrue(UpdatePolicy.compareVersionNames("1.2.100", "1.2.98") > 0)
        assertTrue(UpdatePolicy.compareVersionNames("1.2.98", "1.3.0") < 0)
        assertTrue(UpdatePolicy.isNewer(rel(code = 111), 110))
        assertFalse(UpdatePolicy.isNewer(rel(code = 110), 110))
        assertFalse(UpdatePolicy.offerable(rel(code = 109), 110))
    }

    // ---- TV focus rules ----------------------------------------------------

    @Test fun barNeverTakesFocusOnShowOrChange() {
        assertFalse(UpdateBarFocus.FOCUS_ON_SHOW)
        assertEquals("not in the bar: a state change moves nothing", Move.Stay, UpdateBarFocus.afterChange(holding = false, index = 0, stops = 2))
    }

    @Test fun upFromTheTopRowEntersTheBar() {
        assertTrue(UpdateBarFocus.upToBar(barShown = true, pageHasFocus = true, focusMoved = false))
        assertFalse("Up inside the page moves as before", UpdateBarFocus.upToBar(true, true, focusMoved = true))
        assertFalse("no bar", UpdateBarFocus.upToBar(false, true, false))
        assertFalse("focus on the rail, not the page", UpdateBarFocus.upToBar(true, false, false))
    }

    @Test fun keysInsideTheBar() {
        // Available optional: Update, Dismiss.
        val stops = UpdateBar.model(UpdateState.Available(rel(), false), true)!!.stops
        assertEquals(2, stops)
        assertEquals(Move.To(1), UpdateBarFocus.onKey(Key.RIGHT, 0, stops))
        assertEquals("stops at the right end", Move.To(1), UpdateBarFocus.onKey(Key.RIGHT, 1, stops))
        assertEquals("stops at the left end", Move.To(0), UpdateBarFocus.onKey(Key.LEFT, 0, stops))
        assertEquals("nothing above the bar", Move.Stay, UpdateBarFocus.onKey(Key.UP, 0, stops))
        assertEquals(Move.Page, UpdateBarFocus.onKey(Key.DOWN, 1, stops))
        assertEquals(Move.Page, UpdateBarFocus.onKey(Key.BACK, 0, stops))
        assertEquals(Move.Pass, UpdateBarFocus.onKey(Key.OTHER, 0, stops))
    }

    /**
     * Every way into the bar saves the page item first, so Down or Back returns
     * to it. Compose's own Up search can move focus into the bar during the Up
     * key-down, before any key-up code runs: the save must happen on key-down,
     * ahead of the page and the focus search. Source guard: no Compose UI test
     * runtime on this JVM classpath.
     */
    @Test fun tvSavesThePageItemOnUpKeyDownBeforeFocusCanMove() {
        val src = listOf(File("src/main/java/com/chitram/app/ui/tv/TvApp.kt"), File("app/src/main/java/com/chitram/app/ui/tv/TvApp.kt")).first { it.exists() }.readText()
        val up = src.indexOf("e.key == Key.DirectionUp && barModel != null")
        assertTrue("TvApp handles Up for the bar in the page's preview handler", up > 0)
        val branch = src.substring(up, src.indexOf("} else if (rail && s != Screen.Search && e.key == Key.Back)", up))
        val keyDown = branch.substring(branch.indexOf("KeyEventType.KeyDown"), branch.indexOf("KeyEventType.KeyUp"))
        assertTrue("saveFocusedChild on Up key-down: $keyDown", keyDown.contains("content.saveFocusedChild()"))
        assertTrue("key-down is not consumed: the page and the focus search still get Up", keyDown.contains("false"))
        // The way back uses what was saved.
        assertTrue(src.contains("content.restoreFocusedChild()"))
    }

    @Test fun focusAfterTheButtonsChange() {
        // Update pressed: Available (Update, Dismiss) -> Downloading (Dismiss): stays in the bar.
        val dl = UpdateBar.model(UpdateState.Downloading(rel(), false, 1, 2), true)!!.stops
        assertEquals(Move.To(0), UpdateBarFocus.afterChange(holding = true, index = 0, stops = dl))
        // Mandatory download or installer opening: no buttons, back to the page.
        val none = UpdateBar.model(UpdateState.Installing(rel(), false), true)!!.stops
        assertEquals(Move.Page, UpdateBarFocus.afterChange(holding = true, index = 0, stops = none))
        assertEquals(Move.To(0), UpdateBarFocus.afterChange(holding = true, index = 1, stops = 1))
    }
}
