package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.databind.node.ObjectNode
import okio.utf8Size
import org.apache.avro.Conversions
import org.apache.avro.LogicalTypes
import org.apache.avro.NameValidator
import org.apache.avro.Schema
import org.apache.avro.data.TimeConversions
import org.apache.avro.file.DataFileReader
import org.apache.avro.file.SeekableFileInput
import org.apache.avro.file.SeekableInput
import org.apache.avro.generic.GenericData
import org.apache.avro.generic.GenericDatumReader
import org.apache.avro.generic.GenericEnumSymbol
import org.apache.avro.generic.GenericFixed
import org.apache.avro.generic.GenericRecord
import org.apache.commons.csv.CSVFormat
import org.apache.commons.io.input.BOMInputStream
import org.apache.commons.io.input.ProxyInputStream
import org.apache.hadoop.conf.Configuration
import org.apache.hadoop.fs.Path
import org.apache.hadoop.fs.RawLocalFileSystem
import org.apache.hadoop.hive.ql.exec.vector.BytesColumnVector
import org.apache.hadoop.hive.ql.exec.vector.ColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DecimalColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DoubleColumnVector
import org.apache.hadoop.hive.ql.exec.vector.ListColumnVector
import org.apache.hadoop.hive.ql.exec.vector.LongColumnVector
import org.apache.hadoop.hive.ql.exec.vector.MapColumnVector
import org.apache.hadoop.hive.ql.exec.vector.MultiValuedColumnVector
import org.apache.hadoop.hive.ql.exec.vector.StructColumnVector
import org.apache.hadoop.hive.ql.exec.vector.TimestampColumnVector
import org.apache.hadoop.hive.ql.exec.vector.UnionColumnVector
import org.apache.orc.OrcFile
import org.apache.orc.Reader
import org.apache.orc.TypeDescription
import org.apache.orc.TypeDescription.Category
import org.apache.parquet.avro.AvroParquetReader
import org.apache.parquet.avro.AvroReadSupport
import org.apache.parquet.avro.AvroSchemaConverter
import org.apache.parquet.hadoop.ParquetFileReader
import org.apache.parquet.hadoop.ParquetReader
import org.apache.parquet.hadoop.metadata.ParquetMetadata
import org.apache.parquet.io.InputFile
import org.apache.parquet.io.LocalInputFile
import org.apache.parquet.schema.GroupType
import org.apache.parquet.schema.LogicalTypeAnnotation.DecimalLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.IntLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimeLogicalTypeAnnotation
import org.apache.parquet.schema.LogicalTypeAnnotation.TimeUnit
import org.apache.parquet.schema.LogicalTypeAnnotation.TimestampLogicalTypeAnnotation
import org.apache.parquet.schema.MessageType
import org.apache.parquet.schema.Type
import java.io.File
import java.io.InputStream
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset
import java.util.Base64
import java.util.zip.GZIPInputStream

interface PreviewFormat {
    /** The result has a note only when it has fewer rows than [limit] and the file has more rows. */
    fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int = 0): JsonNode

    /** Reads only the necessary ranges of a file that is too large for a download. */
    fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode

    fun result(format: String, schema: List<Pair<String, String>>, rows: List<List<Any?>>, mapper: ObjectMapper,
               note: String? = null): JsonNode {
        val schemaNode = mapper.createArrayNode()
        schema.forEach { (name, type) ->
            schemaNode.add(mapper.createObjectNode().put("name", name).put("type", type))
        }
        val rowsNode = mapper.createArrayNode()
        rows.forEach { row -> rowsNode.add(mapper.valueToTree<ArrayNode>(row)) }
        val node = mapper.createObjectNode()
        node.put("format", format)
        node.set<JsonNode>("schema", schemaNode)
        node.set<JsonNode>("rows", rowsNode)
        if (note != null) node.put("note", note)
        return node
    }
}

object ParquetPreview : PreviewFormat {
    // Spark writes timestamps as INT96 by default. parquet-avro rejects INT96 without this flag.
    private fun configuration() = Configuration().apply { setBoolean(AvroReadSupport.READ_INT96_AS_FIXED, true) }

    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode = withAnyName {
        val input = LocalInputFile(file.toPath())
        table(readerBuilder(input), footer(input), limit, mapper, offset)
    }

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode = withAnyName {
        val input = RemoteParquetInput(file)
        val footer = footer(input)
        val group = footer.blocks.firstOrNull() ?: return@withAnyName columnsOnly(footer, mapper)
        if (group.compressedSize > file.limits.rowGroupBytes) {
            return@withAnyName columnsOnly(footer, mapper, largeGroupNote(group.compressedSize, file))
        }
        // The reader loads complete row groups. This range keeps it from the second one.
        val builder = readerBuilder(input).withFileRange(group.startingPos, group.startingPos + group.compressedSize)
        val firstGroupNote = "The app shows only the rows of the first row group. ${file.otherWay("the file")} to see all rows."
        table(builder, footer, limit, mapper, note = firstGroupNote.takeIf { footer.blocks.size > 1 })
    }

    private fun largeGroupNote(bytes: Long, file: RemoteFile): String =
        "The first row group has ${Math.ceilDiv(bytes, HdfsPreviewHandler.BYTES_PER_MB)} MB. " +
            "The app shows only the columns. ${file.otherWay("the file")} to see its rows."

    @Suppress("DEPRECATION")
    private fun withAnyName(action: () -> JsonNode): JsonNode {
        // Parquet permits names that Avro rejects. Avro 1.12 keeps this validator per thread.
        val previous = Schema.getNameValidator()
        try {
            Schema.setNameValidator(NameValidator.NO_VALIDATION)
            return action()
        } finally {
            Schema.setNameValidator(previous)
        }
    }

    private fun footer(input: InputFile): ParquetMetadata = ParquetFileReader.open(input).use { it.footer }

    private fun readerBuilder(input: InputFile): ParquetReader.Builder<GenericRecord> =
        AvroParquetReader.builder<GenericRecord>(input).withConf(configuration())

    /** [note] applies when the reader has fewer rows than [limit]. */
    private fun table(builder: ParquetReader.Builder<GenericRecord>, footer: ParquetMetadata, limit: Int,
                      mapper: ObjectMapper, offset: Int = 0, note: String? = null): JsonNode {
        val parquetSchema = footer.fileMetaData.schema
        val rows = PreviewRows(limit)
        var schema: Schema? = null
        builder.build().use { reader ->
            for (i in 0 until offset) reader.read() ?: break
            while (!rows.isFull) {
                val record = reader.read() ?: break
                schema = schema ?: record.schema
                rows.add(avroRecordFields(record, parquetSchema))
            }
        }
        val sizeNote = rows.sizeNote { offset + rows.size < footer.blocks.sumOf { it.rowCount } }
        return result("parquet", avroSchema(schema ?: emptySchema(parquetSchema)), rows, mapper,
            sizeNote ?: note.takeIf { rows.size < limit })
    }

    private fun columnsOnly(footer: ParquetMetadata, mapper: ObjectMapper, note: String? = null): JsonNode =
        result("parquet", avroSchema(emptySchema(footer.fileMetaData.schema)), emptyList(), mapper, note)

    private fun emptySchema(schema: MessageType): Schema = AvroSchemaConverter(configuration()).convert(schema)
}

object AvroPreview : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode =
        readAvro(SeekableFileInput(file), limit, mapper, offset)

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode =
        readAvro(RemoteAvroInput(file), limit, mapper, offset = 0)

    // DataFileReader does not close its input when the header is not valid.
    private fun readAvro(input: SeekableInput, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode = input.use {
        val reader = DataFileReader(it, GenericDatumReader<GenericRecord>())
        for (i in 0 until offset) if (reader.hasNext()) reader.next() else break
        val rows = PreviewRows(limit)
        // hasNext() can load a block, so the limit comes first.
        while (!rows.isFull && reader.hasNext()) rows.add(avroRecordFields(reader.next()))
        result("avro", avroSchema(reader.schema), rows, mapper, rows.sizeNote { reader.hasNext() })
    }
}

private fun avroSchema(schema: Schema): List<Pair<String, String>> =
    schema.fields.map { it.name() to it.schema().let { s -> if (s.type == Schema.Type.UNION) s.types.joinToString("|") { t -> t.type.name.lowercase() } else s.type.name.lowercase() } }

private fun avroRecordFields(record: GenericRecord, parquetType: Type? = null): List<Any?> =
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

/** The size of the values that one preview keeps in memory. */
private const val MAX_BYTES = 32L * HdfsPreviewHandler.BYTES_PER_MB
private const val BYTES_PER_VALUE = 16L

/**
 * The rows of one preview. A small compressed file can hold rows that are larger than the memory,
 * so the rows also stop after the row that uses the size limit.
 */
private class PreviewRows(private val limit: Int, private val rows: MutableList<List<Any?>> = mutableListOf()) :
    List<List<Any?>> by rows {
    private var bytes = 0L
    val isFull get() = size >= limit || bytes >= MAX_BYTES

    fun add(row: List<Any?>) {
        rows.add(row)
        bytes += valueBytes(row)
    }

    fun sizeNote(hasMoreRows: () -> Boolean): String? {
        if (size >= limit || bytes < MAX_BYTES || !hasMoreRows()) return null
        return "The app shows only $size ${if (size == 1) "row" else "rows"}, because the rows are large."
    }
}

/** The approximate memory of [value]. A null or an empty value in a list also uses memory. */
private fun valueBytes(value: Any?): Long = BYTES_PER_VALUE + when (value) {
    is String -> value.utf8Size()
    is Collection<*> -> value.sumOf(::valueBytes)
    is Map<*, *> -> valueBytes(value.keys) + valueBytes(value.values)
    else -> 0
}

/** Opens the text of a file. It decompresses a gzip file and removes a byte order mark. */
internal fun previewText(input: InputStream, name: String): PreviewText {
    val content = if (name.endsWith(GZIP_SUFFIX, ignoreCase = true)) GZIPInputStream(input) else input
    return PreviewText(BOMInputStream.builder().setInputStream(content).get())
}

/**
 * Limits the text that a preview keeps in memory. The parsers read a complete record before the row limit applies,
 * and a small gzip file can hold a record that is larger than the memory.
 */
internal class PreviewText(input: InputStream) : ProxyInputStream(input) {
    private var bytes = 0L

    override fun afterRead(count: Int) {
        if (count > 0) bytes += count
        if (bytes <= MAX_BYTES) return
        throw RuntimeException("A row or the first rows are larger than ${MAX_BYTES / HdfsPreviewHandler.BYTES_PER_MB} MB. " +
            "The app cannot show them as a table.")
    }

    /** Gives one page of [records], which come from this text. The records before the page do not count for the limit. */
    fun <T> page(records: Sequence<T>, offset: Int, limit: Int): Sequence<T> =
        records.onEachIndexed { index, _ -> if (index < offset) bytes = 0 }.drop(offset).take(limit)
}

object CsvPreview : DelimitedPreview("csv", ',')

object TsvPreview : DelimitedPreview("tsv", '\t')

sealed class DelimitedPreview(private val format: String, private val delimiter: Char) : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode =
        readCsv(file.inputStream(), file.name, limit, mapper, offset)

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode =
        readCsv(RemoteInputStream(file), file.name, limit, mapper, offset = 0)

    private fun readCsv(input: InputStream, name: String, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        input.use { raw ->
            val text = previewText(raw, name)
            val parser = CSVFormat.DEFAULT.builder().setDelimiter(delimiter).setHeader().setSkipHeaderRecord(true)
                .setAllowMissingColumnNames(true).build().parse(text.reader())
            val headers = parser.headerNames
            val schema = headers.map { it to "string" }
            val rows = text.page(parser.asSequence(), offset, limit)
                .map { rec -> headers.indices.map { i -> if (i < rec.size()) rec.get(i) else null } }
                .toList()
            return result(format, schema, rows, mapper)
        }
    }
}

object OrcPreview : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        val conf = Configuration()
        // In UTC mode a TIMESTAMP keeps its written date and time in each time zone.
        val options = OrcFile.readerOptions(conf).useUTCTimestamp(true).filesystem(rawFileSystem(conf))
        return OrcFile.createReader(Path(file.toURI()), options).use { readOrc(it, limit, mapper, offset) }
    }

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode {
        val maxMb = file.limits.fileBytes / HdfsPreviewHandler.BYTES_PER_MB
        throw RuntimeException("The file is larger than $maxMb MB. ${file.otherWay("it")} to see its content.")
    }

    // The default local file system reads the checksum file ".name.crc", and it refuses a name with a colon.
    private fun rawFileSystem(conf: Configuration) = RawLocalFileSystem().apply { initialize(uri, conf) }

    private fun readOrc(reader: Reader, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        val typeDescription = reader.schema
        val rows = PreviewRows(limit)
        reader.rows().use { records ->
            if (offset >= reader.numberOfRows) return@use
            if (offset > 0) records.seekToRow(offset.toLong())
            // A batch holds the values of all its rows, and the values can be large.
            val batch = typeDescription.createRowBatch(1)
            while (!rows.isFull && records.nextBatch(batch)) {
                rows.add(batch.cols.mapIndexed { index, col ->
                    orcValue(col, 0, typeDescription.children[index])
                })
            }
        }
        val schema = typeDescription.children.mapIndexed { i, t -> typeDescription.fieldNames[i] to t.toString() }
        return result("orc", schema, rows, mapper, rows.sizeNote { offset + rows.size < reader.numberOfRows })
    }

    private fun orcValue(col: ColumnVector, row: Int, type: TypeDescription): Any? {
        val category = type.category
        val index = if (col.isRepeating) 0 else row
        if (col.noNulls.not() && col.isNull[index]) return null
        return when (col) {
            is LongColumnVector -> when (category) {
                Category.BOOLEAN -> col.vector[index] != 0L
                Category.DATE -> LocalDate.ofEpochDay(col.vector[index]).toString()
                else -> jsonLong(col.vector[index])
            }
            // The vector of a float column holds doubles, and 19.99 as a float is 19.989999771118164 as a double.
            is DoubleColumnVector -> if (category == Category.FLOAT) col.vector[index].toFloat() else col.vector[index]
            is BytesColumnVector -> if (category == Category.BINARY) {
                val start = col.start[index]
                Base64.getEncoder().encodeToString(col.vector[index].copyOfRange(start, start + col.length[index]))
            } else col.toString(index)
            is DecimalColumnVector -> col.vector[index].toFormatString(type.scale)
            is TimestampColumnVector -> orcTimestamp(col, index, category)
            is ListColumnVector -> items(col, index).map { orcValue(col.child, it, type.children[0]) }
            is MapColumnVector -> items(col, index).associate {
                orcValue(col.keys, it, type.children[0]).toString() to orcValue(col.values, it, type.children[1])
            }
            is StructColumnVector -> type.fieldNames.indices.associate {
                type.fieldNames[it] to orcValue(col.fields[it], index, type.children[it])
            }
            is UnionColumnVector -> col.tags[index].let { orcValue(col.fields[it], index, type.children[it]) }
            else -> StringBuilder().also { col.stringifyValue(it, index) }.toString()
        }
    }

    private fun items(col: MultiValuedColumnVector, index: Int): IntRange {
        val start = col.offsets[index].toInt()
        return start until start + col.lengths[index].toInt()
    }

    private fun orcTimestamp(col: TimestampColumnVector, index: Int, category: Category): String {
        val instant = Instant.ofEpochSecond(Math.floorDiv(col.time[index], MILLIS_PER_SECOND), col.nanos[index].toLong())
        if (category == Category.TIMESTAMP_INSTANT) return instant.toString()
        return instant.atOffset(ZoneOffset.UTC).toLocalDateTime().toString()
    }

    private const val MILLIS_PER_SECOND = 1000L
}
