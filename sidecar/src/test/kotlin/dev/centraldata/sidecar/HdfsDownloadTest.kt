package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.HdfsDownloadHandler
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.Callable
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

private const val WAIT_SECONDS = 10L

class HdfsDownloadTest {
    @TempDir lateinit var dir: File

    private fun download(dest: File, status: Int): Long = download(status) { it.put("dest", dest.absolutePath) }

    private fun download(status: Int, beforeData: () -> Unit = {}, dataPath: String = "/data",
                         location: (base: String) -> String = { "$it$dataPath" }, setDestination: (ObjectNode) -> Unit): Long {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val base = "http://127.0.0.1:${server.address.port}"
        server.createContext("/") { exchange ->
            val data = exchange.requestURI.path == dataPath
            if (data) beforeData()
            val bytes = (if (data) "new" else """{"Location":"${location(base)}"}""").toByteArray()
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
    fun `a DataNode address with a separate accent keeps the name of the file`() {
        val dest = File(dir, "out.csv")
        assertEquals(3L, download(200, dataPath = "/data/e\u0301.csv") { it.put("dest", dest.path) })
        assertEquals("new", dest.readText())
    }

    @Test
    fun `a DataNode address can be relative to the address of the NameNode`() {
        val dest = File(dir, "out.csv")
        assertEquals(3L, download(200, location = { "/data" }) { it.put("dest", dest.path) })
        assertEquals("new", dest.readText())
    }

    @Test
    fun `a download can go to a subfolder of a new local folder`() {
        val folder = File(dir, "out")
        download(200) {
            it.put("folder", folder.path).putArray("relativePath").add("day=1").add("f.csv")
        }
        assertEquals("new", File(folder, "day=1/f.csv").readText())
    }

    private fun downloadToFolder(name: String, beforeData: () -> Unit): Long =
        download(200, beforeData) { it.put("folder", File(dir, "out").path).putArray("relativePath").add(name) }

    @Test
    fun `a file that appears during a folder download stays`() {
        val local = File(dir, "out/f.csv")
        val failure = assertThrows(RuntimeException::class.java) {
            downloadToFolder(local.name) { local.writeText("other program") }
        }
        assertEquals("$local already exists.", failure.message)
        assertEquals("other program", local.readText())
        assertEquals(listOf(local.name), local.parentFile.list()?.toList())
    }

    @Test
    fun `parallel downloads to one local name keep the first file`() {
        File(dir, "probe").createNewFile()
        val sameName = if (File(dir, "PROBE").exists()) "A.csv" else "a.csv"
        File(dir, "out").mkdir()
        // Both downloads find no local file before one of them saves its file.
        val bothStarted = CyclicBarrier(2)
        val threads = Executors.newFixedThreadPool(2)
        try {
            val results = threads.invokeAll(listOf("a.csv", sameName).map { name ->
                Callable { runCatching { downloadToFolder(name) { bothStarted.await(WAIT_SECONDS, TimeUnit.SECONDS) } } }
            }).map { it.get() }
            assertEquals(listOf(3L), results.mapNotNull { it.getOrNull() })
            val message = results.firstNotNullOf { it.exceptionOrNull() }.message.orEmpty()
            assertTrue(message.endsWith(".csv already exists."), message)
            assertEquals("new", File(dir, "out").listFiles()?.single()?.readText())
        } finally {
            threads.shutdownNow()
        }
    }
}
