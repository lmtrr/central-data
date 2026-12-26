package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test
import java.net.InetSocketAddress
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList

class GlueHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val uris = CopyOnWriteArrayList<String>()
    private var server: HttpServer? = null

    @AfterEach
    fun stop() {
        server?.stop(0)
    }

    private fun serve(answer: (action: String, body: JsonNode) -> Pair<Int, String>) {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                uris += exchange.requestURI.toString()
                val action = exchange.requestHeaders.getFirst("X-Amz-Target").substringAfter('.')
                val (status, text) = answer(action, mapper.readTree(exchange.requestBody))
                exchange.sendResponseHeaders(status, text.toByteArray().size.toLong())
                exchange.use { it.responseBody.write(text.toByteArray()) }
            }
            start()
        }
    }

    private fun call(method: String, vararg extra: Pair<String, Any>): JsonNode {
        val params = mapOf("region" to "us-east-1", "endpoint" to "http://127.0.0.1:${server!!.address.port}",
            "username" to "AKIDTEST", "password" to "very-secret-value", "database" to "shop") + extra
        val request = mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params)
        return mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(request))))
    }

    private fun serveTable(table: String) = serve { _, _ -> 200 to """{"Table": $table}""" }

    @Test
    fun `the tables of all pages come in the order of their names`() {
        serve { _, body ->
            200 to if (body.has("NextToken")) """{"TableList":[{"Name":"a"}]}"""
            else """{"TableList":[{"Name":"b"}],"NextToken":"next"}"""
        }
        assertEquals(listOf("a", "b"), call("glue.tables")["result"].map { it.asText() })
    }

    @Test
    fun `the partitions have the names of the keys, and the newest one is first`() {
        serve { action, _ ->
            200 to if (action == "GetTable") {
                """{"Table":{"Name":"orders","DatabaseName":"shop","PartitionKeys":[{"Name":"dt"},{"Name":"country"}]}}"""
            } else """{"Partitions":[{"Values":["2026-01-01","VN"]},{"Values":["2026-01-02","VN"]}]}"""
        }
        val result = call("glue.partitions", "table" to "orders", "limit" to 1)["result"]
        assertEquals("""{"names":["dt=2026-01-02/country=VN"],"total":2}""", result.toString())
    }

    @Test
    fun `a partition name has the encoding of Hive, so a value can have a slash`() {
        serve { action, _ ->
            200 to if (action == "GetTable") {
                """{"Table":{"Name":"orders","DatabaseName":"shop","PartitionKeys":[{"Name":"day"},{"Name":"rate"}]}}"""
            } else """{"Partitions":[{"Values":["2026/01/02","50%"]}]}"""
        }
        val result = call("glue.partitions", "table" to "orders", "limit" to 1)["result"]
        assertEquals("day=2026%2F01%2F02/rate=50%25", result["names"][0].asText())
    }

    @Test
    fun `a filter applies to the partitions before the limit`() {
        serve { action, _ ->
            200 to if (action == "GetTable") """{"Table":{"Name":"orders","DatabaseName":"shop","PartitionKeys":[{"Name":"country"}]}}"""
            else """{"Partitions":[{"Values":["DE"]},{"Values":["VN"]}]}"""
        }
        val result = call("glue.partitions", "table" to "orders", "limit" to 1, "filter" to "de")["result"]
        assertEquals("""{"names":["country=DE"],"total":1}""", result.toString())
    }

    @Test
    fun `the partitions of a link come with the names of the link, and not with the names of its target`() {
        val asked = CopyOnWriteArrayList<String>()
        serve { action, body ->
            if (action == "GetPartitions") asked += "${body["DatabaseName"].asText()}.${body["TableName"].asText()}"
            200 to if (action == "GetTable") """{"Table":{"Name":"target","DatabaseName":"other","PartitionKeys":[{"Name":"dt"}]}}"""
            else """{"Partitions":[{"Values":["2026-01-01"]}]}"""
        }
        call("glue.partitions", "table" to "link")
        assertEquals(listOf("shop.link"), asked)
    }

    @Test
    fun `an Athena view shows its SQL`() {
        val view = Base64.getEncoder().encodeToString("""{"originalSql":"SELECT 1"}""".toByteArray())
        serveTable("""{"Name":"v","DatabaseName":"shop","TableType":"VIRTUAL_VIEW","ViewOriginalText":"/* Presto View: $view */"}""")
        assertEquals("SELECT 1", call("glue.table", "table" to "v")["result"]["viewText"].asText())

        server!!.stop(0)
        serveTable("""{"Name":"v","DatabaseName":"shop","TableType":"VIRTUAL_VIEW","ViewOriginalText":"/* Presto View: abc */"}""")
        assertEquals("/* Presto View: abc */", call("glue.table", "table" to "v")["result"]["viewText"].asText())
    }

    @Test
    fun `a failure shows the AWS code and message without the secret key`() {
        serve { _, _ -> 400 to """{"__type":"AccessDeniedException","Message":"No access to glue:GetDatabases"}""" }
        val answer = call("glue.databases")
        assertEquals("AccessDeniedException: No access to glue:GetDatabases", answer["error"]["message"].asText())
        assertFalse(answer.toString().contains("very-secret-value"))
    }

    @Test
    fun `a request goes to the HTTP proxy of the connection`() {
        serve { _, _ -> 200 to """{"DatabaseList":[{"Name":"shop"}]}""" }
        val proxy = mapOf("mode" to "http", "host" to "127.0.0.1", "port" to server!!.address.port)
        val answer = call("glue.databases", "endpoint" to "http://glue.invalid", "proxy" to proxy)
        assertEquals("""["shop"]""", answer["result"].toString())
        assertEquals(listOf("http://glue.invalid/"), uris)
    }

    @Test
    fun `a disabled proxy sends the request directly to the server`() {
        serve { _, _ -> 200 to """{"DatabaseList":[]}""" }
        call("glue.databases", "proxy" to mapOf("mode" to "none", "host" to "127.0.0.1", "port" to 1))
        assertEquals(listOf("/"), uris)
    }
}
