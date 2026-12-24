package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.Methods
import dev.centraldata.sidecar.handlers.registerHandlers
import java.net.InetSocketAddress
import java.util.concurrent.ConcurrentLinkedQueue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ZeppelinFormsTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val runBodies = ConcurrentLinkedQueue<String>()
    private val settings = """{"params":{"n":2},"forms":{"n":{"name":"n","defaultValue":1,"hidden":false,
        "options":[{"value":1},{"value":2,"displayName":"Two"}]}}}"""
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/api/notebook/n/paragraph/a") { exchange ->
            val reply = """{"status":"OK","body":{"id":"a","settings":$settings}}""".toByteArray()
            exchange.sendResponseHeaders(200, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        createContext("/api/notebook/job/n/a") { exchange ->
            runBodies.add(exchange.requestBody.readBytes().decodeToString())
            val reply = """{"status":"OK"}""".toByteArray()
            exchange.sendResponseHeaders(200, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        start()
    }

    @AfterEach
    fun tearDown() = server.stop(0)

    private fun call(method: String, extra: Map<String, Any> = emptyMap()): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(mapOf(
            "jsonrpc" to "2.0", "id" to 1, "method" to method,
            "params" to mapOf("url" to "http://127.0.0.1:${server.address.port}", "noteId" to "n", "paragraphId" to "a") + extra,
        )))))

    @Test
    fun `a paragraph keeps its forms and the types of their values`() {
        assertEquals(mapper.readTree(settings), call(Methods.ZEPPELIN_PARAGRAPH_GET).at("/result/settings"))
    }

    @Test
    fun `a run sends the form values that the app gives`() {
        call(Methods.ZEPPELIN_PARAGRAPH_RUN, mapOf("params" to mapOf("n" to 2, "c" to listOf("a", "b"))))
        assertEquals(mapper.readTree("""{"params":{"n":2,"c":["a","b"]}}"""), mapper.readTree(runBodies.single()))
    }

    @Test
    fun `a run without form values sends no body`() {
        call(Methods.ZEPPELIN_PARAGRAPH_RUN)
        assertEquals("", runBodies.single())
    }

    @Test
    fun `a run with invalid form values does not start`() {
        assertTrue(call(Methods.ZEPPELIN_PARAGRAPH_RUN, mapOf("params" to "n=2")).has("error"))
        assertTrue(runBodies.isEmpty())
    }
}
