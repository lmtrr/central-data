package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.avro.file.DataFileConstants
import org.apache.avro.file.DataFileReader
import org.apache.avro.file.SeekableFileInput
import org.apache.avro.file.SeekableInput
import org.apache.avro.generic.GenericDatumReader
import java.io.EOFException
import java.io.File

object AvroPreview : PreviewFormat {
    private const val FORMAT = "an Avro"

    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode =
        decodeFile(FORMAT, file.length()) { readAvro(SeekableFileInput(file), limit, mapper, offset) }

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode =
        decodeFile(FORMAT, file.size) { readAvro(RemoteAvroInput(file), limit, mapper, offset = 0) }

    // DataFileReader does not close its input when the header is not valid.
    private fun readAvro(input: SeekableInput, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode = input.use {
        val reader = DataFileReader(it, GenericDatumReader<Any?>())
        // After a cut, a second call of reader.hasNext() can give true. This iterator stays at its end.
        val readRows = generateSequence { nextRow(reader, it.length()) }.iterator()
        var skipped = 0
        while (skipped < offset && readRows.hasNext()) {
            readRows.next()
            skipped++
        }
        val rows = PreviewRows(limit)
        // hasNext() can load a block, so the limit comes first.
        while (!rows.isFull && readRows.hasNext()) rows.add(readRows.next()())
        val isCut = rows.size < limit && !readRows.hasNext() && reader.previousSync() < it.length()
        if (isCut && skipped + rows.size == 0) throw EOFException("The file has no complete block.")
        val note = if (isCut) CUT_FILE_NOTE else rows.sizeNote(readRows::hasNext)
        result("avro", avroSchema(reader.schema), rows, mapper, note)
    }

    /** Gives a function that makes the cells, because a skipped row does not need them. */
    private fun nextRow(reader: DataFileReader<Any?>, fileSize: Long): (() -> List<Any?>)? {
        // Avro can tell that a row follows when the file is cut in the first bytes of a block. A complete block is larger.
        if (fileSize - reader.previousSync() < DataFileConstants.SYNC_SIZE || !reader.hasNext()) return null
        val value = reader.next()
        return { avroRow(value, reader.schema) }
    }
}
