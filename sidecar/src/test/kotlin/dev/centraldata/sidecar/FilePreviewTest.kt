package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.registerHandlers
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
}
