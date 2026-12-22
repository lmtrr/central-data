package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import java.net.InetSocketAddress
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class SparkLogsTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private var server: HttpServer? = null

    @AfterEach
    fun stop() { server?.stop(0) }

    private fun serve(logPath: String, body: (String) -> ByteArray): String {
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val base = "http://127.0.0.1:${s.address.port}"
        val executors = """[{"id":"1","hostPort":"h:1","isActive":true,"executorLogs":{"stderr":"$base$logPath"}}]"""
        s.createContext("/") { exchange ->
            val bytes = if (exchange.requestURI.path.endsWith("/allexecutors")) executors.toByteArray()
                else body(exchange.requestURI.rawQuery.orEmpty())
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        s.start()
        server = s
        return base
    }

    private fun logs(base: String, extra: Map<String, Any>): JsonNode {
        val params = mapOf("baseUrl" to base, "appId" to "app", "executorId" to "1", "logType" to "stderr",
            "nodeManagerUrl" to base, "jobHistoryUrl" to base) + extra
        val response = mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(
            mapOf("jsonrpc" to "2.0", "id" to 1, "method" to "spark.logs", "params" to params)))))
        return response.get("result") ?: error(response.toString())
    }

    // The NodeManager answers with the last N bytes of the file.
    private fun yarn(log: String, trailer: String = "\nEnd of LogType:stderr\n"): String = serve("/node/containerlogs/container_1/me/stderr") { query ->
        val size = Regex("size=-(\\d+)").find(query)!!.groupValues[1].toInt()
        val bytes = log.toByteArray()
        "LogType:stderr\nLogLength:${bytes.size}\nLogContents:\n".toByteArray() +
            bytes.copyOfRange(maxOf(0, bytes.size - size), bytes.size) + trailer.toByteArray()
    }

    @Test
    fun `a YARN log needs no address of the node, because Spark tells it`() {
        val base = yarn("one\n")
        assertEquals("one\n", logs(base, mapOf("nodeManagerUrl" to "", "jobHistoryUrl" to ""))["text"].asText())
        assertEquals("one\n", logs(base, mapOf("nodeManagerUrl" to "http://127.0.0.1:1"))["text"].asText())
        val failure = assertThrows(IllegalStateException::class.java) {
            logs(base, mapOf("nodeManagerUrl" to "http://127.0.0.1:1", "jobHistoryUrl" to ""))
        }
        assertTrue("${RpcErrorCodes.YARN_LOGS_UNAVAILABLE}" in failure.message!!)
        assertTrue("Cannot connect to http://127.0.0.1:1" in failure.message!!)
    }

    // Hadoop 3 does not start a new line for the end mark of a running container.
    @Test
    fun `a YARN log of a running container is complete and has no end mark`() {
        val trailer = "End of LogType:stderr.This log file belongs to a running container (container_1) and so may not be complete.\n"
        for (log in listOf("one\ntwo\n", "one\ntw", "")) {
            val base = yarn(log, trailer)
            for (length in listOf(100, 3)) {
                val chunk = logs(base, mapOf("byteLength" to length))
                assertEquals(log.takeLast(length), chunk["text"].asText())
                assertEquals(log.length, chunk["end"].asInt())
            }
            server!!.stop(0)
        }
    }

    @Test
    fun `a YARN log with accents reports byte positions`() {
        val log = "\u00e9\u00e9\u00e9\nabc\n"
        val base = yarn(log)
        val chunk = logs(base, mapOf("byteLength" to 100))
        assertEquals(0, chunk["start"].asInt())
        assertEquals(log.toByteArray().size, chunk["end"].asInt())
        assertEquals(log, chunk["text"].asText())
    }

    @Test
    fun `following a YARN log with accents returns only the new bytes`() {
        val base = yarn("\u00e9\u00e9\u00e9\nabc\n")
        val chunk = logs(base, mapOf("byteLength" to 100, "offset" to 2))
        assertEquals("\u00e9\u00e9\nabc\n", chunk["text"].asText())
        assertEquals(2, chunk["start"].asInt())
        assertEquals(11, chunk["end"].asInt())
    }

    @Test
    fun `a YARN chunk that starts inside a character starts at the next one`() {
        val base = yarn("\u00e9abc")
        val chunk = logs(base, mapOf("byteLength" to 4))
        assertEquals("abc", chunk["text"].asText())
        assertEquals(2, chunk["start"].asInt())
        assertEquals(5, chunk["end"].asInt())
    }

    @Test
    fun `the line break after the Spark header is not part of the log`() {
        val base = serve("/logPage/?appId=app&executorId=1&logType=stderr") {
            "==== Bytes 5-8 of 8 of /work/app/1/stderr ====\nabc".toByteArray()
        }
        assertEquals("abc", logs(base, mapOf("offset" to 5))["text"].asText())
    }
}
