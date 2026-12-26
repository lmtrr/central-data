package dev.centraldata.sidecar.handlers

import org.apache.avro.Conversions
import org.apache.avro.Schema
import org.apache.avro.data.TimeConversions
import org.apache.avro.generic.GenericData
import org.apache.avro.generic.GenericEnumSymbol
import org.apache.avro.generic.GenericFixed
import org.apache.avro.generic.GenericRecord
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.time.DateTimeException
import java.util.Base64

private const val VALUE_COLUMN = "value"

/** The columns of a table with [schema]. The rows of an Avro file are records, but the format also permits other values. */
internal fun avroSchema(schema: Schema): List<Pair<String, String>> {
    if (schema.type != Schema.Type.RECORD) return listOf(VALUE_COLUMN to typeName(schema))
    return schema.fields.map { it.name() to typeName(it.schema()) }
}

private fun typeName(schema: Schema): String =
    (if (schema.isUnion) schema.types else listOf(schema)).joinToString("|") { it.type.name.lowercase() }

/** The cells of one row of a table with [schema]. */
internal fun avroRow(value: Any?, schema: Schema): List<Any?> =
    if (schema.type == Schema.Type.RECORD) avroRecordFields(value as GenericRecord) else listOf(avroJsonValue(value, schema))

private fun avroRecordFields(record: GenericRecord): List<Any?> =
    record.schema.fields.map { avroJsonValue(record.get(it.pos()), it.schema()) }

private val CONVERSIONS = GenericData().apply {
    addLogicalTypeConversion(Conversions.DecimalConversion())
    addLogicalTypeConversion(TimeConversions.DateConversion())
    addLogicalTypeConversion(TimeConversions.TimeMillisConversion())
    addLogicalTypeConversion(TimeConversions.TimeMicrosConversion())
    addLogicalTypeConversion(TimeConversions.TimestampMillisConversion())
    addLogicalTypeConversion(TimeConversions.TimestampMicrosConversion())
    addLogicalTypeConversion(TimeConversions.TimestampNanosConversion())
    addLogicalTypeConversion(TimeConversions.LocalTimestampMillisConversion())
    addLogicalTypeConversion(TimeConversions.LocalTimestampMicrosConversion())
    addLogicalTypeConversion(TimeConversions.LocalTimestampNanosConversion())
}

internal fun avroJsonValue(value: Any?, declared: Schema): Any? {
    if (value == null) return null
    val schema = valueSchema(value, declared)
    val logical = logicalValue(value, schema)
    if (logical is BigDecimal) return logical.toPlainString()
    if (logical != null) return logical.toString()
    return when (value) {
        is Long -> jsonLong(value)
        is org.apache.avro.util.Utf8 -> value.toString()
        is ByteBuffer -> Base64.getEncoder().encodeToString(ByteArray(value.remaining()).also { value.duplicate().get(it) })
        is GenericFixed -> Base64.getEncoder().encodeToString(value.bytes())
        is GenericEnumSymbol<*> -> value.toString()
        is GenericRecord -> value.schema.fields.map { it.name() }.zip(avroRecordFields(value)).toMap()
        is Map<*, *> -> value.entries.associate { (key, item) -> key.toString() to avroJsonValue(item, schema.valueType) }
        is Collection<*> -> value.map { avroJsonValue(it, schema.elementType) }
        else -> value
    }
}

private fun valueSchema(value: Any, declared: Schema): Schema {
    if (declared.type != Schema.Type.UNION) return declared
    return declared.types.singleOrNull { it.type != Schema.Type.NULL }
        ?: declared.types[GenericData.get().resolveUnion(declared, value)]
}

private fun logicalValue(value: Any, schema: Schema): Any? = try {
    val type = schema.logicalType
    if (type == null) null
    else CONVERSIONS.getConversionFor<Any>(type)?.let { Conversions.convertToLogicalType(value, schema, type, it) }
} catch (_: DateTimeException) {
    // The time is outside of one day, so the preview shows its number.
    null
}

// JavaScript cannot hold a larger integer without a loss of digits.
private const val MAX_SAFE_INTEGER = (1L shl 53) - 1

internal fun jsonLong(value: Long): Any =
    if (value in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER) value else value.toString()
