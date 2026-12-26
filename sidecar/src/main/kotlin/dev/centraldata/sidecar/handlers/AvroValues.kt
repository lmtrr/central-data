package dev.centraldata.sidecar.handlers

import org.apache.avro.Conversions
import org.apache.avro.LogicalTypes
import org.apache.avro.Schema
import org.apache.avro.data.TimeConversions
import org.apache.avro.generic.GenericData
import org.apache.avro.generic.GenericEnumSymbol
import org.apache.avro.generic.GenericFixed
import org.apache.avro.generic.GenericRecord
import org.apache.parquet.schema.GroupType
import org.apache.parquet.schema.LogicalTypeAnnotation.DecimalLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.IntLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimeLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimeUnit
import org.apache.parquet.schema.LogicalTypeAnnotation.TimestampLogicalTypeAnnotation
import org.apache.parquet.schema.Type
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalTime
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

internal fun avroRecordFields(record: GenericRecord, parquetType: Type? = null): List<Any?> =
    record.schema.fields.map { avroValue(record.get(it.pos()), it.schema(), fieldType(parquetType, it.name())) }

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

internal fun avroJsonValue(value: Any?, schema: Schema): Any? = avroValue(value, schema, null)

private fun avroValue(value: Any?, declared: Schema, parquetType: Type?): Any? {
    if (value == null) return null
    val schema = valueSchema(value, declared)
    val logical = logicalValue(value, schema, parquetType)
    if (logical is BigDecimal) return logical.toPlainString()
    if (logical is Long) return jsonLong(logical)
    if (logical != null) return logical.toString()
    return when (value) {
        is Long -> jsonLong(value)
        is org.apache.avro.util.Utf8 -> value.toString()
        is ByteBuffer -> Base64.getEncoder().encodeToString(ByteArray(value.remaining()).also { value.duplicate().get(it) })
        is GenericFixed ->
            if (value.schema.name == INT96_SCHEMA_NAME) int96Timestamp(value.bytes())
            else Base64.getEncoder().encodeToString(value.bytes())
        is GenericEnumSymbol<*> -> value.toString()
        is GenericRecord -> value.schema.fields.map { it.name() }.zip(avroRecordFields(value, parquetType)).toMap()
        is Map<*, *> -> mapValueType(parquetType).let { type ->
            value.entries.associate { (key, item) -> key.toString() to avroValue(item, schema.valueType, type) }
        }
        is Collection<*> -> elementType(schema.elementType, parquetType).let { type ->
            value.map { avroValue(it, schema.elementType, type) }
        }
        else -> value
    }
}

private fun valueSchema(value: Any, declared: Schema): Schema {
    if (declared.type != Schema.Type.UNION) return declared
    return declared.types.singleOrNull { it.type != Schema.Type.NULL }
        ?: declared.types[GenericData.get().resolveUnion(declared, value)]
}

private fun logicalValue(value: Any, schema: Schema, parquetType: Type?): Any? = try {
    val type = schema.logicalType
    if (type == null) droppedLogicalValue(value, schema, parquetType)
    else CONVERSIONS.getConversionFor<Any>(type)?.let { Conversions.convertToLogicalType(value, schema, type, it) }
} catch (_: DateTimeException) {
    // The time is outside of one day, so the preview shows its number.
    null
}

// parquet-avro drops the logical type of an unsigned integer, of a decimal on INT32 or INT64, and of a time in nanoseconds.
private fun droppedLogicalValue(value: Any, schema: Schema, parquetType: Type?): Any? {
    if (value !is Int && value !is Long) return null
    val annotation = parquetType?.logicalTypeAnnotation
    if (annotation is DecimalLogicalTypeAnnotation) {
        return BigDecimal.valueOf((value as Number).toLong(), annotation.scale)
    }
    if (annotation is IntLogicalTypeAnnotation && !annotation.isSigned) return unsigned(value)
    if (annotation is TimeLogicalTypeAnnotation && annotation.unit == TimeUnit.NANOS) {
        return LocalTime.ofNanoOfDay((value as Number).toLong())
    }
    if (annotation !is TimestampLogicalTypeAnnotation || annotation.unit != TimeUnit.NANOS) return null
    val type = if (annotation.isAdjustedToUTC) LogicalTypes.timestampNanos() else LogicalTypes.localTimestampNanos()
    return Conversions.convertToLogicalType(value, schema, type, CONVERSIONS.getConversionFor<Any>(type))
}

private fun unsigned(value: Any): Any = when {
    value is Int -> Integer.toUnsignedLong(value)
    value is Long && value < 0 -> java.lang.Long.toUnsignedString(value)
    else -> value
}

private fun fieldType(type: Type?, name: String): Type? =
    (type as? GroupType)?.takeIf { it.containsField(name) }?.getType(name)

private fun mapValueType(type: Type?): Type? =
    ((type as? GroupType)?.fields?.firstOrNull() as? GroupType)?.fields?.getOrNull(1)

// The Parquet list has a repeated group around each element. parquet-avro can show this group as a record.
private fun elementType(element: Schema, type: Type?): Type? {
    val repeated = (type as? GroupType)?.fields?.firstOrNull()
    if (repeated !is GroupType) return repeated
    val isElement = element.type == Schema.Type.RECORD && element.fields.all { repeated.containsField(it.name()) }
    return if (isElement) repeated else repeated.fields.firstOrNull()
}

// JavaScript cannot hold a larger integer without a loss of digits.
private const val MAX_SAFE_INTEGER = (1L shl 53) - 1

internal fun jsonLong(value: Long): Any =
    if (value in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER) value else value.toString()

private const val INT96_SCHEMA_NAME = "INT96"
private const val JULIAN_DAY_OF_EPOCH = 2_440_588L
private const val SECONDS_PER_DAY = 86_400L

// INT96 layout: 8 bytes nanoseconds of the day, then 4 bytes Julian day, little-endian.
private fun int96Timestamp(bytes: ByteArray): String {
    val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
    val nanosOfDay = buffer.long
    val julianDay = buffer.int
    return Instant.ofEpochSecond((julianDay - JULIAN_DAY_OF_EPOCH) * SECONDS_PER_DAY, nanosOfDay).toString()
}
