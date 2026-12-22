package dev.centraldata.sidecar.handlers

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.util.zip.GZIPInputStream
import java.util.zip.ZipException

internal const val GZIP_SUFFIX = ".gz"
internal const val MAX_GZIP_TEXT_BYTES = 1024 * 1024
private const val BUFFER_BYTES = 8192

data class GzipChunk(val offset: Long, val bytes: Int, val binary: Boolean, val text: String, val truncated: Boolean)

/** Gives the text of the first [length] bytes of a gzip file. [compressed] is shorter when the file ends before that. */
internal fun gzipChunk(compressed: ByteArray, length: Long): GzipChunk {
    val content = ByteArrayOutputStream()
    val complete = compressed.isEmpty() || decompress(compressed, content)
    val overLimit = content.size() > MAX_GZIP_TEXT_BYTES
    val truncated = !complete || overLimit || compressed.size >= length
    val shown = if (overLimit) content.toByteArray().copyOf(MAX_GZIP_TEXT_BYTES) else content.toByteArray()
    val chunk = textChunk(0, shown, truncated)
    return GzipChunk(chunk.offset, chunk.bytes, chunk.binary, chunk.text, truncated)
}

/** Writes at most one byte more than the limit to [target]. Returns false when the compressed stream is cut. */
private fun decompress(compressed: ByteArray, target: ByteArrayOutputStream): Boolean {
    val buffer = ByteArray(BUFFER_BYTES)
    try {
        val input = GZIPInputStream(compressed.inputStream())
        while (target.size() <= MAX_GZIP_TEXT_BYTES) {
            val count = input.read(buffer, 0, minOf(buffer.size, MAX_GZIP_TEXT_BYTES + 1 - target.size()))
            if (count < 0) return true
            target.write(buffer, 0, count)
        }
        return true
    } catch (_: EOFException) {
        return false
    } catch (_: ZipException) {
        throw RuntimeException("The file is not valid gzip data.")
    }
}
