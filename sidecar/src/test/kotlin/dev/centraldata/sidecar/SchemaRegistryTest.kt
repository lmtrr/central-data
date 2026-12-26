package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.sun.net.httpserver.HttpServer
import dev.centraldata.sidecar.handlers.HttpStatusException
import dev.centraldata.sidecar.handlers.MessageDecoder
import dev.centraldata.sidecar.handlers.SchemaRegistry
import dev.centraldata.sidecar.handlers.SubjectSchema
import org.apache.avro.Schema
import org.apache.avro.generic.GenericData
import org.apache.avro.generic.GenericDatumWriter
import org.apache.avro.io.EncoderFactory
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayOutputStream
import java.lang.management.ManagementFactory
import java.net.InetAddress
import java.net.InetSocketAddress
import java.nio.ByteBuffer

private const val ORDER = """{"type":"record","name":"Order","namespace":"shop","fields":[
    {"name":"id","type":"long"},
    {"name":"note","type":["null","string"]},
    {"name":"price","type":{"type":"bytes","logicalType":"decimal","precision":9,"scale":2}},
    {"name":"day","type":{"type":"int","logicalType":"date"}}]}"""

private const val MONEY = """syntax = "proto3"; package shop; message Money { int64 units = 1; }"""
private val MONEY_REFERENCE = mapOf("name" to "shop/money.proto", "subject" to "money", "version" to 1)
private const val PAYMENT = """
    syntax = "proto3";
    package shop;
    import "shop/money.proto";
    import "google/protobuf/timestamp.proto";
    message Payment {
      enum State { NEW = 0; PAID = 1; }
      message Buyer { string name = 1; }
      message Voucher { string code = 1; }
      Money amount = 1;
      google.protobuf.Timestamp paid_at = 2;
      State state = 3;
    }
    message Other { string id = 1; }"""

class SchemaRegistryTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val requests = mutableListOf<String>()

    private fun decoder(replies: Map<String, Map<String, Any>>) = MessageDecoder(mapper) { path ->
        requests.add(path)
        mapper.valueToTree(replies[path] ?: throw HttpStatusException(404, path))
    }

    private fun framed(id: Int, body: ByteArray): ByteArray =
        ByteBuffer.allocate(5 + body.size).put(0).putInt(id).put(body).array()

    private fun avro(schema: Schema, value: Any): ByteArray {
        val out = ByteArrayOutputStream()
        val encoder = EncoderFactory.get().binaryEncoder(out, null)
        GenericDatumWriter<Any>(schema).write(value, encoder)
        encoder.flush()
        return out.toByteArray()
    }

    private fun order(schema: Schema) = GenericData.Record(schema).apply {
        put("id", 7L)
        put("note", "paid")
        put("price", ByteBuffer.wrap(1250.toBigInteger().toByteArray()))
        put("day", 20_000)
    }

    @Test
    fun `an Avro message becomes JSON with readable logical types and one request for each schema`() {
        val schema = Schema.Parser().parse(ORDER)
        val decoder = decoder(mapOf("/schemas/ids/3" to mapOf("schema" to ORDER)))
        val message = framed(3, avro(schema, order(schema)))
        repeat(2) {
            assertEquals("""{"id":7,"note":"paid","price":"12.50","day":"2024-10-04"}""", decoder.decode(message)?.text)
        }
        assertEquals(listOf("/schemas/ids/3"), requests)
    }

    @Test
    fun `an Avro schema can use the schemas of other subjects`() {
        val list = """{"type":"array","items":"shop.Order"}"""
        val reference = mapOf("name" to "shop.Order", "subject" to "shop/order v", "version" to 2)
        val decoder = decoder(mapOf(
            "/schemas/ids/4" to mapOf("schema" to list, "references" to listOf(reference, reference)),
            "/subjects/shop%2Forder%20v/versions/2" to mapOf("schema" to ORDER)))
        val schema = Schema.Parser().parse(ORDER)
        val message = framed(4, avro(Schema.createArray(schema), listOf(order(schema))))
        assertEquals("""[{"id":7,"note":"paid","price":"12.50","day":"2024-10-04"}]""", decoder.decode(message)?.text)
        assertNull(decoder.error)
    }

    @Test
    fun `an Avro text and a JSON message give their plain text`() {
        val decoder = decoder(mapOf(
            "/schemas/ids/1" to mapOf("schema" to "\"string\""),
            "/schemas/ids/2" to mapOf("schema" to "{}", "schemaType" to "JSON")))
        val text = avro(Schema.create(Schema.Type.STRING), "key-1")
        assertEquals("key-1", decoder.decode(framed(1, text))?.text)
        assertEquals("""{"a":1}""", decoder.decode(framed(2, """{"a":1}""".toByteArray()))?.text)
    }

    @Test
    fun `a message that does not agree with its schema has the name of the schema and no text`() {
        val decoder = decoder(mapOf(
            "/schemas/ids/1" to mapOf("schema" to "\"string\""),
            "/schemas/ids/2" to mapOf("schema" to PAYMENT, "schemaType" to "PROTOBUF", "references" to listOf(MONEY_REFERENCE)),
            "/subjects/money/versions/1" to mapOf("schema" to MONEY)))
        val hugeLength = byteArrayOf(-2, -1, -1, -1, 15)
        for (body in listOf(hugeLength, byteArrayOf(2, 65, 66), byteArrayOf())) {
            assertNull(decoder.decode(framed(1, body))!!.text)
        }
        val protobuf = decoder.decode(framed(2, byteArrayOf(0, 10, 99)))!!
        assertNull(protobuf.text)
        assertEquals("Protobuf, ID 2", protobuf.schema)
    }

    @Test
    fun `a false item count or length in an Avro block is found before the read`() {
        val decoder = decoder(mapOf(
            "/schemas/ids/1" to mapOf("schema" to """{"type":"array","items":"null"}"""),
            "/schemas/ids/2" to mapOf("schema" to """{"type":"array","items":"string"}""")))
        // A negative count comes before the size of the block in bytes.
        assertEquals("""["a"]""", decoder.decode(framed(2, longs(-1, 2) + byteArrayOf(2, 97, 0)))?.text)
        val hugeCount = framed(1, longs(-50_000_000, 0, 0))
        val hugeLength = framed(2, longs(-1, 4, 50_000_000, 0))
        // A null item has no bytes, so the array can have more items than bytes.
        assertEquals("[null,null,null]", decoder.decode(framed(1, longs(3, 0)))?.text)
        for (message in listOf(hugeCount, hugeLength)) {
            decoder.decode(message)
            val before = allocatedBytes()
            assertNull(decoder.decode(message)!!.text)
            assertTrue(allocatedBytes() - before < 1_000_000)
        }
    }

    private fun longs(vararg values: Long): ByteArray {
        val out = ByteArrayOutputStream()
        val encoder = EncoderFactory.get().binaryEncoder(out, null)
        values.forEach(encoder::writeLong)
        encoder.flush()
        return out.toByteArray()
    }

    private fun allocatedBytes(): Long =
        (ManagementFactory.getThreadMXBean() as com.sun.management.ThreadMXBean).currentThreadAllocatedBytes

    @Test
    fun `Avro bytes have no length, because the Confluent serializer writes them as they are`() {
        val decoder = decoder(mapOf("/schemas/ids/1" to mapOf("schema" to "\"bytes\"")))
        assertEquals("hello", decoder.decode(framed(1, "hello".toByteArray()))?.text)
        assertNull(decoder.decode(framed(1, byteArrayOf(-1, 0)))!!.text)
    }

    @Test
    fun `a Protobuf message becomes JSON with its imports and its nested type`() {
        val decoder = decoder(mapOf(
            "/schemas/ids/6" to mapOf("schema" to PAYMENT, "schemaType" to "PROTOBUF", "references" to listOf(MONEY_REFERENCE)),
            "/subjects/money/versions/1" to mapOf("schema" to MONEY)))
        val amount = byteArrayOf(10, 2, 8, 5)
        val time = byteArrayOf(18, 2, 8, 60)
        val state = byteArrayOf(24, 1)
        assertEquals("""{"amount":{"units":"5"},"paid_at":"1970-01-01T00:01:00Z","state":"PAID"}""",
            decoder.decode(framed(6, byteArrayOf(0) + amount + time + state))?.text)
        // The path of the type is [0, 1]: the second message type in Payment.
        assertEquals("""{"code":"x"}""", decoder.decode(framed(6, byteArrayOf(4, 0, 2, 10, 1, 120)))?.text)
        assertNull(decoder.error)
    }

    @Test
    fun `a Protobuf message shows the default value of a field only when the field has no presence`() {
        val proto3 = """syntax = "proto3";
            message Order {
              enum State { NEW = 0; PAID = 1; }
              message Item { int32 count = 1; }
              int32 quantity = 1;
              State state = 2;
              repeated Item items = 3;
              optional string note = 4;
              oneof payment { string card = 5; string cash = 6; }
              Item gift = 7;
            }"""
        val proto2 = """syntax = "proto2"; message Order { optional int32 quantity = 1; optional string note = 2 [default = "x"]; }"""
        val decoder = decoder(mapOf(
            "/schemas/ids/1" to mapOf("schema" to proto3, "schemaType" to "PROTOBUF"),
            "/schemas/ids/2" to mapOf("schema" to proto2, "schemaType" to "PROTOBUF")))
        assertEquals("""{"quantity":0,"state":"NEW","items":[]}""", decoder.decode(framed(1, byteArrayOf(0)))?.text)
        assertEquals("""{"quantity":0,"state":"NEW","items":[{"count":0}],"cash":""}""",
            decoder.decode(framed(1, byteArrayOf(0, 26, 0, 50, 0)))?.text)
        assertEquals("{}", decoder.decode(framed(2, byteArrayOf(0)))?.text)
    }

    @Test
    fun `a schema that the app cannot read does not stop the other schemas`() {
        val decoder = decoder(mapOf(
            "/schemas/ids/1" to mapOf("schema" to "syntax = \"proto3\"; import \"gone.proto\";", "schemaType" to "PROTOBUF"),
            "/schemas/ids/2" to mapOf("schema" to "{", "references" to listOf(MONEY_REFERENCE)),
            "/schemas/ids/3" to mapOf("schema" to "{}", "schemaType" to "JSON")))
        assertEquals("Protobuf, ID 1", decoder.decode(framed(1, byteArrayOf(0)))?.schema)
        assertEquals("Avro, ID 2", decoder.decode(framed(2, byteArrayOf(0)))?.schema)
        assertEquals("1", decoder.decode(framed(3, "1".toByteArray()))?.text)
        assertNull(decoder.error)
    }

    @Test
    fun `other binary messages stay as they are`() {
        val decoder = decoder(emptyMap())
        for (bytes in listOf(null, byteArrayOf(), byteArrayOf(0, 0, 1), "text".toByteArray(), framed(9, byteArrayOf(1)))) {
            assertNull(decoder.decode(bytes))
        }
        assertEquals(listOf("/schemas/ids/9"), requests)
        assertNull(decoder.error)
    }

    @Test
    fun `a registry that fails gets no more requests and its error is kept`() {
        val decoder = MessageDecoder(mapper) { path ->
            requests.add(path)
            throw RuntimeException("Cannot connect")
        }
        for (id in 1..3) assertNull(decoder.decode(framed(id, byteArrayOf(1))))
        assertEquals(1, requests.size)
        assertEquals("Cannot connect", decoder.error)
    }

    /** Runs a registry that answers with the text for the path. The Authorization header of each request goes to the list. */
    private fun withRegistry(replies: Map<String, String>, logins: MutableList<String?> = mutableListOf(), test: (String) -> Unit) {
        val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        server.createContext("/") { exchange ->
            logins.add(exchange.requestHeaders.getFirst("Authorization"))
            val reply = replies[exchange.requestURI.rawPath]
            val body = (reply ?: "{}").toByteArray()
            exchange.sendResponseHeaders(if (reply == null) 404 else 200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            test("http://127.0.0.1:${server.address.port}")
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun `the registry gets its own login and not the login of Kafka`() {
        val logins = mutableListOf<String?>()
        withRegistry(mapOf("/subjects" to """["b-value","a-value"]"""), logins) { url ->
            fun subjects(vararg login: Pair<String, String>): JsonNode = SchemaRegistry(mapper).handle(mapper.valueToTree(
                mapOf("schemaRegistryUrl" to url, "username" to "k", "password" to "p") + login))
            assertEquals("""["a-value","b-value"]""", subjects().toString())
            subjects("registryUsername" to "me", "registryPassword" to "pw")
            assertThrows(InvalidParamsException::class.java) { subjects("registryUsername" to "me") }
        }
        assertEquals(listOf(null, "Basic bWU6cHc="), logins)
    }

    @Test
    fun `an address without the list of subjects gives a hint for Apicurio`() = withRegistry(emptyMap()) { url ->
        val error = assertThrows(RuntimeException::class.java) {
            SchemaRegistry(mapper).handle(mapper.valueToTree(mapOf("schemaRegistryUrl" to url)))
        }
        assertEquals("The server at $url has no Confluent schema registry. " +
            "For Apicurio, add /apis/ccompat/v7 to the address.", error.message)
    }

    @Test
    fun `a subject gives its latest schema or the schema of a version`() {
        val latest = """{"id":7,"version":2,"schemaType":"PROTOBUF","schema":"syntax","references":[{"name":"m","subject":"money","version":1}]}"""
        withRegistry(mapOf(
            "/subjects/shop%2Forder/versions" to "[1,2]",
            "/subjects/shop%2Forder/versions/latest" to latest,
            "/subjects/shop%2Forder/versions/1" to """{"id":3,"version":1,"schema":"{}"}""",
        )) { url ->
            fun schema(vararg version: Pair<String, Int>) = SchemaRegistry(mapper).schema(mapper.valueToTree(
                mapOf("schemaRegistryUrl" to url, "subject" to "shop/order") + version))
            assertEquals(SubjectSchema(7, 2, listOf(2, 1), "Protobuf", "syntax", listOf("money, version 1")), schema())
            assertEquals(SubjectSchema(3, 1, listOf(2, 1), "Avro", "{}", emptyList()), schema("version" to 1))
        }
    }
}
