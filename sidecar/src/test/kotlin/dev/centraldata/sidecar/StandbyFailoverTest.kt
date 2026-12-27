package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.FailoverWait
import dev.centraldata.sidecar.handlers.HdfsUploadHandler
import dev.centraldata.sidecar.handlers.StandbyFailover
import dev.centraldata.sidecar.handlers.Transfers
import dev.centraldata.sidecar.handlers.registerHandlers
import dev.centraldata.sidecar.handlers.registerTransfers
import dev.centraldata.sidecar.handlers.requestFailure
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

private const val CLOSED = "http://127.0.0.1:1"
private const val KILL = "yarn.application.kill"
private val APPLICATION = "appId" to "application_1_2"
private val STANDBY_NAME_NODE = Answer(403,
    """{"RemoteException":{"exception":"StandbyException","message":"Operation category READ is not supported in state standby"}}""")
private val NOT_FOUND = Answer(404, "{}")
private val DONE = Answer(200, """{"boolean":true}""")
private val REFUSED = Answer(200, """{"boolean":false}""")
private const val METRICS = """{"clusterMetrics":{"appsRunning":3}}"""

/** The server closes the connection and sends nothing. */
private val NO_ANSWER = Answer(0, "")

private data class Answer(val status: Int, val body: String, val location: String? = null)

class StandbyFailoverTest {
    @TempDir lateinit var dir: File
    private val mapper = ObjectMapper().registerKotlinModule()
    private val transfers = Transfers(mapper)
    private val dispatcher = Dispatcher(mapper).also {
        registerHandlers(it, mapper)
        registerTransfers(it, mapper, transfers)
    }
    private val pool = Executors.newCachedThreadPool()
    private val nodes = CopyOnWriteArrayList<Node>()
    private val tunnels = mutableListOf<ServerSocket>()

    private inner class Node(@Volatile var answer: (String) -> Answer) {
        val requests = CopyOnWriteArrayList<String>()
        val server: HttpServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            executor = pool
            createContext("/") { exchange ->
                exchange.requestBody.readBytes()
                val request = "${exchange.requestMethod} ${exchange.requestURI}"
                requests += request
                val reply = answer(request)
                if (reply == NO_ANSWER) return@createContext exchange.close()
                reply.location?.let { exchange.responseHeaders.add("Location", it) }
                exchange.sendResponseHeaders(reply.status, reply.body.length.toLong())
                exchange.responseBody.use { it.write(reply.body.toByteArray()) }
            }
            start()
        }
        val port = server.address.port
        val url = "http://127.0.0.1:$port"

        init {
            nodes += this
        }
    }

    @AfterEach
    fun stop() {
        nodes.forEach { it.server.stop(0) }
        tunnels.forEach { it.close() }
        pool.shutdownNow()
    }

    private fun call(method: String, vararg params: Pair<String, Any>): JsonNode {
        val line = mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to mapOf(*params)))
        return mapper.valueToTree(dispatcher.dispatch(line))
    }

    private fun Node.pairWith(other: String) = arrayOf<Pair<String, Any>>("baseUrl" to url, "standbyUrl" to other)

    private fun error(response: JsonNode) = response.at("/error/message").asText()

    private fun standbyManager(active: String = CLOSED) = Node { request ->
        if (request.contains("/cluster/info")) Answer(200, """{"clusterInfo":{"haState":"STANDBY"}}""")
        else Answer(307, "This is standby RM. The redirect url is: $active", active)
    }

    private fun activeManager() = Node { request ->
        when {
            request.startsWith("PUT") -> Answer(202, """{"state":"ACCEPTED"}""")
            request.contains("/cluster/info") -> Answer(200, """{"clusterInfo":{"haState":"ACTIVE","resourceManagerVersion":"3.3.6"}}""")
            else -> Answer(200, METRICS)
        }
    }

    @Test
    fun `a ResourceManager in standby gives a clear error, and the app does not follow its Location header`() {
        val active = activeManager()
        val standby = standbyManager(active.url)
        val expected = "The ResourceManager at 127.0.0.1:${standby.port} is in standby. " +
            "Set the address of the second ResourceManager in the connection."
        assertEquals(expected, error(call("yarn.version", "baseUrl" to standby.url)))
        assertEquals(expected, error(call("yarn.metrics", "baseUrl" to standby.url)))
        assertEquals(expected, error(call(KILL, "baseUrl" to standby.url, APPLICATION)))
        assertEquals(expected, error(call("yarn.containers", "baseUrl" to standby.url, "attemptId" to "appattempt_1_2_1")))
        assertEquals(emptyList<String>(), active.requests)
    }

    @Test
    fun `a NameNode in standby gives a clear error`() {
        val standby = Node { STANDBY_NAME_NODE }
        assertEquals("The NameNode at 127.0.0.1:${standby.port} is in standby. Set the address of the second NameNode in the connection.",
            error(call("hdfs.status", "baseUrl" to standby.url, "path" to "/")))
    }

    @Test
    fun `the error of a server behind a tunnel has its real address`() {
        val standby = standbyManager()
        val message = error(call("yarn.version", "baseUrl" to standby.url, "tunnelHosts" to mapOf("${standby.port}" to "rm1:8088")))
        assertTrue(message.startsWith("The ResourceManager at rm1:8088 is in standby."), message)
    }

    @Test
    fun `a read goes to the second address, and the next request starts there`() {
        val standby = standbyManager()
        val active = activeManager()
        val pair = standby.pairWith(active.url)
        assertEquals("3.3.6", call("yarn.version", *pair).at("/result/resourceManagerVersion").asText())
        assertEquals(3, call("yarn.metrics", *pair).at("/result/appsRunning").asInt())
        assertEquals(listOf("GET /ws/v1/cluster/info"), standby.requests)
    }

    @Test
    fun `the app goes back to the first address when the servers swap`() {
        val first = standbyManager()
        val second = activeManager()
        val pair = first.pairWith(second.url)
        call("yarn.metrics", *pair)
        first.answer = second.answer.also { second.answer = first.answer }
        assertEquals(3, call("yarn.metrics", *pair).at("/result/appsRunning").asInt())
    }

    @Test
    fun `a server that is not reachable makes the app use the second address`() {
        val active = activeManager()
        val response = call("yarn.metrics", "baseUrl" to CLOSED, "standbyUrl" to active.url)
        assertEquals(3, response.at("/result/appsRunning").asInt(), response.toString())
    }

    private fun rawServer(handle: (Socket) -> Unit) = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).also { socket ->
        tunnels += socket
        pool.execute {
            while (!socket.isClosed) runCatching {
                val connection = socket.accept()
                pool.execute { runCatching { connection.use(handle) } }
            }
        }
    }

    private fun Socket.readRequest() = getInputStream().read(ByteArray(4096))

    // The ssh program accepts the local connection, and closes it when the server behind it is down.
    private fun deadTunnel(resets: Boolean) = rawServer {
        if (resets) it.setSoLinger(true, 0) else it.readRequest()
    }

    private fun silentServer() = rawServer { Thread.sleep(60_000) }

    private fun ServerSocket.url(scheme: String = "http") = "$scheme://127.0.0.1:$localPort"

    private fun ServerSocket.tunnelTo(server: String) = "tunnelHosts" to mapOf("$localPort" to server)

    @Test
    fun `a read goes to the second address when the first server is down behind a tunnel`() {
        for (scheme in listOf("http", "https")) for (resets in listOf(false, true)) {
            val active = activeManager()
            val tunnel = deadTunnel(resets)
            val hosts = tunnel.tunnelTo("rm1-$resets:8088")
            val response = call("yarn.metrics", "baseUrl" to tunnel.url(scheme), "standbyUrl" to active.url, hosts)
            assertEquals(3, response.at("/result/appsRunning").asInt(), "$scheme $resets $response")
            assertEquals("Cannot reach rm1-$resets:8088 through the SSH tunnel. The connection closed without an answer.",
                error(call("yarn.metrics", "baseUrl" to tunnel.url(scheme), hosts)))
        }
    }

    // Linux can report a reset while the client still opens the connection.
    @Test
    fun `a reset during the connect to a tunnel counts as a closed connection`() {
        fun message(cause: java.io.IOException): String? {
            val failure = java.net.ConnectException(cause.message).apply { initCause(cause) }
            val hosts = mapper.valueToTree<JsonNode>(mapOf("tunnelHosts" to mapOf("5001" to "rm1:8088")))
            return requestFailure(failure, URI.create("http://127.0.0.1:5001/ws"), 15, hosts).message
        }
        assertEquals("Cannot reach rm1:8088 through the SSH tunnel. The connection closed without an answer.",
            message(java.net.SocketException("Connection reset by peer")))
        assertEquals("Cannot connect to http://rm1:8088/ws", message(java.net.ConnectException("Connection refused")))
    }

    @Test
    fun `a TLS alert behind a tunnel does not go to the second address`() {
        val second = activeManager()
        val fatalHandshakeFailure = byteArrayOf(21, 3, 3, 0, 2, 2, 40)
        val tunnel = rawServer {
            it.readRequest()
            it.getOutputStream().write(fatalHandshakeFailure)
            it.readRequest()
        }
        val message = error(call("yarn.metrics", "baseUrl" to tunnel.url("https"), "standbyUrl" to second.url, tunnel.tunnelTo("rm1:8090")))
        assertTrue(message.startsWith("rm1:8090 refused the TLS settings"), message)
        assertEquals(emptyList<String>(), second.requests)
    }

    @Test
    fun `only a connection without an answer counts as closed without an answer`() {
        fun message(reply: String): String {
            val tunnel = rawServer { it.readRequest(); it.getOutputStream().write(reply.toByteArray()) }
            return error(call("yarn.metrics", "baseUrl" to tunnel.url(), tunnel.tunnelTo("rm1:8088")))
        }
        assertEquals("Cannot reach rm1:8088 through the SSH tunnel. The connection closed before the end of the answer.",
            message("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc"))
        assertEquals("rm1:8088 did not answer with HTTP. Check the port of the connection, or use https:// in the address.", message("this is not HTTP\r\n\r\n"))
    }

    @Test
    fun `a silent server behind a tunnel makes a read use the second address, but not a change`() {
        val second = activeManager()
        val tunnel = silentServer()
        val pair = arrayOf<Pair<String, Any>>("baseUrl" to tunnel.url(), "standbyUrl" to second.url, "timeoutSec" to 1, tunnel.tunnelTo("rm1:8088"))
        assertEquals("Request to http://rm1:8088/ws/v1/cluster/apps/application_1_2/state timed out after 1 s", error(call(KILL, *pair, APPLICATION)))
        assertEquals(emptyList<String>(), second.requests)
        assertEquals(3, call("yarn.metrics", *pair).at("/result/appsRunning").asInt())
    }

    @Test
    fun `a read goes to the second address when the first server accepts the connection but does not answer in time`() {
        val second = activeManager()
        val frozen = silentServer()
        val response = call("yarn.metrics", "baseUrl" to frozen.url(), "standbyUrl" to second.url, "timeoutSec" to 1)
        assertEquals(3, response.at("/result/appsRunning").asInt(), response.toString())
        assertEquals("Request to ${frozen.url()}/ws/v1/cluster/metrics timed out after 1 s",
            error(call("yarn.metrics", "baseUrl" to frozen.url(), "timeoutSec" to 1)))
    }

    @Test
    fun `a read goes to the second address when the first server closes the connection`() {
        val second = Node { Answer(200, """{"FileStatus":{"type":"FILE"}}""") }
        val first = Node { NO_ANSWER }
        val response = call("hdfs.status", *first.pairWith(second.url), "path" to "/a")
        assertEquals("FILE", response.at("/result/type").asText(), response.toString())
        assertEquals("Cannot reach 127.0.0.1:${first.port}. The connection closed without an answer.",
            error(call("hdfs.status", "baseUrl" to first.url, "path" to "/a")))
    }

    @Test
    fun `a change that gets no answer does not go to the second address`() {
        val changes = listOf(
            KILL to arrayOf<Pair<String, Any>>(APPLICATION),
            "hdfs.delete" to arrayOf<Pair<String, Any>>("path" to "/a"),
            "hdfs.mkdir" to arrayOf<Pair<String, Any>>("path" to "/a"),
            "hdfs.rename" to arrayOf<Pair<String, Any>>("path" to "/a", "destination" to "/b"),
            "hdfs.setPermission" to arrayOf<Pair<String, Any>>("path" to "/a", "permission" to "644"),
            "hdfs.upload" to arrayOf<Pair<String, Any>>("path" to TARGET, source()),
        )
        val noAnswers = listOf({ NO_ANSWER }, { Thread.sleep(3000); DONE })
        val calls = noAnswers.flatMap { noAnswer -> changes.map { (method, params) ->
            Callable {
                val first = Node { if (it.startsWith("GET")) NOT_FOUND else noAnswer() }
                val second = Node { if (it.startsWith("GET")) NOT_FOUND else DONE }
                val response = call(method, *first.pairWith(second.url), *params, "timeoutSec" to 1)
                assertTrue(response.has("error"), "$method $response")
                assertEquals(1, first.requests.count { !it.startsWith("GET") }, "$method ${first.requests}")
                assertEquals(emptyList<String>(), second.requests, method)
            }
        } }
        pool.invokeAll(calls).forEach { it.get() }
    }

    @Test
    fun `a proxy that refuses the connection keeps its own error`() {
        val refusal = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n".toByteArray()
        val port = rawServer { it.readRequest(); it.getOutputStream().write(refusal) }.localPort
        val message = error(call("hdfs.status", "baseUrl" to "https://nn1:9871", "path" to "/",
            "proxy" to mapOf("mode" to "http", "host" to "127.0.0.1", "port" to port)))
        assertEquals("The proxy 127.0.0.1:$port refused the connection to nn1:9871 (HTTP 403).", message)
    }

    @Test
    fun `the HTTP error of a server behind a tunnel has its real address`() {
        val node = Node { Answer(500, "") }
        val hosts = "tunnelHosts" to mapOf("${node.port}" to "h1:80")
        assertEquals("HTTP 500 from http://h1:80/ws/v1/cluster/metrics", error(call("yarn.metrics", "baseUrl" to node.url, hosts)))
        assertEquals("HTTP 500 from http://h1:80/webhdfs/v1?op=GETFILESTATUS",
            error(call("hdfs.status", "baseUrl" to node.url, "path" to "/", hosts)))
    }

    /** A proxy that reaches only the server rm2. */
    private fun proxy() = "proxy" to mapOf("mode" to "http", "host" to "127.0.0.1", "port" to rawServer {
        val request = it.getInputStream().bufferedReader().readLine()
        val body = if (request.contains("//rm2")) METRICS else ""
        val status = if (body.isEmpty()) "503 Service Unavailable" else "200 OK"
        it.getOutputStream().write("HTTP/1.1 $status\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
    }.localPort)

    @Test
    fun `a read goes to the second address when the proxy cannot reach the first server`() {
        val proxy = proxy()
        val response = call("yarn.metrics", "baseUrl" to "http://rm1:8088", "standbyUrl" to "http://rm2:8088", proxy)
        assertEquals(3, response.at("/result/appsRunning").asInt(), response.toString())
        assertEquals("Cannot reach nn1:9871 through the proxy (HTTP 503). Cannot reach nn2:9871 through the proxy (HTTP 503).",
            error(call("hdfs.status", "baseUrl" to "https://nn1:9871", "standbyUrl" to "https://nn2:9871", "path" to "/", proxy)))
        assertEquals("HTTP 503 from http://nn1:9870/webhdfs/v1?op=GETFILESTATUS. HTTP 503 from http://nn2:9870/webhdfs/v1?op=GETFILESTATUS.",
            error(call("hdfs.status", "baseUrl" to "http://nn1:9870", "standbyUrl" to "http://nn2:9870", "path" to "/", proxy)))
    }

    @Test
    fun `an HTTP 503 of a change or without a proxy does not go to the second address`() {
        val change = error(call(KILL, "baseUrl" to "http://rm1:8088", "standbyUrl" to "http://rm2:8088", APPLICATION, proxy()))
        assertEquals("HTTP 503 from http://rm1:8088/ws/v1/cluster/apps/application_1_2/state", change)
        val first = Node { Answer(503, "") }
        val second = activeManager()
        assertTrue(error(call("yarn.metrics", *first.pairWith(second.url))).startsWith("HTTP 503"))
        assertEquals(emptyList<String>(), second.requests)
    }

    @Test
    fun `only the redirect status of Hadoop means standby`() {
        val noActiveServer = Node { Answer(307, "Can not find any active RM. Will retry in next 5 seconds.") }
        assertTrue(error(call("yarn.metrics", "baseUrl" to noActiveServer.url)).contains("is in standby"))
        for (status in listOf(301, 302, 303, 308)) {
            val login = Node { Answer(status, "", "https://login/") }
            val message = error(call("yarn.metrics", "baseUrl" to login.url))
            assertTrue(message.startsWith("The server redirects this request to https://login/."), message)
        }
    }

    @Test
    fun `the log of a container needs no ResourceManager`() {
        val node = Node { Answer(200, "LogLength:3\nLogContents:\nabcEnd of LogType:x") }
        val response = call("yarn.log", "nodeUrl" to node.url, "source" to "NODE", "file" to "stderr",
            "containerId" to "container_1_2_3_4", "standbyUrl" to CLOSED)
        assertEquals("abc", response.at("/result/text").asText(), response.toString())
    }

    @Test
    fun `the next request starts at the second address also after an error from there, but not after a timeout`() {
        val standby = Node { STANDBY_NAME_NODE }
        val missing = Node { NOT_FOUND }
        repeat(2) { call("hdfs.status", *standby.pairWith(missing.url), "path" to "/x") }
        assertEquals(1, standby.requests.size)

        val other = Node { STANDBY_NAME_NODE }
        val slow = Node { Thread.sleep(3000); DONE }
        repeat(2) { call("hdfs.status", *other.pairWith(slow.url), "path" to "/x", "timeoutSec" to 1) }
        assertEquals(2, other.requests.size)
    }

    @Test
    fun `a change without an answer from a tunnel does not go to the second address`() {
        val second = activeManager()
        val tunnel = deadTunnel(resets = false)
        val response = call(KILL, "baseUrl" to "http://127.0.0.1:${tunnel.localPort}", "standbyUrl" to second.url, APPLICATION,
            "tunnelHosts" to mapOf("${tunnel.localPort}" to "rm1:8088"))
        assertTrue(response.has("error"), response.toString())
        assertEquals(emptyList<String>(), second.requests)
    }

    @Test
    fun `a change that the standby server refuses goes one time to the second address`() {
        val standby = standbyManager()
        val active = activeManager()
        assertEquals("ACCEPTED", call(KILL, *standby.pairWith(active.url), APPLICATION).at("/result/state").asText())
        assertEquals(1, active.requests.size)
    }

    @Test
    fun `a change without an answer in time does not go to the second address`() {
        val slow = Node { Thread.sleep(3000); DONE }
        val second = activeManager()
        val message = error(call(KILL, *slow.pairWith(second.url), APPLICATION, "timeoutSec" to 1))
        assertTrue(message.contains("timed out after 1 s"), message)
        assertEquals(emptyList<String>(), second.requests)
    }

    @Test
    fun `a different error does not go to the second address`() {
        val first = Node { NOT_FOUND }
        val second = Node { DONE }
        assertTrue(error(call("hdfs.status", *first.pairWith(second.url), "path" to "/x")).contains("HTTP 404"))
        assertEquals(emptyList<String>(), second.requests)
    }

    @Test
    fun `the error has both reasons when no server can answer`() {
        val standby = standbyManager()
        assertEquals("The ResourceManager at 127.0.0.1:${standby.port} is in standby. Cannot connect to $CLOSED/ws/v1/cluster/info.",
            error(call("yarn.version", *standby.pairWith(CLOSED))))
    }

    @Test
    fun `a DataNode that is not reachable is not a reason to use the second NameNode`() {
        val first = Node { Answer(200, """{"Location":"$CLOSED/data"}""") }
        val second = Node { DONE }
        val message = error(call("hdfs.read", *first.pairWith(second.url), "path" to "/a.txt"))
        assertEquals("Cannot connect to $CLOSED/data", message)
        assertEquals(emptyList<String>(), second.requests)
    }

    @Test
    fun `a rename checks the destination on the active NameNode`() {
        val standby = Node { STANDBY_NAME_NODE }
        val active = Node { DONE }
        val message = error(call("hdfs.rename", *standby.pairWith(active.url), "path" to "/a", "destination" to "/b"))
        assertEquals("/b already exists.", message)
        assertEquals(listOf("GET /webhdfs/v1/b?op=GETFILESTATUS"), standby.requests)
    }

    private fun source() = "source" to File(dir, "a.csv").apply { writeText("a,b\n") }.path

    /** Two NameNodes with the same files. Only the [active] one accepts requests. The first node is also the DataNode. */
    private inner class Cluster(vararg old: Pair<String, String>, private val refusal: Answer = STANDBY_NAME_NODE) {
        val files: MutableMap<String, String> = ConcurrentHashMap(old.toMap())
        val writes = CopyOnWriteArrayList<String>()
        @Volatile var isDataRefused = false
        @Volatile var active = 0
        @Volatile var beforeAnswer: (String) -> Unit = {}
        val nodes = List(2) { index -> Node { request -> answer(index, request) } }
        val params = arrayOf(*nodes[0].pairWith(nodes[1].url), "path" to TARGET, source(),
            "tunnelHosts" to mapOf("${nodes[0].port}" to "nn1:9870", "${nodes[1].port}" to "nn2:9870"))

        private fun answer(index: Int, request: String): Answer {
            beforeAnswer(request)
            val uri = URI.create(request.substringAfter(' '))
            if (uri.path.startsWith(DATA) && isDataRefused) return Answer(500, "")
            if (uri.path.startsWith(DATA)) return Answer(201, "").also {
                files[uri.path.removePrefix(DATA)] = "new"
                writes += request
            }
            if (index != active) return refusal
            val path = uri.path.removePrefix("/webhdfs/v1")
            val query = uri.query.split("&").associate { it.substringBefore("=") to it.substringAfter("=") }
            return when (query["op"]) {
                "GETFILESTATUS" -> if (path in files) Answer(200, """{"FileStatus":{"type":"FILE"}}""") else NOT_FOUND
                "CREATE" -> Answer(200, """{"Location":"${nodes[0].url}$DATA$path"}""")
                "RENAME" -> rename(path, query.getValue("destination"))
                else -> if (files.remove(path) != null) DONE else REFUSED
            }
        }

        /** From the first request that [starts] accepts, no NameNode is active. After some refused requests, the second one is. */
        fun failOver(ends: Boolean = true, starts: (String) -> Boolean) {
            var refused = 0
            beforeAnswer = { request ->
                if (active == 0 && starts(request)) active = NONE
                if (active == NONE && ends && ++refused > REQUESTS_WITHOUT_ACTIVE_SERVER) active = 1
            }
        }

        // As HttpFS, this cluster has no rename that replaces a file.
        private fun rename(from: String, to: String): Answer {
            if (to in files) return REFUSED
            files[to] = files.remove(from) ?: return REFUSED
            return DONE
        }
    }

    @Test
    fun `an upload goes to the second NameNode before it writes data`() {
        val cluster = Cluster()
        // The NameNode goes to standby between the check of the target and the start of the file.
        cluster.beforeAnswer = { if (it.contains("op=CREATE")) cluster.active = 1 }
        val response = call("hdfs.upload", *cluster.params)
        assertEquals(4, response.at("/result/bytes").asInt(), response.toString())
        assertEquals(mapOf(TARGET to "new"), cluster.files)
    }

    @Test
    fun `an upload does not start again after it wrote data, and the active NameNode removes its temporary file`() {
        for (refusal in listOf(STANDBY_NAME_NODE, NO_ANSWER)) for (start in 0..1) {
            val cluster = Cluster(refusal = refusal)
            cluster.active = start
            // The app remembers the active NameNode.
            call("hdfs.status", *cluster.params)
            cluster.beforeAnswer = { if (cluster.writes.isNotEmpty()) cluster.active = 1 - start }
            val message = error(call("hdfs.upload", *cluster.params))
            assertTrue(message.contains("nn${start + 1}:9870"), message)
            assertFalse(message.contains("Set the address") || message.contains("temporary file"), message)
            assertEquals(emptyMap<String, String>(), cluster.files)
            assertEquals(1, cluster.writes.size)
        }
    }

    @Test
    fun `an upload is complete when the NameNode changes after the rename`() {
        val cluster = Cluster()
        cluster.beforeAnswer = { if (TARGET in cluster.files) cluster.active = 1 }
        val response = call("hdfs.upload", *cluster.params)
        assertEquals(4, response.at("/result/bytes").asInt(), response.toString())
        assertEquals(mapOf(TARGET to "new"), cluster.files)
        assertEquals(1, cluster.writes.size)
    }

    @Test
    fun `an upload gets the old file back when the NameNode changes during the replace`() {
        val cluster = Cluster(TARGET to "old")
        cluster.beforeAnswer = { if (TARGET !in cluster.files) cluster.active = 1 }
        val message = error(call("hdfs.upload", *cluster.params, "overwrite" to true))
        assertEquals("The NameNode at nn1:9870 is in standby.", message)
        assertEquals(mapOf(TARGET to "old"), cluster.files)
        assertEquals(1, cluster.writes.size)
    }

    /** Makes the wait of an upload for an active NameNode short. */
    private fun waitForActive(limit: Duration = Duration.ofSeconds(20), interval: Duration = Duration.ofMillis(10)) =
        dispatcher.register("hdfs.upload", StandbyFailover().wrap(
            HdfsUploadHandler(mapper, transfers, FailoverWait(interval, limit))))

    @Test
    fun `an upload waits for an active NameNode to remove its temporary file`() {
        waitForActive()
        for (refusal in listOf(STANDBY_NAME_NODE, NO_ANSWER)) {
            val cluster = Cluster(refusal = refusal)
            cluster.failOver { cluster.writes.isNotEmpty() }
            val message = error(call("hdfs.upload", *cluster.params))
            assertTrue(message.contains("nn1:9870") && !message.contains("temporary file"), message)
            assertEquals(emptyMap<String, String>(), cluster.files)
            assertEquals(1, cluster.writes.size)
        }
    }

    @Test
    fun `an upload waits for an active NameNode to check the renamed file`() {
        waitForActive()
        val cluster = Cluster()
        cluster.failOver { TARGET in cluster.files }
        val response = call("hdfs.upload", *cluster.params)
        assertEquals(4, response.at("/result/bytes").asInt(), response.toString())
        assertEquals(mapOf(TARGET to "new"), cluster.files)
    }

    @Test
    fun `an upload waits for an active NameNode to get the old file back`() {
        waitForActive()
        // The first server changes before the check of the first rename, or at the start of the second rename.
        for (operation in listOf("op=", "op=RENAME")) {
            val cluster = Cluster(TARGET to "old")
            cluster.failOver { TARGET !in cluster.files && it.contains(operation) }
            val message = error(call("hdfs.upload", *cluster.params, "overwrite" to true))
            assertEquals("The NameNode at nn1:9870 is in standby.", message)
            assertEquals(mapOf(TARGET to "old"), cluster.files)
            assertEquals(1, cluster.writes.size)
        }
    }

    @Test
    fun `an upload that cannot check the renamed file does not say that it failed`() {
        waitForActive(limit = Duration.ofMillis(50))
        val cluster = Cluster()
        cluster.failOver(ends = false) { TARGET in cluster.files }
        assertEquals("The app renamed the file to $TARGET, but it could not check the result. The NameNode at nn2:9870 is in standby.",
            error(call("hdfs.upload", *cluster.params)))

        val replaced = Cluster(TARGET to "old")
        replaced.failOver(ends = false) { replaced.files[TARGET] == "new" }
        val message = error(call("hdfs.upload", *replaced.params, "overwrite" to true))
        val backup = replaced.files.keys.single { it != TARGET }
        assertTrue(message.startsWith("The app renamed the file to $TARGET,") && message.endsWith("The old file is $backup."), message)
        assertEquals("old", replaced.files[backup])
    }

    @Test
    fun `a stop ends the wait for an active NameNode`() {
        waitForActive(limit = Duration.ofMinutes(5), interval = Duration.ofSeconds(60))
        val cluster = Cluster()
        cluster.isDataRefused = true
        val cleanup = CountDownLatch(1)
        cluster.failOver(ends = false) { it.startsWith("DELETE") }
        val change = cluster.beforeAnswer
        cluster.beforeAnswer = {
            change(it)
            if (cluster.active == NONE && it.startsWith("GET")) cleanup.countDown()
        }
        val upload = pool.submit(Callable { call("hdfs.upload", *cluster.params, "transferId" to "t") })
        assertTrue(cleanup.await(20, TimeUnit.SECONDS))
        // The wait starts after the last answer.
        Thread.sleep(300)
        assertTrue(call("transfer.cancel", "id" to "t").at("/result/stopped").asBoolean())
        val message = error(upload.get(20, TimeUnit.SECONDS))
        assertTrue(message.startsWith("The transfer was stopped.\nThe app could not remove the temporary file"), message)
    }

    @Test
    fun `the answer of the active NameNode that no temporary file exists is final`() {
        val cluster = Cluster()
        cluster.isDataRefused = true
        assertTrue(error(call("hdfs.upload", *cluster.params)).contains("HTTP 500"))
        assertEquals(1, cluster.nodes[0].requests.count { it.startsWith("DELETE") })
        assertEquals(emptyList<String>(), cluster.nodes[1].requests)
    }

    @Test
    fun `the error of a standby server tells why the tunnel to the second server is not open`() {
        val standby = Node { STANDBY_NAME_NODE }
        assertEquals("The NameNode at 127.0.0.1:${standby.port} is in standby. " +
            "The app could not open the SSH tunnel to the second NameNode: ssh tunnel failed: no route",
            error(call("hdfs.status", "baseUrl" to standby.url, "path" to "/", "standbyError" to "ssh tunnel failed: no route")))
    }

    private companion object {
        const val NONE = -1
        const val REQUESTS_WITHOUT_ACTIVE_SERVER = 7
        const val TARGET = "/a.csv"
        const val DATA = "/data"
    }
}
