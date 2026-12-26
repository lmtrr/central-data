package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress

class HttpHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private var server: HttpServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
    }

    @Volatile private var lastQuery: String? = null

    private fun stub(path: String, body: String, expectedAuth: String? = null): String {
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        s.createContext(path) { exchange ->
            lastQuery = exchange.requestURI.query
            val authorized = expectedAuth == null ||
                exchange.requestHeaders.getFirst("Authorization") == expectedAuth
            val bytes = if (authorized) body.toByteArray() else ByteArray(0)
            exchange.sendResponseHeaders(if (authorized) 200 else 401, bytes.size.toLong())
            if (bytes.isNotEmpty()) exchange.responseBody.use { it.write(bytes) }
            else exchange.responseBody.close()
            exchange.close()
        }
        s.start()
        server = s
        return "http://127.0.0.1:${s.address.port}"
    }

    private fun call(method: String, params: Map<String, String>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
            """{"jsonrpc":"2.0","id":1,"method":"$method","params":${mapper.writeValueAsString(params)}}""")))

    private fun call(method: String, baseUrl: String): JsonNode =
        call(method, mapOf("baseUrl" to baseUrl))

    @Test
    fun `spark applications returns typed list`() {
        val base = stub("/api/v1/applications",
            """[{"id":"app-1","name":"job","attempts":[{"startTime":"2024-01-01T00:00:00.000GMT","completed":true}]}]""")
        val result = call("spark.applications", base).get("result")
        assertEquals("app-1", result[0].get("id").asText())
        assertEquals("job", result[0].get("name").asText())
        assertEquals(1, result[0].get("attempts").size())
        assertEquals(true, result[0].get("attempts")[0].get("completed").asBoolean())
    }

    @Test
    fun `spark application returns one application, and null when the server does not have it`() {
        val base = stub("/api/v1/applications/app-1",
            """{"id":"app-1","name":"job","attempts":[{"startTime":"2024-01-01T00:00:00.000GMT","completed":true}]}""")
        val result = call("spark.application", mapOf("baseUrl" to base, "appId" to "app-1")).get("result")
        assertEquals("job", result.get("name").asText())
        assertEquals(true, result.get("attempts")[0].get("completed").asBoolean())
        val missing = call("spark.application", mapOf("baseUrl" to base, "appId" to "gone"))
        assertEquals(true, missing.path("result").isNull, missing.toString())
    }

    @Test
    fun `a running spark application has no end time and no duration`() {
        val running = """{"id":"app-1","name":"job","attempts":[{"startTime":"2024-01-01T00:00:00.000GMT",
            "endTime":"1969-12-31T23:59:59.999GMT","endTimeEpoch":-1,"duration":0,"completed":false}]}"""
        val one = call("spark.application", mapOf("baseUrl" to stub("/api/v1/applications/app-1", running), "appId" to "app-1")).get("result")
        stop()
        val list = call("spark.applications", stub("/api/v1/applications", "[$running]")).get("result")
        for (attempt in listOf(one, list[0]).map { it.get("attempts")[0] }) {
            assertEquals(listOf(true, true), listOf("endTime", "duration").map { !attempt.hasNonNull(it) })
        }
    }

    @Test
    fun `yarn applications returns typed app list`() {
        val base = stub("/ws/v1/cluster/apps",
            """{"apps":{"app":[{"id":"application_1_1","user":"me","state":"RUNNING"}]}}""")
        val result = call("yarn.applications", base).get("result")
        assertEquals(1, result.size())
        assertEquals("application_1_1", result[0].get("id").asText())
        assertEquals("me", result[0].get("user").asText())
        assertEquals("RUNNING", result[0].get("state").asText())
    }

    @Test
    fun `spark applications sends basic auth`() {
        val expected = "Basic " + java.util.Base64.getEncoder()
            .encodeToString("admin:s3cret".toByteArray())
        val base = stub("/api/v1/applications",
            """[{"id":"app-1","name":"job","attempts":[]}]""", expectedAuth = expected)
        val result = call("spark.applications",
            mapOf("baseUrl" to base, "username" to "admin", "password" to "s3cret"))
        assertEquals("app-1", result.get("result")[0].get("id").asText())
    }

    @Test
    fun `spark applications reports 401`() {
        val base = stub("/api/v1/applications", "[]", expectedAuth = "Basic anything")
        val response = call("spark.applications", mapOf("baseUrl" to base))
        val error = response.get("error")
        assertEquals(-32000, error.get("code").asInt())
        val message = error.get("message").asText()
        assert(message.contains("401")) { message }
        assert(message.contains("authentication failed")) { message }
    }

    @Test
    fun `the reason of Spark is plain text`() {
        fun message(type: String, body: String): String {
            val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            server.createContext("/") { exchange ->
                exchange.responseHeaders.add("Content-Type", type)
                exchange.sendResponseHeaders(403, body.length.toLong())
                exchange.responseBody.use { it.write(body.toByteArray()) }
            }
            server.start()
            val params = mapOf("baseUrl" to "http://127.0.0.1:${server.address.port}", "appId" to "app-1")
            return call("spark.jobs", params).at("/error/message").asText().also { server.stop(0) }
        }
        assertEquals("user \"ann\" is not authorized (HTTP 403)", message("text/plain", "user \"ann\" is not authorized"))
        assertEquals("closed (HTTP 403)", message("text/plain", """{"message":"closed"}"""))
        assertTrue(message("text/html", "<html>Forbidden</html>").startsWith("HTTP 403 from"))
    }

    @Test
    fun `username without password is invalid params`() {
        val response = call("spark.applications",
            mapOf("baseUrl" to "http://127.0.0.1:1", "username" to "admin"))
        assertEquals(-32602, response.get("error").get("code").asInt())
    }

    // The history server of Spark 2.4 and 3.0 gives the status 404 for the SQL queries of each application.
    @Test
    fun `the queries of a Spark server without the SQL service give a clear reason`() {
        for (method in listOf("spark.sql", "spark.sql.execution")) {
            val messages = listOf("2.4.8", "3.0.3", "3.1.1", "4.0.0").map { version ->
                val base = stub("/api/v1/version", """{"spark":"$version"}""")
                call(method, mapOf("baseUrl" to base, "appId" to "app-1", "executionId" to "0")).at("/error/message").asText().also { stop() }
            }
            assertEquals("Spark 2.4.8 does not give the SQL queries of an application. This needs Spark 3.1 or later.", messages[0])
            assertEquals("Spark 3.0.3 does not give the SQL queries of an application. This needs Spark 3.1 or later.", messages[1])
            for (message in messages.drop(2)) assertTrue(message.startsWith("HTTP 404"), message)
        }
    }

    @Test
    fun `yarn applications leaves out the resource requests, which are large on a busy cluster`() {
        val base = stub("/ws/v1/cluster/apps", """{"apps":null}""")
        call("yarn.applications", base)
        assertEquals("deSelects=resourceRequests", lastQuery)
        call("yarn.applications", mapOf("baseUrl" to base, "states" to "RUNNING"))
        assertEquals("deSelects=resourceRequests&states=RUNNING", lastQuery)
    }

    @Test
    fun `yarn applications with null apps returns empty list`() {
        val base = stub("/ws/v1/cluster/apps", """{"apps":null}""")
        val result = call("yarn.applications", base).get("result")
        assertEquals(0, result.size())
    }

    @Test
    fun `yarn scheduler reads the fair queues of old and new Hadoop versions`() {
        val leaf = """{"queueName":"root.etl","numActiveApps":2}"""
        for (children in listOf("[$leaf]", """{"queue":[$leaf]}""", """{"queue":$leaf}""")) {
            val base = stub("/ws/v1/cluster/scheduler",
                """{"scheduler":{"schedulerInfo":{"type":"fairScheduler","rootQueue":{"queueName":"root","childQueues":$children}}}}""")
            val queues = call("yarn.scheduler", base).get("result").get("queues")
            stop()
            assertEquals(listOf("root", "root.etl"), queues.map { it.get("name").asText() }, children)
            assertEquals(listOf("root", "root.etl"), queues.map { it.get("path").asText() }, children)
        }
    }

    // Seen with Hadoop 3.4.1.
    @Test
    fun `a fair queue counts its waiting applications`() {
        val base = stub("/ws/v1/cluster/scheduler", """{"scheduler":{"schedulerInfo":{"type":"fairScheduler","rootQueue":
            {"queueName":"root","childQueues":{"queue":[{"queueName":"root.dev","numActiveApps":2,"numPendingApps":1}]}}}}}""")
        val queues = call("yarn.scheduler", base).get("result").get("queues")
        assertEquals(3, queues[1].get("numApplications").asInt())
        assertTrue(queues[0].get("numApplications").isNull)
    }

    @Test
    fun `the capacity of a fair queue comes from its fair share of the memory`() {
        fun memory(mb: Int) = """{"memory":$mb,"vCores":1}"""
        val base = stub("/ws/v1/cluster/scheduler", """{"scheduler":{"schedulerInfo":{"type":"fairScheduler","rootQueue":
            {"queueName":"root","steadyFairResources":${memory(2048)},"usedResources":${memory(3072)},"maxResources":${memory(4096)},
            "clusterResources":${memory(8192)},"childQueues":[{"queueName":"root.none","steadyFairResources":${memory(0)},
            "usedResources":${memory(1024)}}]}}}}""")
        val (root, none) = call("yarn.scheduler", base).get("result").get("queues").toList()
        assertEquals(listOf(25.0, 150.0, 50.0), listOf("capacity", "usedCapacity", "maxCapacity").map { root.get(it).asDouble() })
        assertTrue(none.get("usedCapacity").isNull)
    }

    // Seen with Hadoop 3.4.1.
    @Test
    fun `the FIFO queue gives its capacity in percent, as the other schedulers do`() {
        val base = stub("/ws/v1/cluster/scheduler", """{"scheduler":{"schedulerInfo":{"type":"fifoScheduler",
            "capacity":1.0,"usedCapacity":0.25,"qstate":"RUNNING","usedNodeCapacity":2048,"numContainers":7}}}""")
        val queue = call("yarn.scheduler", base).get("result").get("queues")[0]
        assertEquals(listOf(100.0, 25.0, 2048.0), listOf("capacity", "usedCapacity", "usedMemoryMB").map { queue.get(it).asDouble() })
    }

    // Seen with Hadoop 2.10 and 3.2.4. New versions also give "queuePath".
    @Test
    fun `yarn scheduler makes the path of a capacity queue that has only a name`() {
        val base = stub("/ws/v1/cluster/scheduler",
            """{"scheduler":{"schedulerInfo":{"type":"capacityScheduler","queueName":"root","queues":{"queue":[
                {"queueName":"prod","queues":{"queue":[{"queueName":"etl"}]}},{"queueName":"dev"}]}}}}""")
        val queues = call("yarn.scheduler", base).get("result").get("queues")
        assertEquals(listOf("root", "root.prod", "root.prod.etl", "root.dev"), queues.map { it.get("path").asText() })
    }

    @Test
    fun `spark applications decodes gzip response`() {
        val body = """[{"id":"app-1","name":"job","attempts":[]}]"""
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        s.createContext("/api/v1/applications") { exchange ->
            val acceptsGzip = exchange.requestHeaders.getFirst("Accept-Encoding")
                ?.contains("gzip") == true
            if (acceptsGzip) {
                val bytes = java.io.ByteArrayOutputStream().also { out ->
                    java.util.zip.GZIPOutputStream(out).use { it.write(body.toByteArray()) }
                }.toByteArray()
                exchange.responseHeaders.add("Content-Encoding", "gzip")
                exchange.sendResponseHeaders(200, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            } else {
                exchange.sendResponseHeaders(400, -1)
            }
            exchange.close()
        }
        s.start()
        server = s
        val result = call("spark.applications", "http://127.0.0.1:${s.address.port}").get("result")
        assertEquals("app-1", result[0].get("id").asText())
        assertEquals("job", result[0].get("name").asText())
    }

    @Test
    fun `the calendar of the system does not change the date of Spark`() {
        val locale = java.util.Locale.getDefault()
        java.util.Locale.setDefault(java.util.Locale.of("th", "TH"))
        try {
            val mapper = ObjectMapper().registerModule(com.fasterxml.jackson.databind.module.SimpleModule()
                .addDeserializer(java.util.Date::class.java, dev.centraldata.sidecar.handlers.LenientDateDeserializer()))
            val date = mapper.readValue("\"2026-01-02T00:00:00.000GMT\"", java.util.Date::class.java)
            assertEquals(java.time.Instant.parse("2026-01-02T00:00:00Z"), date.toInstant())
        } finally {
            java.util.Locale.setDefault(locale)
        }
    }

    @Test
    fun `decodeBody honors content type charset`() {
        for (parameter in listOf("charset=ISO-8859-1", "charset=\"ISO-8859-1\"", "Charset=iso-8859-1; format=flowed")) {
            val headers = java.net.http.HttpHeaders.of(
                mapOf("Content-Type" to listOf("text/plain; $parameter"))) { _, _ -> true }
            assertEquals("é", dev.centraldata.sidecar.handlers.decodeBody(
                "é".toByteArray(Charsets.ISO_8859_1), headers), parameter)
        }
    }

    @Test
    fun `a connection without a proxy setting does not use the system proxy`() {
        val base = stub("/api/v1/version", """{"spark":"4.0.0"}""")
        val previous = java.net.ProxySelector.getDefault()
        java.net.ProxySelector.setDefault(java.net.ProxySelector.of(InetSocketAddress("127.0.0.1", 1)))
        try {
            val response = mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(
                """{"jsonrpc":"2.0","id":1,"method":"spark.version","params":{"baseUrl":"$base","timeoutSec":7}}""")))
            assertEquals("4.0.0", response.get("result")?.get("spark")?.asText(), response.toString())
        } finally {
            java.net.ProxySelector.setDefault(previous)
        }
    }

    @Test
    fun `an unreachable server is reported with its url`() {
        val message = call("spark.version", "http://127.0.0.1:1").get("error").get("message").asText()
        assert(message.contains("Cannot connect to http://127.0.0.1:1/api/v1/version")) { message }
    }

    @Test
    fun `a host name that does not exist is reported as the cause`() {
        val message = call("spark.version", "http://namenode.invalid:9870").get("error").get("message").asText()
        assertTrue(message.contains("Cannot find the host namenode.invalid. Check the name and the network, for example the VPN.")) { message }
    }

    @Test
    fun `a host name with an underscore tells what to use instead`() {
        val message = call("spark.version", "http://spark_master:18080").at("/error/message").asText()
        assertEquals("The app cannot connect to the name spark_master:18080, because of its underscore or its form. " +
            "Use the IP address of the server.", message)
    }

    @Test
    fun `a connect timeout names the host and points to a tunnel, and a slow response keeps the timeout message`() {
        val uri = java.net.URI.create("http://192.0.2.10:8088/ws/v1/cluster/info")
        val unreachable = dev.centraldata.sidecar.handlers.requestFailure(
            java.net.http.HttpConnectTimeoutException("HTTP connect timed out"), uri, 15).message!!
        assert(unreachable.startsWith("Cannot reach 192.0.2.10:8088.")) { unreachable }
        assert(unreachable.contains("tunnel")) { unreachable }
        val shortLimit = dev.centraldata.sidecar.handlers.requestFailure(
            java.net.http.HttpConnectTimeoutException("HTTP connect timed out"), uri, 5).message!!
        assertTrue(shortLimit.contains("did not answer in 5 s"), shortLimit)
        val slow = dev.centraldata.sidecar.handlers.requestFailure(
            java.net.http.HttpTimeoutException("request timed out"), uri, 15).message
        assertEquals("Request to $uri timed out after 15 s", slow)
    }

    @Test
    fun `a failure behind a tunnel has the real address and no advice to use a tunnel`() {
        val uri = java.net.URI.create("http://127.0.0.1:50001/ws/v1/cluster/info")
        val params = mapper.readTree("""{"tunnelHosts":{"50001":"rm1:8088"}}""")
        fun message(e: java.io.IOException) = dev.centraldata.sidecar.handlers.requestFailure(e, uri, 15, params).message
        assertEquals("Cannot reach rm1:8088 through the SSH tunnel. The server did not answer in 10 s.",
            message(java.net.http.HttpConnectTimeoutException("HTTP connect timed out")))
        assertEquals("Cannot connect to http://rm1:8088/ws/v1/cluster/info", message(java.net.ConnectException()))
    }

    @Test
    fun `spark stage tasks asks the server for the failed or the slowest tasks`() {
        val queries = mutableListOf<String>()
        val s = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        s.createContext("/api/v1/applications/app-1/stages/7/0/taskList") { exchange ->
            queries.add(exchange.requestURI.query)
            exchange.sendResponseHeaders(200, 2)
            exchange.responseBody.use { it.write("[]".toByteArray()) }
        }
        s.start()
        server = s
        val stage = mapOf("baseUrl" to "http://127.0.0.1:${s.address.port}", "appId" to "app-1", "stageId" to "7", "stageAttemptId" to "0")
        call("spark.stage.tasks", stage)
        call("spark.stage.tasks", stage + ("tasks" to "failed"))
        call("spark.stage.tasks", stage + ("tasks" to "slowest"))
        assertEquals(listOf("length=500", "length=500&status=failed", "length=500&sortBy=-runtime"), queries)
    }

    @Test
    fun `spark stage tasks accept each status text of the server`() {
        val path = "/api/v1/applications/app-1/stages/7/0/taskList"
        val base = stub(path, """[{"taskId":1,"index":0,"attempt":0,"status":"GET RESULT","taskLocality":"ANY"}]""")
        val stage = mapOf("baseUrl" to base, "appId" to "app-1", "stageId" to "7", "stageAttemptId" to "0")
        val response = call("spark.stage.tasks", stage)
        assertEquals("GET RESULT", response.path("result").path(0).path("status").asText(), response.toString())
    }

    @Test
    fun `an unknown state of a yarn application stays visible`() {
        val base = stub("/ws/v1/cluster/apps", """{"apps":{"app":[{"id":"application_1_1","state":"PAUSED"}]}}""")
        val response = call("yarn.applications", base)
        assertEquals("PAUSED", response.path("result").path(0).path("state").asText(), response.toString())
    }
}
