package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import org.apache.avro.NameValidator
import org.apache.avro.Schema
import org.apache.avro.generic.GenericDatumReader
import org.apache.avro.io.DecoderFactory
import java.net.HttpURLConnection
import java.net.URLEncoder
import java.nio.ByteBuffer

private const val MAGIC_BYTE: Byte = 0
private const val HEADER_BYTES = 1 + Int.SIZE_BYTES
private const val AVRO = "AVRO"
private const val JSON = "JSON"
private const val PROTOBUF = "PROTOBUF"
private val FORMAT_LABELS = mapOf(AVRO to "Avro", JSON to "JSON", PROTOBUF to "Protobuf")

internal const val REGISTRY_URL = "schemaRegistryUrl"

/** Reads the REST API of a Confluent schema registry. Karapace, Redpanda and Apicurio have the same API. */
internal class SchemaRegistryHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode =
        mapper.valueToTree(mapOf("subjects" to get(params, "/subjects").size()))

    fun get(params: JsonNode?, path: String): JsonNode =
        get(params.requireText(REGISTRY_URL), path, login(params), params)

    private fun login(params: JsonNode?): BasicCredentials? {
        val username = params.optionalText("registryUsername") ?: return null
        val password = params.optionalText("registryPassword")
            ?: throw InvalidParamsException("The login of the schema registry needs a password")
        return BasicCredentials(username, password)
    }
}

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
        // The registry gives no type for Avro.
        val type = reply.path("schemaType").asText(AVRO)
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
            val subject = URLEncoder.encode(reference.path("subject").asText(), Charsets.UTF_8).replace("+", "%20")
            val path = "/subjects/$subject/versions/${reference.path("version").asInt()}"
            if (!paths.add(path)) return@flatMap emptyList()
            val referenced = fetch(path)
            references(referenced, paths) + Reference(reference.path("name").asText(), referenced.path("schema").asText())
        }

    private fun avroReader(text: String, references: List<Reference>): (ByteArray) -> String? {
        val parser = Schema.Parser(NameValidator.NO_VALIDATION).setValidateDefaults(false)
        references.forEach { parser.parse(it.text) }
        val schema = parser.parse(text)
        return { body -> if (matches(schema, body)) avroText(schema, body) else null }
    }

    private fun avroText(schema: Schema, body: ByteArray): String {
        val value = avroJsonValue(GenericDatumReader<Any?>(schema).read(null, avroDecoder(body)), schema)
        return value as? String ?: mapper.writeValueAsString(value)
    }

    // A read of other data can ask for a very large array, and an OutOfMemoryError stops the sidecar.
    // A skip finds such data and allocates nothing.
    private fun matches(schema: Schema, body: ByteArray): Boolean {
        val decoder = avroDecoder(body)
        GenericDatumReader.skip(schema, decoder)
        return decoder.isEnd
    }

    private fun avroDecoder(body: ByteArray) = DecoderFactory.get().binaryDecoder(body, null)
}
