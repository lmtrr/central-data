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
    private val others = mutableListOf<HttpServer>()

    @AfterEach
    fun stop() {
        server?.stop(0)
        others.forEach { it.stop(0) }
    }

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

    @Test
    fun `the log of a driver on a standalone cluster is found by the ID of the driver`() {
        var asked = ""
        val base = serve("/logPage/?driverId=driver-7&logType=stderr") { query ->
            asked = query
            SPARK_LOG.toByteArray()
        }
        logs(base, emptyMap())
        assertEquals("driverId=driver-7&logType=stderr&byteLength=65536", asked)
    }

    private val login = mapOf("username" to "me", "password" to "secret")

    private class Received(val path: String, val host: String?, val authorization: String?)

    /** Gives the address of a server that adds each request to [received]. */
    private fun recorder(received: MutableList<Received>, status: Int = 200, body: (String) -> String): String {
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        s.createContext("/") { exchange ->
            val path = exchange.requestURI.path
            received += Received(path, exchange.requestHeaders.getFirst("Host"), exchange.requestHeaders.getFirst("Authorization"))
            val bytes = body(path).toByteArray()
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        s.start()
        others += s
        return "http://127.0.0.1:${s.address.port}"
    }

    private fun executorsWithLog(logUrl: String) =
        """[{"id":"1","hostPort":"h:1","isActive":true,"executorLogs":{"stderr":"$logUrl/logPage/?appId=app"}}]"""

    @Test
    fun `the login does not go to another host in a log link`() {
        val received = mutableListOf<Received>()
        val worker = recorder(received) { SPARK_LOG }
        val history = recorder(mutableListOf()) { executorsWithLog(worker) }
        assertEquals("abc", logs(history, login)["text"].asText())
        assertEquals(listOf(null), received.map { it.authorization })
    }

    @Test
    fun `the error tells that another host needs a login that the app did not send`() {
        val worker = recorder(mutableListOf(), status = 401) { "" }
        val history = recorder(mutableListOf()) { executorsWithLog(worker) }
        val failure = assertThrows(IllegalStateException::class.java) { logs(history, login) }
        assertTrue("did not send your login to ${worker.removePrefix("http://")}" in failure.message!!, failure.message)
    }

    @Test
    fun `only the node address of the connection gets the login for a YARN log`() {
        val yarnLog = "LogType:stderr\nLogLength:4\nLogContents:\none\n"
        val received = mutableListOf<Received>()
        val node = recorder(received) { yarnLog }
        val history = recorder(mutableListOf()) { executorsWithYarnLog(node, active = true) }
        val addresses = login + mapOf("jobHistoryUrl" to "")
        assertEquals("one\n", logs(history, addresses + mapOf("nodeManagerUrl" to ""))["text"].asText())
        assertEquals(listOf(null), received.map { it.authorization })
        assertEquals("one\n", logs(history, addresses + mapOf("nodeManagerUrl" to node))["text"].asText())
        assertTrue(received.last().authorization != null)
    }

    @Test
    fun `the log of a YARN container comes first from the server that has it`() {
        for (active in listOf(true, false)) {
            val received = mutableListOf<Received>()
            val yarn = recorder(received) { "LogType:stderr\nLogLength:4\nLogContents:\none\n" }
            val spark = recorder(mutableListOf()) { executorsWithYarnLog(yarn, active) }
            logs(spark, mapOf("nodeManagerUrl" to yarn, "jobHistoryUrl" to yarn))
            val owner = if (active) "node" else "history"
            assertEquals(listOf("/ws/v1/$owner/containerlogs/container_1/stderr"), received.map { it.path })
        }
    }

    private fun executorsWithYarnLog(node: String, active: Boolean) =
        """[{"id":"1","hostPort":"h:1","isActive":$active,"executorLogs":{"stderr":"$node/node/containerlogs/container_1/me/stderr"}}]"""

    @Test
    fun `a log on the server of the connection uses its tunnel and its login`() {
        val received = mutableListOf<Received>()
        val tunnel = recorder(received) { path ->
            if (path.endsWith("/allexecutors")) executorsWithLog("http://spark.internal:18080") else SPARK_LOG
        }
        val hosts = mapOf(tunnel.substringAfterLast(':') to "spark.internal:18080")
        assertEquals("abc", logs(tunnel, login + mapOf("tunnelHosts" to hosts))["text"].asText())
        assertEquals("/log/", received.last().path)
        assertEquals("spark.internal:18080", received.last().host)
        assertEquals(received.first().authorization, received.last().authorization)
        assertTrue(received.last().authorization != null)
    }

    @Test
    fun `a log through the proxy of the master uses the login`() {
        val received = mutableListOf<Received>()
        val master = recorder(received) { path ->
            if (path == "/json/") """{"workers":[{"id":"worker-1","webuiaddress":"http://worker:8081"}]}""" else SPARK_LOG
        }
        val history = recorder(mutableListOf()) { executorsWithLog("http://worker:8081") }
        assertEquals("abc", logs(history, login + mapOf("masterUrl" to master))["text"].asText())
        assertEquals("/proxy/worker-1/log/", received.last().path)
        assertTrue(received.last().authorization != null)
    }

    // A master without `spark.ui.reverseProxy` answers each unknown path with its own page.
    @Test
    fun `the log comes from the worker when the master is not a proxy`() {
        val worker = recorder(mutableListOf()) { SPARK_LOG }
        val master = recorder(mutableListOf()) { path ->
            if (path == "/json/") """{"workers":[{"id":"worker-1","webuiaddress":"$worker"}]}""" else "<!DOCTYPE html><html></html>"
        }
        val history = recorder(mutableListOf()) { executorsWithLog(worker) }
        assertEquals("abc", logs(history, mapOf("masterUrl" to master))["text"].asText())
    }

    @Test
    fun `a log link without a host is a path on the master`() {
        val received = mutableListOf<Received>()
        val master = recorder(received) { path ->
            if (path.endsWith("/allexecutors")) executorsWithLog("/proxy/worker-1") else SPARK_LOG
        }
        val history = recorder(mutableListOf()) { executorsWithLog("/proxy/worker-1") }
        assertEquals("abc", logs(history, login + mapOf("masterUrl" to master))["text"].asText())
        assertEquals("/proxy/worker-1/log/", received.last().path)
        assertTrue(received.last().authorization != null)

        assertEquals("abc", logs("$master/proxy/app-1", emptyMap())["text"].asText())
        assertEquals("/proxy/worker-1/log/", received.last().path)

        val failure = assertThrows(IllegalStateException::class.java) { logs(history, emptyMap()) }
        assertTrue("Set the Spark master URL" in failure.message!!, failure.message)
    }

    private fun tunnelHosts(vararg servers: Pair<String, String>) =
        "tunnelHosts" to servers.associate { (url, authority) -> url.substringAfterLast(':') to authority }

    @Test
    fun `the log of a worker that joined a moment ago goes through the proxy of the master`() {
        val received = mutableListOf<Received>()
        var workers = """{"workers":[]}"""
        val master = recorder(received) { path -> if (path == "/json/") workers else SPARK_LOG }
        val worker = recorder(mutableListOf()) { SPARK_LOG }
        val history = recorder(mutableListOf()) { executorsWithLog(worker) }
        logs(history, mapOf("masterUrl" to master))
        workers = """{"workers":[{"id":"worker-1","webuiaddress":"$worker"}]}"""
        logs(history, mapOf("masterUrl" to master))
        assertEquals("/proxy/worker-1/log/", received.last().path)
    }

    @Test
    fun `a new server on the local port of an old tunnel does not get the cached data of the old server`() {
        var worker = "old"
        val paths = mutableListOf<Received>()
        val master = recorder(paths) { path ->
            if (path == "/json/") """{"workers":[{"id":"$worker","webuiaddress":"http://$worker:8081"}]}""" else SPARK_LOG
        }
        val history = recorder(mutableListOf()) { executorsWithLog("http://$worker:8081") }
        for (name in listOf("old", "new")) {
            worker = name
            val hosts = tunnelHosts(history to "$name-history:18080", master to "$name-master:8080")
            assertEquals("abc", logs(history, login + mapOf("masterUrl" to master, hosts))["text"].asText())
            assertEquals("/proxy/$name/log/", paths.last().path)
            assertEquals("$name-master:8080", paths.last().host)
        }
    }

    @Test
    fun `the servers of two SSH hosts with the same address do not share the cached data`() {
        var worker = "first"
        val paths = mutableListOf<Received>()
        val master = recorder(paths) { path ->
            if (path == "/json/") """{"workers":[{"id":"$worker","webuiaddress":"http://$worker:8081"}]}""" else SPARK_LOG
        }
        val history = recorder(mutableListOf()) { executorsWithLog("http://$worker:8081") }
        val hosts = tunnelHosts(history to "localhost:18080", master to "localhost:8080")
        for (name in listOf("first", "second")) {
            worker = name
            logs(history, mapOf("masterUrl" to master, hosts, "tunnel" to mapOf("sshHost" to name)))
            assertEquals("/proxy/$name/log/", paths.last().path)
        }
    }

    @Test
    fun `a failure of a master behind a tunnel has its real address`() {
        val master = recorder(mutableListOf(), status = 401) { "" }
        val history = recorder(mutableListOf()) { executorsWithLog("http://worker:8081") }
        val failure = assertThrows(IllegalStateException::class.java) {
            logs(history, login + mapOf("masterUrl" to master, tunnelHosts(master to "master:8080")))
        }
        assertTrue("HTTP 401 from http://master:8080/json/" in failure.message!!, failure.message)
        assertTrue("127.0.0.1" !in failure.message!!, failure.message)
    }

    private companion object {
        const val SPARK_LOG = "==== Bytes 0-3 of 3 of /work/app/1/stderr ====\nabc"
    }
}
