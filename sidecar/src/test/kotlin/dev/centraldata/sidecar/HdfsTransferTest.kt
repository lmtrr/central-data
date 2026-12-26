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
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.zip.GZIPOutputStream
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

private const val MB = 1024 * 1024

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
        s.createContext("/webhdfs") { it.reply(200, """{"Location":"$base/data","boolean":true}""".toByteArray()) }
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

    // The HttpFS server of Hadoop 2 ignores "noredirect".
    @Test
    fun `a server can send the file at once in place of the address of a DataNode`() {
        val content = """{"Location":"http://127.0.0.1:1/other"}"""
        val base = webHdfs { it.reply(404, ByteArray(0)) }
        server!!.removeContext("/webhdfs")
        server!!.createContext("/webhdfs") {
            it.responseHeaders.add("Content-Type", "application/octet-stream")
            it.replyAsGateway(content)
        }
        val read = call("hdfs.read", mapOf("baseUrl" to base, "path" to "/f.json"))
        assertEquals(content, read.at("/result/text").asText(), read.toString())
        val dest = File(dir, "f.json")
        val download = call("hdfs.download", mapOf("baseUrl" to base, "path" to "/f.json", "dest" to dest.absolutePath))
        assertEquals(content.length, download.at("/result/bytes").asInt(), download.toString())
        assertEquals(content, dest.readText())
    }

    private fun readGzip(content: ByteArray, vararg extra: Pair<String, Any>): JsonNode {
        val base = webHdfs { it.reply(200, content) }
        return call("hdfs.read", mapOf("baseUrl" to base, "path" to "/f.txt.gz", "gzip" to true, "length" to MB) + extra)
    }

    @Test
    fun `a gzip file gives its decompressed text`() {
        assertEquals(mapper.readTree("""{"offset":0,"bytes":5,"binary":false,"text":"caf\u00e9","truncated":false}"""),
            readGzip(gzip("caf\u00e9")).get("result"))
    }

    @Test
    fun `a cut gzip stream gives the first part of the text`() {
        val text = (1..5000).joinToString("\n")
        val cutSize = 1000
        val result = readGzip(gzip(text).copyOf(cutSize), "length" to cutSize).get("result")
        val part = result.get("text").asText()
        assertTrue(part.isNotEmpty() && text.startsWith(part), part)
        assertEquals(true, result.get("truncated").asBoolean())
    }

    @Test
    fun `the decompressed text stops at 1 MB`() {
        val result = readGzip(gzip("a".repeat(2 * MB))).get("result")
        assertEquals(MB, result.get("text").asText().length)
        assertEquals(true, result.get("truncated").asBoolean())
    }

    @Test
    fun `data that is not gzip gives a clear error`() {
        assertEquals("The file is not valid gzip data.", readGzip("plain data".toByteArray()).at("/error/message").asText())
    }

    @Test
    fun `an empty gzip file gives an empty text`() {
        val result = readGzip(ByteArray(0)).get("result")
        assertEquals("", result.get("text").asText())
        assertEquals(false, result.get("truncated").asBoolean())
    }

    @Test
    fun `a gzip read accepts only offset 0`() {
        assertEquals(RpcErrorCodes.INVALID_PARAMS, readGzip(gzip("text"), "offset" to 1).at("/error/code").asInt())
    }

    @Test
    fun `preview reads the rows of a compressed CSV file`() {
        val base = webHdfs { it.reply(200, gzip("id,name\n1,a\n")) }
        val response = call("hdfs.preview", mapOf("baseUrl" to base, "path" to "/t.csv.gz"))
        assertEquals("""[["1","a"]]""", response.at("/result/rows").toString(), response.toString())
    }

    @Test
    fun `preview reads the rows of compressed JSON and TSV files`() {
        val files = mapOf("/t.json.gz" to "{\"id\":\"1\"}", "/t.tsv.gz" to "id\n1\n")
        for ((path, content) in files) {
            val base = webHdfs { it.reply(200, gzip(content)) }
            val response = call("hdfs.preview", mapOf("baseUrl" to base, "path" to path))
            assertEquals("[[\"1\"]]", response.at("/result/rows").toString(), response.toString())
        }
    }

    /** Serves a file with a status of more than 64 MB. The data address keeps the offset and the length. */
    private fun largeWebHdfs(data: (HttpExchange) -> Unit): String {
        val base = webHdfs(data)
        server!!.removeContext("/webhdfs")
        server!!.createContext("/webhdfs") {
            val query = it.requestURI.query
            val isStatus = query.contains("op=GETFILESTATUS")
            val answer = if (isStatus) """{"FileStatus":{"length":${64 * MB + 1}}}""" else """{"Location":"$base/data?$query"}"""
            it.reply(200, answer.toByteArray())
        }
        return base
    }

    @Test
    fun `preview reads only the start of a CSV file that is larger than 64 MB`() {
        val queries = CopyOnWriteArrayList<String>()
        val block = "id,name\n".plus("1,a\n".repeat(MB)).toByteArray().copyOf(MB)
        val base = largeWebHdfs {
            queries += it.requestURI.query
            it.reply(200, block)
        }
        val response = call("hdfs.preview", mapOf("baseUrl" to base, "path" to "/t.csv", "limit" to 2))
        assertEquals("""[["1","a"],["1","a"]]""", response.at("/result/rows").toString(), response.toString())
        assertTrue(queries.single().contains("offset=0&length=$MB"), queries.toString())
    }
}
