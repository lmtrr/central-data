package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.cfg.JsonNodeFeature
import com.fasterxml.jackson.databind.json.JsonMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.Methods
import dev.centraldata.sidecar.handlers.registerHandlers
import java.net.InetSocketAddress
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.ConcurrentLinkedQueue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

class ZeppelinFormsTest {
    @TempDir
    lateinit var directory: Path

    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val runBodies = ConcurrentLinkedQueue<String>()
    private val addBodies = ConcurrentLinkedQueue<String>()
    private val settings = """{"params":{"n":2},"forms":{"n":{"name":"n","defaultValue":1,"hidden":false,
        "options":[{"value":1},{"value":2,"displayName":"Two"}]}}}"""
    private var exportedNote = ""
    private val exact = JsonMapper.builder().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
        .disable(JsonNodeFeature.STRIP_TRAILING_BIGDECIMAL_ZEROES).build()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/api/notebook/n/paragraph/a") { exchange ->
            val reply = """{"status":"OK","body":{"id":"a","settings":$settings}}""".toByteArray()
            exchange.sendResponseHeaders(200, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        createContext("/api/notebook/n/paragraph") { exchange ->
            addBodies.add(exchange.requestBody.readBytes().decodeToString())
            val reply = """{"status":"OK","body":"new"}""".toByteArray()
            exchange.sendResponseHeaders(200, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        createContext("/api/notebook/job/n/a") { exchange ->
            runBodies.add(exchange.requestBody.readBytes().decodeToString())
            val reply = """{"status":"OK"}""".toByteArray()
            exchange.sendResponseHeaders(200, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        createContext("/api/notebook/export/n") { exchange ->
            val reply = mapper.writeValueAsBytes(mapOf("status" to "OK", "body" to exportedNote))
            exchange.sendResponseHeaders(200, reply.size.toLong())
            exchange.responseBody.use { it.write(reply) }
        }
        start()
    }

    @AfterEach
    fun tearDown() = server.stop(0)

    private fun call(method: String, extra: Map<String, Any> = emptyMap()): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(mapOf(
            "jsonrpc" to "2.0", "id" to 1, "method" to method,
            "params" to mapOf("url" to "http://127.0.0.1:${server.address.port}", "noteId" to "n", "paragraphId" to "a") + extra,
        )))))

    @Test
    fun `a paragraph keeps its forms and the types of their values`() {
        assertEquals(mapper.readTree(settings), call(Methods.ZEPPELIN_PARAGRAPH_GET).at("/result/settings"))
    }

    @Test
    fun `a new paragraph gets the settings of the paragraph that it copies`() {
        val copy = mapOf("title" to "t", "text" to "x", "index" to 1, "config" to mapOf("colWidth" to 6, "enabled" to false))
        assertEquals("new", call(Methods.ZEPPELIN_PARAGRAPH_ADD, copy)["result"].asText())
        assertEquals(mapper.valueToTree<JsonNode>(copy), mapper.readTree(addBodies.single()))
    }

    @Test
    fun `a run sends the form values that the app gives`() {
        call(Methods.ZEPPELIN_PARAGRAPH_RUN, mapOf("params" to mapOf("n" to 2, "c" to listOf("a", "b"))))
        assertEquals(mapper.readTree("""{"params":{"n":2,"c":["a","b"]}}"""), mapper.readTree(runBodies.single()))
    }

    @Test
    fun `a run without form values sends no body`() {
        call(Methods.ZEPPELIN_PARAGRAPH_RUN)
        assertEquals("", runBodies.single())
    }

    @Test
    fun `a run with invalid form values does not start`() {
        assertTrue(call(Methods.ZEPPELIN_PARAGRAPH_RUN, mapOf("params" to "n=2")).has("error"))
        assertTrue(runBodies.isEmpty())
    }

    private var removedValues = 0

    private fun export(note: String): String {
        exportedNote = note
        val dest = directory.resolve("note.json")
        val reply = call(Methods.ZEPPELIN_NOTE_EXPORT, mapOf("dest" to dest.toString()))
        assertFalse(reply.has("error"))
        removedValues = reply.at("/result/removedValues").asInt(-1)
        return Files.readString(dest)
    }

    @Test
    fun `an exported note has no saved values of password forms`() {
        fun note(secret: (String) -> String) = """{"name":"N","version":1.10,"big":12345678901234567890.123456789,"paragraphs":[
            {"id":"t","text":"${'$'}{ password : a (A)=} ${'$'}{who=x}","settings":{"params":{${secret("a")}"who":"Tri"},
                "forms":{"a":{${secret("defaultValue")}"name":"a"},"who":{"name":"who","defaultValue":"x"}}}},
            {"id":"c","text":"z.password(\"b\") + z . password ( 'c' ) + z.input(\"n\")","settings":{"params":{${secret("b")}${secret("c")}"n":2.50},"forms":{}}},
            {"id":"d","text":null,"settings":{"params":{${secret("d")}"n":1},"forms":{"d":{${secret("defaultValue")}"type":"Password"},"n":{"type":"TextBox"}}}},
            {"id":"e","text":"no settings"}]}"""
        val exported = export(note { """"$it":"secret",""" })
        // The numbers must keep all their digits.
        assertEquals(exact.readTree(note { "" }), exact.readTree(exported))
    }

    @Test
    fun `an exported note has no old value that the text does not name`() {
        fun note(secret: (String) -> String) = """{"name":"N","paragraphs":[
            {"id":"gone","text":"${'$'}{who=x}","settings":{"params":{${secret("pw")}"who":"Tri"},"forms":{"who":{"name":"who","defaultValue":"x"}}}},
            {"id":"stale","text":"${'$'}{who=x}","settings":{"params":{${secret("pw")}"who":"Tri"},
                "forms":{"pw":{${secret("defaultValue")}"name":"pw"},"day":{"name":"day","defaultValue":1,"options":[{"value":1}]}}}},
            {"id":"named","text":"z.password(name = \"b\")","settings":{"params":{${secret("b")}"password":1},"forms":{}}},
            {"id":"typed","text":"z.input(n)","settings":{"params":{"user":"Tri"},"forms":{"user":{"type":"TextBox","defaultValue":"x"}}}}]}"""
        assertEquals(exact.readTree(note { "" }), exact.readTree(export(note { """"$it":"secret",""" })))
    }

    @Test
    fun `an exported note has no value of a password with a computed name, and the reply counts the removed names`() {
        fun note(secret: (String) -> String) = """{"name":"N","noteParams":{${secret("all")}"city":"Hue"},
            "noteForms":{"all":{${secret("defaultValue")}"name":"all"},"city":{"name":"city","defaultValue":"x"}},"paragraphs":[
            {"id":"computed","text":"n = 'db_pw'; z.password(n); z.input('who'); z.password('all'); ${'$'}{day=1} ${'$'}${'$'}{city=x}",
                "settings":{"params":{${secret("db_pw")}"who":"Tri","day":"2"},"forms":{"db_pw":{${secret("defaultValue")}"name":"db_pw"}}}},
            {"id":"part","text":"tokenizer","settings":{"params":{${secret("token")}${secret("k(")}"kept":1},"forms":{"kept":{"type":"TextBox"}}}}]}"""
        assertEquals(exact.readTree(note { "" }), exact.readTree(export(note { """"$it":"secret",""" })))
        assertEquals(4, removedValues)
    }

    // Zeppelin gives the type TextBox to a password of the note after a Python run.
    @Test
    fun `an exported note has no note password that has the type of a text field`() {
        fun note(secret: (String) -> String) = """{"name":"N","noteParams":{${secret("pw")}${secret("old")}"city":"Hue"},"noteForms":{
            "pw":{${secret("defaultValue")}"type":"TextBox"},"old":{"type":"TextBox"},"city":{"type":"TextBox","defaultValue":"x"}},
            "paragraphs":[{"id":"a","text":"${'$'}${'$'}{password:pw} ${'$'}${'$'}{city=x}"}]}"""
        assertEquals(exact.readTree(note { "" }), exact.readTree(export(note { """"$it":"secret",""" })))
    }

    private fun exportedNoteValue(code: String, form: String = """"type":"TextBox""""): String? {
        val text = mapper.writeValueAsString(code)
        return mapper.readTree(export("""{"noteParams":{"pw":"value"},"noteForms":{"pw":{$form}},"paragraphs":[{"text":$text}]}"""))
            .at("/noteParams/pw").textValue()
    }

    @Test
    fun `an exported note has no note value without a proof that the form is a text form of the note`() {
        val computed = "k = 'pw'; z.notePassword(k)"
        val codes = listOf("os.environ[\"pw\"]", "z.noteInput(\"city\")", "z.noteInput(pw)", "z.input(\"pw\")", "echo ${'$'}{pw}",
            "${'$'}${'$'}{password:pw}", "z.notePassword(\"pw\")", computed, "$computed; z.input(\"pw\")", "# nothing")
        val forms = listOf(""""type":"TextBox"""", """"name":"pw"""")
        val kept = codes.flatMap { code -> forms.filter { exportedNoteValue(code, it) != null }.map { code to it } }
        assertEquals(emptyList<Pair<String, String>>(), kept)
    }

    @Test
    fun `an exported note keeps the value of a text form of the note`() {
        val codes = listOf("${'$'}${'$'}{pw=x}", "z.noteInput(\"pw\")", "z.noteTextbox('pw', 'x')", "z.notePassword(k); z.noteInput(\"pw\")")
        assertEquals(codes, codes.filter { exportedNoteValue(it) == "value" })
    }

    @Test
    fun `an exported note keeps the value of a note form with options`() {
        val types = listOf("", """"type":"Select",""", """"type":"TextBox",""", """"type":"Password",""")
        assertEquals(types, types.filter { exportedNoteValue("# nothing", """$it"options":[{"value":"value"}]""") == "value" })
    }

    @Test
    fun `an exported note without password forms keeps its original text`() {
        val note = """{ "name" : "N",  "paragraphs" : [ {"text":"${'$'}{who=x}","settings":{"params":{"who":"password"},"forms":{}}} ] }"""
        assertEquals(note, export(note))
        assertEquals(0, removedValues)
    }

    @Test
    fun `the reply does not count a password without a value`() {
        export("""{"paragraphs":[{"text":"z.password('a') z.password('b')","settings":{"params":{"a":"","b":"secret"},"forms":{"a":{"defaultValue":""}}}}]}""")
        assertEquals(1, removedValues)
    }

    @Test
    fun `an export replaces an old file only when the new file is complete`() {
        export("""{"paragraphs":[]}""")
        // The link shows what a write into the old file would change.
        val oldFile = Files.createLink(directory.resolve("old.json"), directory.resolve("note.json"))
        export("""{"paragraphs":[{"text":"new"}]}""")
        assertEquals("""{"paragraphs":[]}""", Files.readString(oldFile))
    }

    @Test
    fun `an export to a folder that does not exist tells the reason`() {
        exportedNote = """{"paragraphs":[]}"""
        val reply = call(Methods.ZEPPELIN_NOTE_EXPORT, mapOf("dest" to directory.resolve("gone/note.json").toString()))
        assertEquals("The destination folder does not exist: ${directory.resolve("gone")}", reply.at("/error/message").asText())
    }
}
