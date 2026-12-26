package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException

data class HdfsChunk(val offset: Long, val bytes: Int, val binary: Boolean, val text: String)

private const val ZERO_BYTE: Byte = 0

/** Makes a chunk of text. When [cut] is true, a character at the end can be incomplete. */
internal fun textChunk(offset: Long, content: ByteArray, cut: Boolean): HdfsChunk {
    if (content.any { it == ZERO_BYTE }) return HdfsChunk(offset, content.size, true, "")
    val size = content.size - if (cut) incompleteUtf8Tail(content) else 0
    return HdfsChunk(offset, size, false, String(content, 0, size, Charsets.UTF_8))
}

private const val DEFAULT_READ_BYTES = 65536L
private const val MAX_READ_BYTES = 8L * HdfsPreviewHandler.BYTES_PER_MB

/** Reads the part of a file that [params] select. [readRange] gives less than the length only at the end of the file. */
internal fun readText(params: JsonNode, readRange: (offset: Long, length: Long) -> ByteArray): Any {
    val offset = params.get("offset")?.takeIf { it.isIntegralNumber }?.asLong() ?: 0L
    val length = params.get("length")?.takeIf { it.isIntegralNumber }?.asLong() ?: DEFAULT_READ_BYTES
    if (offset < 0) throw InvalidParamsException("offset must be 0 or more")
    if (length !in 1..MAX_READ_BYTES) throw InvalidParamsException("length must be from 1 to $MAX_READ_BYTES")
    val gzip = params.get("gzip")?.asBoolean() == true
    if (gzip && offset != 0L) throw InvalidParamsException("offset must be 0 for a gzip file")
    val content = readRange(offset, length)
    if (gzip || (offset == 0L && isGzip(content))) return gzipChunk(content, length)
    // A shorter answer ends at the end of the file, so the limit did not cut a character.
    return textChunk(offset, content, content.size >= length)
}
