package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.registerHandlers
import dev.centraldata.sidecar.handlers.ParquetPreview
import org.apache.avro.Schema
import org.apache.avro.SchemaBuilder
import org.apache.avro.file.DataFileWriter
import org.apache.avro.generic.GenericData
import org.apache.avro.generic.GenericDatumWriter
import org.apache.avro.generic.GenericRecord
import org.apache.hadoop.conf.Configuration
import org.apache.hadoop.fs.Path
import org.apache.hadoop.hive.ql.exec.vector.BytesColumnVector
import org.apache.hadoop.hive.ql.exec.vector.LongColumnVector
import org.apache.orc.OrcFile
import org.apache.orc.TypeDescription
import org.apache.parquet.avro.AvroParquetWriter
import org.apache.parquet.hadoop.ParquetWriter
import org.apache.parquet.hadoop.metadata.CompressionCodecName
import org.apache.parquet.hadoop.util.HadoopOutputFile
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.FileWriter
import java.util.zip.GZIPOutputStream
import org.apache.hadoop.hive.ql.exec.vector.ListColumnVector
import org.apache.parquet.example.data.simple.NanoTime
import org.apache.parquet.example.data.simple.SimpleGroupFactory
import org.apache.parquet.hadoop.example.ExampleParquetWriter
import org.apache.parquet.schema.MessageTypeParser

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
        assertEquals("[1, 2]", preview(file).get("rows")[0][0].asText())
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
        assertEquals("""["2024-01-02","2024-01-02T03:04:05.123456Z","2024-01-02T03:04:05.123","123.45"]""",
            preview(file)["rows"][0].toString())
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
}
