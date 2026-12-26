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
import java.net.InetAddress
import java.net.InetSocketAddress

private const val CONTAINER = "container_e12_1_0002_01_000001"
private const val FILES = """{"containerLogsInfo":{"containerLogInfo":[{"fileName":"stderr","fileSize":"12"},{"fileName":"stdout","fileSize":"0"}]}}"""

class YarnLogsTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val servers = mutableListOf<HttpServer>()
    private val requests = mutableListOf<String>()

    @AfterEach
    fun stop() = servers.forEach { it.stop(0) }

    /** Gives the replies for the paths, and the other status for all other paths. */
    private fun server(name: String, replies: Map<String, String>, otherStatus: Int = 503): String {
        val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        server.createContext("/") { exchange ->
            val login = if (exchange.requestHeaders.containsKey("Authorization")) " with login" else ""
            requests.add("$name ${exchange.requestURI}$login")
            val reply = replies[exchange.requestURI.toString()]
            val body = (reply ?: """{"RemoteException":{"message":"Unknown container"}}""").toByteArray()
            exchange.sendResponseHeaders(if (reply == null) otherStatus else 200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        servers.add(server)
        return "http://127.0.0.1:${server.address.port}"
    }

    private fun call(method: String, vararg params: Pair<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(mapOf(
            "jsonrpc" to "2.0", "id" to 1, "method" to method,
            "params" to mapOf("containerId" to CONTAINER, "username" to "me", "password" to "pw") + params)))))

    @Test
    fun `the node gives the log files of a running container and gets no login`() {
        val node = server("node", mapOf("/ws/v1/node/containers/$CONTAINER/logs" to FILES))
        val result = call("yarn.log.files", "nodeUrl" to node, "historyUrl" to "http://127.0.0.1:1").get("result")
        assertEquals("""{"source":"NODE","files":[{"name":"stderr","size":12},{"name":"stdout","size":0}]}""", result.toString())
        assertEquals(listOf("node /ws/v1/node/containers/$CONTAINER/logs"), requests)
    }

    @Test
    fun `the JobHistory server gives the log files that the node does not have now`() {
        val node = server("node", emptyMap())
        val history = server("history", mapOf("/ws/v1/history/containers/$CONTAINER/logs" to "[$FILES]".replace("""{"containerLogsInfo":""", "").replace("}]}}", "}]}")))
        val result = call("yarn.log.files", "nodeUrl" to node, "historyUrl" to history).get("result")
        assertEquals("HISTORY", result.get("source").asText())
        assertEquals(listOf("stderr", "stdout"), result.get("files").map { it.get("name").asText() })
        assertEquals("history /ws/v1/history/containers/$CONTAINER/logs with login", requests.last())
    }

    @Test
    fun `the JobHistory server of Hadoop 3_5 puts the log files in one more object`() {
        for (logs in listOf(FILES, FILES.replace(""":{"containerLogInfo"""", """:[{"containerLogInfo"""").replace("]}}", "]}]}"))) {
            val history = server("history", mapOf("/ws/v1/history/containers/$CONTAINER/logs" to """{"containerLogsInfoes":$logs}"""))
            val result = call("yarn.log.files", "historyUrl" to history).get("result")
            assertEquals(listOf("stderr", "stdout"), result.get("files").map { it.get("name").asText() }, logs)
        }
    }

    @Test
    fun `without a JobHistory server the error tells what to set`() {
        val error = call("yarn.log.files", "nodeUrl" to server("node", emptyMap())).get("error")
        assertEquals(RpcErrorCodes.YARN_LOGS_UNAVAILABLE, error.get("code").asInt())
        assertTrue("Set the JobHistory URL" in error.get("message").asText())
        assertTrue("Unknown container" in error.get("message").asText())
    }

    @Test
    fun `a web page in place of the log files gives a clear reason`() {
        val path = "/ws/v1/node/containers/$CONTAINER/logs"
        val node = server("node", mapOf(path to "<html><body>Login</body></html>"))
        val message = call("yarn.log.files", "nodeUrl" to node).at("/error/message").asText()
        assertEquals("$node$path sent a web page, not data. Check the address of the connection. A proxy can also need a login.",
            message.substringAfter("Reason: "))
    }

    @Test
    fun `a log is read from the source of its files`() {
        val body = "LogType:std err\nLogLength:12\nLogContents:\nlast\nEnd of LogType:std err\n"
        val history = server("history", mapOf("/ws/v1/history/containerlogs/$CONTAINER/std%20err?size=-5" to body))
        val result = call("yarn.log", "historyUrl" to history, "source" to "HISTORY", "file" to "std err", "byteLength" to 5).get("result")
        assertEquals("""{"start":7,"end":12,"total":12,"text":"last\n"}""", result.toString())
        assertEquals(-32602, call("yarn.log", "nodeUrl" to history, "source" to "NODE", "file" to "x", "containerId" to "../x")
            .get("error").get("code").asInt())
    }

    @Test
    fun `a log that moves to the JobHistory server during the read is still found`() {
        val body = "LogType:stderr\nLogLength:3\nLogContents:\nend\nEnd of LogType:stderr\n"
        val history = server("history", mapOf("/ws/v1/history/containerlogs/$CONTAINER/stderr?size=-5" to body))
        val params = arrayOf<Pair<String, Any>>("nodeUrl" to server("node", emptyMap()), "source" to "NODE", "file" to "stderr", "byteLength" to 5)
        assertEquals("end", call("yarn.log", *params, "historyUrl" to history).get("result").get("text").asText())
        assertTrue("Unknown container" in call("yarn.log", *params).get("error").get("message").asText())
    }

    // Seen with Hadoop 2.10. The JobHistory server has a REST service for logs only from Hadoop 3.2.
    @Test
    fun `an old JobHistory server gives the logs in its web pages`() {
        fun page(content: String) = """<html><body><table><tbody><tr><td class="content">$content</td></tr></tbody></table></body></html>"""
        fun log(name: String, size: Int, text: String) =
            "<p>\n Log Type: $name\n <p>\n Log Upload Time: Sat\n <p>\n Log Length: $size\n <pre>$text</pre>\n"
        val pages = "/jobhistory/logs/node-1:45454/$CONTAINER/$CONTAINER/me"
        val history = server("history", mapOf(
            "$pages/?start=-1" to page(log("std err", 20, "\n") + "<pre>\n\n</pre>" + log("stdout", 0, "")),
            "$pages/std%20err/?start=-9" to page(log("std err", 20, "\n&lt;b&gt; &eacute;\n")),
        ), otherStatus = 404)
        val place = arrayOf<Pair<String, Any>>("historyUrl" to history, "nodeId" to "node-1:45454", "logUser" to "me")
        assertEquals("""{"source":"HISTORY","files":[{"name":"std err","size":20},{"name":"stdout","size":0}]}""",
            call("yarn.log.files", *place).get("result").toString())
        val chunk = call("yarn.log", *place, "source" to "HISTORY", "file" to "std err", "byteLength" to 9).get("result")
        assertEquals("""{"start":12,"end":20,"total":20,"text":"\n<b> é\n"}""", chunk.toString())
    }

    @Test
    fun `the page of an old JobHistory server tells why it has no logs`() {
        val reason = "Logs not available for $CONTAINER. Aggregation may not be complete"
        val history = server("history", mapOf("/jobhistory/logs/n:1/$CONTAINER/$CONTAINER/me/?start=-1" to
            "<table><tr><td class='content'><h1>\n $reason\n </h1></td></tr></table>"), otherStatus = 404)
        val message = call("yarn.log.files", "historyUrl" to history, "nodeId" to "n:1", "logUser" to "me").at("/error/message").asText()
        assertEquals("The JobHistory server did not give the logs. $reason", message)
    }

    @Test
    fun `the containers that run now belong to one attempt`() {
        val path = "/ws/v1/cluster/apps/application_1_0002/appattempts/appattempt_1_0002_000001/containers"
        val list = """{"container":[{"containerId":"c","nodeId":"n:1","logUrl":"//n:8042/x","startedTime":"5"}]}"""
        // Hadoop 3.4.1 sends the list without the object that its documentation shows.
        val base = listOf(list, """{"containers":$list}""").map { server("rm", mapOf(path to it)) }.onEach { base ->
            assertEquals("""[{"id":"c","nodeId":"n:1","logUrl":"//n:8042/x","startedTime":5}]""",
                call("yarn.containers", "baseUrl" to base, "attemptId" to "appattempt_1_0002_000001").get("result").toString())
        }.last()
        assertEquals(-32602, call("yarn.containers", "baseUrl" to base, "attemptId" to "../x").get("error").get("code").asInt())
    }
}
