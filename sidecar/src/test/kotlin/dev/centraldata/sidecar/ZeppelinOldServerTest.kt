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

/** Answers of Zeppelin 0.7. */
class ZeppelinOldServerTest {
    private val mapper = sidecarMapper()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    @Volatile private var sent = ""
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/api/notebook") { exchange ->
            sent = exchange.requestBody.readBytes().decodeToString()
            exchange.sendResponseHeaders(201, 0)
            exchange.responseBody.use { it.write("""{"status":"CREATED","message":"","body":"2NACQMQ5P"}""".toByteArray()) }
        }
        start()
    }

    @AfterEach
    fun tearDown() = server.stop(0)

    private fun call(method: String, vararg params: Pair<String, String>): RpcResponse {
        val all = mapOf("url" to "http://127.0.0.1:${server.address.port}") + params
        return dispatcher.dispatch(mapper.writeValueAsString(mapOf("id" to 1, "method" to method, "params" to all)))
    }

    @Test
    fun `a new note is not a failure`() {
        val response = call("zeppelin.note.create", "path" to "/a")
        assertEquals(null, response.error?.message)
        assertEquals("\"2NACQMQ5P\"", mapper.writeValueAsString(response.result))
    }

    @Test
    fun `an import puts the path in the note, because old versions ignore the parameter`(@TempDir folder: Path) {
        val source = folder.resolve("a.json").apply { writeText("""{"name":"old/orders","paragraphs":[]}""") }
        call("zeppelin.note.import", "source" to "$source", "folder" to "/sales")
        assertEquals("""{"name":"/sales/orders","paragraphs":[]}""", sent)
    }
}
