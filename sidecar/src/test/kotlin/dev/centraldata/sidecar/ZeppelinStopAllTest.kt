package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.Methods
import dev.centraldata.sidecar.handlers.registerHandlers
import java.net.InetSocketAddress
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

private const val JOB_PATH = "/api/notebook/job/n"
private const val WHOLE_NOTE = "whole note"

class ZeppelinStopAllTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val cells = ConcurrentHashMap<String, String>()
    private val cancels = ConcurrentLinkedQueue<String>()
    @Volatile private var noteRuns = false
    @Volatile private var isOldServer = false
    @Volatile private var onRead: () -> Unit = {}
    /** Returns the HTTP status of the answer. */
    @Volatile private var onCancel: (String) -> Int = { id -> cells[id] = "ABORT"; 200 }

    @BeforeEach
    fun start() {
        server.createContext(JOB_PATH, ::answer)
        server.start()
    }

    @AfterEach
    fun stop() = server.stop(0)

    private fun answer(exchange: HttpExchange) {
        if (exchange.requestMethod == "GET") {
            onRead()
            val paragraphs = cells.toSortedMap().map { (id, status) -> mapOf("id" to id, "status" to status) }
            val body = if (isOldServer) paragraphs else mapOf("id" to "n", "isRunning" to noteRuns, "paragraphs" to paragraphs)
            return reply(exchange, 200, mapOf("status" to "OK", "body" to body))
        }
        val id = exchange.requestURI.path.removePrefix(JOB_PATH).trimStart('/').ifEmpty { WHOLE_NOTE }
        cancels.add(id)
        val status = if (id == WHOLE_NOTE) 200 else onCancel(id)
        reply(exchange, status, mapOf("status" to if (status == 200) "OK" else "ERROR", "message" to "cancel of $id"))
    }

    private fun reply(exchange: HttpExchange, status: Int, body: Map<String, Any>) {
        val bytes = mapper.writeValueAsBytes(body)
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    private fun stopAll(): JsonNode = mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
        mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to Methods.ZEPPELIN_NOTE_STOP_ALL,
            "params" to mapOf("url" to "http://127.0.0.1:${server.address.port}", "noteId" to "n"))))))

    @Test
    fun `only active cells get a cancel and pending cells are first`() {
        cells += mapOf("a" to "FINISHED", "b" to "RUNNING", "c" to "PENDING", "d" to "READY", "e" to "PENDING")
        assertNull(stopAll().get("error"))
        assertEquals(listOf("c", "e", "b"), cancels.toList())
    }

    @Test
    fun `the cells of Zeppelin 0_8, which gives a list of paragraphs, get a cancel`() {
        isOldServer = true
        cells += mapOf("a" to "FINISHED", "b" to "RUNNING", "c" to "PENDING")
        assertNull(stopAll().get("error"))
        assertEquals(listOf("c", "b"), cancels.toList())
    }

    @Test
    fun `a cell that starts between the read and the cancel is also stopped`() {
        cells += mapOf("a" to "RUNNING", "b" to "READY")
        noteRuns = true
        onCancel = { id ->
            if (id == "a") {
                cells += mapOf("a" to "FINISHED", "b" to "RUNNING")
            } else {
                cells[id] = "ABORT"
                noteRuns = false
            }
            200
        }
        assertNull(stopAll().get("error"))
        assertEquals(listOf("a", "b"), cancels.toList())
    }

    @Test
    fun `a cell that stops slowly gets one cancel`() {
        cells["a"] = "RUNNING"
        noteRuns = true
        onCancel = { 200 }
        assertNull(stopAll().get("error"))
        assertEquals(listOf("a"), cancels.toList())
    }

    @Test
    fun `the whole note is stopped when new cells continue to start`() {
        var reads = 0
        onRead = {
            cells.replaceAll { _, _ -> "FINISHED" }
            cells["cell-${reads++}"] = "RUNNING"
        }
        assertNull(stopAll().get("error"))
        assertEquals("cell-0", cancels.first())
        assertEquals(WHOLE_NOTE, cancels.last())
        assertEquals(1, cancels.count { it == WHOLE_NOTE })
    }

    @Test
    fun `a refused cancel is an error only when the cell is still active`() {
        cells["a"] = "RUNNING"
        onCancel = { id -> cells[id] = "FINISHED"; 500 }
        assertNull(stopAll().get("error"))
        assertEquals(listOf("a"), cancels.toList())

        cells["a"] = "RUNNING"
        onCancel = { 500 }
        assertTrue(stopAll().at("/error/message").asText().contains("cancel of a"))
    }
}
