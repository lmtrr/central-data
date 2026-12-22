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
private val FORMAT_LABELS = mapOf(AVRO to "Avro", JSON to "JSON", "PROTOBUF" to "Protobuf")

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

private class RegisteredSchema(val label: String, val isJson: Boolean, val avro: Schema?)

/** Decodes messages that start with a zero byte and the ID of their schema. One instance serves one request. */
internal class MessageDecoder(private val mapper: ObjectMapper, private val get: (String) -> JsonNode) {
    private val schemas = mutableMapOf<Int, RegisteredSchema?>()

    /** The first failure of the registry. After it, no more requests go out, because each can take the full timeout. */
    var error: String? = null
        private set

    fun decode(bytes: ByteArray?): SchemaText? {
        if (bytes == null || bytes.size < HEADER_BYTES || bytes[0] != MAGIC_BYTE) return null
        val schema = schema(ByteBuffer.wrap(bytes).getInt(1)) ?: return null
        val text = when {
            schema.isJson -> String(bytes, HEADER_BYTES, bytes.size - HEADER_BYTES, Charsets.UTF_8)
            schema.avro != null -> avroText(schema.avro, bytes)
            else -> null
        }
        return SchemaText(text, schema.label)
    }

    private fun schema(id: Int): RegisteredSchema? {
        if (id in schemas) return schemas[id]
        if (error != null) return null
        return load(id).also { schemas[id] = it }
    }

    private fun load(id: Int): RegisteredSchema? = try {
        val reply = get("/schemas/ids/$id")
        // The registry gives no type for Avro.
        val type = reply.path("schemaType").asText(AVRO)
        RegisteredSchema("${FORMAT_LABELS[type] ?: type}, ID $id", type == JSON, if (type == AVRO) parse(reply) else null)
    } catch (e: Exception) {
        // A binary message without a schema can also start with a zero byte.
        if ((e as? HttpStatusException)?.status != HttpURLConnection.HTTP_NOT_FOUND) error = e.message ?: e.toString()
        null
    }

    private fun parse(reply: JsonNode): Schema {
        val parser = Schema.Parser(NameValidator.NO_VALIDATION).setValidateDefaults(false)
        addReferences(parser, reply, mutableSetOf())
        return parser.parse(reply.path("schema").asText())
    }

    private fun addReferences(parser: Schema.Parser, reply: JsonNode, added: MutableSet<String>) {
        for (reference in reply.path("references")) {
            val subject = URLEncoder.encode(reference.path("subject").asText(), Charsets.UTF_8).replace("+", "%20")
            val path = "/subjects/$subject/versions/${reference.path("version").asInt()}"
            if (!added.add(path)) continue
            val referenced = get(path)
            addReferences(parser, referenced, added)
            parser.parse(referenced.path("schema").asText())
        }
    }

    private fun avroText(schema: Schema, bytes: ByteArray): String? = try {
        if (!matches(schema, bytes)) null
        else {
            val value = avroJsonValue(GenericDatumReader<Any?>(schema).read(null, body(bytes)), schema)
            if (value is String) value else mapper.writeValueAsString(value)
        }
    } catch (e: Exception) {
        null
    }

    // A read of other data can ask for a very large array, and an OutOfMemoryError stops the sidecar.
    // A skip finds such data and allocates nothing.
    private fun matches(schema: Schema, bytes: ByteArray): Boolean {
        val decoder = body(bytes)
        GenericDatumReader.skip(schema, decoder)
        return decoder.isEnd
    }

    private fun body(bytes: ByteArray) =
        DecoderFactory.get().binaryDecoder(bytes, HEADER_BYTES, bytes.size - HEADER_BYTES, null)
}
