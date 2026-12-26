package dev.centraldata.sidecar

import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.net.InetSocketAddress
import java.nio.file.Path
import kotlin.io.path.writeText

class ZeppelinNotePathTest {
    private val mapper = sidecarMapper()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/api/notebook") { exchange ->
            val isList = exchange.requestMethod == "GET"
            val reply = if (isList) """{"status":"OK","body":[{"id":"m","path":"/a/used"}]}"""
                else """{"status":"error","message":"Internal server error"}"""
            exchange.sendResponseHeaders(if (isList) 200 else 500, 0)
            exchange.responseBody.use { it.write(reply.toByteArray()) }
        }
        start()
    }

    // Zeppelin 0.8 gives this answer. A new version also gives the status 404 for an unknown note, but with a message.
    private fun answerRename(body: String) = server.createContext("/api/notebook/n/rename") { exchange ->
        exchange.sendResponseHeaders(404, if (body.isEmpty()) -1 else 0)
        exchange.responseBody.use { it.write(body.toByteArray()) }
    }

    @AfterEach
    fun tearDown() = server.stop(0)

    private fun failure(method: String, path: String, extra: Map<String, String> = emptyMap()): String? {
        val params = mapOf("url" to "http://127.0.0.1:${server.address.port}", "noteId" to "n", "path" to path) + extra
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

    @Test
    fun `the path of another note gives a clear message`(@TempDir folder: Path) {
        val message = "Another note has the path \"/a/used\" already. Use a different path."
        for (method in listOf("zeppelin.note.create", "zeppelin.note.duplicate", "zeppelin.note.rename")) {
            assertEquals(message, failure(method, "/a/used"))
        }
        val source = folder.resolve("used.zpln").apply { writeText("""{"name":"used","paragraphs":[]}""") }
        assertEquals(message, failure("zeppelin.note.import", "", mapOf("source" to "$source", "folder" to "/a")))
    }

    @Test
    fun `a rename that the server does not know gives a clear message`() {
        answerRename("")
        assertEquals("Zeppelin 0.8 can rename a note only on its own page. Open the note in the browser to rename it.",
            failure("zeppelin.note.rename", "/b"))
    }

    @Test
    fun `a rename of an unknown note gives the reason of the server`() {
        answerRename("""{"status":"NOT_FOUND","message":"No such note: n"}""")
        assertEquals("No such note: n (HTTP 404)", failure("zeppelin.note.rename", "/b"))
    }
}
