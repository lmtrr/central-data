package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

private const val UNREADABLE = "The server sent an answer that this app cannot read. Check the address and the type of the connection. " +
    "This version of the server is possibly not supported."
private const val JOB = "0123456789abcdef0123456789abcdef"
private const val HTML_PAGE = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body>Login<br></body></html>"

class WrongServerTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private var reply = ""
    private var contentType = "application/json"
    private var status = 200
    private var location: String? = null
    private var loginSchemes = emptyList<String>()
    private var closesUpgrades = false
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/") { exchange ->
            exchange.requestBody.readBytes()
            if (closesUpgrades && exchange.requestHeaders.containsKey("Upgrade")) return@createContext exchange.close()
            val bytes = reply.toByteArray()
            exchange.responseHeaders.add("Content-Type", contentType)
            location?.let { exchange.responseHeaders.add("Location", it) }
            loginSchemes.forEach { exchange.responseHeaders.add("WWW-Authenticate", it) }
            // The value -1 means that the answer has no body.
            exchange.sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
            exchange.use { if (bytes.isNotEmpty()) it.responseBody.write(bytes) }
        }
        start()
    }
    private val port = server.address.port
    private val url = "http://127.0.0.1:$port"
    private val socket = ServerSocket(0, 5, InetAddress.getLoopbackAddress())

    @AfterEach
    fun stop() {
        server.stop(0)
        socket.close()
    }

    private fun call(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val params = mapOf("baseUrl" to url, "url" to url, "schemaRegistryUrl" to url, "path" to "/a", "appId" to "app-1",
            "noteId" to "n", "paragraphId" to "p", "jobId" to JOB) + extra
        val line = mapper.writeValueAsString(mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params))
        return mapper.valueToTree(dispatcher.dispatch(line))
    }

    private fun failure(method: String, vararg extra: Pair<String, Any>): String =
        call(method, *extra).at("/error/message").asText()

    private fun webPage(address: String) =
        "$address sent a web page, not data. Check the address of the connection. A proxy can also need a login."

    // A proxy for WebSockets, for example the one of JupyterHub, takes each upgrade for a WebSocket.
    @Test
    fun `a request works through a proxy that closes upgrades to a different protocol`() {
        closesUpgrades = true
        reply = "[]"
        for (method in listOf("spark.applications", "kafka.subjects")) assertEquals("[]", "${call(method)["result"]}", method)
    }

    @Test
    fun `a web page in place of data gives the URL and the possible causes`() {
        val paths = mapOf(
            "spark.applications" to "/api/v1/applications", "yarn.version" to "/ws/v1/cluster/info",
            "flink.jobs" to "/jobs/overview", "zeppelin.notes" to "/api/notebook",
            "hdfs.status" to "/webhdfs/v1/a", "hdfs.read" to "/webhdfs/v1/a", "kafka.subjects" to "/subjects")
        for (page in listOf(HTML_PAGE, "\uFEFF\r\n $HTML_PAGE")) for ((method, path) in paths) {
            reply = page
            assertEquals(webPage("$url$path"), failure(method), method)
        }
    }

    @Test
    fun `a login page in place of a graph or a log gives a clear message`() {
        reply = HTML_PAGE
        assertEquals("The page of the Spark server has no graph. A proxy can need a login, or the server has removed the data.",
            failure("spark.dag.job", "jobId" to "1"))
        assertEquals(UNREADABLE, failure("yarn.log", "source" to "HISTORY", "historyUrl" to url, "file" to "stderr",
            "containerId" to "container_1766_0001_01_000001"))
    }

    @Test
    fun `a server that accepts only Kerberos is named as not supported`() {
        status = 401
        loginSchemes = listOf("Negotiate")
        val expected = "The server needs a Kerberos login, which this app does not support. (HTTP 401)"
        for (method in listOf("yarn.version", "hdfs.status", "spark.version")) {
            assertEquals(expected, call(method).at("/error/message").asText(), method)
        }
        loginSchemes = listOf("Negotiate", "Basic realm=\"hadoop\"")
        assertEquals("HTTP 401 from $url/ws/v1/cluster/info: authentication failed", call("yarn.version").at("/error/message").asText())
    }

    @Test
    fun `a Hadoop server that needs only a user name tells which field to fill`() {
        status = 401
        loginSchemes = listOf("PseudoAuth")
        for ((method, field) in listOf("hdfs.list" to "HDFS user", "yarn.version" to "YARN user")) {
            assertEquals("The server needs a user name. Enter the $field in the connection settings. (HTTP 401)", failure(method), method)
        }
        assertEquals("HTTP 401 from $url/api/v1/version: authentication failed", failure("spark.version"))
    }

    @Test
    fun `a Zeppelin login that a login page intercepts names the page`() {
        status = 302
        location = "https://login.example.com/sso?token=secret"
        val message = call("zeppelin.version", "zeppelinUser" to "dev", "zeppelinPassword" to "p").at("/error/message").asText()
        assertTrue(message.startsWith("The server redirects this request to https://login.example.com/sso."), message)
    }

    @Test
    fun `a login without a password tells what is missing`() {
        assertEquals("This connection has a user name but no password. Edit the connection and enter the password.",
            failure("spark.applications", "username" to "ann"))
    }

    @Test
    fun `the URL of a web page has the real address and no login`() {
        reply = HTML_PAGE
        assertEquals(webPage("http://rm1:8088/ws/v1/cluster/info"),
            failure("yarn.version", "tunnelHosts" to mapOf("$port" to "rm1:8088")))
        assertEquals(webPage("$url/webhdfs/v1/a"),
            failure("hdfs.status", "baseUrl" to "http://ann:secret@127.0.0.1:$port", "hdfsUser" to "ann"))
    }

    @Test
    fun `an answer that is not JSON and not a web page gives the URL`() {
        reply = "It works!"
        for ((method, path) in mapOf("spark.applications" to "/api/v1/applications", "hdfs.status" to "/webhdfs/v1/a")) {
            assertEquals("$url$path sent an answer that is not valid JSON. Check the address of the connection.", failure(method), method)
        }
    }

    @Test
    fun `JSON of a different server gives a clear message`() {
        val methods = listOf("spark.version", "spark.application", "spark.applications", "spark.jobs", "spark.stages", "spark.executors",
            "spark.environment", "spark.storage", "spark.sql")
        for (body in listOf("""{"a":1}""", "\"text\"", "")) for (method in methods) {
            reply = body
            assertEquals(UNREADABLE, failure(method), "$method $body")
        }
        reply = """{"apps":"text"}"""
        assertEquals(UNREADABLE, failure("yarn.applications"))
    }

    @Test
    fun `a Zeppelin body with a wrong shape gives a clear message`() {
        for (body in listOf("\"text\"", "null")) {
            reply = """{"status":"OK","body":$body}"""
            for (method in listOf("zeppelin.notes", "zeppelin.note.get", "zeppelin.paragraph.get", "zeppelin.note.jobs")) {
                assertEquals(UNREADABLE, failure(method), "$method $body")
            }
        }
    }

    @Test
    fun `a Zeppelin answer without a status gives a clear message`() {
        for (body in listOf("{}", "[]", """{"status":null}""", "")) {
            reply = body
            assertEquals(UNREADABLE, failure("zeppelin.version"), body)
        }
    }

    @Test
    fun `a Zeppelin failure without a message shows its status`() {
        for (body in listOf("""{"status":"NOT_FOUND","message":null}""", """{"status":"NOT_FOUND"}""")) {
            reply = body
            assertEquals("Zeppelin error (NOT_FOUND)", failure("zeppelin.version"), body)
        }
    }

    @Test
    fun `the connection test refuses JSON of a different server`() {
        for (body in listOf("{}", "[]", "")) for (method in listOf("yarn.version", "hdfs.status", "flink.overview")) {
            reply = body
            assertEquals(UNREADABLE, failure(method), "$method $body")
        }
    }

    @Test
    fun `an S3 list refuses a web page and accepts an answer without a content type`() {
        val s3 = arrayOf<Pair<String, Any>>("bucket" to "b", "region" to "us-east-1", "endpoint" to url, "username" to "AKID", "password" to "secret")
        contentType = "text/html; charset=utf-8"
        for (page in listOf("<html><body>Login</body></html>", HTML_PAGE, "")) {
            reply = page
            assertEquals(webPage(url), failure("s3.list", *s3), page)
        }
        contentType = ""
        reply = "<ListBucketResult></ListBucketResult>"
        assertFalse(call("s3.list", *s3).hasNonNull("error"))
    }

    @Test
    fun `an AWS answer with data and the content type of a web page is accepted`() {
        contentType = "text/html; charset=utf-8"
        val list = "<ListBucketResult><Contents><Key>a.txt</Key><Size>1</Size></Contents></ListBucketResult>"
        for (start in listOf("", "\uFEFF<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")) {
            reply = start + list
            assertEquals("a.txt", awsCall("s3.list").at("/result/objects/0/key").asText(), start)
        }
        reply = """{"DatabaseList":[{"Name":"shop"}]}"""
        assertTrue("shop" in awsCall("glue.databases").get("result").toString())
    }

    @Test
    fun `the information of a YARN Router is accepted`() {
        reply = """{"subCluster":[{"subClusterId":"SC-1"}]}"""
        assertEquals("{}", call("yarn.version").get("result").toString())
    }

    private fun awsCall(method: String): JsonNode = call(method, "region" to "us-east-1", "endpoint" to url, "bucket" to "b",
        "username" to "AKID", "password" to "secret")

    private fun awsFailure(method: String): String = failure(method, "region" to "us-east-1", "endpoint" to url,
        "username" to "AKID", "password" to "secret", "clusterId" to "j-1", "database" to "shop", "table" to "orders")

    @Test
    fun `EMR and Glue refuse a web page`() {
        contentType = "text/html; charset=utf-8"
        for (page in listOf(HTML_PAGE, "")) for (method in listOf("emr.clusters", "glue.databases")) {
            reply = page
            assertEquals(webPage(url), awsFailure(method), "$method $page")
        }
    }

    @Test
    fun `an EMR or Glue answer that is not JSON gives the URL`() {
        for (body in listOf("It works!", """{"Clusters":[""")) for (method in listOf("emr.clusters", "glue.databases")) {
            reply = body
            assertEquals("$url sent an answer that is not valid JSON. Check the address of the connection.", awsFailure(method), "$method $body")
        }
    }

    @Test
    fun `an S3 answer that is not XML gives the URL`() {
        for (body in listOf("""{"a":1}""", "<ListBucketResult><Contents>")) {
            reply = body
            assertEquals("$url sent an answer that is not valid XML. Check the address of the connection.",
                awsCall("s3.list").at("/error/message").asText(), body)
        }
    }

    @Test
    fun `an AWS server that closes the connection gives a clear message`() {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { socket ->
            thread(isDaemon = true) { runCatching { while (true) socket.accept().close() } }
            val address = "127.0.0.1:${socket.localPort}"
            val params = arrayOf("region" to "us-east-1", "endpoint" to "http://$address", "bucket" to "b", "username" to "AKID", "password" to "secret")
            for (method in listOf("s3.list", "glue.databases")) {
                assertEquals("Cannot reach $address. The connection closed without an answer.", failure(method, *params), method)
            }
        }
    }

    @Test
    fun `an EMR or Glue answer without the cluster or the table gives a clear message`() {
        reply = "{}"
        for (method in listOf("emr.cluster", "emr.instances", "glue.table", "glue.partitions")) {
            assertEquals(UNREADABLE, awsFailure(method), method)
        }
    }

    @Test
    fun `a folder list without its data is not an empty folder`() {
        for (body in listOf("{}", "[]", "")) {
            reply = body
            assertEquals(UNREADABLE, failure("hdfs.list"), body)
        }
        reply = """{"FileStatuses":{"FileStatus":[]}}"""
        assertEquals("[]", call("hdfs.list").get("result").toString())
    }

    @Test
    fun `a null message in an error body is not a reason`() {
        status = 500
        for (body in listOf("""{"message":null}""", """{"RemoteException":{"message":null}}""")) {
            reply = body
            assertEquals("HTTP 500 from $url/ws/v1/cluster/info", failure("yarn.version"), body)
        }
    }

    @Test
    fun `a redirect tells the other address without its secrets`() {
        status = 302
        for ((target, shown) in listOf("https://sso.example.com/login?state=secret" to "https://sso.example.com/login", "/ui/" to "$url/ui/")) {
            location = target
            for (method in listOf("yarn.version", "hdfs.status", "flink.log")) {
                assertEquals("The server redirects this request to $shown. Check the address of the connection. " +
                    "A proxy can also need a login. (HTTP 302)", failure(method, "file" to "jobmanager.log"), method)
            }
        }
        location = null
        assertEquals("HTTP 302 from $url/ws/v1/cluster/info", failure("yarn.version"))
    }

    @Test
    fun `the proxy address of a YARN application that does not run tells the reason`() {
        status = 302
        val id = "application_1798320796597_0001"
        val expected = "The YARN application $id does not run now. Its proxy address has data only while it runs. (HTTP 302)"
        for (page in listOf("/cluster/app/$id/api/v1/applications", "https://history:18080/history/$id/1/api/v1/applications")) {
            location = page
            for (method in listOf("spark.applications", "flink.jobs")) {
                assertEquals(expected, failure(method, "baseUrl" to "$url/proxy/$id"), "$method $page")
            }
        }
        for (other in listOf("https://login/?from=/proxy/$id/", "http://other:8088/proxy/$id/jobs/overview")) {
            location = other
            assertTrue(failure("flink.jobs", "baseUrl" to "$url/proxy/$id").startsWith("The server redirects this request"), other)
        }
    }

    /** Gives the port of a server that sends the same bytes on each connection. */
    private fun rawServer(answer: String): Int = serve { it.answer(answer) }

    /** Gives the port of a server that closes each connection after its answer to one request. */
    private fun closingServer(answer: String): Int = serve {
        val request = it.getInputStream().bufferedReader()
        while (request.readLine().orEmpty().isNotEmpty()) { }
        it.getOutputStream().write(answer.toByteArray())
    }

    private fun serve(handle: (Socket) -> Unit): Int {
        thread(isDaemon = true) {
            while (!socket.isClosed) runCatching {
                val connection = socket.accept()
                thread(isDaemon = true) { runCatching { connection.use(handle) } }
            }
        }
        return socket.localPort
    }

    private fun Socket.answer(text: String) {
        getOutputStream().write(text.toByteArray())
        getInputStream().readAllBytes()
    }

    @Test
    fun `a change with an incomplete answer says that the server possibly did it`() {
        val port = closingServer("HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\n{")
        val address = "http://127.0.0.1:$port"
        val advice = "closed before the end of the answer. The server possibly did the change. Refresh before you try again."
        for (method in listOf("hdfs.delete", "flink.job.cancel", "zeppelin.paragraph.delete")) {
            assertEquals("The connection to 127.0.0.1:$port $advice", failure(method, "baseUrl" to address, "url" to address), method)
        }
    }

    @Test
    fun `a download with an incomplete answer gives a clear message and keeps no file`(@TempDir folder: File) {
        val dataNode = "127.0.0.1:${closingServer("HTTP/1.1 200 OK\r\nContent-Length: 500\r\n\r\nabc")}"
        reply = """{"Location":"http://$dataNode/webhdfs/v1/a?op=OPEN"}"""
        assertEquals("Cannot reach $dataNode. The connection closed before the end of the answer.",
            failure("hdfs.download", "dest" to File(folder, "a").path))
        assertEquals(emptyList<String>(), folder.list()?.toList())
    }

    @Test
    fun `HTTPS to a server without TLS gives the advice to use http`() {
        val port = rawServer("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
        val https = "https://127.0.0.1:$port"
        for (method in listOf("yarn.version", "flink.job.cancel")) {
            assertEquals("127.0.0.1:$port does not use HTTPS. Use http:// in the address of the connection.",
                failure(method, "baseUrl" to https), method)
        }
        assertEquals("rm1:8088 does not use HTTPS. Use http:// in the address of the connection.",
            failure("yarn.version", "baseUrl" to https, "tunnelHosts" to mapOf("$port" to "rm1:8088")))
    }

    @Test
    fun `HTTPS to a DataNode without TLS gives no advice about the address of the connection`() {
        val dataNode = "127.0.0.1:${rawServer("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")}"
        reply = """{"Location":"https://$dataNode/webhdfs/v1/a?op=OPEN"}"""
        assertEquals("$dataNode does not use HTTPS.", failure("hdfs.read"))
    }

    @Test
    fun `HTTP to a server with TLS gives the advice to use https`() {
        val unexpectedMessageAlert = "\u0015\u0003\u0003\u0000\u0002\u0002\n"
        val port = rawServer(unexpectedMessageAlert)
        assertEquals("127.0.0.1:$port did not answer with HTTP. Check the port of the connection, or use https:// in the address.",
            failure("yarn.version", "baseUrl" to "http://127.0.0.1:$port"))
    }

    @Test
    fun `a server that does not speak HTTP gives the advice to check the port`() {
        val port = rawServer("SSH-2.0-OpenSSH_9\r\n")
        val ssh = "http://127.0.0.1:$port"
        assertEquals("127.0.0.1:$port did not answer with HTTP. Check the port of the connection, or use https:// in the address.",
            failure("yarn.version", "baseUrl" to ssh))
        assertEquals("rm1:22 did not answer with HTTP. Check the port of the connection, or use https:// in the address.",
            failure("yarn.version", "baseUrl" to ssh, "tunnelHosts" to mapOf("$port" to "rm1:22")))
    }
}
