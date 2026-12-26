package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.hadoop.conf.Configuration
import org.apache.parquet.example.data.Group
import org.apache.parquet.hadoop.ParquetFileReader
import org.apache.parquet.hadoop.ParquetReader
import org.apache.parquet.hadoop.api.ReadSupport
import org.apache.parquet.hadoop.example.GroupReadSupport
import org.apache.parquet.hadoop.metadata.ParquetMetadata
import org.apache.parquet.io.InputFile
import org.apache.parquet.io.LocalInputFile
import org.apache.parquet.schema.GroupType
import java.io.File

object ParquetPreview : PreviewFormat {
    private const val FORMAT = "a Parquet"

    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode = decodeFile(FORMAT, file.length()) {
        val input = LocalInputFile(file.toPath())
        table(readerBuilder(input), footer(input), limit, mapper, offset)
    }

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode = decodeFile(FORMAT, file.size) {
        val input = RemoteParquetInput(file)
        val footer = footer(input)
        val group = footer.blocks.firstOrNull() ?: return@decodeFile columnsOnly(footer, mapper)
        if (group.compressedSize > file.limits.rowGroupBytes) {
            return@decodeFile columnsOnly(footer, mapper, file.largePartNote("row group", group.compressedSize))
        }
        // The reader loads complete row groups. This range keeps it from the second one.
        val builder = readerBuilder(input).withFileRange(group.startingPos, group.startingPos + group.compressedSize)
        table(builder, footer, limit, mapper, note = file.firstPartNote("row group").takeIf { footer.blocks.size > 1 })
    }

    private fun footer(input: InputFile): ParquetMetadata = try {
        ParquetFileReader.open(input).use { it.footer }
    } catch (e: RuntimeException) {
        // Parquet has no special class for a file without a correct end. The subclasses have other reasons, for example encryption.
        throw if (e.javaClass == RuntimeException::class.java) DamagedFileException(FORMAT, e) else e
    }

    private fun readerBuilder(input: InputFile): ParquetReader.Builder<Group> {
        val configuration = Configuration()
        return RowReaderBuilder(input).withConf(configuration).withCodecFactory(ParquetCodecs(configuration))
    }

    private class RowReaderBuilder(input: InputFile) : ParquetReader.Builder<Group>(input) {
        override fun getReadSupport(): ReadSupport<Group> = GroupReadSupport()
    }

    /** [note] applies when the reader has fewer rows than [limit]. */
    private fun table(builder: ParquetReader.Builder<Group>, footer: ParquetMetadata, limit: Int,
                      mapper: ObjectMapper, offset: Int = 0, note: String? = null): JsonNode {
        refuseUnknownCodec(footer)
        refuseSameNames(footer.fileMetaData.schema)
        val rows = PreviewRows(limit)
        builder.build().use { reader ->
            for (i in 0 until offset) reader.read() ?: break
            while (!rows.isFull) {
                rows.add(parquetRow(reader.read() ?: break))
            }
        }
        val sizeNote = rows.sizeNote { offset + rows.size < footer.blocks.sumOf { it.rowCount } }
        return result("parquet", columns(footer), rows, mapper, sizeNote ?: note.takeIf { rows.size < limit })
    }

    // The library finds the values of a column by its name.
    private fun refuseSameNames(group: GroupType) {
        val names = mutableSetOf<String>()
        group.fields.firstOrNull { !names.add(it.name) }?.let {
            throw RuntimeException("The file has two columns with the name \"${it.name}\". The app cannot read these columns.")
        }
        group.fields.filterIsInstance<GroupType>().forEach(::refuseSameNames)
    }

    private fun columnsOnly(footer: ParquetMetadata, mapper: ObjectMapper, note: String? = null): JsonNode =
        result("parquet", columns(footer), emptyList(), mapper, note)

    private fun columns(footer: ParquetMetadata): List<Pair<String, String>> =
        footer.fileMetaData.schema.fields.map { it.name to parquetTypeName(it) }
}
