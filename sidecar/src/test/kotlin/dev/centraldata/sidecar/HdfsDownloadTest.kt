package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.HdfsDownloadHandler
import java.io.File
import java.net.InetSocketAddress
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

class HdfsDownloadTest {
    @TempDir lateinit var dir: File

    private fun download(dest: File, status: Int): Long = download(status) { it.put("dest", dest.absolutePath) }

    private fun download(status: Int, setDestination: (ObjectNode) -> Unit): Long {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val base = "http://127.0.0.1:${server.address.port}"
        server.createContext("/") { exchange ->
            val data = exchange.requestURI.path == "/data"
            val bytes = (if (data) "new" else """{"Location":"$base/data"}""").toByteArray()
            exchange.sendResponseHeaders(if (data) status else 200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val mapper = ObjectMapper()
            val params = mapper.createObjectNode().put("baseUrl", base).put("path", "/f.csv").also(setDestination)
            return HdfsDownloadHandler(mapper).handle(params)["bytes"].asLong()
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `a failed or partial download keeps the existing local file`() {
        val dest = File(dir, "out.csv").apply { writeText("local copy") }
        for (status in listOf(503, 206)) {
            assertThrows(RuntimeException::class.java) { download(dest, status) }
            assertEquals("local copy", dest.readText())
            assertEquals(listOf(dest.name), dir.list()?.toList())
        }
    }

    @Test
    fun `a complete download replaces the old file`() {
        val dest = File(dir, "out.csv").apply { writeText("old contents") }
        assertEquals(3L, download(dest, 200))
        assertEquals("new", dest.readText())
        assertEquals(listOf(dest.name), dir.list()?.toList())
    }

    @Test
    fun `a download can go to a subfolder of a new local folder`() {
        val folder = File(dir, "out")
        download(200) {
            it.put("folder", folder.path).putArray("relativePath").add("day=1").add("f.csv")
        }
        assertEquals("new", File(folder, "day=1/f.csv").readText())
    }
}
