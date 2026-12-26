package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.CsvPreview
import dev.centraldata.sidecar.handlers.ParquetPreview
import dev.centraldata.sidecar.handlers.PreviewLimits
import dev.centraldata.sidecar.handlers.RemoteFile
import dev.centraldata.sidecar.handlers.parquetTypeName
import dev.centraldata.sidecar.handlers.previewFormat
import dev.centraldata.sidecar.handlers.previewRemoteFile
import dev.centraldata.sidecar.handlers.registerHandlers
import org.apache.avro.LogicalType
import org.apache.avro.LogicalTypes
import org.apache.avro.Schema
import org.apache.avro.SchemaBuilder
import org.apache.avro.file.CodecFactory
import org.apache.avro.file.DataFileReader
import org.apache.avro.file.DataFileWriter
import org.apache.avro.generic.GenericData
import org.apache.avro.generic.GenericDatumReader
import org.apache.avro.generic.GenericDatumWriter
import org.apache.avro.generic.GenericRecord
import org.apache.hadoop.conf.Configuration
import org.apache.hadoop.fs.Path
import org.apache.hadoop.hive.ql.exec.vector.BytesColumnVector
import org.apache.hadoop.hive.common.type.HiveDecimal
import org.apache.hadoop.hive.ql.exec.vector.DateColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DecimalColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DoubleColumnVector
import org.apache.hadoop.hive.ql.exec.vector.LongColumnVector
import org.apache.orc.OrcFile
import org.apache.orc.TypeDescription
import org.apache.parquet.avro.AvroParquetWriter
import org.apache.parquet.hadoop.ParquetFileReader
import org.apache.parquet.hadoop.ParquetWriter
import org.apache.parquet.hadoop.metadata.CompressionCodecName
import org.apache.parquet.hadoop.util.HadoopInputFile
import org.apache.parquet.hadoop.util.HadoopOutputFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.EOFException
import java.io.File
import java.io.FileWriter
import java.nio.ByteBuffer
import java.sql.Timestamp
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream
import org.apache.hadoop.hive.ql.exec.vector.ListColumnVector
import org.apache.hadoop.hive.ql.exec.vector.MapColumnVector
import org.apache.hadoop.hive.ql.exec.vector.StructColumnVector
import org.apache.hadoop.hive.ql.exec.vector.TimestampColumnVector
import org.apache.hadoop.hive.ql.exec.vector.UnionColumnVector
import org.apache.hadoop.hive.ql.exec.vector.VectorizedRowBatch
import org.apache.parquet.example.data.simple.NanoTime
import org.apache.parquet.example.data.simple.SimpleGroupFactory
import org.apache.parquet.hadoop.example.ExampleParquetWriter
import org.apache.parquet.io.LocalOutputFile
import org.apache.parquet.io.api.Binary
import org.apache.parquet.schema.MessageTypeParser

private const val TOO_LARGE = "A row or the first rows are larger than 32 MB. The app cannot show them as a table."
private const val LARGE_VALUE_CHARS = 400_000
private const val LARGE_VALUES = 100

// 84 rows with 400,000 characters are the first ones that have 32 MB together.
private const val ROWS_IN_BUDGET = 84
private const val LARGE_LIST_ITEMS = 2_000_000
private const val EXTRA_COLUMNS = 100

private const val CUT_FILE = "The file is cut. Only its first rows can be read."
private const val DAMAGED_AVRO = "The file is damaged, or it is not an Avro file."
private const val AVRO_ROWS = 20

// This is the smallest interval that Avro accepts. It gives a block for each one or two rows.
private const val SMALL_AVRO_BLOCK = 32

private const val ORC_ROWS_PER_STRIPE = 1000
private const val ORC_STRIPES = 5

class FilePreviewTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }

    @TempDir
    lateinit var dir: File

    private fun preview(file: File): JsonNode {
        val response = dispatcher.dispatch(
            """{"jsonrpc":"2.0","id":1,"method":"file.preview","params":{"path":"${file.absolutePath}"}}""")
        return mapper.readTree(mapper.writeValueAsString(response)).get("result")
    }

    @Test
    fun `CSV paging counts records instead of physical lines`() {
        val file = File(dir, "page.csv")
        file.writeText("id,name\n001,\"a\nb\"\n002,second\n003,third")
        val response = dispatcher.dispatch(
            """{"jsonrpc":"2.0","id":1,"method":"file.preview","params":{"path":"${file.absolutePath}","offset":1,"limit":1}}""")
        val page = mapper.valueToTree<JsonNode>(response)["result"]
        assertEquals("""[["002","second"]]""", page["rows"].toString())
        assertEquals(true, page["hasMore"].asBoolean())
    }

    private fun largeTexts(): Map<String, Sequence<String>> {
        val value = "a".repeat(LARGE_VALUE_CHARS)
        val values = List(LARGE_VALUES) { value }.asSequence()
        val fields = (0 until LARGE_VALUES).asSequence().map { "\"c$it\":\"$value\"," }
        return mapOf(
            "header.csv" to values,
            "field.csv" to sequenceOf("id\n") + values,
            "rows.csv" to sequenceOf("id\n") + values.map { "$it\n" },
            "line.jsonl" to sequenceOf("{") + fields + "\"id\":1}",
            "rows.jsonl" to values.map { "{\"id\":\"$it\"}\n" },
        )
    }

    @Test
    fun `text that is too large for the memory is refused in a plain and a compressed file`() {
        for ((name, parts) in largeTexts()) {
            val plain = File(dir, name)
            plain.bufferedWriter().use { writer -> parts.forEach(writer::write) }
            val compressed = File(dir, "$name.gz")
            GZIPOutputStream(compressed.outputStream()).use { output -> plain.inputStream().use { it.copyTo(output) } }
            for (file in listOf(plain, compressed)) {
                val error = assertThrows(RuntimeException::class.java, { previewFormat(file.name).preview(file, 100, mapper) }, file.name)
                assertEquals(TOO_LARGE, error.message, file.name)
            }
        }
    }

    @Test
    fun `a large remote file without line ends is refused`() {
        for (name in listOf("t.csv", "t.jsonl")) {
            val start = if (name == "t.csv") "" else "{\"id\":1}"
            val file = RemoteFile(name, 40L * 1024 * 1024, PreviewLimits()) { offset, length ->
                ByteArray(length) { ' '.code.toByte() }.also { if (offset == 0L) start.toByteArray().copyInto(it) }
            }
            val error = assertThrows(RuntimeException::class.java, {
                previewRemoteFile(previewFormat(name), file, 100, mapper)
            }, name)
            assertEquals(TOO_LARGE, error.message, name)
        }
    }

    @Test
    fun `rows before the offset do not count for the size of the text`() {
        for (name in listOf("rows.csv", "rows.jsonl")) {
            val file = File(dir, name)
            file.bufferedWriter().use { writer -> largeTexts().getValue(name).forEach(writer::write) }
            val rows = previewFormat(name).preview(file, 100, mapper, offset = LARGE_VALUES - 1)["rows"]
            assertEquals(LARGE_VALUE_CHARS, rows.single().single().textValue().length, name)
        }
    }

    private fun avroSchema(): Schema = SchemaBuilder.record("r").fields()
        .name("name").type().stringType().noDefault()
        .name("age").type().intType().noDefault()
        .endRecord()

    private fun record(schema: Schema, name: String, age: Int): GenericRecord =
        GenericData.Record(schema).also { it.put("name", name); it.put("age", age) }

    @Test
    fun `preview parquet file`() {
        val file = File(dir, "data.parquet")
        val schema = avroSchema()
        val out = HadoopOutputFile.fromPath(Path(file.toURI()), Configuration())
        val writer: ParquetWriter<GenericRecord> = AvroParquetWriter.builder<GenericRecord>(out)
            .withSchema(schema)
            .withCompressionCodec(CompressionCodecName.UNCOMPRESSED)
            .build()
        writer.use { w ->
            w.write(record(schema, "alice", 30))
            w.write(record(schema, "bob", 25))
        }
        val result = preview(file)
        assertEquals("parquet", result.get("format").asText())
        assertEquals(2, result.get("schema").size())
        assertEquals(2, result.get("rows").size())
        assertEquals("alice", result.get("rows")[0][0].asText())
    }

    @Test
    fun `preview avro file`() {
        val file = File(dir, "data.avro")
        val schema = avroSchema()
        DataFileWriter(GenericDatumWriter<GenericRecord>()).use { w ->
            w.create(schema, file)
            w.append(record(schema, "alice", 30))
            w.append(record(schema, "bob", 25))
        }
        val result = preview(file)
        assertEquals("avro", result.get("format").asText())
        assertEquals(2, result.get("rows").size())
        assertEquals("alice", result.get("rows")[0][0].asText())
    }

    @Test
    fun `ORC previews distinguish boolean date and binary from integer and text`() {
        val file = File(dir, "values.orc")
        val schema = TypeDescription.fromString("struct<flag:boolean,day:date,raw:binary,id:bigint>")
        val batch = schema.createRowBatch()
        batch.size = 1
        (batch.cols[0] as LongColumnVector).vector[0] = 1
        (batch.cols[1] as LongColumnVector).vector[0] = -1
        (batch.cols[2] as BytesColumnVector).setVal(0, byteArrayOf(-1, 0, 1))
        (batch.cols[3] as LongColumnVector).vector[0] = 42
        OrcFile.createWriter(Path(file.toURI()), OrcFile.writerOptions(Configuration()).setSchema(schema))
            .use { it.addRowBatch(batch) }
        assertEquals("""[true,"1969-12-31","/wAB",42]""", preview(file)["rows"][0].toString())
    }

    @Test
    fun `preview orc file`() {
        val file = File(dir, "data.orc")
        val typeDescription = TypeDescription.fromString("struct<name:string,age:int>")
        val writer = OrcFile.createWriter(Path(file.toURI()),
            OrcFile.writerOptions(Configuration()).setSchema(typeDescription))
        val batch = typeDescription.createRowBatch()
        listOf("alice" to 30, "bob" to 25).forEach { (name, age) ->
            val row = batch.size++
            (batch.cols[0] as BytesColumnVector).setVal(row, name.toByteArray())
            (batch.cols[1] as LongColumnVector).vector[row] = age.toLong()
        }
        writer.addRowBatch(batch)
        writer.close()
        val result = preview(file)
        assertEquals("orc", result.get("format").asText())
        assertEquals(2, result.get("rows").size())
        assertEquals("alice", result.get("rows")[0][0].asText())
    }

    @Test
    fun `preview csv file`() {
        val file = File(dir, "data.csv")
        FileWriter(file).use { it.write("name,age\nalice,30\nbob,25\n") }
        val result = preview(file)
        assertEquals("csv", result.get("format").asText())
        assertEquals("name", result.get("schema")[0].get("name").asText())
        assertEquals(2, result.get("rows").size())
        assertEquals("alice", result.get("rows")[0][0].asText())
    }

    @Test
    fun `preview orc file keeps a value that repeats in every row`() {
        val file = File(dir, "repeat.orc")
        val typeDescription = TypeDescription.fromString("struct<name:string,age:int>")
        val writer = OrcFile.createWriter(Path(file.toURI()),
            OrcFile.writerOptions(Configuration()).setSchema(typeDescription))
        val batch = typeDescription.createRowBatch()
        repeat(3) {
            val row = batch.size++
            (batch.cols[0] as BytesColumnVector).setVal(row, "same".toByteArray())
            (batch.cols[1] as LongColumnVector).vector[row] = 7
        }
        writer.addRowBatch(batch)
        writer.close()
        val rows = preview(file).get("rows")
        assertEquals(3, rows.size())
        assertEquals("same", rows[2][0].asText())
        assertEquals(7, rows[2][1].asInt())
    }

    @Test
    fun `preview orc file shows the items of a list column`() {
        val file = File(dir, "list.orc")
        val typeDescription = TypeDescription.fromString("struct<nums:array<int>>")
        val writer = OrcFile.createWriter(Path(file.toURI()),
            OrcFile.writerOptions(Configuration()).setSchema(typeDescription))
        val batch = typeDescription.createRowBatch()
        val list = batch.cols[0] as ListColumnVector
        val items = list.child as LongColumnVector
        items.vector[0] = 1
        items.vector[1] = 2
        list.offsets[0] = 0
        list.lengths[0] = 2
        list.childCount = 2
        batch.size = 1
        writer.addRowBatch(batch)
        writer.close()
        assertEquals("[1,2]", preview(file).get("rows")[0][0].toString())
    }

    @Test
    fun `preview orc file shows nested values as lists and objects`() {
        val type = "struct<prices:array<float>,days:array<date>,flags:map<string,boolean>," +
            "item:struct<price:decimal(10,2),day:date,ok:boolean,tags:array<string>>,choice:uniontype<int,date>>"
        val file = writeOrc("nested.orc", type) { batch ->
            val (prices, days) = batch.cols.take(2).map { it as ListColumnVector }
            (prices.child as DoubleColumnVector).vector.let { it[0] = 19.99f.toDouble(); it[1] = 0.5 }
            (days.child as LongColumnVector).vector.let { it[0] = 19_000; it[2] = 19_001 }
            days.child.noNulls = false
            days.child.isNull[1] = true
            val flags = batch.cols[2] as MapColumnVector
            listOf("a", "b").forEachIndexed { i, key -> (flags.keys as BytesColumnVector).setVal(i, key.toByteArray()) }
            (flags.values as LongColumnVector).vector[0] = 1
            for (list in listOf(prices, days, flags)) {
                // The second row is null, and the third row has the remaining items.
                list.noNulls = false
                list.isNull[1] = true
                list.lengths[0] = 1
                list.offsets[2] = 1
            }
            prices.lengths[2] = 1
            days.lengths[2] = 2
            flags.lengths[2] = 1
            prices.childCount = 2
            days.childCount = 3
            flags.childCount = 2
            val (price, day, ok, tags) = (batch.cols[3] as StructColumnVector).fields
            val choice = batch.cols[4] as UnionColumnVector
            for (row in 0..2) {
                (price as DecimalColumnVector).set(row, HiveDecimal.create("1.50"))
                (day as LongColumnVector).vector[row] = 19_000
                (ok as LongColumnVector).vector[row] = 1
                (tags as ListColumnVector).lengths[row] = 0
                (choice.fields[0] as LongColumnVector).vector[row] = 7
                (choice.fields[1] as LongColumnVector).vector[row] = 19_000
            }
            choice.tags[2] = 1
            batch.size = 3
        }
        val item = """{"price":"1.50","day":"2022-01-08","ok":true,"tags":[]}"""
        assertEquals(listOf(
            """[[19.99],["2022-01-08"],{"a":true},$item,7]""",
            """[null,null,null,$item,7]""",
            """[[0.5],[null,"2022-01-09"],{"b":false},$item,"2022-01-08"]""",
        ), preview(file)["rows"].map { it.toString() })
    }

    @Test
    fun `preview orc file keeps nested values that repeat`() {
        val file = writeOrc("repeat-nested.orc", "struct<days:array<date>,item:struct<n:int,none:int>>") { batch ->
            val days = batch.cols[0] as ListColumnVector
            for (item in 0..5) (days.child as LongColumnVector).vector[item] = 19_000
            for (row in 0..2) {
                days.offsets[row] = 2L * row
                days.lengths[row] = 2
            }
            days.childCount = 6
            val (number, none) = (batch.cols[1] as StructColumnVector).fields
            (number as LongColumnVector).fill(7)
            none.noNulls = false
            none.isRepeating = true
            none.isNull[0] = true
            batch.size = 3
        }
        assertEquals(List(3) { """[["2022-01-08","2022-01-08"],{"n":7,"none":null}]""" },
            preview(file)["rows"].map { it.toString() })
    }

    @Test
    fun `preview compressed csv file with a name in any letter case`() {
        val file = File(dir, "DATA.Csv.GZ")
        GZIPOutputStream(file.outputStream()).use { it.write("id,name\n1,alice\n".toByteArray()) }
        assertEquals("""[["1","alice"]]""", preview(file).get("rows").toString())
    }

    @Test
    fun `preview csv file with a short row fills the missing cells with null`() {
        val file = File(dir, "ragged.csv")
        FileWriter(file).use { it.write("name,age,city\nalice,30\nbob,25,paris\n") }
        val rows = preview(file).get("rows")
        assertEquals(2, rows.size())
        assertEquals("alice", rows[0][0].asText())
        assertEquals(true, rows[0][2].isNull)
        assertEquals("paris", rows[1][2].asText())
    }

    @Test
    @Suppress("DEPRECATION")
    fun `preview preserves Spark column names outside the Avro alphabet`() {
        val schema = MessageTypeParser.parseMessageType(
            "message spark_schema { required binary a`b (UTF8); required binary code (UTF8); }")
        val validator = Schema.getNameValidator()
        for (empty in listOf(false, true)) {
            val file = File(dir, "quoted-$empty.parquet")
            ExampleParquetWriter.builder(HadoopOutputFile.fromPath(Path(file.toURI()), Configuration()))
                .withType(schema).build().use { writer ->
                    if (!empty) writer.write(SimpleGroupFactory(schema).newGroup()
                        .append("a`b", "O'Brien").append("code", "001"))
                }
            val data = ParquetPreview.preview(file, 10, mapper)
            assertEquals(listOf("a`b", "code"), data["schema"].map { it["name"].asText() })
            if (!empty) assertEquals(listOf("O'Brien", "001"), data["rows"][0].map { it.asText() })
            assertEquals(validator, Schema.getNameValidator())
        }
    }

    @Test
    fun `preview parquet file with an int96 timestamp column`() {
        val file = File(dir, "spark.parquet")
        val schema = MessageTypeParser.parseMessageType(
            "message spark_schema { required binary name (UTF8); required int96 ts; }")
        val julianDay2024Jan1 = 2460311
        val noonNanos = 12L * 60 * 60 * 1_000_000_000
        ExampleParquetWriter.builder(HadoopOutputFile.fromPath(Path(file.toURI()), Configuration()))
            .withType(schema)
            .build()
            .use { w ->
                w.write(SimpleGroupFactory(schema).newGroup()
                    .append("name", "alice")
                    .append("ts", NanoTime(julianDay2024Jan1, noonNanos).toBinary()))
            }
        val rows = preview(file).get("rows")
        assertEquals("alice", rows[0][0].asText())
        assertEquals("2024-01-01T12:00:00Z", rows[0][1].asText())
    }

    @Test
    fun `an avro file without records has one column with its values`() {
        val file = File(dir, "union.avro")
        val user = avroSchema()
        val schema = Schema.createUnion(Schema.create(Schema.Type.NULL), Schema.create(Schema.Type.STRING), user)
        DataFileWriter(GenericDatumWriter<Any?>()).use { w ->
            w.create(schema, file)
            listOf("first", null, record(user, "alice", 30)).forEach(w::append)
        }
        val result = preview(file)
        assertEquals("""[{"name":"value","type":"null|string|record"}]""", result.get("schema").toString())
        assertEquals("""[["first"],[null],[{"name":"alice","age":30}]]""", result.get("rows").toString())
    }

    @Test
    fun `preview avro file with enum and map columns`() {
        val file = File(dir, "types.avro")
        val schema = SchemaBuilder.record("r").fields()
            .name("color").type().enumeration("Color").symbols("RED", "GREEN").noDefault()
            .name("tags").type().map().values().stringType().noDefault()
            .endRecord()
        DataFileWriter(GenericDatumWriter<GenericRecord>()).use { w ->
            w.create(schema, file)
            w.append(GenericData.Record(schema).also {
                it.put("color", GenericData.EnumSymbol(schema.getField("color").schema(), "GREEN"))
                it.put("tags", mapOf("team" to "data"))
            })
        }
        val row = preview(file).get("rows")[0]
        assertEquals("GREEN", row[0].asText())
        assertEquals("data", row[1].get("team").asText())
    }

    @Test
    fun `preview of a file without rows still returns the schema`() {
        val schema = avroSchema()
        val avro = File(dir, "empty.avro")
        DataFileWriter(GenericDatumWriter<GenericRecord>()).use { w -> w.create(schema, avro) }
        val parquet = File(dir, "empty.parquet")
        AvroParquetWriter.builder<GenericRecord>(HadoopOutputFile.fromPath(Path(parquet.toURI()), Configuration()))
            .withSchema(schema)
            .build()
            .close()
        listOf(avro, parquet).forEach { file ->
            val result = preview(file)
            assertEquals(0, result.get("rows").size(), file.name)
            assertEquals(listOf("name", "age"), result.get("schema").map { it.get("name").asText() }, file.name)
        }
    }

    @Test
    fun `a long that JavaScript cannot hold keeps all its digits`() {
        val schema = SchemaBuilder.record("r").fields()
            .name("big").type().longType().noDefault()
            .name("small").type().longType().noDefault().endRecord()
        val file = File(dir, "long.avro")
        DataFileWriter(GenericDatumWriter<GenericRecord>(schema)).use { writer ->
            writer.create(schema, file)
            writer.append(GenericData.Record(schema).also { it.put("big", 9007199254740993L); it.put("small", 42L) })
        }
        assertEquals("""["9007199254740993",42]""", preview(file)["rows"][0].toString())
    }

    @Test
    fun `preview parquet file shows dates timestamps and decimals as values`() {
        val type = MessageTypeParser.parseMessageType(
            "message m { required int32 day (DATE); required int64 at (TIMESTAMP(MICROS,true)); " +
                "required int64 local (TIMESTAMP(MILLIS,false)); required int64 price (DECIMAL(12,2)); }")
        val file = File(dir, "logical.parquet")
        ExampleParquetWriter.builder(Path(file.toURI())).withType(type).build().use { writer ->
            writer.write(SimpleGroupFactory(type).newGroup()
                .append("day", 19_724).append("at", 1_704_164_645_123_456L)
                .append("local", 1_704_164_645_123L).append("price", 12_345L))
        }
        val data = preview(file)
        assertEquals("""["2024-01-02","2024-01-02T03:04:05.123456Z","2024-01-02T03:04:05.123","123.45"]""",
            data["rows"][0].toString())
        assertEquals(listOf("date", "timestamp with local time zone", "timestamp", "decimal(12,2)"),
            data["schema"].map { it["type"].asText() })
    }

    @Test
    fun `preview parquet file shows unsigned integers and times in nanoseconds as values`() {
        val type = MessageTypeParser.parseMessageType(
            "message m { required int32 small (INTEGER(32,false)); required int64 large (INTEGER(64,false)); " +
                "required int64 low (INTEGER(64,false)); required int64 at (TIME(NANOS,true)); }")
        val file = File(dir, "unsigned.parquet")
        ExampleParquetWriter.builder(Path(file.toURI())).withType(type).build().use { writer ->
            writer.write(SimpleGroupFactory(type).newGroup()
                .append("small", 4_000_000_000L.toInt()).append("large", 18_000_000_000_000_000_000UL.toLong())
                .append("low", 7L).append("at", 3_600_000_000_001L))
        }
        val data = preview(file)
        assertEquals("""[4000000000,"18000000000000000000",7,"01:00:00.000000001"]""", data["rows"][0].toString())
        assertEquals(listOf("bigint", "decimal(20,0)", "decimal(20,0)", "time"), data["schema"].map { it["type"].asText() })
    }

    @Test
    fun `a time outside of one day shows its number`() {
        val type = MessageTypeParser.parseMessageType(
            "message m { required int32 ms (TIME(MILLIS,true)); required int64 us (TIME(MICROS,true)); " +
                "required int64 ns (TIME(NANOS,true)); }")
        val file = File(dir, "times.parquet")
        ExampleParquetWriter.builder(Path(file.toURI())).withType(type).build().use { writer ->
            val rows = SimpleGroupFactory(type)
            writer.write(rows.newGroup().append("ms", 86_400_000).append("us", 86_400_000_000L).append("ns", 86_400_000_000_000L))
            writer.write(rows.newGroup().append("ms", -1).append("us", -1L).append("ns", -1L))
            writer.write(rows.newGroup().append("ms", 1000).append("us", 1_000_000L).append("ns", 1_000_000_000L))
        }
        assertEquals(listOf("[86400000,86400000000,86400000000000]", "[-1,-1,-1]", """["00:00:01","00:00:01","00:00:01"]"""),
            preview(file)["rows"].map { it.toString() })
    }

    @Test
    fun `preview orc file keeps the digits of a float and a decimal`() {
        val file = File(dir, "numbers.orc")
        val schema = TypeDescription.fromString("struct<f:float,d:double,price:decimal(10,2)>")
        OrcFile.createWriter(Path(file.toURI()), OrcFile.writerOptions(Configuration()).setSchema(schema)).use { writer ->
            val batch = schema.createRowBatch()
            (batch.cols[0] as DoubleColumnVector).vector[0] = 19.99f.toDouble()
            (batch.cols[1] as DoubleColumnVector).vector[0] = 19.99
            (batch.cols[2] as DecimalColumnVector).set(0, HiveDecimal.create("1.50"))
            batch.size = 1
            writer.addRowBatch(batch)
        }
        assertEquals("""[19.99,19.99,"1.50"]""", preview(file)["rows"][0].toString())
    }

    @Test
    fun `preview orc file shows a timestamp as a date and a time`() {
        val file = File(dir, "time.orc")
        val schema = TypeDescription.fromString("struct<at:timestamp>")
        OrcFile.createWriter(Path(file.toURI()), OrcFile.writerOptions(Configuration()).setSchema(schema)).use { writer ->
            val batch = schema.createRowBatch()
            val column = batch.cols[0] as org.apache.hadoop.hive.ql.exec.vector.TimestampColumnVector
            column.set(batch.size++, java.sql.Timestamp.valueOf("2024-01-02 03:04:05.123456"))
            writer.addRowBatch(batch)
        }
        assertEquals("2024-01-02T03:04:05.123456", preview(file)["rows"][0][0].asText())
    }

    @Test
    fun `preview csv file accepts a byte order mark and a header without a name`() {
        val file = File(dir, "pandas.csv").apply { writeText("\uFEFFid,,name\n1,2,alice\n") }
        val result = preview(file)
        assertEquals(listOf("id", "", "name"), result["schema"].map { it["name"].asText() })
        assertEquals("""["1","2","alice"]""", result["rows"][0].toString())
    }

    private fun textFile(name: String, content: String) = File(dir, name).apply { writeText(content) }

    private fun previewFailure(file: File): String =
        assertThrows(RuntimeException::class.java) { previewFormat(file.name).preview(file, 100, mapper) }.message!!

    private fun columnTypes(result: JsonNode) = result["schema"].map { it["name"].asText() to it["type"].asText() }

    @Test
    fun `preview JSON Lines file gives the union of the keys in the order of first appearance`() {
        val result = preview(textFile("events.jsonl",
            """
            {"id":1,"name":"a","empty":null}
            {"tags":[1, "x"],"id":"two","ok":true}

            {"name":null,"info":{"n": 1.50}}
            """.trimIndent()))
        assertEquals(listOf("id" to "mixed", "name" to "string", "empty" to "null", "tags" to "array",
            "ok" to "boolean", "info" to "object"), columnTypes(result))
        assertEquals(mapper.readTree(
            """[[1,"a",null,null,null,null],["two",null,null,"[1,\"x\"]",true,null],[null,null,null,null,null,"{\"n\":1.50}"]]"""),
            result["rows"])
    }

    @Test
    fun `preview JSON Lines file keeps all digits of a number`() {
        val result = preview(textFile("numbers.ndjson",
            """{"a":42,"b":9007199254740993,"c":123456789012345678901234567890,"d":0.1,"e":0.12345678901234567890,"f":1e400}"""))
        assertEquals(
            """[42,"9007199254740993","123456789012345678901234567890",0.1,"0.12345678901234567890","1E+400"]""",
            result["rows"][0].toString())
        assertTrue(columnTypes(result).all { (_, type) -> type == "number" }, result.toString())
    }

    @Test
    fun `preview JSON file reads the objects of a top-level array`() {
        val file = textFile("list.json", "\uFEFF[\n  {\"id\": 1},\n  {\"id\": 2}\n]\n")
        assertEquals("[[1],[2]]", preview(file)["rows"].toString())
    }

    @Test
    fun `preview JSON Lines file tells the line that is not valid`() {
        assertEquals("The JSON is not valid in line 2. Open the file as text.",
            previewFailure(textFile("bad.jsonl", "{\"id\":1}\n{\"id\":oops}\n")))
    }

    @Test
    fun `preview JSON Lines file refuses a value that is not an object`() {
        val message = "The file has a value that is not a JSON object. Open it as text."
        for (value in listOf("5", "null", "[1]")) {
            assertEquals(message, previewFailure(textFile("values.jsonl", "{\"id\":1}\n$value\n")), value)
        }
    }

    @Test
    fun `paging of a compressed JSON Lines file starts at the offset`() {
        val file = File(dir, "page.JSONL.gz")
        GZIPOutputStream(file.outputStream()).use { it.write("{\"a\":1}\n{\"b\":2}\n{\"c\":3}\n".toByteArray()) }
        val response = dispatcher.dispatch(
            """{"jsonrpc":"2.0","id":1,"method":"file.preview","params":{"path":"${file.absolutePath}","offset":1,"limit":1}}""")
        val page = mapper.valueToTree<JsonNode>(response)["result"]
        assertEquals("[[2,null]]", page["rows"].toString())
        assertEquals(true, page["hasMore"].asBoolean())
    }

    @Test
    fun `preview csv file reads quotes that Spark wrote with a backslash`() {
        val text = """
            id,body,path
            1,"{\"a\":1,\"b\":\"C:\\new\"}",C:\new
            2,"ends with \\",x
        """.trimIndent()
        val rows = preview(textFile("spark.csv", text))["rows"]
        assertEquals(listOf("1", """{"a":1,"b":"C:\new"}""", """C:\new"""), rows[0].map { it.asText() })
        assertEquals(listOf("2", """ends with \""", "x"), rows[1].map { it.asText() })
    }

    @Test
    fun `preview of a large csv file reads quotes that Spark wrote with a backslash`() {
        val file = File(dir, "spark.csv")
        file.bufferedWriter().use { writer ->
            writer.write("id,size,c\n1,\"5\\\"\",a\n")
            repeat(LARGE_VALUES) { writer.write("2,${"a".repeat(LARGE_VALUE_CHARS)},b\n") }
        }
        val rows = previewFormat(file.name).preview(file, 1, mapper)["rows"]
        assertEquals(listOf("1", "5\"", "a"), rows.single().map { it.asText() })
    }

    @Test
    fun `preview csv file finds the delimiter in its header`() {
        for (delimiter in listOf(";", "|", "\t")) {
            val result = preview(textFile("data.csv", "id${delimiter}name\n1${delimiter}a,b\n"))
            assertEquals(listOf("id", "name"), result["schema"].map { it["name"].asText() }, delimiter)
            assertEquals(listOf("1", "a,b"), result["rows"][0].map { it.asText() }, delimiter)
        }
        val comma = preview(textFile("data.csv", "id,a;b;c\n1,x\n"))
        assertEquals(listOf("id", "a;b;c"), comma["schema"].map { it["name"].asText() })
    }

    @Test
    fun `preview csv file ignores the separators in the quoted names of its header`() {
        val result = preview(textFile("data.csv", "\"Name\";\"Amount, EUR\"\na;1,5\n"))
        assertEquals(listOf("Name", "Amount, EUR"), result["schema"].map { it["name"].asText() })
        assertEquals("""[["a","1,5"]]""", result["rows"].toString())
    }

    @Test
    fun `preview tsv file separates the cells at tabs`() {
        val result = preview(textFile("data.tsv", "id\tname\n1\ta,b\n"))
        assertEquals("tsv", result["format"].asText())
        assertEquals("""[["1","a,b"]]""", result["rows"].toString())
    }

    @Test
    fun `preview tsv file shows a quote without an end as a normal character`() {
        val file = textFile("quote.tsv", "a\tb\n1\t\"x\n2\ty\n")
        val local = preview(file)
        assertEquals(listOf(listOf("1", "\"x"), listOf("2", "y")), local["rows"].map { row -> row.map { it.asText() } })
        assertEquals(local, previewRanges(RangeServer(file), name = file.name))
    }

    private fun largeFileWithStrayQuote(name: String, delimiter: Char): File {
        val file = File(dir, name)
        file.bufferedWriter().use { writer ->
            writer.write("a${delimiter}b\n1$delimiter\"x\n")
            repeat(LARGE_VALUES) { writer.write("2$delimiter${"a".repeat(LARGE_VALUE_CHARS)}\n") }
        }
        return file
    }

    @Test
    fun `preview of a large tsv file shows a quote without an end as a normal character`() {
        val file = largeFileWithStrayQuote("quote.tsv", '\t')
        val rows = previewFormat(file.name).preview(file, 1, mapper)["rows"]
        assertEquals(listOf("1", "\"x"), rows.single().map { it.asText() })
    }

    private fun page(file: File, offset: Int, limit: Int): JsonNode = mapper.valueToTree(dispatcher.dispatch(
        """{"jsonrpc":"2.0","id":1,"method":"file.preview","params":{"path":"${file.absolutePath}","offset":$offset,"limit":$limit}}"""))

    @Test
    fun `a tsv page does not ignore the quotes when the first page has valid quotes`() {
        val file = textFile("late.tsv", "\"id\"\t\"note\"\n1\t\"x\ny\"\n2\tb\n3\tc\n4\t\"d\"e\n5\tf\n")
        assertEquals("""[["1","x\ny"],["2","b"]]""", page(file, offset = 0, limit = 2).at("/result/rows").toString())
        assertEquals("The quotes are not valid in the row that starts in line 6. Open the file as text.",
            page(file, offset = 2, limit = 2).at("/error/message").asText())
    }

    @Test
    fun `all tsv pages ignore the quotes when the first page has a quote that is not valid`() {
        val file = textFile("early.tsv", "\"id\"\tnote\n1\t\"d\"e\n2\tb\n3\t\"c\"\n")
        val pages = listOf(0, 1, 2).map { page(file, offset = it, limit = 1)["result"] }
        assertEquals(listOf("\"d\"e", "b", "\"c\""), pages.map { it["rows"].single()[1].asText() })
        assertEquals(setOf("\"id\""), pages.map { it["schema"][0]["name"].asText() }.toSet())
    }

    @Test
    fun `a tsv file with valid quotes and large first rows is too large`() {
        val file = File(dir, "large.tsv")
        file.bufferedWriter().use { writer ->
            writer.write("id\tnote\n")
            repeat(LARGE_VALUES) { writer.write("$it\t\"x\n${"a".repeat(LARGE_VALUE_CHARS)}\"\n") }
        }
        assertEquals(TOO_LARGE, previewFailure(file))
    }

    @Test
    fun `preview of a large csv file with a quote without an end tells that the text is too large`() {
        assertEquals(TOO_LARGE, previewFailure(largeFileWithStrayQuote("quote.csv", ',')))
    }

    @Test
    fun `preview csv file tells the line of the row with quotes that are not valid`() {
        val lines = mapOf(
            "a,\"b\n1,x\n" to 1,
            "a,b\n1,\"x\n2,y\n" to 2,
            "a,b\n1,\"x\"y\n2,z\n" to 2,
            "a,b\n1,\"x\ny\"\n2,\"z\n3,w\n" to 4,
            "a,b\r\n1,\"x\r\ny\"\r\n2,\"z\r\n3,w\r\n" to 4,
            "a,b\n1,x\n\"2\n3\",\"y\n4,z\n" to 3,
        )
        for ((text, line) in lines) {
            val file = textFile("quote.csv", text)
            val message = "The quotes are not valid in the row that starts in line $line. Open the file as text."
            assertEquals(message, previewFailure(file), text)
            val remote = assertThrows(RuntimeException::class.java, { previewRanges(RangeServer(file), name = file.name) }, text)
            assertEquals(message, remote.message, text)
        }
    }

    @Test
    fun `a failed read after a failure of the quotes keeps its reason`() {
        val text = "a,b\n1,\"x\n".toByteArray()
        var reads = 0
        val file = RemoteFile("t.csv", text.size.toLong(), smallLimits) { _, _ ->
            if (reads++ > 0) throw RuntimeException("No read access.")
            text
        }
        val error = assertThrows(RuntimeException::class.java) { previewRemoteFile(CsvPreview, file, 100, mapper) }
        assertEquals("No read access.", error.message)
    }

    /** Half of the text of each row is in a list. */
    private fun largeRowFiles(): List<File> {
        val value = "a".repeat(LARGE_VALUE_CHARS / 2)
        val schema = SchemaBuilder.record("r").fields()
            .name("id").type().intType().noDefault()
            .name("text").type().stringType().noDefault()
            .name("items").type().array().items().stringType().noDefault()
            .endRecord()
        val records = (0 until LARGE_VALUES).map { id ->
            GenericData.Record(schema).also { it.put("id", id); it.put("text", value); it.put("items", listOf(value)) }
        }
        val avro = File(dir, "rows.avro")
        DataFileWriter(GenericDatumWriter<GenericRecord>()).use { writer ->
            writer.setCodec(CodecFactory.snappyCodec())
            writer.create(schema, avro)
            records.forEach(writer::append)
        }
        val parquet = File(dir, "rows.parquet")
        AvroParquetWriter.builder<GenericRecord>(LocalOutputFile(parquet.toPath())).withSchema(schema).build()
            .use { writer -> records.forEach(writer::write) }
        val orc = writeOrc("rows.orc", "struct<id:int,text:string,items:array<string>>") { batch ->
            val list = batch.cols[2] as ListColumnVector
            for (row in 0 until LARGE_VALUES) {
                (batch.cols[0] as LongColumnVector).vector[row] = row.toLong()
                (batch.cols[1] as BytesColumnVector).setVal(row, value.toByteArray())
                (list.child as BytesColumnVector).setVal(row, value.toByteArray())
                list.offsets[row] = row.toLong()
                list.lengths[row] = 1
            }
            list.childCount = LARGE_VALUES
            batch.size = LARGE_VALUES
        }
        return listOf(avro, parquet, orc)
    }

    private fun writeOrc(name: String, type: String, fill: (VectorizedRowBatch) -> Unit): File {
        val file = File(dir, name)
        val schema = TypeDescription.fromString(type)
        OrcFile.createWriter(Path(file.toURI()), OrcFile.writerOptions(Configuration()).setSchema(schema))
            .use { writer -> writer.addRowBatch(schema.createRowBatch().also(fill)) }
        return file
    }

    @Test
    fun `a preview stops at the row that uses the size limit for the rows`() {
        val note = "The app shows only $ROWS_IN_BUDGET rows, because the rows are large."
        for (file in largeRowFiles()) {
            val local = preview(file)
            assertEquals(ROWS_IN_BUDGET, local["rows"].size(), file.name)
            assertEquals(note, local["note"]?.asText(), file.name)
            assertEquals(local.toString(), previewRanges(RangeServer(file), name = file.name).toString(), file.name)
        }
    }

    @Test
    fun `large lists of numbers or nulls use the size limit for the rows`() {
        for (hasNulls in listOf(false, true)) {
            val file = writeOrc("numbers-$hasNulls.orc", "struct<a:array<int>>") { batch ->
                val list = batch.cols[0] as ListColumnVector
                list.child.isRepeating = true
                list.child.noNulls = !hasNulls
                list.child.isNull[0] = hasNulls
                batch.size = 3
                for (row in 0 until batch.size) list.lengths[row] = LARGE_LIST_ITEMS.toLong()
                list.childCount = LARGE_LIST_ITEMS
            }
            val result = preview(file)
            assertEquals(2, result["rows"].size(), file.name)
            assertEquals("The app shows only 2 rows, because the rows are large.", result["note"]?.asText(), file.name)
        }
    }

    @Test
    fun `the pages of a file with large rows have all rows`() {
        for (file in largeRowFiles()) {
            val ids = mutableListOf<Int>()
            do {
                val page = mapper.valueToTree<JsonNode>(dispatcher.dispatch("""{"jsonrpc":"2.0","id":1,"method":"file.preview",
                    "params":{"path":"${file.absolutePath}","offset":${ids.size},"limit":$LARGE_VALUES}}"""))["result"]
                ids += page["rows"].map { it[0].asInt() }
            } while (page["hasMore"].asBoolean())
            assertEquals((0 until LARGE_VALUES).toList(), ids, file.name)
        }
    }

    private fun smallParquetAndOrc(): List<File> {
        val parquet = File(dir, "t.parquet")
        AvroParquetWriter.builder<GenericRecord>(LocalOutputFile(parquet.toPath())).withSchema(avroSchema()).build()
            .use { it.write(record(avroSchema(), "alice", 30)) }
        val orc = writeOrc("t.orc", "struct<name:string,age:int>") { batch ->
            (batch.cols[0] as BytesColumnVector).setVal(0, "alice".toByteArray())
            (batch.cols[1] as LongColumnVector).vector[0] = 30
            batch.size = 1
        }
        return listOf(parquet, orc)
    }

    @Test
    fun `preview parquet and orc files with a colon in the name`() {
        for (file in smallParquetAndOrc()) {
            val renamed = File(dir, "co:lon.${file.extension}")
            assertTrue(file.renameTo(renamed))
            assertEquals("""[["alice",30]]""", previewFormat(renamed.name).preview(renamed, 10, mapper)["rows"].toString())
        }
    }

    @Test
    fun `preview parquet and orc files ignores a checksum file of Hadoop`() {
        for (file in smallParquetAndOrc()) {
            // The start of this file is a correct header, and the checksums are wrong.
            File(dir, ".${file.name}.crc").writeBytes("crc".toByteArray() + byteArrayOf(0, 0, 0, 2, 0) + ByteArray(64))
            assertEquals("""[["alice",30]]""", previewFormat(file.name).preview(file, 10, mapper)["rows"].toString())
        }
    }

    @Test
    fun `a compressed parquet file is not supported`() {
        assertThrows(InvalidParamsException::class.java) { previewFormat("data.parquet.gz") }
    }

    /** A server that gives ranges of [file] and records them. */
    private class RangeServer(private val file: File) {
        val ranges = mutableListOf<LongRange>()
        val bytes get() = ranges.sumOf { it.last - it.first + 1 }

        fun open(limits: PreviewLimits) = RemoteFile(file.name, file.length(), limits) { offset, length ->
            ranges += offset until offset + length
            file.readBytes().copyOfRange(offset.toInt(), offset.toInt() + length)
        }
    }

    private val smallLimits = PreviewLimits(blockBytes = 4096)

    private fun previewRanges(server: RangeServer, limits: PreviewLimits = smallLimits, name: String, limit: Int = 100): JsonNode =
        previewRemoteFile(previewFormat(name), server.open(limits), limit, mapper)

    private fun assertRemotePreviewIsEqual(file: File) {
        val server = RangeServer(file)
        assertEquals(preview(file).toString(), previewRanges(server, name = file.name).toString())
        assertTrue(server.bytes < file.length() / 2, "${server.bytes} of ${file.length()} bytes")
    }

    private fun people(count: Int): List<GenericRecord> =
        (0 until count).map { record(avroSchema(), "$it-${UUID(it * 7919L, it * 104729L)}", it) }

    private fun writeParquet(rowGroupBytes: Long): File {
        val file = File(dir, "large.parquet")
        AvroParquetWriter.builder<GenericRecord>(HadoopOutputFile.fromPath(Path(file.toURI()), Configuration()))
            .withSchema(avroSchema()).withRowGroupSize(rowGroupBytes).withPageSize(1024).build()
            .use { writer -> people(5000).forEach(writer::write) }
        return file
    }

    private fun rowGroups(file: File) =
        ParquetFileReader.open(HadoopInputFile.fromPath(Path(file.toURI()), Configuration())).use { it.footer.blocks }

    @Test
    fun `a remote parquet preview reads only the first row group`() {
        val file = writeParquet(rowGroupBytes = 20_000)
        assertRemotePreviewIsEqual(file)
        val server = RangeServer(file)
        previewRanges(server, name = file.name)
        val (_, second) = rowGroups(file)
        val lastGroupEnd = rowGroups(file).last().let { it.startingPos + it.compressedSize }
        assertTrue(server.ranges.none { it.first in second.startingPos until lastGroupEnd }, server.ranges.toString())
    }

    @Test
    fun `a remote parquet preview tells that the rows after the first row group are missing`() {
        val file = writeParquet(rowGroupBytes = 20_000)
        val result = previewRanges(RangeServer(file), name = file.name, limit = 5000)
        assertEquals(rowGroups(file).first().rowCount, result["rows"].size().toLong())
        assertEquals("The app shows only the rows of the first row group. Download the file to see all rows.",
            result["note"].asText())
    }

    @Test
    fun `a remote parquet preview with a large first row group gives only the schema and a note`() {
        val file = writeParquet(rowGroupBytes = 10_000_000)
        val server = RangeServer(file)
        val result = previewRanges(server, smallLimits.copy(rowGroupBytes = 1000), file.name)
        assertEquals(preview(file)["schema"], result["schema"])
        assertEquals(0, result["rows"].size())
        assertEquals("The first row group has 1 MB. The app shows only the columns. Download the file to see its rows.",
            result["note"].asText())
        val dataEnd = rowGroups(file).single().let { it.startingPos + it.compressedSize }
        assertTrue(server.ranges.all { it.first >= dataEnd }, server.ranges.toString())
    }

    private fun writeOrcStripes(): File {
        val file = File(dir, "large.orc")
        val schema = TypeDescription.fromString("struct<id:int,name:string,price:decimal(10,2),at:timestamp>")
        val conf = Configuration().apply { setInt("orc.stripe.row.count", ORC_ROWS_PER_STRIPE) }
        OrcFile.createWriter(Path(file.toURI()), OrcFile.writerOptions(conf).setSchema(schema)).use { writer ->
            val batch = schema.createRowBatch(ORC_ROWS_PER_STRIPE)
            people(ORC_STRIPES * ORC_ROWS_PER_STRIPE).chunked(ORC_ROWS_PER_STRIPE).forEach { rows ->
                batch.reset()
                for (person in rows) {
                    val id = person["age"] as Int
                    val row = batch.size++
                    (batch.cols[0] as LongColumnVector).vector[row] = id.toLong()
                    (batch.cols[1] as BytesColumnVector).setVal(row, person["name"].toString().toByteArray())
                    (batch.cols[2] as DecimalColumnVector).set(row, HiveDecimal.create("$id.50"))
                    (batch.cols[3] as TimestampColumnVector).set(row, Timestamp.valueOf("2024-01-02 03:04:05").apply { nanos = id * 1000 })
                }
                writer.addRowBatch(batch)
            }
        }
        assertEquals(ORC_STRIPES, stripes(file).size)
        return file
    }

    private fun stripes(file: File) =
        OrcFile.createReader(Path(file.toURI()), OrcFile.readerOptions(Configuration())).use { it.stripes }

    @Test
    fun `a remote orc preview reads only the first stripe with few requests`() {
        val file = writeOrcStripes()
        assertRemotePreviewIsEqual(file)
        val server = RangeServer(file)
        previewRanges(server, name = file.name)
        val (_, second) = stripes(file)
        // The first request reads the end of the file. In this small file it also has a part of the last stripe.
        assertTrue(server.ranges.drop(1).all { it.first < second.offset }, server.ranges.toString())
        // The end of the file, the footer of the stripe, and its data.
        assertEquals(3, server.ranges.size, server.ranges.toString())
    }

    @Test
    fun `a remote orc preview tells that the rows after the first stripe are missing`() {
        val file = writeOrcStripes()
        val result = previewRanges(RangeServer(file), name = file.name, limit = ORC_ROWS_PER_STRIPE + 1)
        assertEquals(ORC_ROWS_PER_STRIPE, result["rows"].size())
        assertEquals("The app shows only the rows of the first stripe. Download the file to see all rows.",
            result["note"].asText())
    }

    @Test
    fun `a remote orc preview with a large first stripe gives only the schema and a note`() {
        val file = writeOrcStripes()
        val server = RangeServer(file)
        val result = previewRanges(server, smallLimits.copy(rowGroupBytes = 1000), file.name)
        assertEquals(preview(file)["schema"], result["schema"])
        assertEquals(0, result["rows"].size())
        assertEquals("The first stripe has 1 MB. The app shows only the columns. Download the file to see its rows.",
            result["note"].asText())
        assertEquals(1, server.ranges.size, server.ranges.toString())
    }

    @Test
    fun `a remote orc preview of a file without rows gives the schema`() {
        val file = writeOrc("empty.orc", "struct<id:int>") {}
        assertEquals(preview(file), previewRanges(RangeServer(file), name = file.name))
    }

    @Test
    fun `a failed read of a remote orc preview keeps its reason`() {
        val file = writeOrcStripes()
        val reads = RangeServer(file).also { previewRanges(it, name = file.name) }.ranges.size
        for (failedRead in 1..reads) {
            var count = 0
            val source = RangeServer(file).open(smallLimits)
            val broken = RemoteFile(file.name, file.length(), smallLimits) { offset, length ->
                if (++count == failedRead) throw RuntimeException("No read access.")
                source.read(offset, length)
            }
            val error = assertThrows(RuntimeException::class.java) { previewRemoteFile(previewFormat(file.name), broken, 100, mapper) }
            assertEquals("No read access.", error.message, "read $failedRead")
        }
    }

    @Test
    fun `a remote avro preview gives the rows of the local preview from a part of the file`() {
        val file = File(dir, "large.avro")
        DataFileWriter(GenericDatumWriter<GenericRecord>()).use { writer ->
            writer.create(avroSchema(), file)
            people(5000).forEach(writer::append)
        }
        assertRemotePreviewIsEqual(file)
    }

    @Test
    fun `a remote csv preview gives the rows of the local preview from a part of the file`() {
        val file = File(dir, "large.csv")
        file.writeText("name,age\n" + people(5000).joinToString("") { "${it["name"]},${it["age"]}\n" })
        assertRemotePreviewIsEqual(file)
    }

    @Test
    fun `a remote JSON Lines preview gives the rows of the local preview from a part of the file`() {
        assertRemotePreviewIsEqual(textFile("large.jsonl", people(5000).joinToString("\n")))
    }

    @Test
    fun `a remote preview of a compressed csv file reads all members of the gzip file`() {
        val file = File(dir, "large.csv.gz")
        val lines = listOf("name,age\n") + people(2000).map { "${it["name"]},${it["age"]}\n" }
        file.outputStream().use { out ->
            lines.forEach { line -> GZIPOutputStream(out).also { it.write(line.toByteArray()) }.finish() }
        }
        assertRemotePreviewIsEqual(file)
    }

    private fun remoteFailure(read: (Long, Int) -> ByteArray, limits: PreviewLimits = smallLimits): String? {
        val file = RemoteFile("t.csv", 100_000, limits, read = read)
        return assertThrows(RuntimeException::class.java) { previewRemoteFile(CsvPreview, file, 100, mapper) }.message
    }

    @Test
    fun `one time limit applies to all reads of a remote preview`() {
        // The header has no end, so the preview needs all blocks.
        val slowRead = { _: Long, length: Int -> Thread.sleep(400); "a".repeat(length).toByteArray() }
        assertEquals("The preview did not complete in 1 s. Download the file to see its content.",
            remoteFailure(slowRead, smallLimits.copy(time = Duration.ofSeconds(1))))
    }

    @Test
    fun `a short answer of the server gives an error and not wrong rows`() {
        assertEquals("The app received 4 bytes and not 4096 bytes. The file possibly changed. Try again.",
            remoteFailure({ _, _ -> "a\n1\n".toByteArray() }))
    }

    @Test
    fun `preview csv file reads UTF-16 text, which Excel writes`() {
        for (charset in listOf(Charsets.UTF_16LE, Charsets.UTF_16BE)) {
            val file = File(dir, "${charset.name()}.csv").apply { writeText("\uFEFFid,name\n1,Huế\n", charset) }
            val result = preview(file)
            assertEquals(listOf("id", "name"), result["schema"].map { it["name"].asText() }, charset.name())
            assertEquals("""["1","Huế"]""", result["rows"][0].toString(), charset.name())
        }
    }

    @Test
    fun `preview csv file shows the values after the last column of the header`() {
        val result = preview(textFile("extra.csv", "id,name\n1,a\n2,b,extra\n"))
        assertEquals(listOf("id", "name", ""), result["schema"].map { it["name"].asText() })
        assertEquals("""[["1","a",null],["2","b","extra"]]""", result["rows"].toString())
    }

    @Test
    fun `preview csv file limits the columns after the header and tells how many are missing`() {
        fun columnsAndRows(extra: Int): Pair<List<String>, List<JsonNode>> {
            val result = preview(textFile("wide.csv", "id\n1\n2${",x".repeat(extra)}\n"))
            return result["schema"].map { it["name"].asText() } to result["rows"].toList()
        }
        val shown = listOf("id") + List(EXTRA_COLUMNS) { "" }
        assertEquals(shown, columnsAndRows(EXTRA_COLUMNS).first)
        val (columns, rows) = columnsAndRows(20_000)
        assertEquals(shown + "19900 more columns", columns)
        assertEquals(listOf(columns.size, columns.size), rows.map { it.size() })
        assertEquals(listOf("x", "null"), rows[1].toList().takeLast(2).map { it.asText() })
    }

    @Test
    fun `preview csv file shows all columns of a wide header`() {
        val names = List(3 * EXTRA_COLUMNS) { "c$it" }
        val result = preview(textFile("header.csv", names.joinToString(",") + "\n1\n"))
        assertEquals(names, result["schema"].map { it["name"].asText() })
    }

    @Test
    fun `preview csv file ignores a separator at the end of the rows`() {
        val result = preview(textFile("trailing.csv", "id,name\n1,a,\n2,b,\n"))
        assertEquals(listOf("id", "name"), result["schema"].map { it["name"].asText() })
    }

    @Test
    fun `preview of a damaged file tells that the file is damaged`() {
        val formats = mapOf("parquet" to "Parquet", "orc" to "ORC", "avro" to "Avro", "csv.gz" to "gzip", "jsonl.gz" to "gzip")
        val contents = listOf("no", "PAR1 not the format of the name", "Obj\u0001x", "ORC is not here").map { it.toByteArray() } +
            byteArrayOf(0x1f, 0x8b.toByte(), 8, 0, 1)
        for ((extension, name) in formats) for ((index, content) in contents.withIndex()) {
            val file = File(dir, "damaged$index.$extension").apply { writeBytes(content) }
            assertEquals("The file is damaged, or it is not ${if (name in listOf("ORC", "Avro")) "an" else "a"} $name file.",
                previewFailure(file), file.name)
            assertEquals(previewFailure(file), assertThrows(RuntimeException::class.java) { previewRanges(RangeServer(file), name = file.name) }.message,
                "remote ${file.name}")
        }
    }

    private fun writeGzip(name: String, content: ByteArray): File {
        val file = File(dir, name)
        GZIPOutputStream(file.outputStream()).use { it.write(content) }
        return file
    }

    @Test
    fun `UTF-16 text has the same preview in each text format, in a gzip file and from a server`() {
        val texts = mapOf("t.csv" to "id,name\n1,Huế\n", "t.tsv" to "id\tname\n1\tHuế\n", "t.jsonl" to """{"id":"1","name":"Huế"}""")
        for (charset in listOf(Charsets.UTF_16LE, Charsets.UTF_16BE)) for ((name, text) in texts) {
            val content = "\uFEFF$text".toByteArray(charset)
            val plain = File(dir, name).apply { writeBytes(content) }
            for (file in listOf(plain, writeGzip("$name.gz", content))) {
                val local = preview(file)
                assertEquals("""[["1","Huế"]]""", local["rows"].toString(), "$charset ${file.name}")
                assertEquals(local, previewRanges(RangeServer(file), name = file.name), "$charset ${file.name}")
            }
        }
    }

    @Test
    fun `a gzip file without a gzip name has the same preview`() {
        for ((name, text) in mapOf("t.csv" to "id,name\n1,a\n", "t.jsonl" to """{"id":"1","name":"a"}""")) {
            assertEquals("""[["1","a"]]""", preview(writeGzip(name, text.toByteArray()))["rows"].toString(), name)
        }
    }

    @Test
    fun `preview of a gzip file that is cut in the middle tells that the file is damaged`() {
        val lines = people(5000).joinToString("\n")
        val spark = "id,text\n1,\"a\\\"b\"\n" + people(5000).joinToString("") { "${it["age"]},${it["name"]}\n" }
        val strayQuote = "id\ttext\n1\t\"a\"b\n" + people(5000).joinToString("") { "${it["age"]}\t${it["name"]}\n" }
        for ((name, text) in mapOf("cut.jsonl.gz" to lines, "cut.csv.gz" to spark, "cut.tsv.gz" to strayQuote)) {
            val file = writeGzip(name, text.toByteArray())
            file.writeBytes(file.readBytes().let { it.copyOf(it.size / 2) })
            val error = assertThrows(RuntimeException::class.java, { previewFormat(name).preview(file, 5000, mapper) }, name)
            assertEquals("The file is damaged, or it is not a gzip file.", error.message, name)
            assertTrue(error.cause is EOFException, name)
        }
    }

    @Test
    fun `a failed read keeps its reason in each format that can be damaged`() {
        for (name in listOf("t.parquet", "t.orc", "t.avro", "t.csv.gz", "t.jsonl.gz")) {
            for (failure in listOf(RuntimeException("No read access."), EOFException("The connection ended."))) {
                val file = RemoteFile(name, 100_000, smallLimits) { _, _ -> throw failure }
                val error = assertThrows(Exception::class.java, { previewRemoteFile(previewFormat(name), file, 100, mapper) }, name)
                assertEquals(failure.message, error.message, name)
            }
        }
    }

    @Test
    fun `an avro file with a codec that the app does not know is not damaged`() {
        val file = File(dir, "codec.avro")
        DataFileWriter(GenericDatumWriter<GenericRecord>()).use { writer ->
            writer.setCodec(CodecFactory.snappyCodec())
            writer.create(avroSchema(), file)
        }
        file.writeText(file.readText(Charsets.ISO_8859_1).replace("snappy", "newzip"), Charsets.ISO_8859_1)
        assertEquals("Unrecognized codec: newzip", previewFailure(file))
    }

    // The classes of these codecs are in optional libraries.
    @Test
    fun `an avro file with the codec xz or zstandard shows its rows`() {
        val schema = SchemaBuilder.record("r").fields().requiredInt("id").endRecord()
        for (codec in listOf("xz", "zstandard")) {
            val file = File(dir, "$codec.avro")
            DataFileWriter(GenericDatumWriter<GenericRecord>()).use { writer ->
                writer.setCodec(CodecFactory.fromString(codec))
                writer.create(schema, file)
                writer.append(GenericData.Record(schema).also { it.put("id", 7) })
            }
            assertEquals("[[7]]", preview(file)["rows"].toString(), codec)
        }
    }

    // No Java library can write Brotli. pyarrow wrote this file.
    @Test
    fun `a parquet file with the brotli codec shows its rows`() {
        val file = File(javaClass.getResource("/brotli.parquet")!!.toURI())
        assertEquals("""[[1,"a"],[2,"b"]]""", preview(file)["rows"].toString())
    }

    @Test
    fun `a parquet file with the codec lzo has a clear error`() {
        val brotli = javaClass.getResource("/brotli.parquet")!!.readBytes().toString(Charsets.ISO_8859_1)
        // The footer has the name of the column, and then the number of the codec: 8 for Brotli, 6 for LZO.
        val file = File(dir, "lzo.parquet")
        file.writeText(brotli.replace("id\u0015\u0008", "id\u0015\u0006"), Charsets.ISO_8859_1)
        assertEquals("The file has the codec LZO. The app cannot read this codec.", previewFailure(file))
    }

    @Test
    fun `a parquet file with two columns of the same name has a clear error`() {
        val fields = listOf("required int32 id;", "required group g { required int32 id; required int32 id; }")
        for ((index, schema) in listOf(fields[0] + fields[0], fields[1]).withIndex()) {
            val file = File(dir, "same$index.parquet")
            val type = MessageTypeParser.parseMessageType("message m { $schema }")
            ExampleParquetWriter.builder(Path(file.toURI())).withType(type).build().use { writer ->
                val row = SimpleGroupFactory(type).newGroup()
                val group = if (index == 0) row else row.addGroup(0)
                group.add(0, 1)
                group.add(1, 2)
                writer.write(row)
            }
            assertEquals("The file has two columns with the name \"id\". The app cannot read these columns.", previewFailure(file))
        }
    }

    @Test
    fun `a parquet file with damaged values tells that the file is damaged`() {
        val schema = SchemaBuilder.record("r").fields().requiredString("name").endRecord()
        val file = File(dir, "values.parquet")
        AvroParquetWriter.builder<GenericRecord>(LocalOutputFile(file.toPath())).withSchema(schema).withDictionaryEncoding(false).build()
            .use { it.write(GenericData.Record(schema).apply { put("name", "abc") }) }
        val damaged = file.readText(Charsets.ISO_8859_1).replaceFirst("\u0003\u0000\u0000\u0000abc", "\u0003\u0000\u0000\u0070abc")
        file.writeText(damaged, Charsets.ISO_8859_1)
        assertEquals("The file is damaged, or it is not a Parquet file.", previewFailure(file))
    }

    @Test
    fun `a parquet list shows its values without the names of the inner groups`() {
        val schema = MessageTypeParser.parseMessageType(
            "message spark_schema { required group tags (LIST) { repeated group list { optional int32 element; } } }")
        val file = File(dir, "list.parquet")
        ExampleParquetWriter.builder(Path(file.toURI())).withType(schema).build().use { writer ->
            val row = SimpleGroupFactory(schema).newGroup()
            val tags = row.addGroup("tags")
            tags.addGroup("list").append("element", 1)
            tags.addGroup("list")
            writer.write(row)
        }
        assertEquals("[[[1,null]]]", preview(file)["rows"].toString())
    }

    @Test
    fun `a parquet map with keys that are not text shows its entries`() {
        val schema = MessageTypeParser.parseMessageType("""message spark_schema {
            optional group names (MAP) {
              repeated group key_value { required int32 key; optional binary value (UTF8); }
            }
            optional group prices (MAP) {
              repeated group key_value {
                required group key { optional int32 a; }
                optional group value (LIST) { repeated group list { optional int32 element (DECIMAL(5,2)); } }
              }
            }
            required int32 id;
        }""")
        val file = File(dir, "maps.parquet")
        ExampleParquetWriter.builder(Path(file.toURI())).withType(schema).build().use { writer ->
            val row = SimpleGroupFactory(schema).newGroup().append("id", 7)
            val names = row.addGroup("names")
            names.addGroup("key_value").append("key", 1).append("value", "one")
            names.addGroup("key_value").append("key", 2)
            val price = row.addGroup("prices").addGroup("key_value")
            price.addGroup("key").append("a", 1)
            price.addGroup("value").addGroup("list").append("element", 150)
            writer.write(row)
        }
        val data = preview(file)
        assertEquals("""[[{"1":"one","2":null},{"{a=1}":["1.50"]},7]]""", data["rows"].toString())
        assertEquals(listOf("map<int,string>", "map<struct<a:int>,array<decimal(5,2)>>", "int"), data["schema"].map { it["type"].asText() })
    }

    @Test
    fun `parquet lists of other writers show their elements`() {
        val schema = MessageTypeParser.parseMessageType("""message m {
            repeated int32 plain;
            required group two_level (LIST) { repeated int32 item; }
            required group pairs (LIST) { repeated group array { required int32 a; } }
        }""")
        val file = File(dir, "lists.parquet")
        ExampleParquetWriter.builder(Path(file.toURI())).withType(schema).build().use { writer ->
            val row = SimpleGroupFactory(schema).newGroup().append("plain", 1).append("plain", 2)
            row.addGroup("two_level").append("item", 3)
            row.addGroup("pairs").addGroup("array").append("a", 4)
            writer.write(row)
            val empty = SimpleGroupFactory(schema).newGroup()
            empty.addGroup("two_level")
            empty.addGroup("pairs")
            writer.write(empty)
        }
        val data = preview(file)
        assertEquals("""[[[1,2],[3],[{"a":4}]],[[],[],[]]]""", data["rows"].toString())
        assertEquals(listOf("array<int>", "array<int>", "array<struct<a:int>>"), data["schema"].map { it["type"].asText() })
    }

    @Test
    fun `a parquet file shows an id, a short float and an interval as values`() {
        val schema = MessageTypeParser.parseMessageType("""message m {
            required fixed_len_byte_array(16) id (UUID);
            required fixed_len_byte_array(2) half (FLOAT16);
            required fixed_len_byte_array(12) every (INTERVAL);
            required fixed_len_byte_array(3) price (DECIMAL(6,2));
            required binary raw;
        }""")
        val file = File(dir, "fixed.parquet")
        val bytes = { values: List<Int> -> Binary.fromConstantByteArray(ByteArray(values.size) { values[it].toByte() }) }
        ExampleParquetWriter.builder(Path(file.toURI())).withType(schema).build().use { writer ->
            writer.write(SimpleGroupFactory(schema).newGroup()
                .append("id", bytes((0..15).toList())).append("half", bytes(listOf(0x00, 0x3E)))
                .append("every", bytes(listOf(1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0)))
                .append("price", bytes(listOf(0xFF, 0xFF, 0x6A))).append("raw", bytes(listOf(1, 2, 3))))
        }
        val data = preview(file)
        assertEquals("""["00010203-0405-0607-0809-0a0b0c0d0e0f",1.5,"1 months 2 days 3 ms","-1.50","AQID"]""",
            data["rows"][0].toString())
        assertEquals(listOf("uuid", "float", "interval", "decimal(6,2)", "binary"), data["schema"].map { it["type"].asText() })
    }

    @Test
    fun `an orc file keeps a date and a time before the calendar change`() {
        val file = File(dir, "old.orc")
        val schema = TypeDescription.fromString("struct<day:date,at:timestamp>")
        val options = OrcFile.writerOptions(Configuration()).setSchema(schema).useUTCTimestamp(true).setProlepticGregorian(true)
        val start = LocalDate.of(1, 1, 1).toEpochDay()
        OrcFile.createWriter(Path(file.toURI()), options).use { writer ->
            writer.addRowBatch(schema.createRowBatch().also { batch ->
                (batch.cols[0] as DateColumnVector).also { it.changeCalendar(true, false) }.vector[0] = start
                (batch.cols[1] as TimestampColumnVector).also { it.changeCalendar(true, false) }.time[0] = TimeUnit.DAYS.toMillis(start)
                batch.size = 1
            })
        }
        assertEquals("""[["0001-01-01","0001-01-01T00:00"]]""", preview(file)["rows"].toString())
    }

    @Test
    fun `a small integer of a parquet file has the name of its SQL type`() {
        val types = MessageTypeParser.parseMessageType("""message m {
            required int32 a (INTEGER(8,true)); required int32 b (INTEGER(16,true)); required int32 c (INTEGER(32,true));
            required int64 d (INTEGER(64,true)); required int32 e (INTEGER(8,false)); required int32 f (INTEGER(16,false));
        }""").fields.map(::parquetTypeName)
        assertEquals(listOf("tinyint", "smallint", "int", "bigint", "smallint", "int"), types)
    }

    @Test
    fun `a parquet column that is always null has the type void`() {
        val type = MessageTypeParser.parseMessageType("message m { optional int32 nothing (UNKNOWN); }").fields.single()
        assertEquals("void", parquetTypeName(type))
    }

    @Test
    fun `preview avro file shows dates, times and decimals as values`() {
        val logical = { type: Schema.Type, value: LogicalType -> value.addToSchema(Schema.create(type)) }
        val schema = SchemaBuilder.record("r").fields()
            .name("day").type(logical(Schema.Type.INT, LogicalTypes.date())).noDefault()
            .name("at").type(logical(Schema.Type.LONG, LogicalTypes.timestampMicros())).noDefault()
            .name("local").type(logical(Schema.Type.LONG, LogicalTypes.localTimestampMillis())).noDefault()
            .name("time").type(logical(Schema.Type.INT, LogicalTypes.timeMillis())).noDefault()
            .name("price").type(logical(Schema.Type.BYTES, LogicalTypes.decimal(6, 2))).noDefault().endRecord()
        val file = File(dir, "logical.avro")
        DataFileWriter(GenericDatumWriter<GenericRecord>(schema)).use { writer ->
            writer.create(schema, file)
            writer.append(GenericData.Record(schema).also {
                it.put("day", 19_724)
                it.put("at", 1_704_164_645_123_456L)
                it.put("local", 1_704_164_645_123L)
                it.put("time", 3_600_000)
                it.put("price", ByteBuffer.wrap(byteArrayOf(-1, 0x6A)))
            })
        }
        assertEquals("""["2024-01-02","2024-01-02T03:04:05.123456Z","2024-01-02T03:04:05.123","01:00","-1.50"]""",
            preview(file)["rows"][0].toString())
    }

    @Test
    fun `an orc file shows its column types and the zone of a timestamp with a zone`() {
        val file = writeOrc("zone.orc", "struct<at:timestamp with local time zone,price:decimal(5,2)>") { batch ->
            (batch.cols[0] as TimestampColumnVector).set(0, Timestamp.from(Instant.parse("2024-01-02T03:04:05.5Z")))
            batch.cols[1].apply { noNulls = false; isNull[0] = true }
            batch.size = 1
        }
        val data = preview(file)
        assertEquals("""["2024-01-02T03:04:05.500Z",null]""", data["rows"][0].toString())
        assertEquals("""[{"name":"at","type":"timestamp with local time zone"},{"name":"price","type":"decimal(5,2)"}]""",
            data["schema"].toString())
    }

    // Hive can write an empty ORC file for a bucket without rows.
    @Test
    fun `an empty parquet, orc or avro file is empty and not damaged`() {
        for (extension in listOf("parquet", "orc", "avro")) {
            val file = File(dir, "empty.$extension").apply { createNewFile() }
            assertEquals("The file is empty.", previewFailure(file), extension)
            val remote = assertThrows(RuntimeException::class.java, { previewRanges(RangeServer(file), name = file.name) }, extension)
            assertEquals("The file is empty.", remote.message, "remote $extension")
        }
    }

    @Test
    fun `a compressed text file of 0 bytes has the preview of an empty text file`() {
        for (name in listOf("empty.csv", "empty.jsonl")) {
            val expected = preview(textFile(name, ""))
            val compressed = textFile("$name.gz", "")
            assertEquals(expected, previewFormat(compressed.name).preview(compressed, 100, mapper), name)
            assertEquals(expected, previewRanges(RangeServer(compressed), name = compressed.name), "remote $name")
        }
    }

    private fun writeAvro(name: String, rows: Int, codec: CodecFactory = CodecFactory.nullCodec(), blockBytes: Int = SMALL_AVRO_BLOCK): File {
        val file = File(dir, name)
        DataFileWriter(GenericDatumWriter<GenericRecord>()).use { writer ->
            writer.setCodec(codec).setSyncInterval(blockBytes)
            writer.create(avroSchema(), file)
            people(rows).forEach(writer::append)
        }
        return file
    }

    /** Gives the end of the header and of each block, with the number of rows before it. */
    private fun avroBlockEnds(file: File): Map<Long, Int> =
        DataFileReader(file, GenericDatumReader<GenericRecord>()).use { reader ->
            val ends = mutableMapOf(reader.previousSync() to 0)
            var rows = 0
            while (reader.hasNext()) {
                reader.next()
                rows++
                // The position changes only after the last row of a block.
                if (reader.previousSync() !in ends) ends[reader.previousSync()] = rows
            }
            ends
        }

    @Test
    fun `an avro file that is cut at any position gives the rows of its complete blocks and tells the cut`() {
        val files = listOf(
            writeAvro("one-block.avro", AVRO_ROWS, blockBytes = 100_000),
            writeAvro("blocks.avro", AVRO_ROWS),
            writeAvro("codec.avro", AVRO_ROWS, CodecFactory.deflateCodec(CodecFactory.DEFAULT_DEFLATE_LEVEL)),
            writeAvro("no-rows.avro", 0),
        )
        assertEquals(2, avroBlockEnds(files[0]).size)
        assertTrue(avroBlockEnds(files[1]).size > 5)
        for (file in files) {
            val content = file.readBytes()
            val blockEnds = avroBlockEnds(file)
            assertEquals(file.length(), blockEnds.keys.last())
            for (size in blockEnds.keys.first()..file.length()) {
                file.writeBytes(content.copyOf(size.toInt()))
                val rows = blockEnds.filterKeys { it <= size }.values.last()
                val previews = listOf(
                    { previewFormat(file.name).preview(file, 100, mapper) },
                    { previewRanges(RangeServer(file), smallLimits.copy(blockBytes = 64), file.name) },
                )
                for (preview in previews) {
                    if (rows == 0 && size !in blockEnds) {
                        val error = assertThrows(RuntimeException::class.java, { preview() }, "${file.name} $size")
                        assertEquals(DAMAGED_AVRO, error.message, "${file.name} $size")
                        continue
                    }
                    val result = preview()
                    assertEquals((0 until rows).toList(), result["rows"].map { it[1].asInt() }, "${file.name} $size")
                    assertEquals(CUT_FILE.takeIf { size !in blockEnds }, result["note"]?.asText(), "${file.name} $size")
                }
            }
        }
    }

    @Test
    fun `the pages of a cut avro file end after its last row that can be read`() {
        val file = writeAvro("pages.avro", AVRO_ROWS)
        val lastBlock = avroBlockEnds(file).entries.toList().let { it[it.size - 2] }
        file.writeBytes(file.readBytes().copyOf(lastBlock.key.toInt() + 20))
        val rows = lastBlock.value
        fun page(offset: Int, limit: Int): JsonNode = mapper.valueToTree<JsonNode>(dispatcher.dispatch(
            """{"jsonrpc":"2.0","id":1,"method":"file.preview","params":{"path":"${file.absolutePath}","offset":$offset,"limit":$limit}}"""))["result"]
        fun summary(page: JsonNode) = Triple(page["rows"].size(), page["hasMore"].asBoolean(), page["note"]?.asText())
        assertEquals(Triple(rows - 1, true, null), summary(page(0, rows - 1)))
        assertEquals(Triple(1, false, CUT_FILE), summary(page(rows - 1, rows - 1)))
        assertEquals(Triple(0, false, CUT_FILE), summary(page(rows + 5, rows)))
    }
}
