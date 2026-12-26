package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ArrayNode
import com.google.protobuf.InvalidProtocolBufferException
import org.apache.avro.InvalidAvroMagicException
import org.apache.orc.FileFormatException
import org.apache.parquet.io.ParquetDecodingException
import shaded.parquet.org.apache.thrift.TException
import java.io.EOFException
import java.io.File
import java.util.zip.ZipException

interface PreviewFormat {
    /** The result has a note only when it has fewer rows than [limit] and the file has more rows, or had more before a cut. */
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

internal const val CUT_FILE_NOTE = "The file is cut. Only its first rows can be read."

internal fun RemoteFile.firstPartNote(part: String): String =
    "The app shows only the rows of the first $part. ${otherWay("the file")} to see all rows."

internal fun RemoteFile.largePartNote(part: String, bytes: Long): String =
    "The first $part has ${Math.ceilDiv(bytes, HdfsPreviewHandler.BYTES_PER_MB)} MB. " +
        "The app shows only the columns. ${otherWay("the file")} to see its rows."

internal class DamagedFileException(format: String, cause: Exception) :
    RuntimeException("The file is damaged, or it is not $format file.", cause)

/** Gives a clear text when the content is not of [format]. Other errors, for example a failed read, keep their own text. */
internal fun <T> refuseDamage(format: String, decode: () -> T): T = try {
    decode()
} catch (e: Exception) {
    throw if (e.isDamage()) DamagedFileException(format, e) else e
}

/** Decodes a file of [size] bytes. An empty file is not damaged. For example, Hive writes one for a bucket without rows. */
internal fun <T> decodeFile(format: String, size: Long, decode: () -> T): T {
    if (size == 0L) throw RuntimeException("The file is empty.")
    return refuseDamage(format, decode)
}

// The decoders often put a general exception around the one that tells the reason.
private fun Exception.isDamage() = generateSequence<Throwable>(this) { it.cause }.any {
    it is EOFException || it is ZipException || it is TException || it is InvalidProtocolBufferException ||
        it is FileFormatException || it is InvalidAvroMagicException || it is ParquetDecodingException
}
