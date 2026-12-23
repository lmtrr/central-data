package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonParseException
import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.cfg.JsonNodeFeature
import com.fasterxml.jackson.databind.node.ObjectNode
import java.io.File
import java.io.InputStream
import java.io.Reader
import java.math.BigDecimal

/** Reads JSON objects that follow each other, or the objects of one top-level array. */
object JsonLinesPreview : PreviewFormat {
    private const val NULL_TYPE = "null"
    private const val MIXED_TYPE = "mixed"

    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode =
        readJson(file.inputStream(), file.name, limit, mapper, offset)

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode =
        readJson(RemoteInputStream(file), file.name, limit, mapper, offset = 0)

    private fun readJson(input: InputStream, name: String, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode =
        input.use { raw ->
            val records = try {
                val text = previewText(raw, name)
                text.page(objects(text.reader(), mapper), offset, limit).toList()
            } catch (e: JsonParseException) {
                throw RuntimeException("The JSON is not valid in line ${e.location.lineNr}. Open the file as text.", e)
            }
            val columns = records.flatMapTo(LinkedHashSet()) { it.fieldNames().asSequence() }.toList()
            val schema = columns.map { column -> column to columnType(records.mapNotNull { it[column] }) }
            result("json", schema, records.map { record -> columns.map { cell(record[it], mapper) } }, mapper)
        }

    private fun objects(reader: Reader, mapper: ObjectMapper): Sequence<ObjectNode> {
        val values = mapper.readerFor(JsonNode::class.java)
            .with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .without(JsonNodeFeature.STRIP_TRAILING_BIGDECIMAL_ZEROES)
            .readValues<JsonNode>(reader)
        return generateSequence { if (values.hasNextValue()) values.nextValue() else null }.map {
            it as? ObjectNode
                ?: throw RuntimeException("The file has a value that is not a JSON object. Open it as text.")
        }
    }

    private fun columnType(values: List<JsonNode>): String {
        val types = values.filterNot { it.isNull }.map { it.nodeType.name.lowercase() }.distinct()
        return if (types.size > 1) MIXED_TYPE else types.firstOrNull() ?: NULL_TYPE
    }

    private fun cell(value: JsonNode?, mapper: ObjectMapper): Any? = when {
        value == null || value.isNull -> null
        value.isTextual -> value.textValue()
        value.isBoolean -> value.booleanValue()
        value.isIntegralNumber -> if (value.canConvertToLong()) jsonLong(value.longValue()) else value.asText()
        value.isNumber -> jsonDecimal(value.decimalValue())
        else -> mapper.writeValueAsString(value)
    }

    // JavaScript reads a JSON number as a double. A decimal that a double cannot hold goes out as a string.
    private fun jsonDecimal(value: BigDecimal): Any {
        val double = value.toDouble()
        val isExact = double.isFinite() && BigDecimal.valueOf(double).compareTo(value) == 0
        return if (isExact) double else value.toString()
    }
}
