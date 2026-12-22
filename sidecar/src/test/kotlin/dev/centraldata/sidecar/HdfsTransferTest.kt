package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.Executors
import java.util.zip.GZIPOutputStream
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

class HdfsTransferTest {
    @TempDir lateinit var dir: File
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val pool = Executors.newCachedThreadPool()
    private var server: HttpServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
        pool.shutdownNow()
    }

    private fun HttpExchange.reply(status: Int, bytes: ByteArray) {
        sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
        if (bytes.isNotEmpty()) responseBody.use { it.write(bytes) }
        close()
    }

    private fun webHdfs(data: (HttpExchange) -> Unit): String {
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val base = "http://127.0.0.1:${s.address.port}"
        s.executor = pool
        s.createContext("/webhdfs") { it.reply(200, """{"Location":"$base/data"}""".toByteArray()) }
        s.createContext("/data", data)
        s.start()
        server = s
        return base
    }

    private fun call(method: String, params: Map<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(
            mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)))))

    private fun gzip(text: String): ByteArray =
        ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write(text.toByteArray()) } }.toByteArray()

    // A gateway such as Knox compresses an answer when the client accepts it.
    private fun HttpExchange.replyAsGateway(text: String) {
        if (requestHeaders.getFirst("Accept-Encoding").orEmpty().contains("gzip")) {
            responseHeaders.add("Content-Encoding", "gzip")
            reply(200, gzip(text))
        } else reply(200, text.toByteArray())
    }

    @Test
    fun `an upload can take longer than the operation timeout`() {
        val base = webHdfs { exchange ->
            exchange.requestBody.readBytes()
            Thread.sleep(2500)
            exchange.reply(201, ByteArray(0))
        }
        val source = File(dir, "big.csv").apply { writeText("a,b\n1,2\n") }
        val response = call("hdfs.upload", mapOf(
            "baseUrl" to base, "path" to "/big.csv", "source" to source.absolutePath, "timeoutSec" to 1))
        assertEquals(8, response.at("/result/bytes").asInt(), response.toString())
    }

    @Test
    fun `a compressing gateway does not change a downloaded file`() {
        val base = webHdfs { it.replyAsGateway("plain data") }
        val dest = File(dir, "out.txt")
        call("hdfs.download", mapOf("baseUrl" to base, "path" to "/f.txt", "dest" to dest.absolutePath))
        assertEquals("plain data", dest.readText())
    }

    @Test
    fun `a compressing gateway does not change a text preview`() {
        val base = webHdfs { it.replyAsGateway("plain data") }
        val result = call("hdfs.read", mapOf("baseUrl" to base, "path" to "/f.txt")).get("result")
        assertEquals("plain data", result.get("text").asText())
        assertEquals(10, result.get("bytes").asInt())
    }

    @Test
    fun `a text preview does not end in the middle of a character`() {
        val content = "caf\u00e9".toByteArray()
        val base = webHdfs { it.reply(200, content.copyOf(4)) }
        val result = call("hdfs.read", mapOf("baseUrl" to base, "path" to "/f.txt", "length" to 4)).get("result")
        assertEquals("caf", result.get("text").asText())
        assertEquals(3, result.get("bytes").asInt())
    }
}
