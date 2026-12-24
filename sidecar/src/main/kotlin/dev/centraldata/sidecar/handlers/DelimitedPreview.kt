package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.commons.csv.CSVException
import org.apache.commons.csv.CSVFormat
import org.apache.commons.csv.CSVRecord
import java.io.BufferedReader
import java.io.File
import java.io.FilterReader
import java.io.InputStream
import java.io.Reader

private const val COMMA = ','
private const val OTHER_DELIMITERS = ";|\t"
// Each row gets a cell for each column, so one very wide row can use all the memory.
private const val MAX_EXTRA_COLUMNS = 100
private const val HEADER_CHARS = 64 * 1024
private const val QUOTE = '"'
private const val BACKSLASH = '\\'
private val QUOTED_TEXT = Regex("\"[^\"]*\"")

object CsvPreview : DelimitedPreview("csv", ::headerDelimiter)

object TsvPreview : DelimitedPreview("tsv", { '\t' })

sealed class DelimitedPreview(private val format: String, private val delimiter: (BufferedReader) -> Char) : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode =
        readAnyQuotes(file.name, limit, mapper, offset, file::inputStream)

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode =
        readAnyQuotes(file.name, limit, mapper, offset = 0) { RemoteInputStream(file) }

    // Only the parser can tell which quotes a file has. A backslash before a quote can also be the end of a value.
    private fun readAnyQuotes(name: String, limit: Int, mapper: ObjectMapper, offset: Int, open: () -> InputStream): JsonNode {
        fun read(quotes: (Reader) -> Reader) = open().use { input ->
            val text = previewText(input, name)
            table(text, quotes(text.reader()).buffered(HEADER_CHARS), limit, mapper, offset)
        }
        try {
            return read { it }
        } catch (e: Exception) {
            if (!e.isQuoteFailure()) throw e
            return try {
                read(::BackslashQuotes)
            } catch (damage: DamagedFileException) {
                throw damage
            } catch (_: Exception) {
                throw e
            }
        }
    }

    private fun table(text: PreviewText, reader: BufferedReader, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        val parser = CSVFormat.DEFAULT.builder().setDelimiter(delimiter(reader)).setHeader().setSkipHeaderRecord(true)
            .setAllowMissingColumnNames(true).build().parse(reader)
        val headers = parser.headerNames
        val records = text.page(parser.asSequence(), offset, limit).toList()
        val columns = maxOf(headers.size, records.maxOfOrNull(::usedColumns) ?: 0)
        val shown = minOf(columns, headers.size + MAX_EXTRA_COLUMNS)
        val names = List(shown) { headers.getOrElse(it) { "" } }
        val rows = records.map { rec -> List(shown) { i -> if (i < rec.size()) rec.get(i) else null } }
        if (shown == columns) return textResult(names, rows, mapper)
        val hidden = columns - shown
        return textResult(names + if (hidden == 1) "1 more column" else "$hidden more columns", rows.map { it + null }, mapper)
    }

    private fun textResult(names: List<String>, rows: List<List<String?>>, mapper: ObjectMapper): JsonNode =
        result(format, names.map { it to "string" }, rows, mapper)

    /** A separator at the end of a row gives an empty value, which is not a column. */
    private fun usedColumns(record: CSVRecord): Int = record.indexOfLast { it.isNotEmpty() } + 1
}

// A quote that the parser reads incorrectly can also join all the next rows to one value that is too large.
private fun Exception.isQuoteFailure() =
    generateSequence<Throwable>(this) { it.cause }.any { it is CSVException || it is TextTooLargeException }

/** Spreadsheets write ";" in many countries, and Hive tables often have "|". */
private fun headerDelimiter(reader: BufferedReader): Char {
    reader.mark(HEADER_CHARS)
    val start = CharArray(HEADER_CHARS)
    val size = reader.read(start).coerceAtLeast(0)
    reader.reset()
    val header = String(start, 0, size).lineSequence().first().replace(QUOTED_TEXT, "")
    if (COMMA in header) return COMMA
    return OTHER_DELIMITERS.filter { it in header }.maxByOrNull { header.count(it::equals) } ?: COMMA
}

/** Spark writes a quote in a value as `\"`, and a backslash as two. This gives the quotes and backslashes of a usual CSV file. */
private class BackslashQuotes(input: Reader) : FilterReader(input.buffered()) {
    private var isQuoted = false
    private var next: Int? = null

    override fun read(): Int {
        next?.let { next = null; return it }
        val char = super.read()
        if (char == QUOTE.code) isQuoted = !isQuoted
        if (char != BACKSLASH.code || !isQuoted) return char
        val escaped = super.read()
        if (escaped == BACKSLASH.code) return escaped
        next = escaped
        return if (escaped == QUOTE.code) escaped else char
    }

    override fun read(target: CharArray, offset: Int, length: Int): Int {
        var count = 0
        while (count < length) {
            val char = read()
            if (char < 0) break
            target[offset + count++] = char.toChar()
        }
        return if (count == 0 && length > 0) -1 else count
    }
}
