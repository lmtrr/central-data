package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.IntNode
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.registerHandlers
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File

class DispatcherTest {
    @TempDir
    lateinit var dir: File

    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }

    private fun call(method: String, params: String = "{}", id: Int = 1): JsonNode =
        mapper.readTree(mapper.writeValueAsString(
            dispatcher.dispatch("""{"jsonrpc":"2.0","id":$id,"method":"$method","params":$params}""")))

    @Test
    fun `ping returns version and java version`() {
        val result = call("system.ping").get("result")
        assertNotNull(result.get("version"))
        assertNotNull(result.get("javaVersion"))
    }

    @Test
    fun `a request that the app cannot read gets an answer with its id`() {
        val broken = dispatcher.dispatch("""{"id":7,"jsonrpc":"2.0","method":"system.ping","params":{"text":nothing}}""")
        assertEquals(7, broken.id?.asInt())
        assertEquals(RpcErrorCodes.PARSE_ERROR, broken.error?.code)
    }

    @Test
    fun `a request can have a text of 40 million characters`() {
        val large = "x".repeat(40_000_000)
        val answer = Dispatcher(sidecarMapper()).apply { register("size") { IntNode(it.requireText("text").length) } }
            .dispatch("""{"id":7,"method":"size","params":{"text":"$large"}}""")
        assertEquals(large.length, answer.result?.asInt(), answer.error?.message)
    }

    @Test
    fun `unknown method returns method not found`() {
        val error = call("no.such.method").get("error")
        assertEquals(-32601, error.get("code").asInt())
    }

    @Test
    fun `invalid params returns invalid params error`() {
        val error = call("file.preview", "{}").get("error")
        assertEquals(-32602, error.get("code").asInt())
    }

    @Test
    fun `cloud methods return not implemented`() {
        listOf("cloud.databricks", "cloud.emr", "cloud.dataproc", "cloud.glue").forEach { method ->
            val error = call(method).get("error")
            assertEquals(-32001, error.get("code").asInt(), method)
        }
    }

    @Test
    fun `responses do not mix result and error members`() {
        val success = mapper.writeValueAsString(
            dispatcher.dispatch("""{"jsonrpc":"2.0","id":1,"method":"system.ping","params":{}}"""))
        val successNode = mapper.readTree(success)
        assertEquals(false, successNode.has("error"))
        assertEquals(true, successNode.has("result"))

        val failure = mapper.writeValueAsString(
            dispatcher.dispatch("""{"jsonrpc":"2.0","id":1,"method":"bad.method","params":{}}"""))
        val failureNode = mapper.readTree(failure)
        assertEquals(false, failureNode.has("result"))
        assertEquals(true, failureNode.has("error"))
    }

    @Test
    fun `large output reaches the pipe in chunks before the next reply`() {
        val sizes = mutableListOf<Int>()
        val stream = object : ByteArrayOutputStream() {
            override fun write(bytes: ByteArray, offset: Int, length: Int) {
                sizes.add(length)
                super.write(bytes, offset, length)
            }
        }
        val output = RpcOutput(stream, mapper)
        val data = "abc\n\u00e9".repeat(100000)
        output.write(mapOf("id" to 1, "result" to data))
        assertEquals(true, sizes.size > 1)
        output.write(mapOf("id" to 2))
        val lines = stream.toString(Charsets.UTF_8).trimEnd().lines()
        assertEquals(data, mapper.readTree(lines.first())["result"].asText())
        assertEquals(2, mapper.readTree(lines.last())["id"].asInt())
    }

    @Test
    fun `an answer has no half of an emoji, because the shell refuses the full message then`() {
        val output = ByteArrayOutputStream()
        val cut = mapper.valueToTree<JsonNode>(mapOf("cut \ud83d" to listOf("a \ud83d", "\ude00 b", "\ud83d\ude00")))
        RpcOutput(output, mapper).write(RpcResponse(id = null, result = cut, error = RpcError(1, "\ud83d")))
        val answer = mapper.readTree(output.toByteArray())
        assertEquals("{\"cut ?\":[\"a ?\",\"? b\",\"\ud83d\ude00\"]}", answer["result"].toString())
        assertEquals("?", answer["error"]["message"].asText())
    }

    @Test
    fun `an answer that the app cannot write becomes an error with the id of the request`() {
        val deep = "[".repeat(200) + "]".repeat(200)
        val output = ByteArrayOutputStream()
        val sender = RpcOutput(output, sidecarMapper())
        sender.write(RpcResponse(id = IntNode(7), result = mapper.readTree(deep)))
        sender.write(RpcResponse(id = IntNode(8), result = IntNode(1)))
        val answers = output.toString(Charsets.UTF_8).lines().filter { it.isNotBlank() }
            .mapNotNull { line -> runCatching { mapper.readTree(line) }.getOrNull() }
        assertEquals(listOf(7, 8), answers.map { it["id"].asInt() })
        assertEquals(RpcErrorCodes.HANDLER_FAILURE, answers.first()["error"]["code"].asInt())
    }

    @Test
    fun `a value with many levels can be a text in an answer`() {
        val deep = "[".repeat(200) + "]".repeat(200)
        val shared = sidecarMapper()
        val handlers = Dispatcher(shared).also { registerHandlers(it, shared) }
        val file = File.createTempFile("deep", ".jsonl", dir).apply { writeText("{\"a\":$deep}\n") }
        val request = mapOf("id" to 7, "method" to "file.preview", "params" to mapOf("path" to file.path))
        assertEquals(deep, handlers.dispatch(mapper.writeValueAsString(request)).result?.at("/rows/0/0")?.asText())
    }

    @Test
    fun `stdout carries only json lines`() {
        val input = ByteArrayInputStream(
            """{"jsonrpc":"2.0","id":1,"method":"system.ping","params":{}}
{"jsonrpc":"2.0","id":2,"method":"bad.method","params":{}}
not json at all
""".toByteArray())
        val output = ByteArrayOutputStream()
        runSidecarLoop(input, output, dispatcher, mapper)
        val lines = output.toString(Charsets.UTF_8).lines().filter { it.isNotBlank() }
        assertEquals(3, lines.size)
        val nodes = lines.map { mapper.readTree(it) }
        nodes.forEach { node -> assertEquals("2.0", node.get("jsonrpc").asText()) }
        assertEquals(1, nodes.count { it.get("error")?.get("code")?.asInt() == -32700 })
        assertEquals(1, nodes.count { it.get("error")?.get("code")?.asInt() == -32601 })
    }

    @Test
    fun `a notification is one json line with a method and no id`() {
        val output = ByteArrayOutputStream()
        RpcOutput(output, mapper).notify("zeppelin.live.event", mapper.readTree("""{"op":"PROGRESS"}"""))
        val lines = output.toString(Charsets.UTF_8).lines().filter { it.isNotBlank() }
        assertEquals(1, lines.size)
        val node = mapper.readTree(lines[0])
        assertEquals("zeppelin.live.event", node.get("method").asText())
        assertEquals("PROGRESS", node.get("params").get("op").asText())
        assertEquals(false, node.has("id"))
    }

    @Test
    fun `a handler that throws an Error still gets an error response`() {
        dispatcher.register("test.linkage", RpcHandler { throw NoClassDefFoundError("missing/Clazz") })
        val error = call("test.linkage").get("error")
        assertEquals(-32000, error.get("code").asInt())
    }
}
