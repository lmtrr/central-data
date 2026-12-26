package dev.centraldata.sidecar

import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress

class ZeppelinCreatedStatusTest {
    private val mapper = sidecarMapper()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/api/notebook") { exchange ->
            exchange.sendResponseHeaders(201, 0)
            exchange.responseBody.use { it.write("""{"status":"CREATED","message":"","body":"2NACQMQ5P"}""".toByteArray()) }
        }
        start()
    }

    @AfterEach
    fun tearDown() = server.stop(0)

    @Test
    fun `a new note of Zeppelin 0_7 is not a failure`() {
        val params = mapOf("url" to "http://127.0.0.1:${server.address.port}", "path" to "/a")
        val request = mapOf("id" to 1, "method" to "zeppelin.note.create", "params" to params)
        val response = dispatcher.dispatch(mapper.writeValueAsString(request))
        assertEquals(null, response.error?.message)
        assertEquals("\"2NACQMQ5P\"", mapper.writeValueAsString(response.result))
    }
}
