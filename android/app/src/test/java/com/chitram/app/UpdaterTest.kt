package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.update.ApkCheck
import com.chitram.app.update.ApkDownloader
import com.chitram.app.update.ArchiveFacts
import com.chitram.app.update.FireTvIconRepair
import com.chitram.app.update.PromptAction
import com.chitram.app.update.Release
import com.chitram.app.update.UpdatePolicy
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

/** In-app updates (update/): version compare, throttle, playback rule, minSupported, sha256, cert check, resumable download. */
class UpdaterTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var server: MockWebServer
    private val client = OkHttpClient()
    private val CERT = UpdatePolicy.RELEASE_CERT
    private val OTHER = "a".repeat(64)

    @Before fun up() { server = MockWebServer(); server.start() }
    @After fun down() { server.shutdown() }

    private fun rel(code: Int = 106, name: String = "1.2.93", min: Int = 0, body: ByteArray = ByteArray(0), url: String = "https://x.test/a.apk") =
        Release(code, name, ApkDownloader.sha256(body), body.size.toLong().coerceAtLeast(1), url, min, "notes", CERT)

    // ---- version compare and manifest -------------------------------------

    @Test fun versionNamesCompareNumerically() {
        assertTrue(UpdatePolicy.compareVersionNames("1.2.10", "1.2.9") > 0)
        assertTrue(UpdatePolicy.compareVersionNames("1.2.92", "1.3.0") < 0)
        assertEquals(0, UpdatePolicy.compareVersionNames("1.2", "1.2.0"))
        assertTrue(UpdatePolicy.compareVersionNames("2.0.0", "1.99.99") > 0)
    }

    @Test fun newerIsByVersionCode() {
        assertTrue(UpdatePolicy.isNewer(rel(code = 106), 105))
        assertFalse(UpdatePolicy.isNewer(rel(code = 105), 105))
        assertFalse(UpdatePolicy.isNewer(rel(code = 104), 105))
    }

    @Test fun manifestParsesAndRejectsBadFields() {
        val ok = """{"versionCode":106,"versionName":"1.2.93","sha256":"${"F".repeat(64)}","size":10,"url":"https://h/a.apk","minSupported":100,"notes":"n","certSha256":"$CERT","extra":1}"""
        val r = UpdatePolicy.parse(ok)!!
        assertEquals(106, r.versionCode); assertEquals("f".repeat(64), r.sha256); assertEquals(100, r.minSupported)
        assertNull(UpdatePolicy.parse(ok.replace("https://", "http://")))
        assertNull(UpdatePolicy.parse(ok.replace("F".repeat(64), "abc")))
        assertNull(UpdatePolicy.parse(ok.replace("1.2.93", "latest")))
        assertNull(UpdatePolicy.parse("not json"))
    }

    // ---- minSupported, throttle, never during playback ---------------------

    @Test fun minSupportedMakesItMandatory() {
        assertTrue(UpdatePolicy.mandatory(rel(min = 106), 105))
        assertFalse(UpdatePolicy.mandatory(rel(min = 105), 105))
        assertFalse(UpdatePolicy.mandatory(rel(code = 105, min = 200), 105)) // not newer: nothing to install
    }

    @Test fun checkRunsAtMostOncePer12Hours() {
        val h = 60 * 60 * 1000L
        val t = 1_000_000_000_000L
        assertTrue(UpdatePolicy.checkDue(t, null, manual = false, mandatoryPending = false))
        assertFalse(UpdatePolicy.checkDue(t + 11 * h, t, manual = false, mandatoryPending = false))
        assertTrue(UpdatePolicy.checkDue(t + 12 * h, t, manual = false, mandatoryPending = false))
        assertTrue(UpdatePolicy.checkDue(t + 1, t, manual = true, mandatoryPending = false))
        assertTrue(UpdatePolicy.checkDue(t + 1, t, manual = false, mandatoryPending = true))
        assertTrue("clock moved back", UpdatePolicy.checkDue(t - h, t, manual = false, mandatoryPending = false))
    }

    @Test fun neverPromptsDuringPlayback() {
        for (must in listOf(false, true)) for (snoozed in listOf(false, true)) for (hidden in listOf(false, true))
            assertFalse(UpdatePolicy.showPrompt(playerOpen = true, available = true, mandatory = must, snoozed = snoozed, hiddenOnThisScreen = hidden))
    }

    @Test fun optionalPromptSnoozesMandatoryPersists() {
        assertTrue(UpdatePolicy.showPrompt(false, true, mandatory = false, snoozed = false, hiddenOnThisScreen = false))
        assertFalse(UpdatePolicy.showPrompt(false, true, mandatory = false, snoozed = true, hiddenOnThisScreen = false))
        // Later does not hide a mandatory prompt; Back hides it on that screen only.
        assertTrue(UpdatePolicy.showPrompt(false, true, mandatory = true, snoozed = true, hiddenOnThisScreen = false))
        assertFalse(UpdatePolicy.showPrompt(false, true, mandatory = true, snoozed = false, hiddenOnThisScreen = true))
        assertFalse(UpdatePolicy.showPrompt(false, false, mandatory = false, snoozed = false, hiddenOnThisScreen = false))
    }

    @Test fun promptButtonsAndDpadOrder() {
        val r = rel()
        assertEquals(listOf(PromptAction.UPDATE, PromptAction.LATER), PromptAction.of(UpdateState.Available(r, false)))
        assertEquals("mandatory has no Later", listOf(PromptAction.UPDATE), PromptAction.of(UpdateState.Available(r, true)))
        assertEquals(listOf(PromptAction.OPEN_SETTINGS, PromptAction.RETRY_INSTALL, PromptAction.LATER), PromptAction.of(UpdateState.NeedsPermission(r, false, true)))
        assertEquals(listOf(PromptAction.RETRY_INSTALL), PromptAction.of(UpdateState.NeedsPermission(r, true, false)))
        assertEquals(emptyList<PromptAction>(), PromptAction.of(UpdateState.Downloading(r, false, 1, 2)))
        assertEquals(1, PromptAction.step(0, 2, right = true))
        assertEquals("stops at the right end", 1, PromptAction.step(1, 2, right = true))
        assertEquals("stops at the left end", 0, PromptAction.step(0, 2, right = false))
    }

    // ---- sha256 and the signing cert ---------------------------------------

    @Test fun sha256OfTheShippedRelease() {
        val apk = listOf(File("../../releases/android/Chitram-1.2.92.apk"), File("../releases/android/Chitram-1.2.92.apk")).firstOrNull { it.isFile }
        if (apk == null) { System.err.println("release APK not found; sha256 checked on bytes only"); return }
        assertEquals("ff1d5c6140dd32697dfe2183f2756a8a78f1cd2e71b4401edfa8d8ce99df0ad1", ApkDownloader.sha256(apk))
    }

    @Test fun certAndVersionChecks() {
        val r = rel(code = 106)
        val good = ArchiveFacts("com.chitram.app", 106, setOf(CERT))
        fun v(a: ArchiveFacts?, installed: Long = 105, certs: Set<String> = setOf(CERT)) = ApkCheck.verify(a, r, "com.chitram.app", installed, certs)
        assertEquals(ApkCheck.Result.Ok, v(good))
        assertTrue("other signer", v(good.copy(certs = setOf(OTHER))) is ApkCheck.Result.Refused)
        assertTrue("extra signer", v(good.copy(certs = setOf(CERT, OTHER))) is ApkCheck.Result.Refused)
        assertTrue("downgrade", v(good.copy(versionCode = 104)) is ApkCheck.Result.Refused)
        assertTrue("reinstall same", v(good, installed = 106) is ApkCheck.Result.Refused)
        assertTrue("not the advertised version", v(good.copy(versionCode = 107)) is ApkCheck.Result.Refused)
        assertTrue("other app", v(good.copy(packageName = "com.evil")) is ApkCheck.Result.Refused)
        assertTrue("unreadable", v(null) is ApkCheck.Result.Refused)
        assertTrue("no signature read", v(good.copy(certs = emptySet())) is ApkCheck.Result.Refused)
        assertTrue("installed certs unknown", v(good, certs = emptySet()) is ApkCheck.Result.Refused)
    }

    // ---- resumable download ------------------------------------------------

    private val body = ByteArray(200_000) { (it * 31 % 251).toByte() }

    @Test fun downloadsAndVerifies() {
        server.enqueue(MockResponse().setBody(Buffer().write(body)))
        val r = rel(body = body, url = server.url("/a.apk").toString())
        val d = ApkDownloader(client, tmp.newFolder())
        val res = d.download(r)
        assertTrue(res is ApkDownloader.Result.Done)
        assertEquals(r.sha256, ApkDownloader.sha256((res as ApkDownloader.Result.Done).file))
        assertFalse(d.partFile(r).exists())
    }

    @Test fun resumesWithRange() {
        val dir = tmp.newFolder()
        val r = rel(body = body, url = server.url("/a.apk").toString())
        val d = ApkDownloader(client, dir)
        d.partFile(r).writeBytes(body.copyOfRange(0, 80_000))
        server.enqueue(MockResponse().setResponseCode(206).setBody(Buffer().write(body.copyOfRange(80_000, body.size))))
        val res = d.download(r)
        assertEquals("bytes=80000-", server.takeRequest().getHeader("Range"))
        assertTrue(res is ApkDownloader.Result.Done)
        assertEquals(r.sha256, ApkDownloader.sha256(d.apkFile(r)))
    }

    @Test fun rangeIgnoredStartsOver() {
        val dir = tmp.newFolder()
        val r = rel(body = body, url = server.url("/a.apk").toString())
        val d = ApkDownloader(client, dir)
        d.partFile(r).writeBytes(ByteArray(50_000) { 7 })
        server.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(body)))
        assertTrue(d.download(r) is ApkDownloader.Result.Done)
    }

    @Test fun shaMismatchIsRefusedAndDeleted() {
        val dir = tmp.newFolder()
        val bad = body.copyOf().also { it[10] = (it[10] + 1).toByte() }
        server.enqueue(MockResponse().setBody(Buffer().write(bad)))
        val r = rel(body = body, url = server.url("/a.apk").toString())
        val d = ApkDownloader(client, dir)
        val res = d.download(r)
        assertTrue(res is ApkDownloader.Result.Failed)
        assertTrue((res as ApkDownloader.Result.Failed).why.contains("sha256"))
        assertFalse(d.partFile(r).exists()); assertFalse(d.apkFile(r).exists())
    }

    @Test fun cutDownloadKeepsThePartForResume() {
        val dir = tmp.newFolder()
        server.enqueue(MockResponse().setBody(Buffer().write(body.copyOfRange(0, 60_000))))
        val r = rel(body = body, url = server.url("/a.apk").toString())
        val d = ApkDownloader(client, dir)
        assertTrue(d.download(r) is ApkDownloader.Result.Failed)
        assertEquals(60_000L, d.partFile(r).length())
    }

    // ---- the Updater's launch check: throttle and mandatory ----------------

    private fun ctx(dir: File) = object : android.content.ContextWrapper(null) { override fun getCacheDir() = dir }

    private fun manifest(code: Int, min: Int) = MockResponse().setBody(
        """{"versionCode":$code,"versionName":"1.2.93","sha256":"${"b".repeat(64)}","size":5,"url":"https://h.test/a.apk","minSupported":$min,"notes":"n","certSha256":"$CERT"}""")

    private fun settle(u: Updater) {
        val end = System.currentTimeMillis() + 5000
        while ((u.state is UpdateState.Checking || u.state is UpdateState.Idle && server.requestCount == 0) && System.currentTimeMillis() < end) Thread.sleep(10)
        Thread.sleep(50)
    }

    @Test fun launchCheckIsThrottledTo12Hours() {
        var now = 1_000_000_000_000L
        val kv = MemoryKeyValue()
        repeat(3) { server.enqueue(manifest(106, 0)) }
        fun launch(): Updater = Updater(ctx(tmp.newFolder()), client, kv, server.url("/api/app/latest").toString(), 105, "1.2.92", enabled = true, now = { now })
            .also { it.checkIfDue(); settle(it) }
        val u = launch()
        assertEquals(1, server.requestCount)
        assertTrue(u.state is UpdateState.Available)
        assertFalse((u.state as UpdateState.Available).mandatory)
        now += 6 * 3600_000L; launch()
        assertEquals("second launch within 12 h makes no request", 1, server.requestCount)
        now += 6 * 3600_000L; launch()
        assertEquals(2, server.requestCount)
    }

    @Test fun mandatoryChecksOnEveryLaunch() {
        val now = 1_000_000_000_000L
        val kv = MemoryKeyValue()
        repeat(3) { server.enqueue(manifest(106, 106)) }
        fun launch() = Updater(ctx(tmp.newFolder()), client, kv, server.url("/api/app/latest").toString(), 105, "1.2.92", enabled = true, now = { now })
            .also { it.checkIfDue(); settle(it) }
        val u = launch()
        assertTrue((u.state as UpdateState.Available).mandatory)
        u.later()
        assertTrue("Later does not hide a mandatory prompt", u.promptVisible(playerOpen = false, screenKey = "Home"))
        assertFalse("never over the player", u.promptVisible(playerOpen = true, screenKey = "Player"))
        launch(); launch()
        assertEquals(3, server.requestCount)
    }

    @Test fun laterHidesOptionalAndDisabledBuildsNeverCheck() {
        server.enqueue(manifest(106, 0))
        val u = Updater(ctx(tmp.newFolder()), client, MemoryKeyValue(), server.url("/api/app/latest").toString(), 105, "1.2.92", enabled = true)
        u.checkIfDue(); settle(u)
        assertTrue(u.promptVisible(false, "Home"))
        assertFalse(u.promptVisible(true, "Player"))
        u.later()
        assertFalse(u.promptVisible(false, "Home"))
        val debug = Updater(ctx(tmp.newFolder()), client, MemoryKeyValue(), server.url("/api/app/latest").toString(), 105, "1.2.92", enabled = false)
        debug.checkIfDue(); debug.checkNow(); Thread.sleep(100)
        assertEquals(1, server.requestCount)
    }

    @Test fun fireTvRepairOnlyOnAmazonFireTv() {
        assertTrue(FireTvIconRepair.applies("Amazon", "AFTMM"))
        assertFalse(FireTvIconRepair.applies("Amazon", "KFMAWI"))
        assertFalse(FireTvIconRepair.applies("Google", "AFTMM"))
        assertEquals(listOf("com.amazon.tv.action.PACKAGE_REMOVED", "com.amazon.tv.action.PACKAGE_ADDED"), FireTvIconRepair.ACTIONS)
    }
}
