package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.databind.node.ObjectNode
import org.apache.avro.NameValidator
import org.apache.avro.Schema
import org.apache.avro.file.DataFileReader
import org.apache.avro.generic.GenericDatumReader
import org.apache.avro.generic.GenericEnumSymbol
import org.apache.avro.generic.GenericFixed
import org.apache.avro.generic.GenericRecord
import org.apache.commons.csv.CSVFormat
import org.apache.hadoop.conf.Configuration
import org.apache.hadoop.fs.Path
import org.apache.hadoop.hive.ql.exec.vector.BytesColumnVector
import org.apache.hadoop.hive.ql.exec.vector.ColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DecimalColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DoubleColumnVector
import org.apache.hadoop.hive.ql.exec.vector.LongColumnVector
import org.apache.hadoop.hive.ql.exec.vector.TimestampColumnVector
import org.apache.orc.OrcFile
import org.apache.orc.TypeDescription.Category
import org.apache.parquet.avro.AvroParquetReader
import org.apache.parquet.avro.AvroReadSupport
import org.apache.parquet.avro.AvroSchemaConverter
import org.apache.parquet.hadoop.ParquetFileReader
import org.apache.parquet.hadoop.ParquetReader
import org.apache.parquet.hadoop.util.HadoopInputFile
import java.io.File
import java.io.FileReader
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.time.Instant
import java.time.LocalDate
import java.util.Base64

interface PreviewFormat {
    fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int = 0): JsonNode

    fun result(format: String, schema: List<Pair<String, String>>, rows: List<List<Any?>>, mapper: ObjectMapper): JsonNode {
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
        return node
    }
}

object ParquetPreview : PreviewFormat {
    @Suppress("DEPRECATION")
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        // Parquet permits names that Avro rejects. Avro 1.12 keeps this validator per thread.
        val previous = Schema.getNameValidator()
        try {
            Schema.setNameValidator(NameValidator.NO_VALIDATION)
            return readParquet(file, limit, mapper, offset)
        } finally {
            Schema.setNameValidator(previous)
        }
    }

    private fun readParquet(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        // Spark writes timestamps as INT96 by default. parquet-avro rejects INT96 without this flag.
        val conf = Configuration().apply { setBoolean(AvroReadSupport.READ_INT96_AS_FIXED, true) }
        val input = HadoopInputFile.fromPath(Path(file.toURI()), conf)
        val reader: ParquetReader<GenericRecord> = AvroParquetReader.builder<GenericRecord>(input).build()
        val rows = mutableListOf<List<Any?>>()
        var schema: List<Pair<String, String>> = emptyList()
        reader.use { r ->
            for (i in 0 until offset) if (r.read() == null) break
            var record = r.read()
            while (record != null && rows.size < limit) {
                if (schema.isEmpty()) schema = avroSchema(record.schema)
                rows.add(avroRecordFields(record))
                record = r.read()
            }
        }
        if (schema.isEmpty()) schema = avroSchema(footerSchema(input, conf))
        return result("parquet", schema, rows, mapper)
    }

    private fun footerSchema(input: HadoopInputFile, conf: Configuration): Schema =
        ParquetFileReader.open(input).use { AvroSchemaConverter(conf).convert(it.fileMetaData.schema) }
}

object AvroPreview : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        val rows = mutableListOf<List<Any?>>()
        DataFileReader(file, GenericDatumReader<GenericRecord>()).use { r ->
            for (i in 0 until offset) if (r.hasNext()) r.next() else break
            while (r.hasNext() && rows.size < limit) rows.add(avroRecordFields(r.next()))
            return result("avro", avroSchema(r.schema), rows, mapper)
        }
    }
}

private fun avroSchema(schema: Schema): List<Pair<String, String>> =
    schema.fields.map { it.name() to it.schema().let { s -> if (s.type == Schema.Type.UNION) s.types.joinToString("|") { t -> t.type.name.lowercase() } else s.type.name.lowercase() } }

private fun avroRecordFields(record: GenericRecord): List<Any?> =
    record.schema.fields.map { avroValue(record.get(it.name())) }

private fun avroValue(value: Any?): Any? = when (value) {
    null -> null
    is org.apache.avro.util.Utf8 -> value.toString()
    is java.nio.ByteBuffer -> java.util.Base64.getEncoder().encodeToString(value.array())
    is GenericFixed ->
        if (value.schema.name == INT96_SCHEMA_NAME) int96Timestamp(value.bytes())
        else Base64.getEncoder().encodeToString(value.bytes())
    is GenericEnumSymbol<*> -> value.toString()
    is GenericRecord -> value.schema.fields.associate { it.name() to avroValue(value.get(it.name())) }
    is Map<*, *> -> value.entries.associate { (key, item) -> key.toString() to avroValue(item) }
    is Collection<*> -> value.map { avroValue(it) }
    else -> value
}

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

object CsvPreview : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        FileReader(file).use { reader ->
            val parser = CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build().parse(reader)
            val headers = parser.headerNames
            val schema = headers.map { it to "string" }
            val rows = parser.asSequence().drop(offset).take(limit)
                .map { rec -> headers.indices.map { i -> if (i < rec.size()) rec.get(i) else null } }
                .toList()
            return result("csv", schema, rows, mapper)
        }
    }
}

object OrcPreview : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        val conf = Configuration()
        val reader = OrcFile.createReader(Path(file.toURI()), OrcFile.readerOptions(conf))
        val typeDescription = reader.schema
        val rows = mutableListOf<List<Any?>>()
        reader.rows().use { records ->
            if (offset >= reader.numberOfRows) return@use
            if (offset > 0) records.seekToRow(offset.toLong())
            val batch = typeDescription.createRowBatch()
            while (records.nextBatch(batch) && rows.size < limit) {
                for (i in 0 until batch.size) {
                    if (rows.size >= limit) break
                    rows.add(batch.cols.mapIndexed { index, col ->
                        orcValue(col, i, typeDescription.children[index].category)
                    })
                }
                batch.reset()
            }
        }
        val schema = typeDescription.children.mapIndexed { i, t -> typeDescription.fieldNames[i] to t.toString() }
        return result("orc", schema, rows, mapper)
    }

    private fun orcValue(col: ColumnVector, row: Int, category: Category): Any? {
        val index = if (col.isRepeating) 0 else row
        if (col.noNulls.not() && col.isNull[index]) return null
        return when (col) {
            is LongColumnVector -> when (category) {
                Category.BOOLEAN -> col.vector[index] != 0L
                Category.DATE -> LocalDate.ofEpochDay(col.vector[index]).toString()
                else -> col.vector[index]
            }
            is DoubleColumnVector -> col.vector[index]
            is BytesColumnVector -> if (category == Category.BINARY) {
                val start = col.start[index]
                Base64.getEncoder().encodeToString(col.vector[index].copyOfRange(start, start + col.length[index]))
            } else col.toString(index)
            is DecimalColumnVector -> col.vector[index].toString()
            is TimestampColumnVector -> col.time[index]
            else -> StringBuilder().also { col.stringifyValue(it, index) }.toString()
        }
    }
}
