package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import java.io.File
import java.io.IOException
import java.net.URI
import java.nio.ByteBuffer
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Base64
import java.util.Optional
import java.util.concurrent.CompletableFuture
import java.util.function.IntFunction
import org.apache.hadoop.conf.Configuration
import org.apache.hadoop.fs.FSDataInputStream
import org.apache.hadoop.fs.FSDataOutputStream
import org.apache.hadoop.fs.FSInputStream
import org.apache.hadoop.fs.FileRange
import org.apache.hadoop.fs.FileStatus
import org.apache.hadoop.fs.FileSystem
import org.apache.hadoop.fs.Path
import org.apache.hadoop.fs.RawLocalFileSystem
import org.apache.hadoop.fs.VectoredReadUtils
import org.apache.hadoop.fs.permission.FsPermission
import org.apache.hadoop.hive.ql.exec.vector.BytesColumnVector
import org.apache.hadoop.hive.ql.exec.vector.ColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DecimalColumnVector
import org.apache.hadoop.hive.ql.exec.vector.DoubleColumnVector
import org.apache.hadoop.hive.ql.exec.vector.ListColumnVector
import org.apache.hadoop.hive.ql.exec.vector.LongColumnVector
import org.apache.hadoop.hive.ql.exec.vector.MapColumnVector
import org.apache.hadoop.hive.ql.exec.vector.MultiValuedColumnVector
import org.apache.hadoop.hive.ql.exec.vector.StructColumnVector
import org.apache.hadoop.hive.ql.exec.vector.TimestampColumnVector
import org.apache.hadoop.hive.ql.exec.vector.UnionColumnVector
import org.apache.hadoop.util.Progressable
import org.apache.orc.OrcFile
import org.apache.orc.Reader
import org.apache.orc.TypeDescription
import org.apache.orc.TypeDescription.Category

object OrcPreview : PreviewFormat {
    private const val FORMAT = "an ORC"
    private const val MISSING_TYPES = "Illegal type id"

    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode = refuseDamage(FORMAT) {
        val conf = Configuration()
        open(Path(file.toURI()), rawFileSystem(conf), conf).use { reader ->
            table(reader, reader.options(), limit, mapper, offset)
        }
    }

    override fun previewRemote(file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode = refuseDamage(FORMAT) {
        val conf = Configuration()
        open(Path("/${file.name}"), RemoteFileSystem(file, conf), conf).use { reader ->
            val stripe = reader.stripes.firstOrNull() ?: return@use columnsOnly(reader, mapper)
            if (stripe.length > file.limits.rowGroupBytes) {
                return@use columnsOnly(reader, mapper, file.largePartNote("stripe", stripe.length))
            }
            val firstStripe = reader.options().range(stripe.offset, stripe.length)
            table(reader, firstStripe, limit, mapper, note = file.firstPartNote("stripe").takeIf { reader.stripes.size > 1 })
        }
    }

    // In UTC mode a TIMESTAMP keeps its written date and time in each time zone.
    private fun open(path: Path, fileSystem: FileSystem, conf: Configuration): Reader {
        // ORC reads an empty file as a table without columns.
        if (fileSystem.getFileStatus(path).len == 0L) throw DamagedFileException(FORMAT)
        try {
            return OrcFile.createReader(path, OrcFile.readerOptions(conf).useUTCTimestamp(true).filesystem(fileSystem))
        } catch (e: IOException) {
            // ORC can read the end of a cut file as a footer without types. Only the message tells this.
            throw if (e.message.orEmpty().startsWith(MISSING_TYPES)) DamagedFileException(FORMAT, e) else e
        }
    }

    // The default local file system reads the checksum file ".name.crc", and it refuses a name with a colon.
    private fun rawFileSystem(conf: Configuration) = RawLocalFileSystem().apply { initialize(uri, conf) }

    /** [note] applies when the reader has fewer rows than [limit]. */
    private fun table(reader: Reader, options: Reader.Options, limit: Int, mapper: ObjectMapper, offset: Int = 0,
                      note: String? = null): JsonNode {
        val typeDescription = reader.schema
        val rows = PreviewRows(limit)
        reader.rows(options).use { records ->
            if (offset >= reader.numberOfRows) return@use
            if (offset > 0) records.seekToRow(offset.toLong())
            // A batch holds the values of all its rows, and the values can be large.
            val batch = typeDescription.createRowBatch(1)
            while (!rows.isFull && records.nextBatch(batch)) {
                rows.add(batch.cols.mapIndexed { index, col ->
                    orcValue(col, 0, typeDescription.children[index])
                })
            }
        }
        val sizeNote = rows.sizeNote { offset + rows.size < reader.numberOfRows }
        return result("orc", columns(reader), rows, mapper, sizeNote ?: note.takeIf { rows.size < limit })
    }

    private fun columnsOnly(reader: Reader, mapper: ObjectMapper, note: String? = null): JsonNode =
        result("orc", columns(reader), emptyList(), mapper, note)

    private fun columns(reader: Reader): List<Pair<String, String>> =
        reader.schema.fieldNames.zip(reader.schema.children.map { it.toString() })

    private fun orcValue(col: ColumnVector, row: Int, type: TypeDescription): Any? {
        val category = type.category
        val index = if (col.isRepeating) 0 else row
        if (col.noNulls.not() && col.isNull[index]) return null
        return when (col) {
            is LongColumnVector -> when (category) {
                Category.BOOLEAN -> col.vector[index] != 0L
                Category.DATE -> LocalDate.ofEpochDay(col.vector[index]).toString()
                else -> jsonLong(col.vector[index])
            }
            // The vector of a float column holds doubles, and 19.99 as a float is 19.989999771118164 as a double.
            is DoubleColumnVector -> if (category == Category.FLOAT) col.vector[index].toFloat() else col.vector[index]
            is BytesColumnVector -> if (category == Category.BINARY) {
                val start = col.start[index]
                Base64.getEncoder().encodeToString(col.vector[index].copyOfRange(start, start + col.length[index]))
            } else col.toString(index)
            is DecimalColumnVector -> col.vector[index].toFormatString(type.scale)
            is TimestampColumnVector -> orcTimestamp(col, index, category)
            is ListColumnVector -> items(col, index).map { orcValue(col.child, it, type.children[0]) }
            is MapColumnVector -> items(col, index).associate {
                orcValue(col.keys, it, type.children[0]).toString() to orcValue(col.values, it, type.children[1])
            }
            is StructColumnVector -> type.fieldNames.indices.associate {
                type.fieldNames[it] to orcValue(col.fields[it], index, type.children[it])
            }
            is UnionColumnVector -> col.tags[index].let { orcValue(col.fields[it], index, type.children[it]) }
            else -> StringBuilder().also { col.stringifyValue(it, index) }.toString()
        }
    }

    private fun items(col: MultiValuedColumnVector, index: Int): IntRange {
        val start = col.offsets[index].toInt()
        return start until start + col.lengths[index].toInt()
    }

    private fun orcTimestamp(col: TimestampColumnVector, index: Int, category: Category): String {
        val instant = Instant.ofEpochSecond(Math.floorDiv(col.time[index], MILLIS_PER_SECOND), col.nanos[index].toLong())
        if (category == Category.TIMESTAMP_INSTANT) return instant.toString()
        return instant.atOffset(ZoneOffset.UTC).toLocalDateTime().toString()
    }

    private const val MILLIS_PER_SECOND = 1000L
}

/** Serves only [file]. It is not in the cache of Hadoop, because it does not come from `FileSystem.get`. */
private class RemoteFileSystem(private val file: RemoteFile, conf: Configuration) : FileSystem() {
    init {
        setConf(conf)
    }

    override fun getUri(): URI = URI.create("remote:///")

    override fun open(path: Path, bufferSize: Int) = FSDataInputStream(RemoteOrcInput(file))

    override fun getFileStatus(path: Path) = FileStatus(file.size, false, 1, file.limits.blockBytes.toLong(), 0, path)

    override fun create(path: Path, permission: FsPermission?, overwrite: Boolean, bufferSize: Int, replication: Short,
                        blockSize: Long, progress: Progressable?): FSDataOutputStream = unsupported()

    override fun append(path: Path, bufferSize: Int, progress: Progressable?): FSDataOutputStream = unsupported()

    override fun rename(source: Path, target: Path): Boolean = unsupported()

    override fun delete(path: Path, recursive: Boolean): Boolean = unsupported()

    override fun listStatus(path: Path): Array<FileStatus> = unsupported()

    override fun setWorkingDirectory(path: Path): Unit = unsupported()

    override fun getWorkingDirectory(): Path = unsupported()

    override fun mkdirs(path: Path, permission: FsPermission?): Boolean = unsupported()

    private fun unsupported(): Nothing = throw UnsupportedOperationException("The app only reads this file.")
}

private class RemoteOrcInput(file: RemoteFile) : FSInputStream() {
    private val input = RemoteInputStream(file)

    override fun seek(position: Long) {
        input.position = position
    }

    override fun getPos(): Long = input.position

    override fun seekToNewSource(target: Long): Boolean = false

    override fun read(): Int = input.read()

    override fun read(target: ByteArray, offset: Int, length: Int): Int = input.read(target, offset, length)

    // ORC asks for each column stream on its own. One request for adjacent streams is faster on a remote server.
    override fun readVectored(ranges: List<FileRange>, allocate: IntFunction<ByteBuffer>) {
        val sorted = VectoredReadUtils.validateAndSortRanges(ranges, Optional.empty())
        for (part in VectoredReadUtils.mergeSortedRanges(sorted, 1, MIN_GAP_BYTES, Int.MAX_VALUE)) {
            val content = ByteArray(part.length)
            readFully(part.offset, content)
            part.underlying.forEach {
                it.data = CompletableFuture.completedFuture(VectoredReadUtils.sliceTo(ByteBuffer.wrap(content), part.offset, it))
            }
        }
    }

    private companion object {
        /** Only streams without a gap share one request. */
        const val MIN_GAP_BYTES = 1
    }
}
