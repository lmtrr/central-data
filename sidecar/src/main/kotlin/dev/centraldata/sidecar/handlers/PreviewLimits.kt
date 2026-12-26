package dev.centraldata.sidecar.handlers

import okio.utf8Size
import org.apache.commons.io.ByteOrderMark
import org.apache.commons.io.input.BOMInputStream
import org.apache.commons.io.input.ProxyInputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.io.PushbackInputStream
import java.io.Reader
import java.nio.charset.Charset

/** The size of the values that one preview keeps in memory. */
private const val MAX_BYTES = 32L * HdfsPreviewHandler.BYTES_PER_MB
private const val BYTES_PER_VALUE = 16L

/**
 * The rows of one preview. A small compressed file can hold rows that are larger than the memory,
 * so the rows also stop after the row that uses the size limit.
 */
internal class PreviewRows(private val limit: Int, private val rows: MutableList<List<Any?>> = mutableListOf()) :
    List<List<Any?>> by rows {
    private var bytes = 0L
    val isFull get() = size >= limit || bytes >= MAX_BYTES

    fun add(row: List<Any?>) {
        rows.add(row)
        bytes += valueBytes(row)
    }

    fun sizeNote(hasMoreRows: () -> Boolean): String? {
        if (size >= limit || bytes < MAX_BYTES || !hasMoreRows()) return null
        return "The app shows only $size ${if (size == 1) "row" else "rows"}, because the rows are large."
    }
}

/** The approximate memory of [value]. A null or an empty value in a list also uses memory. */
private fun valueBytes(value: Any?): Long = BYTES_PER_VALUE + when (value) {
    is String -> value.utf8Size()
    is Collection<*> -> value.sumOf(::valueBytes)
    is Map<*, *> -> valueBytes(value.keys) + valueBytes(value.values)
    else -> 0L
}

/** Opens the text of a file. It decompresses a gzip file, also one without a gzip name. A byte order mark gives the character set, and it is not in the text. */
internal fun previewText(input: InputStream, name: String): PreviewText {
    val source = PushbackInputStream(input, GZIP_START.size)
    val start = source.readNBytes(GZIP_START.size)
    source.unread(start)
    val content = if (name.endsWith(GZIP_SUFFIX, ignoreCase = true) || isGzip(start)) gzipContent(source) else source
    val unmarked = BOMInputStream.builder().setInputStream(content)
        .setByteOrderMarks(ByteOrderMark.UTF_8, ByteOrderMark.UTF_16LE, ByteOrderMark.UTF_16BE).get()
    return PreviewText(unmarked, unmarked.bomCharsetName?.let(::charset) ?: Charsets.UTF_8)
}

internal open class TextTooLargeException : RuntimeException(
    "A row or the first rows are larger than ${MAX_BYTES / HdfsPreviewHandler.BYTES_PER_MB} MB. The app cannot show them as a table.")

/** One record alone is larger than the limit. */
internal class RecordTooLargeException : TextTooLargeException()

/**
 * Limits the text that a preview keeps in memory. The parsers read a complete record before the row limit applies,
 * and a small gzip file can hold a record that is larger than the memory.
 */
internal class PreviewText(input: InputStream, private val charset: Charset) : ProxyInputStream(input) {
    private var pageBytes = 0L
    private var recordBytes = 0L

    fun reader(): Reader = InputStreamReader(this, charset)

    override fun afterRead(count: Int) {
        if (count > 0) recordBytes += count
        if (recordBytes > MAX_BYTES) throw RecordTooLargeException()
    }

    /** Gives one page of [records], which come from this text. The records before the page do not count for the limit. */
    fun <T> page(records: Sequence<T>, offset: Int, limit: Int): Sequence<T> =
        records.onEachIndexed { index, _ -> endRecord(isInPage = index >= offset) }.drop(offset).take(limit)

    private fun endRecord(isInPage: Boolean) {
        if (isInPage) pageBytes += recordBytes
        recordBytes = 0
        if (pageBytes > MAX_BYTES) throw TextTooLargeException()
    }
}
