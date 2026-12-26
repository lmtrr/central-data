package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.avro.NameValidator
import org.apache.avro.Schema
import org.apache.avro.generic.GenericRecord
import org.apache.hadoop.conf.Configuration
import org.apache.parquet.avro.AvroParquetReader
import org.apache.parquet.avro.AvroReadSupport
import org.apache.parquet.avro.AvroSchemaConverter
import org.apache.parquet.hadoop.ParquetFileReader
import org.apache.parquet.hadoop.ParquetReader
import org.apache.parquet.hadoop.metadata.ParquetMetadata
import org.apache.parquet.io.InputFile
import org.apache.parquet.io.LocalInputFile
import org.apache.parquet.schema.MessageType
import java.io.File

object ParquetPreview : PreviewFormat {
    private const val FORMAT = "a Parquet"

    private fun configuration() = Configuration().apply {
        // Spark writes timestamps as INT96 by default. parquet-avro rejects INT96 without this flag.
        setBoolean(AvroReadSupport.READ_INT96_AS_FIXED, true)
        // The default puts each value of a list in a record with the one field "element".
        setBoolean(AvroSchemaConverter.ADD_LIST_ELEMENT_RECORDS, false)
    }

    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode = decode(file.length()) {
        val input = LocalInputFile(file.toPath())
        table(readerBuilder(input), footer(input), limit, mapper, offset)
    }

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode = decode(file.size) {
        val input = RemoteParquetInput(file)
        val footer = footer(input)
        val group = footer.blocks.firstOrNull() ?: return@decode columnsOnly(footer, mapper)
        if (group.compressedSize > file.limits.rowGroupBytes) {
            return@decode columnsOnly(footer, mapper, file.largePartNote("row group", group.compressedSize))
        }
        // The reader loads complete row groups. This range keeps it from the second one.
        val builder = readerBuilder(input).withFileRange(group.startingPos, group.startingPos + group.compressedSize)
        table(builder, footer, limit, mapper, note = file.firstPartNote("row group").takeIf { footer.blocks.size > 1 })
    }

    private fun decode(size: Long, action: () -> JsonNode): JsonNode =
        decodeFile(FORMAT, size) { withAnyName(action) }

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

    private fun footer(input: InputFile): ParquetMetadata = try {
        ParquetFileReader.open(input).use { it.footer }
    } catch (e: RuntimeException) {
        // Parquet has no special class for a file without a correct end. The subclasses have other reasons, for example encryption.
        throw if (e.javaClass == RuntimeException::class.java) DamagedFileException(FORMAT, e) else e
    }

    private fun readerBuilder(input: InputFile): ParquetReader.Builder<GenericRecord> {
        val configuration = configuration()
        return AvroParquetReader.builder<GenericRecord>(input).withConf(configuration)
            .withCodecFactory(ParquetCodecs(configuration))
    }

    /** [note] applies when the reader has fewer rows than [limit]. */
    private fun table(builder: ParquetReader.Builder<GenericRecord>, footer: ParquetMetadata, limit: Int,
                      mapper: ObjectMapper, offset: Int = 0, note: String? = null): JsonNode {
        refuseUnknownCodec(footer)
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
