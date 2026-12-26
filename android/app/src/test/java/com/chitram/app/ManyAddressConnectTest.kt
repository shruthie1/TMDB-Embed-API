package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.ConnectBook
import com.chitram.app.data.HedgedDns
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Phone log 2026-12-26 21:54: bcdnt.hakunaymatata.com has 15 addresses and one
 * (195.219.85.26) does not answer. Every check failed at 5 s and the player twice
 * at 8 s with `connect -1ms`: OkHttp 4.12 tries addresses one by one, each with the
 * full connect timeout, and every call got the same answer order.
 * Here [dead] is a listener on ::1 with a full backlog (SYNs go unanswered) and the
 * live server is 127.0.0.1 on the same port.
 */
class ManyAddressConnectTest {
    private val host = "bcdnt.test"
    private lateinit var server: MockWebServer
    private lateinit var blackhole: ServerSocket
    private val filler = mutableListOf<Socket>()
    private lateinit var dead: InetAddress
    private lateinit var live: InetAddress

    @Before fun setUp() {
        blackhole = ServerSocket()
        blackhole.bind(InetSocketAddress(InetAddress.getByName("::1"), 0), 1)
        val port = blackhole.localPort
        // Fill the backlog: from here a connect to ::1 never completes.
        repeat(2) { runCatching { Socket().apply { connect(blackhole.localSocketAddress, 300) }.also { filler += it } } }
        val probe = Socket()
        try { probe.connect(blackhole.localSocketAddress, 300); fail("blackhole answered") } catch (_: IOException) {} finally { probe.close() }
        server = MockWebServer()
        server.start(InetAddress.getByName("127.0.0.1"), port)
        dead = InetAddress.getByAddress(host, InetAddress.getByName("::1").address)
        live = InetAddress.getByAddress(host, InetAddress.getByName("127.0.0.1").address)
    }

    @After fun tearDown() {
        filler.forEach { runCatching { it.close() } }
        runCatching { blackhole.close() }
        runCatching { server.shutdown() }
    }

    private fun answering(vararg addrs: InetAddress) = object : Dns { override fun lookup(hostname: String) = addrs.toList() }

    /** The player's client for an on-device row: 8 s connect (PlayPolicy.connectTimeoutMs). */
    private fun player(dns: Dns, connectMs: Long = Api.DEVICE_CONNECT_TIMEOUT_MS): OkHttpClient =
        Api.buildClient(dns).newBuilder().connectTimeout(connectMs, TimeUnit.MILLISECONDS).build()

    private fun get(c: OkHttpClient): Long {
        server.enqueue(MockResponse().setBody("ok"))
        val t0 = System.nanoTime()
        c.newCall(Request.Builder().url("http://$host:${server.port}/cms/a.mp4").build()).execute().use { assertEquals("ok", it.body!!.string()) }
        return (System.nanoTime() - t0) / 1_000_000
    }

    @Test fun aDeadFirstAddressIsLeftWithinTwoSecondsAndTheNextPlaySkipsIt() {
        val dns = HedgedDns(answering(dead, live), { emptyList() })
        val c = player(dns)
        val first = get(c)
        assertTrue("first call took $first ms", first < 3_000)
        // The next play: a new connection, and the dead address is now last.
        c.connectionPool.evictAll()
        assertEquals(listOf(live, dead), dns.lookup(host))
        val next = get(c)
        println("connect: first $first ms, next $next ms")
        assertTrue("next call took $next ms", next < 500)
    }

    @Test fun parallelChecksAllConnectBeforeTheCut() {
        val dns = HedgedDns(answering(dead, live), { emptyList() })
        // Like FirstSegment checks: each its own client and pool, all at once.
        val pool = Executors.newFixedThreadPool(8)
        try {
            val times = (1..8).map { pool.submit<Long> { get(player(dns, connectMs = 15_000)) } }.map { it.get(20, TimeUnit.SECONDS) }
            assertTrue("times $times", times.all { it < 3_000 })
            // A later check goes straight to the live address.
            val later = get(player(dns, connectMs = 15_000))
            println("connect: parallel $times ms, later $later ms")
            assertTrue("later call took $later ms", later < 500)
        } finally { pool.shutdownNow() }
    }

    @Test fun aSingleAddressHostKeepsTheFullConnectTimeout() {
        val dns = HedgedDns(answering(dead), { emptyList() })
        val t0 = System.nanoTime()
        try { get(player(dns, connectMs = 3_000)); fail("expected a connect timeout") } catch (_: IOException) {}
        val ms = (System.nanoTime() - t0) / 1_000_000
        println("connect: single address gave up after $ms ms")
        assertTrue("gave up after $ms ms", ms >= 2_900)
    }

    /** A slow network (every address slow) loses at most two short connects, then gets the full timeout. */
    @Test fun aSlowNetworkGetsTheFullTimeoutAfterTwoShortConnects() {
        var t = 0L
        val book = ConnectBook(now = { t })
        val ips = (1..4).map { InetAddress.getByAddress(host, byteArrayOf(10, 0, 0, it.toByte())) }
        book.order(host, ips)
        val a = ips.map { it.hostAddress!! }
        assertEquals(1_500, book.connectMs(a[0], 8_000))
        book.failed(a[0], "no answer", 1_500)
        assertEquals(1_500, book.connectMs(a[1], 8_000))
        book.failed(a[1], "no answer", 1_500)
        assertEquals(8_000, book.connectMs(a[2], 8_000))
        // Failed addresses go last, and come back after the keep window.
        assertEquals(listOf(ips[2], ips[3], ips[0], ips[1]), book.order(host, ips))
        t += ConnectBook.KEEP_MS
        assertEquals(ips, book.order(host, ips))
        assertEquals(1_500, book.connectMs(a[0], 8_000))
        // A single address, a timeout already short, and an unknown address keep theirs.
        book.order("one.test", listOf(ips[0]))
        assertEquals(8_000, book.connectMs(a[0], 8_000))
        book.order(host, ips)
        assertEquals(1_000, book.connectMs(a[0], 1_000))
        assertEquals(8_000, book.connectMs("10.9.9.9", 8_000))
    }

    /** Case 2, phone 21:54:40: no address of the host answers while other hosts connect fast. */
    @Test fun aHostWhoseAddressesAllFailIsDownOnlyWhileTheNetworkWorks() {
        var t = 0L
        val book = ConnectBook(now = { t })
        val ips = (1..7).map { InetAddress.getByAddress(host, byteArrayOf(10, 0, 0, it.toByte())) }
        val other = InetAddress.getByAddress("other.test", byteArrayOf(10, 1, 0, 1))
        book.order(host, ips); book.order("other.test", listOf(other))
        val a = ips.map { it.hostAddress!! }
        // One failed address is case 1 (next address), never "down".
        book.connected(other.hostAddress!!, 200)
        book.failed(a[0], "no answer", 1_500)
        assertFalse(book.hostDown(host))
        // Two failed addresses and another host connected fast: down.
        book.failed(a[1], "no answer", 1_500)
        assertTrue(book.hostDown(host))
        // A later connect to the host clears it.
        t += 10; book.connected(a[2], 300)
        assertFalse(book.hostDown(host))
        // Slow network: the same failures, but the other host connected only slowly.
        val slow = ConnectBook(now = { t })
        slow.order(host, ips); slow.order("other.test", listOf(other))
        slow.connected(other.hostAddress!!, 4_000)
        slow.failed(a[0], "no answer", 1_500); slow.failed(a[1], "no answer", 1_500)
        assertFalse(slow.hostDown(host))
        // Nothing else connected at all (offline): not down either.
        val offline = ConnectBook(now = { t })
        offline.order(host, ips)
        offline.failed(a[0], "no answer", 1_500); offline.failed(a[1], "no answer", 1_500)
        assertFalse(offline.hostDown(host))
        // Old failures stop counting after the window.
        val old = ConnectBook(now = { t })
        old.order(host, ips); old.order("other.test", listOf(other))
        old.failed(a[0], "no answer", 1_500); old.failed(a[1], "no answer", 1_500)
        old.connected(other.hostAddress!!, 100)
        assertTrue(old.hostDown(host))
        t += ConnectBook.DOWN_MS
        assertFalse(old.hostDown(host))
    }

    /** Api.hostDown reads the client's own ConnectBook; a client without HedgedDns never says down. */
    @Test fun apiHostDownReadsTheClientsConnectBook() {
        val dns = HedgedDns(answering(dead, live), { emptyList() })
        val api = Api(Api.buildClient(dns))
        dns.lookup(host)
        val a = dead.hostAddress!!; val b = live.hostAddress!!
        dns.connects.order("fast.test", listOf(InetAddress.getByAddress("fast.test", byteArrayOf(10, 2, 0, 1))))
        dns.connects.connected("10.2.0.1", 50)
        dns.connects.failed(a, "no answer", 1_500); dns.connects.failed(b, "no answer", 1_500)
        assertTrue(api.hostDown("http://$host/cms/a.mp4"))
        assertFalse(Api(Api.buildClient()).hostDown("http://$host/cms/a.mp4"))
    }
}
