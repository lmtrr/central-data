package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import org.apache.avro.file.SeekableInput
import org.apache.parquet.io.DelegatingSeekableInputStream
import org.apache.parquet.io.InputFile
import org.apache.parquet.io.SeekableInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFileAttributeView
import java.time.Duration
import java.util.UUID
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

data class PreviewLimits(
    /** A larger file is not downloaded. The preview reads ranges of it. */
    val fileBytes: Long = HdfsPreviewHandler.MAX_PREVIEW_BYTES,
    val rowGroupBytes: Long = HdfsPreviewHandler.MAX_PREVIEW_BYTES,
    val blockBytes: Int = HdfsPreviewHandler.BYTES_PER_MB.toInt(),
    // The Rust shell stops the call at 120 s plus timeoutSec. This limit ends the transfer before that.
    val time: Duration = Duration.ofSeconds(110),
)

class RemoteFile(
    val name: String,
    val size: Long,
    val limits: PreviewLimits,
    /** The start of a hint for content that the preview cannot show. */
    val otherWay: (file: String) -> String = { "Download $it" },
    val read: (offset: Long, length: Int) -> ByteArray,
)

internal fun rowLimit(params: JsonNode): Int =
    params.get("limit")?.takeIf { it.isInt }?.asInt() ?: FilePreviewHandler.DEFAULT_LIMIT

/** Downloads a small file, and reads only ranges of a file that is larger than the limit. */
internal fun previewStoredFile(format: PreviewFormat, file: RemoteFile, params: JsonNode, mapper: ObjectMapper,
                               download: (Path) -> Unit): JsonNode {
    val limit = rowLimit(params)
    if (file.size > file.limits.fileBytes) return previewRemoteFile(format, file, limit, mapper)
    val local = File.createTempFile("central-data-", ".${file.name.substringAfterLast('.')}")
    try {
        download(local.toPath())
        return format.preview(local, limit, mapper)
    } finally {
        local.delete()
    }
}

/** Keeps the old file at [dest] until [write] has written the complete new file. Returns the size of the new file. */
internal fun replaceFile(dest: Path, write: (temp: Path) -> Unit): Long {
    // Other users cannot open this folder, so the new file is not open to more users than the old file.
    val folder = Files.createTempDirectory(dest.toAbsolutePath().parent, ".central-data-")
    try {
        val temp = folder.resolve(dest.fileName)
        write(temp)
        copyPermission(dest, temp)
        val size = Files.size(temp)
        Files.move(temp, dest, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        return size
    } finally {
        folder.toFile().deleteRecursively()
    }
}

private fun copyPermission(source: Path, target: Path) {
    if (!Files.isRegularFile(source)) return
    if (!Files.getFileStore(source).supportsFileAttributeView(PosixFileAttributeView::class.java)) return
    Files.setPosixFilePermissions(target, Files.getPosixFilePermissions(source))
}

/** Gives a new name in the folder of the remote file [path]. */
internal fun tempSibling(path: String): String =
    path.substringBeforeLast('/') + "/.central-data-${UUID.randomUUID()}.part"

internal fun downloadDestination(params: JsonNode): Path {
    val dest = Path.of(params.requireText("dest")).toAbsolutePath()
    if (Files.isDirectory(dest)) throw InvalidParamsException("The destination is a folder: $dest")
    if (!Files.isDirectory(dest.parent)) throw InvalidParamsException("The destination folder does not exist: ${dest.parent}")
    return dest
}

/** Reads the first rows of [file] in ranges. One time limit applies to all reads together. */
internal fun previewRemoteFile(format: PreviewFormat, file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode =
    withDeadline(file.limits.time,
        "The preview did not complete in ${file.limits.time.seconds} s. Download the file to see its content.") {
        previewRanges(format, file, limit, mapper)
    }

internal fun previewRanges(format: PreviewFormat, file: RemoteFile, limit: Int, mapper: ObjectMapper): JsonNode = try {
    format.previewRemote(file, limit, mapper)
} catch (e: Exception) {
    throw readFailure(e) ?: e
}

// The timeout of the JDK HTTP client does not include the time to receive the body, so a different thread waits.
internal fun <T> withDeadline(time: Duration, message: String, action: () -> T): T {
    val task = FutureTask(action)
    Thread(task, "deadline").apply { isDaemon = true }.start()
    try {
        return task.get(time.toMillis(), TimeUnit.MILLISECONDS)
    } catch (e: TimeoutException) {
        throw RuntimeException(message, e)
    } catch (e: ExecutionException) {
        throw e.cause ?: e
    } finally {
        task.cancel(true)
    }
}

/** Marks a failed read. The decoders put their own exceptions around it, and their messages hide the reason. */
private class RemoteReadException(val failure: Exception) : IOException(failure)

private fun readFailure(e: Exception): Exception? =
    generateSequence<Throwable>(e) { it.cause }.filterIsInstance<RemoteReadException>().firstOrNull()?.failure

/** Keeps the last block, so that small reads do not each make a request. */
internal class RemoteInputStream(private val file: RemoteFile) : InputStream() {
    private var block = ByteArray(0)
    private var blockStart = 0L
    var position = 0L

    override fun read(): Int {
        val single = ByteArray(1)
        return if (read(single, 0, 1) < 0) -1 else single[0].toUByte().toInt()
    }

    override fun read(target: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (position >= file.size) return -1
        if (position !in blockStart until blockStart + block.size) loadBlock(length)
        val start = (position - blockStart).toInt()
        val count = minOf(length, block.size - start)
        block.copyInto(target, offset, start, start + count)
        position += count
        return count
    }

    // GZIPInputStream of an older JDK can ignore the next member of a gzip file when this value is 0.
    override fun available(): Int = (file.size - position).coerceIn(0, Int.MAX_VALUE.toLong()).toInt()

    private fun loadBlock(minimum: Int) {
        val length = minOf(maxOf(minimum, file.limits.blockBytes).toLong(), file.size - position).toInt()
        block = readExactly(length)
        blockStart = position
    }

    private fun readExactly(length: Int): ByteArray {
        val content = try {
            file.read(position, length)
        } catch (e: Exception) {
            throw RemoteReadException(e)
        }
        if (content.size == length) return content
        throw RemoteReadException(incompleteFile(content.size.toLong(), length.toLong()))
    }
}

internal fun incompleteFile(received: Long, expected: Long) =
    RuntimeException("The app received $received bytes and not $expected bytes. The file possibly changed. Try again.")

internal class RemoteParquetInput(private val file: RemoteFile) : InputFile {
    override fun getLength(): Long = file.size

    override fun newStream(): SeekableInputStream {
        val input = RemoteInputStream(file)
        return object : DelegatingSeekableInputStream(input) {
            override fun getPos(): Long = input.position

            override fun seek(position: Long) {
                input.position = position
            }
        }
    }
}

internal class RemoteAvroInput(private val file: RemoteFile) : SeekableInput {
    private val input = RemoteInputStream(file)

    override fun seek(position: Long) {
        input.position = position
    }

    override fun tell(): Long = input.position

    override fun length(): Long = file.size

    override fun read(target: ByteArray, offset: Int, length: Int): Int = input.read(target, offset, length)

    override fun close() = input.close()
}
