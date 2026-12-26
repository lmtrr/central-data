package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import org.apache.avro.NameValidator
import org.apache.avro.Schema
import org.apache.avro.generic.GenericDatumReader
import org.apache.avro.io.DecoderFactory
import java.net.HttpURLConnection
import java.nio.ByteBuffer

private const val MAGIC_BYTE: Byte = 0
private const val HEADER_BYTES = 1 + Int.SIZE_BYTES
private const val MAX_ITEMS = 1_000_000L
private const val AVRO = "AVRO"
private const val JSON = "JSON"
private const val PROTOBUF = "PROTOBUF"
private val FORMAT_LABELS = mapOf(AVRO to "Avro", JSON to "JSON", PROTOBUF to "Protobuf")

internal const val REGISTRY_URL = "schemaRegistryUrl"

/** Reads the REST API of a Confluent schema registry. Karapace, Redpanda and Apicurio have the same API. */
internal class SchemaRegistry(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode =
        mapper.valueToTree(subjects(params).map { it.asText() }.sorted())

    private fun subjects(params: JsonNode?): JsonNode = try {
        get(params, "/subjects")
    } catch (e: HttpStatusException) {
        // A registry without subjects gives an empty list, so this answer comes from a different server or path.
        if (e.status != HttpURLConnection.HTTP_NOT_FOUND) throw e
        throw RuntimeException("The server at ${params.requireText(REGISTRY_URL)} has no Confluent schema registry. " +
            "For Apicurio, add /apis/ccompat/v7 to the address.", e)
    }

    /** Without a version in the params, the result has the latest schema. */
    fun schema(params: JsonNode?): SubjectSchema {
        val path = versionsPath(params.requireText("subject"))
        val version = params?.get("version")?.takeIf { it.isInt }?.asText() ?: "latest"
        val versions = get(params, path).map { it.asInt() }.sortedDescending()
        val reply = get(params, "$path/$version")
        val type = schemaType(reply)
        return SubjectSchema(reply.path("id").asInt(), reply.path("version").asInt(), versions, FORMAT_LABELS[type] ?: type,
            reply.path("schema").asText(), reply.path("references").map { "${it.path("subject").asText()}, version ${it.path("version").asInt()}" })
    }

    fun get(params: JsonNode?, path: String): JsonNode =
        get(params.requireText(REGISTRY_URL), path, login(params), params)

    private fun login(params: JsonNode?): BasicCredentials? {
        val username = params.optionalText("registryUsername") ?: return null
        val password = params.optionalText("registryPassword")
            ?: throw InvalidParamsException("The login of the schema registry needs a password")
        return BasicCredentials(username, password)
    }
}

internal data class SubjectSchema(val id: Int, val version: Int, val versions: List<Int>, val type: String,
    val schema: String, val references: List<String>)

private fun versionsPath(subject: String): String =
    "/subjects/${encodeUrlPart(subject)}/versions"

// The registry gives no type for Avro.
private fun schemaType(reply: JsonNode): String = reply.path("schemaType").asText(AVRO)

/** The text is null when the app cannot decode the message with its schema. */
internal class SchemaText(val text: String?, val schema: String)

private class RegisteredSchema(val label: String, val read: (ByteArray) -> String?)

private class Reference(val name: String, val text: String)

/** Decodes messages that start with a zero byte and the ID of their schema. One instance serves one request. */
internal class MessageDecoder(private val mapper: ObjectMapper, private val get: (String) -> JsonNode) {
    private val schemas = mutableMapOf<Int, RegisteredSchema?>()

    /** The first failure of the registry. After it, no more requests go out, because each can take the full timeout. */
    var error: String? = null
        private set

    fun decode(bytes: ByteArray?): SchemaText? {
        if (bytes == null || bytes.size < HEADER_BYTES || bytes[0] != MAGIC_BYTE) return null
        val schema = schema(ByteBuffer.wrap(bytes).getInt(1)) ?: return null
        // The bytes can be for a different schema, and each library has its own exceptions for this.
        val text = runCatching { schema.read(bytes.copyOfRange(HEADER_BYTES, bytes.size)) }.getOrNull()
        return SchemaText(text, schema.label)
    }

    private fun schema(id: Int): RegisteredSchema? {
        if (id in schemas) return schemas[id]
        if (error != null) return null
        return load(id).also { schemas[id] = it }
    }

    private fun load(id: Int): RegisteredSchema? {
        val reply = runCatching { fetch("/schemas/ids/$id") }.getOrNull() ?: return null
        val type = schemaType(reply)
        val read = runCatching { reader(type, reply) }.getOrDefault { null }
        return RegisteredSchema("${FORMAT_LABELS[type] ?: type}, ID $id", read)
    }

    private fun fetch(path: String): JsonNode = try {
        get(path)
    } catch (e: Exception) {
        // A binary message without a schema can also start with a zero byte, and then the registry does not know the ID.
        if ((e as? HttpStatusException)?.status != HttpURLConnection.HTTP_NOT_FOUND) error = e.message ?: e.toString()
        throw e
    }

    private fun reader(type: String, reply: JsonNode): (ByteArray) -> String? {
        val text = reply.path("schema").asText()
        return when (type) {
            AVRO -> avroReader(text, references(reply))
            JSON -> { body -> String(body, Charsets.UTF_8) }
            PROTOBUF -> ProtobufSchema(text, references(reply).associate { it.name to it.text })::json
            else -> { _ -> null }
        }
    }

    /** Gives the schemas that the reply uses. A schema comes after the schemas that it uses. */
    private fun references(reply: JsonNode, paths: MutableSet<String> = mutableSetOf()): List<Reference> =
        reply.path("references").flatMap { reference ->
            val path = "${versionsPath(reference.path("subject").asText())}/${reference.path("version").asInt()}"
            if (!paths.add(path)) return@flatMap emptyList()
            val referenced = fetch(path)
            references(referenced, paths) + Reference(reference.path("name").asText(), referenced.path("schema").asText())
        }

    private fun avroReader(text: String, references: List<Reference>): (ByteArray) -> String? {
        val parser = Schema.Parser(NameValidator.NO_VALIDATION).setValidateDefaults(false)
        references.forEach { parser.parse(it.text) }
        val schema = parser.parse(text)
        // The Confluent serializer writes bytes without their length.
        if (schema.type == Schema.Type.BYTES) return ::strictUtf8
        return { body -> if (AvroCheck(body).agrees(schema)) avroText(schema, body) else null }
    }

    private fun avroText(schema: Schema, body: ByteArray): String {
        val value = avroJsonValue(GenericDatumReader<Any?>(schema).read(null, avroDecoder(body)), schema)
        return value as? String ?: mapper.writeValueAsString(value)
    }
}

private fun avroDecoder(body: ByteArray) = DecoderFactory.get().binaryDecoder(body, null)

/**
 * A read of other data can ask for a very large array, and an OutOfMemoryError stops the sidecar.
 * This check finds such data and allocates nothing. The skip of the Avro library does not look into a block with a size.
 */
private class AvroCheck(body: ByteArray) {
    private val decoder = avroDecoder(body)
    private var items = 0L

    fun agrees(schema: Schema): Boolean {
        skip(schema)
        return decoder.isEnd
    }

    private fun skip(schema: Schema) {
        when (schema.type!!) {
            Schema.Type.RECORD -> schema.fields.forEach { skip(it.schema()) }
            Schema.Type.ARRAY -> skipBlocks(decoder.readArrayStart(), decoder::arrayNext) { skip(schema.elementType) }
            Schema.Type.MAP -> skipBlocks(decoder.readMapStart(), decoder::mapNext) {
                decoder.skipString()
                skip(schema.valueType)
            }
            Schema.Type.UNION -> skip(schema.types[decoder.readIndex()])
            Schema.Type.STRING -> decoder.skipString()
            Schema.Type.BYTES -> decoder.skipBytes()
            Schema.Type.FIXED -> decoder.skipFixed(schema.fixedSize)
            else -> GenericDatumReader.skip(schema, decoder)
        }
    }

    private fun skipBlocks(first: Long, next: () -> Long, skipItem: () -> Unit) {
        var count = first
        while (count != 0L) {
            require(count in 1..MAX_ITEMS - items) { "The message has too many items" }
            items += count
            repeat(count.toInt()) { skipItem() }
            count = next()
        }
    }
}
