package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress

class ClusterChangeTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val requests = mutableListOf<String>()
    private var answer: (String) -> Pair<Int, String> = { 200 to """{"boolean":true}""" }
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            val body = exchange.requestBody.readBytes().decodeToString()
            val request = "${exchange.requestMethod} ${exchange.requestURI} $body".trim()
            synchronized(requests) { requests.add(request) }
            val (status, text) = answer(request)
            exchange.sendResponseHeaders(status, text.length.toLong())
            exchange.responseBody.use { it.write(text.toByteArray()) }
        }
        start()
    }

    @AfterEach
    fun stop() = server.stop(0)

    private fun call(method: String, vararg params: Pair<String, Any>): JsonNode {
        val all = mapOf("baseUrl" to "http://127.0.0.1:${server.address.port}", *params)
        val line = mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to all))
        return mapper.valueToTree(dispatcher.dispatch(line))
    }

    private fun error(response: JsonNode) = response.get("error").get("message").asText()

    @Test
    fun `a new folder and a delete reach the NameNode with an encoded path`() {
        answer = { if (it.contains("GETFILESTATUS")) 404 to "{}" else 200 to """{"boolean":true}""" }
        assertNull(call("hdfs.mkdir", "path" to "/a b/new", "hdfsUser" to "etl").get("error"))
        assertNull(call("hdfs.delete", "path" to "/a b/old", "recursive" to true).get("error"))
        assertEquals(listOf(
            "GET /webhdfs/v1/a%20b/new?op=GETFILESTATUS&user.name=etl",
            "PUT /webhdfs/v1/a%20b/new?op=MKDIRS&user.name=etl",
            "DELETE /webhdfs/v1/a%20b/old?op=DELETE&recursive=true"), requests)
    }

    @Test
    fun `a new folder does not take the name of an existing item`() {
        answer = { 200 to """{"FileStatus":{"type":"DIRECTORY"}}""" }
        assertEquals("/data/x already exists.", error(call("hdfs.mkdir", "path" to "/data/x")))
        assertTrue(requests.none { it.contains("op=MKDIRS") }, requests.toString())
    }

    @Test
    fun `the list of a path that is a file has the name and the path of the file`() {
        answer = { 200 to """{"FileStatuses":{"FileStatus":[{"pathSuffix":"","type":"FILE","length":5}]}}""" }
        val entry = call("hdfs.list", "path" to "/data/a.csv")["result"][0]
        assertEquals(listOf("a.csv", "/data/a.csv"), listOf(entry["pathSuffix"].asText(), entry["path"].asText()))
    }

    @Test
    fun `a rename does not move the item into an existing folder`() {
        assertEquals("/data/new already exists.", error(call("hdfs.rename", "path" to "/data/old", "destination" to "/data/new")))
        assertTrue(requests.none { it.contains("op=RENAME") }, requests.toString())

        answer = { if (it.contains("GETFILESTATUS")) 404 to "{}" else 200 to """{"boolean":true}""" }
        assertNull(call("hdfs.rename", "path" to "/data/old", "destination" to "/data/a&b").get("error"))
        assertEquals("PUT /webhdfs/v1/data/old?op=RENAME&destination=%2Fdata%2Fa%26b", requests.last())
    }

    @Test
    fun `a permission must be octal, and the answer of WebHDFS has no body`() {
        answer = { 200 to "" }
        assertNull(call("hdfs.setPermission", "path" to "/data/a", "permission" to "1755").get("error"))
        for (permission in listOf("888", "75", "755&op=DELETE")) {
            assertEquals("Invalid permission: $permission", error(call("hdfs.setPermission", "path" to "/data/a", "permission" to permission)))
        }
        assertEquals(listOf("PUT /webhdfs/v1/data/a?op=SETPERMISSION&permission=1755"), requests)
    }

    @Test
    fun `a change that the NameNode refuses is an error`() {
        answer = { 200 to """{"boolean":false}""" }
        assertEquals("HDFS did not delete the item.", error(call("hdfs.delete", "path" to "/data/x")))
    }

    @Test
    fun `the reason of a NameNode has no Java stack trace`() {
        answer = { 403 to """{"RemoteException":{"message":"/data/x for client 10.0.0.1 already exists\n\tat org.apache.A.b(A.java:1)\n\tat C.d(C.java:2)\n"}}""" }
        assertEquals("/data/x for client 10.0.0.1 already exists", error(call("hdfs.mkdir", "path" to "/data/x")))
    }

    @Test
    fun `the root folder cannot be deleted`() {
        for (path in listOf("/", "//")) {
            assertEquals("The root folder cannot be changed", error(call("hdfs.delete", "path" to path, "recursive" to true)))
        }
        assertEquals(emptyList<String>(), requests)
    }

    @Test
    fun `a stop request changes the state of one YARN application`() {
        answer = { 202 to """{"state":"ACCEPTED"}""" }
        assertEquals("ACCEPTED", call("yarn.application.kill", "appId" to "application_1_0002").get("result").get("state").asText())
        assertEquals("""PUT /ws/v1/cluster/apps/application_1_0002/state {"state":"KILLED"}""", requests.single())
        assertEquals("Invalid application ID: ../x", error(call("yarn.application.kill", "appId" to "../x")))
    }

    @Test
    fun `a move changes the queue of one YARN application`() {
        val move = arrayOf("appId" to "application_1_0002", "queue" to "root.prod.daily", "yarnUser" to "etl")
        answer = { 200 to """{"queue":"root.prod.daily"}""" }
        assertEquals("root.prod.daily", call("yarn.application.move", *move)["result"]["queue"].asText())
        assertEquals("""PUT /ws/v1/cluster/apps/application_1_0002/queue?user.name=etl {"queue":"root.prod.daily"}""", requests.single())
    }

    @Test
    fun `the reason of YARN has no name of a Java class`() {
        answer = { 503 to """{"RemoteException":{"message":"org.apache.hadoop.yarn.exceptions.YarnException: User other does not have privilege"}}""" }
        assertEquals("User other does not have privilege (HTTP 503)", error(call("yarn.containers", "attemptId" to "appattempt_1_0001_000001")))
    }

    @Test
    fun `a refused move of a YARN application tells the possible reasons`() {
        val move = arrayOf("appId" to "application_1_0002", "queue" to "root.prod")
        answer = { 503 to """{"RemoteException":{"exception":"UndeclaredThrowableException"}}""" }
        assertTrue(error(call("yarn.application.move", *move)).startsWith("YARN did not move the application to root.prod (HTTP 503)"))
        answer = { 401 to "{}" }
        assertEquals("YARN refused the request (HTTP 401). The cluster must allow your user to move this application. " +
            "If the cluster has no login, enter a YARN user in the connection.", error(call("yarn.application.move", *move)))
        assertEquals("YARN refused the request (HTTP 401). The cluster must allow your user to move this application.",
            error(call("yarn.application.move", *move, "yarnUser" to "etl")))
    }

    // With `hadoop.http.authentication.simple.anonymous.allowed=false`, Hadoop refuses each request without a user name.
    @Test
    fun `the YARN user is also in the requests that read data`() {
        answer = { 200 to "{}" }
        val params = arrayOf("yarnUser" to "etl", "containerId" to "container_1_0002_01_000001",
            "nodeUrl" to "http://127.0.0.1:${server.address.port}")
        for (method in listOf("yarn.metrics", "yarn.applications", "yarn.log.files")) call(method, *params)
        assertEquals(listOf("GET /ws/v1/cluster/metrics?user.name=etl",
            "GET /ws/v1/cluster/apps?deSelects=resourceRequests&user.name=etl",
            "GET /ws/v1/node/containers/container_1_0002_01_000001/logs?user.name=etl"), requests)
    }

    @Test
    fun `the attempts of an application are a list also when YARN has none`() {
        answer = { 200 to """{"appAttempts":{"appAttempt":[{"id":1,"logsLink":"//node:8042/logs"}]}}""" }
        val attempts = call("yarn.application.attempts", "appId" to "application_1_2").get("result")
        assertEquals("//node:8042/logs", attempts.single().get("logsLink").asText())
        assertEquals("GET /ws/v1/cluster/apps/application_1_2/appattempts", requests.single())

        answer = { 200 to """{"appAttempts":null}""" }
        assertEquals(0, call("yarn.application.attempts", "appId" to "application_1_2").get("result").size())
    }
}
