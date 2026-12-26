package dev.centraldata.sidecar.handlers

import org.apache.parquet.example.data.Group
import org.apache.parquet.io.api.Binary
import org.apache.parquet.schema.LogicalTypeAnnotation.BsonLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.DateLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.DecimalLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.Float16LogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.IntLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.IntervalLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimeLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimeUnit
import org.apache.parquet.schema.LogicalTypeAnnotation.TimestampLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.UUIDLogicalTypeAnnotation
import org.apache.parquet.schema.PrimitiveType
import org.apache.parquet.schema.PrimitiveType.PrimitiveTypeName
import org.apache.parquet.schema.Type
import java.math.BigDecimal
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset
import java.util.Base64
import java.util.UUID

/** The cells of one row. */
internal fun parquetRow(row: Group): List<Any?> = row.type.fields.indices.map { fieldValue(row, it) }

private fun fieldValue(group: Group, field: Int): Any? {
    val type = group.type.getType(field)
    val count = group.getFieldRepetitionCount(field)
    if (type.isRepetition(Type.Repetition.REPEATED)) return List(count) { value(group, field, it) }
    return if (count == 0) null else value(group, field, 0)
}

private fun value(group: Group, field: Int, index: Int): Any? {
    val type = group.type.getType(field)
    if (type is PrimitiveType) return primitiveValue(group, field, index, type)
    val content = group.getGroup(field, index)
    return when (parquetShape(type.asGroupType())) {
        ParquetShape.LIST -> List(content.getFieldRepetitionCount(0)) { value(content, 0, it) }
        ParquetShape.WRAPPED_LIST -> List(content.getFieldRepetitionCount(0)) { fieldValue(content.getGroup(0, it), 0) }
        ParquetShape.MAP -> List(content.getFieldRepetitionCount(0)) { content.getGroup(0, it) }.associate(::mapEntry)
        ParquetShape.STRUCT -> content.type.fields.indices.associate { content.type.getFieldName(it) to fieldValue(content, it) }
    }
}

private fun mapEntry(entry: Group): Pair<String, Any?> =
    fieldValue(entry, 0).toString() to if (entry.type.fieldCount > 1) fieldValue(entry, 1) else null

private fun primitiveValue(group: Group, field: Int, index: Int, type: PrimitiveType): Any =
    when (type.primitiveTypeName!!) {
        PrimitiveTypeName.BOOLEAN -> group.getBoolean(field, index)
        PrimitiveTypeName.FLOAT -> group.getFloat(field, index)
        PrimitiveTypeName.DOUBLE -> group.getDouble(field, index)
        PrimitiveTypeName.INT32 -> group.getInteger(field, index).let { integerValue(it.toLong(), it.toUInt().toLong(), type) }
        PrimitiveTypeName.INT64 -> group.getLong(field, index).let { integerValue(it, it, type) }
        PrimitiveTypeName.INT96 -> int96Timestamp(group.getInt96(field, index).toByteBuffer())
        PrimitiveTypeName.BINARY, PrimitiveTypeName.FIXED_LEN_BYTE_ARRAY -> binaryValue(group.getBinary(field, index), type)
    }

/** [unsigned] has the bits of [number]. A 64-bit number without a sign can still be negative there. */
private fun integerValue(number: Long, unsigned: Long, type: PrimitiveType): Any =
    when (val annotation = type.logicalTypeAnnotation) {
        is DecimalLogicalTypeAnnotation -> BigDecimal.valueOf(number, annotation.scale).toPlainString()
        is DateLogicalTypeAnnotation -> LocalDate.ofEpochDay(number).toString()
        is TimeLogicalTypeAnnotation -> timeOfDay(number, annotation.unit) ?: jsonLong(number)
        is TimestampLogicalTypeAnnotation -> timestamp(number, annotation)
        is IntLogicalTypeAnnotation -> when {
            annotation.isSigned -> jsonLong(number)
            unsigned < 0 -> java.lang.Long.toUnsignedString(unsigned)
            else -> jsonLong(unsigned)
        }
        else -> jsonLong(number)
    }

private fun unitsPerSecond(unit: TimeUnit): Long = when (unit) {
    TimeUnit.MILLIS -> 1_000L
    TimeUnit.MICROS -> 1_000_000L
    TimeUnit.NANOS -> NANOS_PER_SECOND
}

/** Gives null for a time outside of one day. */
private fun timeOfDay(number: Long, unit: TimeUnit): String? {
    val units = unitsPerSecond(unit)
    if (number !in 0 until SECONDS_PER_DAY * units) return null
    return LocalTime.ofNanoOfDay(number * (NANOS_PER_SECOND / units)).toString()
}

private fun timestamp(number: Long, annotation: TimestampLogicalTypeAnnotation): String {
    val units = unitsPerSecond(annotation.unit)
    val nanos = Math.floorMod(number, units) * (NANOS_PER_SECOND / units)
    val instant = Instant.ofEpochSecond(Math.floorDiv(number, units), nanos)
    return if (annotation.isAdjustedToUTC) instant.toString() else instant.atOffset(ZoneOffset.UTC).toLocalDateTime().toString()
}

// INT96 layout: 8 bytes nanoseconds of the day, then 4 bytes Julian day, little-endian.
private fun int96Timestamp(bytes: ByteBuffer): String {
    val buffer = bytes.slice().order(ByteOrder.LITTLE_ENDIAN)
    val nanosOfDay = buffer.long
    val julianDay = buffer.int
    return Instant.ofEpochSecond((julianDay - JULIAN_DAY_OF_EPOCH) * SECONDS_PER_DAY, nanosOfDay).toString()
}

private fun binaryValue(value: Binary, type: PrimitiveType): Any = when (val annotation = type.logicalTypeAnnotation) {
    is DecimalLogicalTypeAnnotation -> BigDecimal(BigInteger(value.bytes), annotation.scale).toPlainString()
    is UUIDLogicalTypeAnnotation -> value.toByteBuffer().slice().let { UUID(it.long, it.long) }.toString()
    is Float16LogicalTypeAnnotation -> java.lang.Float.float16ToFloat(value.get2BytesLittleEndian())
    is IntervalLogicalTypeAnnotation -> interval(value.toByteBuffer())
    null, is BsonLogicalTypeAnnotation -> Base64.getEncoder().encodeToString(value.bytes)
    else -> value.toStringUsingUTF8()
}

private fun interval(bytes: ByteBuffer): String {
    val buffer = bytes.slice().order(ByteOrder.LITTLE_ENDIAN)
    val (months, days, millis) = List(3) { Integer.toUnsignedString(buffer.int) }
    return "$months months $days days $millis ms"
}

private const val NANOS_PER_SECOND = 1_000_000_000L
private const val SECONDS_PER_DAY = 86_400L
private const val JULIAN_DAY_OF_EPOCH = 2_440_588L
