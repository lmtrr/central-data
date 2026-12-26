package dev.centraldata.sidecar.handlers

import org.apache.parquet.schema.GroupType
import org.apache.parquet.schema.LogicalTypeAnnotation.BsonLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.DateLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.DecimalLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.Float16LogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.IntLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.IntervalLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.ListLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.MapKeyValueTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.MapLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimeLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimestampLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.UUIDLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.UnknownLogicalTypeAnnotation
import org.apache.parquet.schema.PrimitiveType
import org.apache.parquet.schema.PrimitiveType.PrimitiveTypeName
import org.apache.parquet.schema.Type

internal enum class ParquetShape {
    STRUCT,
    MAP,

    /** The repeated field is the element. */
    LIST,

    /** The repeated field is a group around the element. */
    WRAPPED_LIST,
}

internal fun parquetShape(type: GroupType): ParquetShape {
    val repeated = type.fields.singleOrNull()?.takeIf { it.isRepetition(Type.Repetition.REPEATED) } ?: return ParquetShape.STRUCT
    return when (type.logicalTypeAnnotation) {
        is ListLogicalTypeAnnotation -> if (isElement(repeated, type.name)) ParquetShape.LIST else ParquetShape.WRAPPED_LIST
        is MapLogicalTypeAnnotation, is MapKeyValueTypeAnnotation ->
            if (repeated is GroupType && repeated.fieldCount <= MAP_ENTRY_FIELDS) ParquetShape.MAP else ParquetShape.STRUCT
        else -> ParquetShape.STRUCT
    }
}

// These are the rules of the Parquet format for the lists of old writers.
private fun isElement(repeated: Type, listName: String): Boolean =
    repeated !is GroupType || repeated.fieldCount > 1 || repeated.name == "array" || repeated.name == "${listName}_tuple" ||
        repeated.fields.single().isRepetition(Type.Repetition.REPEATED)

/** The name of the type in SQL, the same as for an ORC file. */
internal fun parquetTypeName(type: Type): String =
    if (type.isRepetition(Type.Repetition.REPEATED)) "array<${singleTypeName(type)}>" else singleTypeName(type)

private fun singleTypeName(type: Type): String {
    if (type is PrimitiveType) return primitiveTypeName(type)
    val group = type.asGroupType()
    return when (parquetShape(group)) {
        ParquetShape.LIST -> parquetTypeName(group.fields.single())
        ParquetShape.WRAPPED_LIST -> "array<${parquetTypeName(group.fields.single().asGroupType().fields.single())}>"
        ParquetShape.MAP -> mapTypeName(group.fields.single().asGroupType())
        ParquetShape.STRUCT -> group.fields.joinToString(",", "struct<", ">") { "${it.name}:${parquetTypeName(it)}" }
    }
}

private fun mapTypeName(entry: GroupType): String =
    "map<${parquetTypeName(entry.fields.first())},${entry.fields.getOrNull(1)?.let(::parquetTypeName) ?: "void"}>"

private fun primitiveTypeName(type: PrimitiveType): String = when (val annotation = type.logicalTypeAnnotation) {
    is DecimalLogicalTypeAnnotation -> "decimal(${annotation.precision},${annotation.scale})"
    is DateLogicalTypeAnnotation -> "date"
    is TimeLogicalTypeAnnotation -> "time"
    is TimestampLogicalTypeAnnotation -> if (annotation.isAdjustedToUTC) "timestamp with local time zone" else "timestamp"
    is IntLogicalTypeAnnotation -> integerTypeName(annotation)
    is UUIDLogicalTypeAnnotation -> "uuid"
    is Float16LogicalTypeAnnotation -> "float"
    is IntervalLogicalTypeAnnotation -> "interval"
    is UnknownLogicalTypeAnnotation -> "void"
    null, is BsonLogicalTypeAnnotation -> plainTypeName(type.primitiveTypeName)
    else -> "string"
}

/** An integer without a sign has the name of the smallest type that holds all its values, as in Spark. */
private fun integerTypeName(annotation: IntLogicalTypeAnnotation): String =
    when (if (annotation.isSigned) annotation.bitWidth else annotation.bitWidth * 2) {
        8 -> "tinyint"
        16 -> "smallint"
        32 -> "int"
        64 -> "bigint"
        else -> "decimal(20,0)"
    }

private fun plainTypeName(type: PrimitiveTypeName): String = when (type) {
    PrimitiveTypeName.BOOLEAN -> "boolean"
    PrimitiveTypeName.INT32 -> "int"
    PrimitiveTypeName.INT64 -> "bigint"
    PrimitiveTypeName.INT96 -> "timestamp with local time zone"
    PrimitiveTypeName.FLOAT -> "float"
    PrimitiveTypeName.DOUBLE -> "double"
    PrimitiveTypeName.BINARY, PrimitiveTypeName.FIXED_LEN_BYTE_ARRAY -> "binary"
}

private const val MAP_ENTRY_FIELDS = 2
