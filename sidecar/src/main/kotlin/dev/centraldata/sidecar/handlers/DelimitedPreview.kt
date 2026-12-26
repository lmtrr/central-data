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

object TsvPreview : DelimitedPreview("tsv", { '\t' }, canIgnoreQuotes = true)

/** [canIgnoreQuotes] is only for a delimiter that values do not contain. For other files, the values would go to wrong columns. */
sealed class DelimitedPreview(
    private val format: String,
    private val delimiter: (BufferedReader) -> Char,
    private val canIgnoreQuotes: Boolean = false,
) : PreviewFormat {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode =
        readAnyQuotes(file.name, limit, mapper, offset, file::inputStream)

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode =
        readAnyQuotes(file.name, limit, mapper, offset = 0) { RemoteInputStream(file) }

    // Only the parser can tell which quotes a file has. A backslash before a quote can also be the end of a value.
    private fun readAnyQuotes(name: String, limit: Int, mapper: ObjectMapper, offset: Int, open: () -> InputStream): JsonNode {
        fun read(quote: Char? = QUOTE, quotes: (Reader) -> Reader = { it }) = open().use { input ->
            val text = previewText(input, name)
            table(text, quotes(text.reader()).buffered(HEADER_CHARS), quote, limit, mapper, offset)
        }
        val failure = try {
            return read()
        } catch (e: QuoteFailure) {
            e
        }
        // The first page was read with quotes, so the next pages must have the same rows and columns.
        if (canIgnoreQuotes && failure.row >= limit) throw failure
        try {
            return read(quotes = ::BackslashQuotes)
        } catch (e: QuoteFailure) {
            if (!canIgnoreQuotes) throw failure
            if (e.row >= limit) throw e
        }
        return read(quote = null)
    }

    private fun table(text: PreviewText, reader: BufferedReader, quote: Char?, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        val csv = CSVFormat.DEFAULT.builder().setDelimiter(delimiter(reader)).setQuote(quote).setHeader().setSkipHeaderRecord(true)
            .setAllowMissingColumnNames(true).get()
        val (headers, records) = readRecords(csv, text, reader, limit, offset)
        val columns = maxOf(headers.size, records.maxOfOrNull(::usedColumns) ?: 0)
        val shown = minOf(columns, headers.size + MAX_EXTRA_COLUMNS)
        val names = List(shown) { headers.getOrElse(it) { "" } }
        val rows = records.map { rec -> List(shown) { i -> if (i < rec.size()) rec.get(i) else null } }
        if (shown == columns) return textResult(names, rows, mapper)
        val hidden = columns - shown
        return textResult(names + if (hidden == 1) "1 more column" else "$hidden more columns", rows.map { it + null }, mapper)
    }

    // The compiler does not see that the catch block reads the line.
    @Suppress("ASSIGNED_VALUE_IS_NEVER_READ")
    private fun readRecords(csv: CSVFormat, text: PreviewText, reader: Reader, limit: Int, offset: Int): Pair<List<String>, List<CSVRecord>> {
        // The line in the message of a CSVException is the line of the value, which can be after the start of the row.
        var line = 1L
        var row = 0
        try {
            val parser = csv.parse(reader)
            line = parser.currentLineNumber + 1
            val records = parser.asSequence().onEach {
                line = parser.currentLineNumber + 1
                row++
            }
            return parser.headerNames to text.page(records, offset, limit).toList()
        } catch (e: Exception) {
            if (e.hasCause<CSVException>()) {
                throw QuoteFailure(row, "The quotes are not valid in the row that starts in line $line. Open the file as text.", e)
            }
            // A quote that the parser reads incorrectly can also join all the next rows to one value that is too large.
            if (e.hasCause<RecordTooLargeException>()) throw QuoteFailure(row, e.message, e)
            throw e
        }
    }

    private fun textResult(names: List<String>, rows: List<List<String?>>, mapper: ObjectMapper): JsonNode =
        result(format, names.map { it to "string" }, rows, mapper)

    /** A separator at the end of a row gives an empty value, which is not a column. */
    private fun usedColumns(record: CSVRecord): Int = record.indexOfLast { it.isNotEmpty() } + 1
}

private inline fun <reified T : Throwable> Exception.hasCause() = generateSequence<Throwable>(this) { it.cause }.any { it is T }

/** [row] is the index of the row in the file, without the header. */
private class QuoteFailure(val row: Int, message: String?, cause: Exception) : RuntimeException(message, cause)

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
