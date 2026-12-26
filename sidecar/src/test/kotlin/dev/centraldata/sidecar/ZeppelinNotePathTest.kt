package dev.centraldata.sidecar

import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress

class ZeppelinNotePathTest {
    private val mapper = sidecarMapper()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/api/notebook") { exchange ->
            val reply = """{"status":"error","message":"Internal server error"}""".toByteArray()
            exchange.sendResponseHeaders(500, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        start()
    }

    @AfterEach
    fun tearDown() = server.stop(0)

    private fun failure(method: String, path: String): String? {
        val params = mapOf("url" to "http://127.0.0.1:${server.address.port}", "noteId" to "n", "path" to path)
        return dispatcher.dispatch(mapper.writeValueAsString(mapOf("id" to 1, "method" to method, "params" to params))).error?.message
    }

    @Test
    fun `a path that Zeppelin refuses without a reason gives the rules`() {
        val rules = "Zeppelin did not accept the path of the note. A path cannot have \"..\", and it must have less than " +
            "255 characters. New versions of Zeppelin also refuse most paths with \"%\"."
        for (method in listOf("zeppelin.note.create", "zeppelin.note.duplicate", "zeppelin.note.rename")) {
            for (path in listOf("/100% done", "/a/../b", "/a/.", "/" + "x".repeat(254))) assertEquals(rules, failure(method, path), path)
            assertEquals("Internal server error (HTTP 500)", failure(method, "/plain. name"))
        }
    }
}
