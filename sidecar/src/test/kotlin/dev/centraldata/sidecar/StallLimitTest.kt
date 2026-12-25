package dev.centraldata.sidecar

import dev.centraldata.sidecar.handlers.HttpGetHandler
import dev.centraldata.sidecar.handlers.causes
import dev.centraldata.sidecar.handlers.stallTimer
import dev.centraldata.sidecar.handlers.withStallLimit
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.HttpTimeoutException
import java.time.Duration
import kotlin.concurrent.thread

private const val PARTS = 4
private const val PART = "0123456789"
private val LIMIT = Duration.ofMillis(400)
private val PAUSE = Duration.ofMillis(200)

@Timeout(20)
class StallLimitTest {
    private val socket = ServerSocket(0, 5, InetAddress.getLoopbackAddress())
    private val uri = URI.create("http://127.0.0.1:${socket.localPort}/")

    @AfterEach
    fun stop() = socket.close()

    /** Announces all the parts, sends [sent] of them with a pause between them, and keeps the connection open. */
    private fun serve(sent: Int) = thread(isDaemon = true) {
        runCatching {
            val connection = socket.accept()
            val output = connection.getOutputStream()
            output.write("HTTP/1.1 200 OK\r\nContent-Length: ${PARTS * PART.length}\r\n\r\n".toByteArray())
            repeat(sent) {
                output.write(PART.toByteArray())
                Thread.sleep(PAUSE)
            }
            connection.getInputStream().readAllBytes()
        }
    }

    private fun <T> send(handler: HttpResponse.BodyHandler<T>): T =
        HttpGetHandler.httpClient(null, uri).send(HttpRequest.newBuilder(uri).build(), handler.withStallLimit(LIMIT)).body()

    @Test
    fun `an answer that stops in the middle fails after the limit`() {
        val reads = listOf<() -> Any>(
            { send(HttpResponse.BodyHandlers.ofByteArray()) },
            { send(HttpResponse.BodyHandlers.ofInputStream()).use { it.readAllBytes() } },
        )
        for (read in reads) {
            serve(sent = 1)
            val failure = assertThrows(IOException::class.java) { read() }
            assertTrue(causes(failure).any { it is HttpTimeoutException }, causes(failure).joinToString())
        }
    }

    @Test
    fun `an answer that is slow but does not stop is complete`() {
        serve(sent = PARTS)
        assertEquals(PART.repeat(PARTS), send(HttpResponse.BodyHandlers.ofString()))
        assertEquals(0, stallTimer.queue.size, "A check of a complete answer keeps its data in memory.")
    }

    @Test
    fun `a slow reader is not a server that stopped`() {
        serve(sent = PARTS)
        val text = send(HttpResponse.BodyHandlers.ofInputStream()).use { body ->
            val start = body.readNBytes(1)
            Thread.sleep(LIMIT.multipliedBy(2))
            String(start + body.readAllBytes())
        }
        assertEquals(PART.repeat(PARTS), text)
    }
}
