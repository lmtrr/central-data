package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.ClientCache
import dev.centraldata.sidecar.handlers.httpClientFor
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.net.http.HttpClient
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.TimeUnit

/** A connection can be lost without a message, for example after a change of the network. */
class LostConnectionTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val server = ServerSocket(0, 0, InetAddress.getLoopbackAddress())
    private val bothConnected = CyclicBarrier(CONNECTIONS)
    @Volatile private var isLost = false

    @AfterEach
    fun stop() = server.close()

    private fun start() = Thread.ofVirtual().start {
        runCatching { while (true) server.accept().let { socket -> Thread.ofVirtual().start { answer(socket, isNew = isLost) } } }
    }

    private fun answer(socket: Socket, isNew: Boolean): Unit = socket.use {
        val input = it.getInputStream().bufferedReader()
        while (true) {
            val request = generateSequence(input::readLine).takeWhile(String::isNotEmpty).toList()
            if (request.isEmpty()) return
            if (isLost && !isNew) continue
            // Two requests at the same time need two connections.
            if (!isLost) bothConnected.await(WAIT_SECONDS, TimeUnit.SECONDS)
            it.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${ANSWER.length}\r\n\r\n$ANSWER".toByteArray())
        }
    }

    private fun version(): JsonNode {
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to "spark.version",
            "params" to mapOf("baseUrl" to "http://127.0.0.1:${server.localPort}", "timeoutSec" to 1))
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(request))))
    }

    @Test
    fun `only one request fails when all open connections are lost`() {
        start()
        val first = List(CONNECTIONS) { CompletableFuture.supplyAsync(::version) }.map { it.get(WAIT_SECONDS, TimeUnit.SECONDS) }
        assertTrue(first.all { it.has("result") }, "$first")

        isLost = true
        assertTrue("timed out" in version().at("/error/message").asText())
        assertEquals("3.5.1", version().at("/result/spark").asText())
    }

    @Test
    fun `a client from before the sleep of the computer is not used again`() {
        var now = 0L
        val cache = ClientCache<String>(clock = { now })
        fun client() = cache.get("key") { old -> if (old == null) "first" else "after $old" }

        client()
        now += 50_000
        assertEquals("first", client())
        now += 50_000
        assertEquals("first", client())
        now += 8 * 3_600_000
        assertEquals("after first", client())
    }

    @Test
    fun `requests over HTTPS do not share one connection`() =
        assertEquals(HttpClient.Version.HTTP_1_1, httpClientFor(null, URI("https://history.example")).version())

    private companion object {
        const val CONNECTIONS = 2
        const val WAIT_SECONDS = 10L
        const val ANSWER = """{"spark":"3.5.1"}"""
    }
}
