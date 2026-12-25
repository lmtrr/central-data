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
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFileAttributeView
import java.text.Normalizer
import java.time.Duration
import java.util.UUID
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

private val NOT_FILE_NAMES = setOf("", ".", "..")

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
                               download: (LocalDestination) -> Unit): JsonNode {
    val limit = rowLimit(params)
    if (file.size > file.limits.fileBytes) return previewRemoteFile(format, file, limit, mapper)
    val local = File.createTempFile("central-data-", ".${file.name.substringAfterLast('.')}")
    try {
        download(LocalDestination(local.toPath()))
        return format.preview(local, limit, mapper)
    } finally {
        local.delete()
    }
}

/** The folders of downloads that are not complete. A stop of the sidecar deletes them. */
class PartialFolders {
    private val folders = mutableSetOf<Path>()
    private var closed = false

    @Synchronized
    fun create(parent: Path): Path {
        if (closed) throw IOException("The app stops.")
        // Other users cannot open this folder, so the new file is not open to more users than the old file.
        return Files.createTempDirectory(parent, ".central-data-").also(folders::add)
    }

    @Synchronized
    fun delete(folder: Path) {
        folder.toFile().deleteRecursively()
        folders.remove(folder)
    }

    @Synchronized
    fun deleteAll() {
        closed = true
        folders.toList().forEach(::delete)
    }
}

private val partialFolders = PartialFolders().also { Runtime.getRuntime().addShutdownHook(Thread(it::deleteAll)) }

/** The local file of a download. With [isNew], the first [save] fails when an item with this name exists. */
class LocalDestination(
    val path: Path,
    private var isNew: Boolean = false,
    private val link: (Path, Path) -> Path = Files::createLink,
) {
    /** Keeps an old file until [write] has written the complete new file. Returns the size of the new file. */
    fun save(write: (temp: Path) -> Unit): Long {
        val folder = partialFolders.create(path.toAbsolutePath().parent)
        try {
            val temp = folder.resolve(path.fileName)
            write(temp)
            val size = Files.size(temp)
            if (isNew) addNew(temp) else replace(temp)
            // A download that lost its connection can run again. It must not refuse its own file.
            isNew = false
            return size
        } finally {
            partialFolders.delete(folder)
        }
    }

    private fun replace(temp: Path) {
        copyPermission(path, temp)
        Files.move(temp, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    // Files.move without REPLACE_EXISTING looks for the file first, so it can replace a file that appears after that.
    private fun addNew(temp: Path) {
        try {
            link(path, temp)
        } catch (e: FileAlreadyExistsException) {
            throw alreadyExists(path, e)
        } catch (_: IOException) {
            // Some file systems, for example exFAT, have no hard links.
            copyNew(temp)
        } catch (_: UnsupportedOperationException) {
            copyNew(temp)
        }
    }

    // The copy creates the file exclusively, so it never replaces a file.
    private fun copyNew(temp: Path) {
        try {
            Files.copy(temp, path)
        } catch (e: FileAlreadyExistsException) {
            throw alreadyExists(path, e)
        }
    }
}

private fun alreadyExists(path: Path, cause: Exception? = null) = RuntimeException("$path already exists.", cause)

private fun copyPermission(source: Path, target: Path) {
    if (!Files.isRegularFile(source)) return
    if (!Files.getFileStore(source).supportsFileAttributeView(PosixFileAttributeView::class.java)) return
    Files.setPosixFilePermissions(target, Files.getPosixFilePermissions(source))
}

/** Gives a new name in the folder of the remote file [path]. */
internal fun tempSibling(path: String): String =
    path.substringBeforeLast('/') + "/.central-data-${UUID.randomUUID()}.part"

internal fun temporaryFileStays(temp: String): String = "The app could not remove the temporary file $temp."

/** Gives the local file `dest`, or the new file at `relativePath` in the local folder `folder`. */
internal fun downloadDestination(params: JsonNode): LocalDestination {
    if (params.has("folder")) return LocalDestination(newFileInFolder(params), isNew = true)
    val dest = Path.of(params.requireText("dest")).toAbsolutePath()
    if (Files.isDirectory(dest)) throw InvalidParamsException("The destination is a folder: $dest")
    if (!Files.isDirectory(dest.parent)) throw InvalidParamsException("The destination folder does not exist: ${dest.parent}")
    return LocalDestination(dest)
}

private fun newFileInFolder(params: JsonNode): Path {
    val names = relativePath(params)
    val folder = names.dropLast(1).fold(ensureFolder(localFolder(params.requireText("folder")))) { parent, name -> ensureFolder(parent.resolve(name)) }
    val dest = folder.resolve(names.last())
    // macOS ignores the case of names, so "a.csv" and "A.csv" of one remote folder are the same local file.
    if (Files.exists(dest, LinkOption.NOFOLLOW_LINKS)) throw alreadyExists(dest)
    return dest
}

/** The names come from a server, so they must not lead out of the local folder. */
private fun relativePath(params: JsonNode): List<String> {
    val names = params.get("relativePath")?.takeIf { path -> path.isArray && !path.isEmpty && path.all { it.isTextual } }
        ?: throw InvalidParamsException("Missing or invalid param: relativePath")
    return names.map { it.asText() }.onEach { name ->
        if (name in NOT_FILE_NAMES || name.any { it == '/' || it == '\u0000' }) {
            throw InvalidParamsException("\"$name\" is not a valid file name on this Mac.")
        }
    }
}

/** The last name of the folder can come from a server. A name such as ".." must not select a different folder. */
private fun localFolder(path: String): Path {
    val folder = Path.of(path)
    val parent = folder.parent
    if (!folder.isAbsolute || folder != folder.normalize() || parent == null) {
        throw InvalidParamsException("The folder is not valid: $folder")
    }
    if (!Files.isDirectory(parent)) throw InvalidParamsException("The destination folder does not exist: $parent")
    return folder
}

/** Refuses a link, because it can lead to a different place. */
private fun ensureFolder(folder: Path): Path {
    try {
        return Files.createDirectory(folder)
    } catch (_: FileAlreadyExistsException) {
        if (!Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS)) throw RuntimeException("$folder is not a folder.")
    }
    refuseOtherName(folder)
    return folder
}

/** macOS can ignore the case and the form of accents. Two remote folders must not become one local folder. */
private fun refuseOtherName(folder: Path) {
    val name = folder.fileName.toString()
    val stored = folder.toRealPath().fileName.toString()
    if (stored == name) return
    if (composed(stored) == composed(name) && !keepsName(folder.parent, name)) return
    throw RuntimeException("${folder.resolveSibling(stored)} and $folder are the same folder on this disk.")
}

private fun composed(name: String): String = Normalizer.normalize(name, Normalizer.Form.NFC)

/** Gives false when the file system of [parent] stores [name] in a different form. HFS+ and exFAT do this. */
private fun keepsName(parent: Path, name: String): Boolean {
    val probe = Files.createTempDirectory(parent, ".central-data-")
    try {
        Files.createDirectory(probe.resolve(name))
        // File.list() gives composed names, which can be different from the stored names.
        return Files.list(probe).use { items -> items.anyMatch { it.fileName.toString() == name } }
    } finally {
        probe.toFile().deleteRecursively()
    }
}

/** Creates the new local `folder`, or all `folders`. When one of them fails, none of them stays. */
internal fun createLocalFolders(params: JsonNode) {
    val folders = params.get("folders")?.map { localFolder(it.asText()) } ?: listOf(localFolder(params.requireText("folder")))
    val created = mutableListOf<Path>()
    try {
        folders.forEach { created.add(createNewFolder(it)) }
    } catch (e: Exception) {
        created.forEach { runCatching { Files.delete(it) } }
        throw e
    }
}

private fun createNewFolder(folder: Path): Path {
    try {
        return Files.createDirectory(folder)
    } catch (e: FileAlreadyExistsException) {
        throw alreadyExists(folder, e)
    }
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
