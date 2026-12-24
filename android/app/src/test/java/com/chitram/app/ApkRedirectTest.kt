package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.update.ApkDownloader
import com.chitram.app.update.Release
import com.chitram.app.update.UpdatePolicy
import okhttp3.Dns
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
import java.net.InetAddress

/**
 * APKs moved to GitHub Releases (AGENTS.md "In-app updates"): the manifest url
 * is github.com/.../releases/download/..., which answers 302 to a signed URL on
 * another host (release-assets.githubusercontent.com), and /api/app/apk/<v>.apk
 * on the VM answers 302 to github.com. Installed apps must follow both hops with
 * the app's real client (Api.buildClient), keep Range across the cross-host
 * hop, and need no Content-Disposition. No app change: this pins today's code.
 */
class ApkRedirectTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var vm: MockWebServer
    private lateinit var github: MockWebServer
    private lateinit var assets: MockWebServer

    // Three host names, all on loopback, so every hop is a different host.
    private val dns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> =
            if (hostname in setOf("vm.test", "github.test", "assets.test")) listOf(InetAddress.getLoopbackAddress()) else Dns.SYSTEM.lookup(hostname)
    }
    private val client = Api.buildClient(dns)
    private val body = ByteArray(300_000) { (it * 37 % 253).toByte() }

    @Before fun up() {
        vm = MockWebServer().apply { start(InetAddress.getLoopbackAddress(), 0) }
        github = MockWebServer().apply { start(InetAddress.getLoopbackAddress(), 0) }
        assets = MockWebServer().apply { start(InetAddress.getLoopbackAddress(), 0) }
    }
    @After fun down() { vm.shutdown(); github.shutdown(); assets.shutdown() }

    private fun url(s: MockWebServer, host: String, path: String) = "http://$host:${s.port}$path"
    private val githubUrl get() = url(github, "github.test", "/o/r/releases/download/chitram-apk/Chitram-1.2.98.apk")
    private val assetUrl get() = url(assets, "assets.test", "/github-production-release-asset/1/x?sig=abc&se=2026")

    private fun rel(u: String) = Release(111, "1.2.98", ApkDownloader.sha256(body), body.size.toLong(), u, 0, "n", UpdatePolicy.RELEASE_CERT)

    private fun redirect(to: String) = MockResponse().setResponseCode(302).setHeader("Location", to).setHeader("Content-Length", "0")

    @Test fun followsGithubCrossHostRedirectWithoutContentDisposition() {
        github.enqueue(redirect(assetUrl))
        assets.enqueue(MockResponse().setHeader("Content-Type", "application/octet-stream").setBody(Buffer().write(body)))
        val d = ApkDownloader(client, tmp.newFolder())
        val r = rel(githubUrl)
        val res = d.download(r)
        assertTrue(res.toString(), res is ApkDownloader.Result.Done)
        assertEquals(r.sha256, ApkDownloader.sha256(d.apkFile(r)))
        val asked = assets.takeRequest()
        assertEquals("/github-production-release-asset/1/x?sig=abc&se=2026", asked.path)
        assertEquals("assets.test:${assets.port}", asked.getHeader("Host"))
        assertNull(asked.getHeader("Range"))
    }

    @Test fun resumesWithRangeAfterTheCrossHostRedirect() {
        val dir = tmp.newFolder()
        val d = ApkDownloader(client, dir)
        val r = rel(githubUrl)
        d.partFile(r).writeBytes(body.copyOfRange(0, 120_000))
        github.enqueue(redirect(assetUrl))
        assets.enqueue(
            MockResponse().setResponseCode(206)
                .setHeader("Content-Range", "bytes 120000-${body.size - 1}/${body.size}")
                .setBody(Buffer().write(body.copyOfRange(120_000, body.size)))
        )
        val res = d.download(r)
        assertTrue(res.toString(), res is ApkDownloader.Result.Done)
        assertEquals("bytes=120000-", github.takeRequest().getHeader("Range"))
        assertEquals("bytes=120000-", assets.takeRequest().getHeader("Range"))
        assertEquals(r.sha256, ApkDownloader.sha256(d.apkFile(r)))
        assertFalse(d.partFile(r).exists())
    }

    /** An old link or a manifest url on the VM: vm 302 -> github 302 -> asset host. */
    @Test fun followsTheVmRedirectChainToTheAsset() {
        vm.enqueue(redirect(githubUrl))
        github.enqueue(redirect(assetUrl))
        assets.enqueue(MockResponse().setBody(Buffer().write(body)))
        val d = ApkDownloader(client, tmp.newFolder())
        val r = rel(url(vm, "vm.test", "/api/app/apk/1.2.98.apk"))
        val res = d.download(r)
        assertTrue(res.toString(), res is ApkDownloader.Result.Done)
        assertEquals(1, vm.requestCount); assertEquals(1, github.requestCount); assertEquals(1, assets.requestCount)
    }

    @Test fun aMissingAssetIsAPlainFailureAndKeepsNothing() {
        github.enqueue(MockResponse().setResponseCode(404).setBody("Not Found"))
        val d = ApkDownloader(client, tmp.newFolder())
        val r = rel(githubUrl)
        val res = d.download(r)
        assertTrue(res is ApkDownloader.Result.Failed)
        assertEquals("Download failed (HTTP 404).", (res as ApkDownloader.Result.Failed).why)
        assertFalse(d.apkFile(r).exists())
    }
}
